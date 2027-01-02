import { type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { Surface } from '@titan-design/react-ui';

import { WORKOUT_LINES as LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import { allowsWorkout, hasOpenSet, type Snapshot } from '../../dashboard/spa/adapter';
import { BigButton } from '../live/BigButton';
import { dashboardStore } from '../../dashboard/spa/store';
import { useIsPhoneViewport } from '../../dashboard/spa/use-viewport';
import { HEADING, Line, Marked, Row } from './card-parts';
import { isLocked, lockStore, unlock } from './control-lock';
import { HoldButton } from './HoldButton';
import { ask, cancelQuestion, confirmQuestion, workoutStore } from './workout-taps';
import { noticeWords } from './workout-words';

export interface Size {
  button: number;
  buttonText: number;
  question: number;
}
export const START_WIDE: Size = { button: 84, buttonText: 28, question: 26 };
export const START_PHONE: Size = { button: 72, buttonText: 22, question: 21 };
export const LIST: Size = { button: 68, buttonText: 20, question: 20 };
/** For a phone's row with three buttons, which then also have short words. */
const CROWDED_TEXT = 18;

/** The buttons' size on a screen, with `others` beside the first one. */
export function startSize(isPhone: boolean, others: number): Size & { isCrowded: boolean } {
  const isCrowded = isPhone && others > 1;
  const size = isPhone ? START_PHONE : START_WIDE;
  return { ...size, ...(isCrowded && { buttonText: CROWDED_TEXT }), isCrowded };
}

/** What a tap could start, or null while a workout or a set is open. */
export function offeredWorkout(
  snapshot: Snapshot | null,
): NonNullable<Snapshot['workoutOffer']> | null {
  if (!allowsWorkout(snapshot) || snapshot === null || hasOpenSet(snapshot)) return null;
  return snapshot.session === null ? (snapshot.workoutOffer ?? null) : null;
}

/**
 * The planned workout with its Start button, above the idle stage (VW-1143, approved picture).
 * Right after a workout it is the one that follows, so it is not called today's.
 */
export function StartWorkoutCard({
  isPhone,
  isAfterWorkout,
}: {
  isPhone: boolean;
  isAfterWorkout: boolean;
}): ReactElement | null {
  const offer = useStore(dashboardStore, (s) => offeredWorkout(s.snapshot));
  const isAsked = useStore(workoutStore, (s) => s.question?.kind === 'start');
  const size = isPhone ? START_PHONE : START_WIDE;
  if (offer === null && !isAsked) return null;
  if (offer === null || isAsked) {
    return (
      <Card isPhone={isPhone}>
        <Question size={size} />
      </Card>
    );
  }
  const counts = { exercises: count(offer.exercises, 'exercise'), sets: count(offer.sets, 'set') };
  return (
    <Card isPhone={isPhone}>
      <View style={{ gap: 3 }}>
        <Line size={14} isDim weight="700">
          {(isAfterWorkout ? LINES.following : LINES.today).text}
        </Line>
        <Line size={isPhone ? 25 : 30} weight="700" font={HEADING}>
          {offer.name}
        </Line>
        <Line size={isPhone ? 17 : 19} isDim>
          {fillSlots(LINES.counts.text, counts)}
        </Line>
      </View>
      <StartButton {...{ offer, size }} />
    </Card>
  );
}

/**
 * The Start button, or its question. Only for the workout the page is showing. `beside` and `below`
 * share its lock, and are there without it.
 */
export function StartControl({
  workoutId,
  isPhone,
  beside = [],
  below = null,
}: {
  workoutId: string | null;
  isPhone: boolean;
  beside?: ReactElement[];
  below?: ReactElement | null;
}): ReactElement | null {
  const offer = useStore(dashboardStore, (s) => offeredWorkout(s.snapshot));
  const isAsked = useStore(workoutStore, (s) => s.question?.kind === 'start');
  const { isCrowded, ...size } = startSize(isPhone, beside.length);
  if (isAsked) return <Question size={isPhone ? START_PHONE : START_WIDE} />;
  if (offer?.id === workoutId)
    return <StartButton {...{ offer, size, isCrowded, beside, below }} />;
  if (beside.length === 0 && below === null) return null;
  return (
    <Guarded size={size} hint={LINES.unlockHint.text} below={below}>
      {beside}
    </Guarded>
  );
}

function StartButton({
  offer,
  size,
  isCrowded = false,
  beside = [],
  below = null,
}: {
  offer: NonNullable<Snapshot['workoutOffer']>;
  size: Size;
  isCrowded?: boolean;
  beside?: ReactElement[];
  below?: ReactElement | null;
}): ReactElement {
  return (
    <>
      <Guarded size={size} hint={LINES.unlockHint.text} below={below}>
        <BigButton
          label={(isCrowded ? LINES.yesStart : LINES.start).text}
          accessibilityLabel={LINES.start.text}
          tone="brand"
          height={size.button}
          fontSize={size.buttonText}
          onPress={() => ask({ kind: 'start', workoutId: offer.id, name: offer.name })}
        />
        {beside}
      </Guarded>
      <Line size={15} isDim>
        {LINES.startNoLoad.text}
      </Line>
    </>
  );
}

/** Next exercise and End workout, under the workout list while no set is open. */
export function WorkoutListButtons({ setsDone }: { setsDone: string }): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const { question, notice } = useStore(workoutStore);
  const isPhone = useIsPhoneViewport();
  if (!canChangeWorkout(snapshot)) return null;
  return (
    <Surface raise={1} testID="workout-buttons" style={{ padding: 14, gap: 12, borderRadius: 0 }}>
      {question !== null && question.kind !== 'start' ? (
        <Question size={LIST} setsDone={setsDone} />
      ) : (
        <>
          {notice !== null && <NoticeLines />}
          <Guarded size={{ ...LIST, buttonText: 22 }} hint={LINES.unlockToChange.text}>
            {/* A phone has one row of buttons; the wall's list column is too narrow for both. */}
            <View style={{ flex: 1, flexDirection: isPhone ? 'row' : 'column', gap: 10 }}>
              {hasNextExercise(snapshot) && (
                <ListSlot isPhone={isPhone}>
                  <NextButton size={LIST} />
                </ListSlot>
              )}
              <ListSlot isPhone={isPhone}>
                <BigButton
                  label={LINES.end.text}
                  height={LIST.button}
                  fontSize={LIST.buttonText}
                  onPress={() => ask({ kind: 'end' })}
                />
              </ListSlot>
            </View>
          </Guarded>
        </>
      )}
    </Surface>
  );
}

/** Half of the phone's row, or a row of its own. */
function ListSlot({ isPhone, children }: { isPhone: boolean; children: ReactNode }): ReactElement {
  return (
    <View style={isPhone ? { flex: 1, minWidth: 0 } : {}}>
      <Row>{children}</Row>
    </View>
  );
}

/** Between sets of an open workout, where a tap may change it. */
function canChangeWorkout(snapshot: Snapshot | null): snapshot is Snapshot {
  if (snapshot?.session == null || hasOpenSet(snapshot)) return false;
  return allowsWorkout(snapshot);
}

/** Whether "Next exercise" is there to tap now. */
export function hasNextExercise(snapshot: Snapshot | null): boolean {
  return canChangeWorkout(snapshot) && snapshot.nextExercise != null;
}

function NextButton({ size }: { size: Size }): ReactElement | null {
  const next = useStore(dashboardStore, (s) => s.snapshot?.nextExercise ?? null);
  if (next === null) return null;
  return (
    <BigButton
      label={LINES.next.text}
      hint={next.name}
      height={size.button}
      fontSize={size.buttonText}
      onPress={() => ask({ kind: 'next', exerciseId: next.id, name: next.name })}
    />
  );
}

/** The list's own Next exercise button, for a phone's rest screen, where the list is out of sight. */
export function NextExerciseControl(): ReactElement {
  const isAsked = useStore(workoutStore, (s) => s.question?.kind === 'next');
  if (isAsked) return <Question size={LIST} />;
  return (
    <Guarded size={{ ...LIST, buttonText: 22 }} hint={LINES.unlockForNext.text}>
      <NextButton size={LIST} />
    </Guarded>
  );
}

/** An answer with no workout list to sit under: the workout has ended, or never started. */
export function WorkoutNoticeCard({ isPhone }: { isPhone: boolean }): ReactElement | null {
  const hasNotice = useStore(workoutStore, (s) => s.notice !== null);
  const isInList = useStore(dashboardStore, (s) => s.snapshot?.session != null);
  if (!hasNotice || (isInList && !isPhone)) return null;
  return (
    <Card isPhone={isPhone}>
      <NoticeLines />
    </Card>
  );
}

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The buttons, with any in a row `below` them, or "Unlock" in their place on a locked phone. */
export function Guarded({
  size,
  hint,
  below = null,
  children,
}: {
  size: Size;
  hint: string;
  below?: ReactElement | null;
  children: ReactNode;
}): ReactElement {
  const isShut = useStore(lockStore, isLocked);
  const isHolding = useStore(workoutStore, (s) => s.isHolding);
  if (!isShut) {
    return (
      <View style={{ gap: 10 }}>
        <Row>{children}</Row>
        {below !== null && <Row>{below}</Row>}
      </View>
    );
  }
  return (
    <Row>
      <HoldButton
        label={LINES.unlock.text}
        hint={hint}
        height={size.button}
        fontSize={size.buttonText}
        isHolding={isHolding}
        onHolding={(held) => workoutStore.setState({ isHolding: held })}
        onHeld={unlock}
      />
    </Row>
  );
}

export function Question({
  size,
  setsDone = '',
  askEnd = LINES.askEnd.text,
}: {
  size: Size;
  setsDone?: string;
  askEnd?: string;
}): ReactElement | null {
  const { question, isSending } = useStore(workoutStore);
  if (question === null) return null;
  const words = {
    start: {
      title: fillSlots(LINES.askStart.text, { name: 'name' in question ? question.name : '' }),
      detail: LINES.askStartDetail.text,
      yes: LINES.yesStart.text,
    },
    next: {
      title: LINES.askNext.text,
      detail: fillSlots(LINES.askNextDetail.text, {
        name: 'name' in question ? question.name : '',
      }),
      yes: LINES.yesNext.text,
    },
    end: {
      title: askEnd,
      detail: fillSlots(LINES.askEndDetail.text, { sets: setsDone }),
      yes: LINES.yesEnd.text,
    },
  }[question.kind];
  const button = { height: size.button, fontSize: size.buttonText, isDisabled: isSending };
  return (
    <View testID="workout-question" style={{ gap: 12 }}>
      <Line size={size.question} weight="700">
        {words.title}
      </Line>
      <Line size={size === START_WIDE ? 18 : 16} isDim>
        {isSending ? LINES.sending.text : words.detail}
      </Line>
      <Row>
        <BigButton {...button} label={LINES.cancel.text} onPress={cancelQuestion} />
        <BigButton
          {...button}
          label={words.yes}
          tone="brand"
          onPress={() => void confirmQuestion()}
        />
      </Row>
    </View>
  );
}

function NoticeLines(): ReactElement | null {
  const notice = useStore(workoutStore, (s) => s.notice);
  if (notice === null) return null;
  const { title, detail } = noticeWords(notice);
  return (
    <Marked tone="warning" testID="workout-notice">
      <Line size={18} weight="700">
        {title}
      </Line>
      <Line size={16}>{detail}</Line>
    </Marked>
  );
}

export function Card({
  isPhone,
  children,
}: {
  isPhone: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={{ paddingHorizontal: isPhone ? 16 : 20, paddingVertical: isPhone ? 16 : 20 }}>
      <Surface
        raise={1}
        testID="workout-card"
        style={{
          padding: 14,
          gap: 12,
        }}
      >
        {children}
      </Surface>
    </View>
  );
}
