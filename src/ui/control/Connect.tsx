import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';

import type { UnfinishedWorkout } from '../../control/continue-workout.js';
import { CONNECT_LINES as LINES, WORKOUT_LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { allowsWorkout, type Snapshot } from '../../dashboard/spa/adapter';
import { BigButton } from '../live/BigButton';
import { dashboardStore } from '../../dashboard/spa/store';
import { useIsWideViewport } from '../../dashboard/spa/use-viewport';
import { Line, Marked } from './card-parts';
import { connectStore, isConnecting, tapConnect } from './connect-taps';
import { connectView, type ConnectChoice, type ConnectView } from './connect-view';
import {
  ContinueControl,
  EndUnfinishedButton,
  EndUnfinishedQuestion,
  NeverEnded,
} from './Unfinished';
import { unfinishedWorkout } from './unfinished-view';
import { Card, Guarded, START_PHONE, START_WIDE, StartControl, startSize } from './WorkoutButtons';
import { workoutStore } from './workout-taps';

/**
 * Start and Connect, which share one row and, on a phone, one lock (VW-1303). Connect is alone
 * until a unit is here. While the units connect, the server takes no other tap, so neither shows.
 * A workout that a restart cut off has Continue in Start's place (VW-1282).
 */
export function StartOrConnect({
  workoutId,
  isPhone,
}: {
  /** The planned workout the page is showing. Null when there is none, which has no Start. */
  workoutId: string | null;
  isPhone: boolean;
}): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const status = useStore(dashboardStore, (s) => s.status);
  useStore(connectStore, (s) => s.isSending);
  const asked = useStore(workoutStore, (s) => s.question?.kind);
  if (snapshot === null) return null;
  const hasUnit = snapshot.devices.some(({ device }) => device.connected === true);
  if (!allowsWorkout(snapshot)) {
    return hasUnit ? null : <Line size={isPhone ? 17 : 20}>{WORKOUT_LINES.noUnit.text}</Line>;
  }
  if (isConnecting({ snapshot, status })) {
    return <Progress side={snapshot.connecting?.side ?? null} isPhone={isPhone} />;
  }
  const workout = unfinishedWorkout(snapshot);
  if (asked === 'start') return <StartControl {...{ workoutId, isPhone }} />;
  if (asked === 'end' && workout !== null)
    return <EndUnfinishedQuestion {...{ workout, isPhone }} />;
  return <Choices {...{ snapshot, workout, workoutId, isPhone, hasUnit }} />;
}

/** On a page with no plan to show, such as a guest's or an unplanned workout. */
export function UnfinishedCard({ isPhone }: { isPhone: boolean }): ReactElement | null {
  const isThere = useStore(dashboardStore, (s) => unfinishedWorkout(s.snapshot) !== null);
  if (!isThere) return null;
  return (
    <Card isPhone={isPhone}>
      <StartOrConnect workoutId={null} isPhone={isPhone} />
    </Card>
  );
}

function Choices({
  snapshot,
  workout,
  workoutId,
  isPhone,
  hasUnit,
}: {
  snapshot: Snapshot;
  workout: UnfinishedWorkout | null;
  workoutId: string | null;
  isPhone: boolean;
  hasUnit: boolean;
}): ReactElement {
  const answer = useStore(connectStore, (s) => s.answer);
  const view = connectView(snapshot, answer);
  const isWide = useIsWideViewport();
  const isBelow = isPhone ? view.choices.length > 0 : !isWide || view.choices.length > 1;
  if (workout?.canContinue === true) {
    const { blocked } = workout;
    // What Connect has just said of a missing unit already says what to do.
    const isSaid = blocked?.error === 'unit_missing' && view.notes.length > 0;
    const notes = blocked === null || isSaid ? view.notes : [...view.notes, blocked.message];
    return (
      <ContinueControl
        {...{ workout, isPhone, isBelow, hasUnit }}
        isPlanShown={workoutId !== null}
        notes={<Notes {...{ notes, isPhone }} />}
        connect={choiceButtons(view, {
          ...{ isPhone, isMain: blocked !== null },
          isCrowded: startSize(isPhone, view.choices.length).isCrowded === true,
        })}
      />
    );
  }
  const end = workout && <EndUnfinishedButton key="end" {...{ workout, isPhone, isBelow }} />;
  const choices = choiceButtons(view, {
    ...{ isPhone, isMain: !hasUnit, isAlone: !hasUnit },
    isCrowded: hasUnit && startSize(isPhone, view.choices.length).isCrowded === true,
  });
  const beside = end === null || isBelow ? choices : [...choices, end];
  const below = isBelow ? end : null;
  return (
    <>
      {workout !== null && <NeverEnded />}
      <Notes notes={view.notes} isPhone={isPhone} />
      {hasUnit ? (
        <StartControl {...{ workoutId, isPhone, beside, below }} />
      ) : (
        <ConnectAlone {...{ view, isPhone, beside, below }} />
      )}
    </>
  );
}

function choiceButtons(
  { choices }: ConnectView,
  props: Omit<ChoiceProps, 'choice'>,
): ReactElement[] {
  return choices.map((choice) => <ChoiceButton key={choice.label} choice={choice} {...props} />);
}

function ConnectAlone({
  view,
  isPhone,
  beside,
  below,
}: {
  view: ConnectView;
  isPhone: boolean;
  beside: ReactElement[];
  below: ReactElement | null;
}): ReactElement {
  const size = isPhone ? START_PHONE : START_WIDE;
  return (
    <>
      <Guarded size={size} hint={LINES.unlockHint.text} below={below}>
        {beside}
      </Guarded>
      {view.notes.length === 0 && (
        <Line size={15} isDim>
          {LINES.turnOn.text}
        </Line>
      )}
    </>
  );
}

interface ChoiceProps {
  choice: ConnectChoice;
  isPhone: boolean;
  isMain?: boolean;
  /** With no workout button in its row. */
  isAlone?: boolean;
  /** One of three in a phone's row. */
  isCrowded?: boolean;
}

function ChoiceButton({
  choice,
  isPhone,
  isMain = false,
  isAlone = false,
  isCrowded = false,
}: ChoiceProps): ReactElement {
  const size = isPhone ? START_PHONE : START_WIDE;
  return (
    <BigButton
      label={isCrowded && choice.onlySide === null ? LINES.connect.text : choice.label}
      accessibilityLabel={choice.label}
      tone={isMain ? 'brand' : 'neutral'}
      height={size.button}
      fontSize={isCrowded ? 18 : isPhone && !isAlone ? 19 : size.buttonText}
      onPress={() => void tapConnect(choice.onlySide)}
    />
  );
}

function Notes({ notes, isPhone }: { notes: string[]; isPhone: boolean }): ReactElement | null {
  if (notes.length === 0) return null;
  return (
    <Marked tone="warning" testID="connect-notes">
      {notes.map((note) => (
        <Line key={note} size={isPhone ? 17 : 20}>
          {note}
        </Line>
      ))}
    </Marked>
  );
}

/** As tall as the button it stands in for, so the screen does not move. */
function Progress({
  side,
  isPhone,
}: {
  side: 'left' | 'right' | null;
  isPhone: boolean;
}): ReactElement {
  const { button } = isPhone ? START_PHONE : START_WIDE;
  return (
    <View
      testID="connect-progress"
      role="status"
      style={{ minHeight: button, justifyContent: 'center', gap: 2 }}
    >
      <Line size={isPhone ? 21 : 26} weight="700">
        {side === null ? LINES.looking.text : fillSlots(LINES.asking.text, { side })}
      </Line>
      {side !== null && <Line size={isPhone ? 17 : 20}>{LINES.accept.text}</Line>}
    </View>
  );
}
