import { type ReactElement, type ReactNode } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import { useStore } from 'zustand';
import { Surface, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

import { WORKOUT_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { allowsWorkout, hasOpenSet, type Snapshot } from '../adapter';
import { BigButton } from '../live-page/BigButton';
import { dashboardStore } from '../store';
import { isLocked, lockStore, unlock } from './control-lock';
import { HoldButton } from './HoldButton';
import { ask, cancelQuestion, confirmQuestion, workoutStore } from './workout-taps';
import { noticeWords } from './workout-words';

const t = getSemanticColors('dark');
const BODY = '"Nunito Sans", sans-serif';
const HEADING = '"Space Grotesk", sans-serif';

interface Size {
  button: number;
  buttonText: number;
  question: number;
}
const START_WIDE: Size = { button: 84, buttonText: 28, question: 26 };
const START_PHONE: Size = { button: 72, buttonText: 22, question: 21 };
const LIST: Size = { button: 68, buttonText: 20, question: 20 };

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
      <Guarded size={size} hint={LINES.unlockHint.text}>
        <BigButton
          label={LINES.start.text}
          tone="brand"
          height={size.button}
          fontSize={size.buttonText}
          onPress={() => ask({ kind: 'start', workoutId: offer.id, name: offer.name })}
        />
      </Guarded>
      <Line size={15} isDim>
        {LINES.startNoLoad.text}
      </Line>
    </Card>
  );
}

/** Next exercise and End workout, under the workout list while no set is open. */
export function WorkoutListButtons({ setsDone }: { setsDone: string }): ReactElement | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const { question, notice } = useStore(workoutStore);
  if (!allowsWorkout(snapshot) || snapshot?.session == null || hasOpenSet(snapshot)) return null;
  const next = snapshot.nextExercise ?? null;
  return (
    <Surface raise={1} testID="workout-buttons" style={{ padding: 14, gap: 12, borderRadius: 0 }}>
      {question !== null && question.kind !== 'start' ? (
        <Question size={LIST} setsDone={setsDone} />
      ) : (
        <>
          {notice !== null && <NoticeLines />}
          <Guarded size={{ ...LIST, buttonText: 22 }} hint={LINES.unlockToChange.text}>
            <View style={{ flex: 1, gap: 10 }}>
              {next !== null && (
                <Row>
                  <BigButton
                    label={LINES.next.text}
                    hint={next.name}
                    height={LIST.button}
                    fontSize={LIST.buttonText}
                    onPress={() => ask({ kind: 'next', exerciseId: next.id, name: next.name })}
                  />
                </Row>
              )}
              <Row>
                <BigButton
                  label={LINES.end.text}
                  height={LIST.button}
                  fontSize={LIST.buttonText}
                  onPress={() => ask({ kind: 'end' })}
                />
              </Row>
            </View>
          </Guarded>
        </>
      )}
    </Surface>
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

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The buttons, or "Unlock" in their place on a locked phone. */
function Guarded({
  size,
  hint,
  children,
}: {
  size: Size;
  hint: string;
  children: ReactNode;
}): ReactElement {
  const isShut = useStore(lockStore, isLocked);
  const isHolding = useStore(workoutStore, (s) => s.isHolding);
  if (!isShut) return <Row>{children}</Row>;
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

function Question({ size, setsDone = '' }: { size: Size; setsDone?: string }): ReactElement | null {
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
      title: LINES.askEnd.text,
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
    <View testID="workout-notice" role="alert" style={{ flexDirection: 'row', gap: 12 }}>
      <View style={{ width: 6, borderRadius: 3, backgroundColor: t['status-warning'] }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Line size={18} weight="700">
          {title}
        </Line>
        <Line size={16}>{detail}</Line>
      </View>
    </View>
  );
}

function Card({ isPhone, children }: { isPhone: boolean; children: ReactNode }): ReactElement {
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

function Row({ children }: { children: ReactNode }): ReactElement {
  return <View style={{ flexDirection: 'row', gap: 10 }}>{children}</View>;
}

function Line({
  size,
  isDim = false,
  weight = '400',
  font = BODY,
  children,
}: {
  size: number;
  isDim?: boolean;
  weight?: TextStyle['fontWeight'];
  font?: string;
  children: string;
}): ReactElement {
  const color = useOnSurfaceColor(isDim ? 'secondary' : 'primary');
  return (
    <Text
      style={{
        color,
        fontSize: size,
        lineHeight: Math.round(size * 1.28),
        fontFamily: font,
        fontWeight: weight,
      }}
    >
      {children}
    </Text>
  );
}
