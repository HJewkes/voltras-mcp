import { type ReactElement } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';

import { CONNECT_LINES as LINES, WORKOUT_LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { allowsWorkout } from '../adapter';
import { BigButton } from '../live-page/BigButton';
import { dashboardStore } from '../store';
import { Line, Marked } from './card-parts';
import { connectStore, isConnecting, tapConnect } from './connect-taps';
import { connectView, type ConnectChoice, type ConnectView } from './connect-view';
import { Guarded, START_PHONE, START_WIDE, StartControl } from './WorkoutButtons';
import { workoutStore } from './workout-taps';

/**
 * Start and Connect, which share one row and, on a phone, one lock (VW-1303). Connect is alone
 * until a unit is here. While the units connect, the server takes no other tap, so neither shows.
 */
export function StartOrConnect({
  workoutId,
  isPhone,
}: {
  /** Null on a day with nothing planned, which has no Start. */
  workoutId: string | null;
  isPhone: boolean;
}): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const status = useStore(dashboardStore, (s) => s.status);
  const answer = useStore(connectStore, (s) => s.answer);
  useStore(connectStore, (s) => s.isSending);
  const isAsked = useStore(workoutStore, (s) => s.question?.kind === 'start');
  if (snapshot === null) return null;
  const hasUnit = snapshot.devices.some(({ device }) => device.connected === true);
  if (!allowsWorkout(snapshot)) {
    return hasUnit ? null : <Line size={isPhone ? 17 : 20}>{WORKOUT_LINES.noUnit.text}</Line>;
  }
  if (isConnecting({ snapshot, status })) {
    return <Progress side={snapshot.connecting?.side ?? null} isPhone={isPhone} />;
  }
  if (isAsked) return <StartControl {...{ workoutId, isPhone }} />;
  const view = connectView(snapshot, answer);
  if (!hasUnit) return <ConnectAlone {...{ view, isPhone }} />;
  return (
    <>
      <Notes notes={view.notes} isPhone={isPhone} />
      <StartControl
        {...{ workoutId, isPhone }}
        beside={view.choices.map((choice) => (
          <ChoiceButton key={choice.label} choice={choice} isPhone={isPhone} />
        ))}
      />
    </>
  );
}

function ConnectAlone({ view, isPhone }: { view: ConnectView; isPhone: boolean }): ReactElement {
  return (
    <>
      <Notes notes={view.notes} isPhone={isPhone} />
      <Guarded size={isPhone ? START_PHONE : START_WIDE} hint={LINES.unlockHint.text}>
        {view.choices.map((choice) => (
          <ChoiceButton key={choice.label} choice={choice} isPhone={isPhone} isMain />
        ))}
      </Guarded>
      {view.notes.length === 0 && (
        <Line size={15} isDim>
          {LINES.turnOn.text}
        </Line>
      )}
    </>
  );
}

function ChoiceButton({
  choice,
  isPhone,
  isMain = false,
}: {
  choice: ConnectChoice;
  isPhone: boolean;
  isMain?: boolean;
}): ReactElement {
  const size = isPhone ? START_PHONE : START_WIDE;
  return (
    <BigButton
      label={choice.label}
      tone={isMain ? 'brand' : 'neutral'}
      height={size.button}
      fontSize={isPhone && !isMain ? 19 : size.buttonText}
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
