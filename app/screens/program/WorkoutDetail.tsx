import { useState } from 'react';
import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { OneRow } from './Layout';
import { LiftRow } from '../../../src/ui/planner/parts/LiftRow';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { sharedReason } from '../../../src/ui/planner/reason-words';
import type { PastWorkout, PlanLift, WorkoutView } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { TODAY } from '../../src/frame/routes';
import { useFrameSize } from '../../src/frame/sizes';
import { MovePanel } from './MovePanel';
import { SendNote } from './SendNote';
import { doneText, isWeeksReason, undoText } from './words';

interface WorkoutDetailProps {
  view: WorkoutView;
  /** The week's own sentence is in sight, so the workout does not say it again. */
  isBesideWeek?: boolean;
}

/** One planned workout: a reason all its lifts share, what can be done about its day, its lifts. */
export function WorkoutDetail({ view, isBesideWeek = false }: WorkoutDetailProps) {
  const { dayId, on, status, lifts } = view.day;
  const shared = view.done === null ? sharedReason(lifts) : null;
  const isSaid = shared !== null && isBesideWeek && isWeeksReason(shared, view.week);
  const rows = shared === null ? lifts : lifts.map((row) => ({ ...row, reason: null }));
  return (
    <>
      {shared !== null && !isSaid && <Words>{shared}</Words>}
      {/* A new key once the plan has changed, so an answer closes only when it has been taken. */}
      <DayActions key={`${dayId} ${on} ${status}`} view={view} />
      <Lifts lifts={rows} done={view.done} />
    </>
  );
}

function DayActions({ view }: { view: WorkoutView }) {
  const { day, done, freeDays } = view;
  const { go } = useNavigation();
  const { state, send, retry } = usePlannerSend();
  const [isMoving, setIsMoving] = useState(false);
  const isSending = state.kind === 'sending';
  const undo = undoText(day);
  // Today's workout can also have been moved here, and a phone's row has no room for three long names.
  const isCrowded = useFrameSize() === 'phone' && day.status === 'today' && undo !== null;
  const canSkip = day.status !== 'done' && day.status !== 'skipped';
  const canMove = day.status !== 'done' && freeDays.length > 0;
  return (
    <>
      <OneRow>
        {day.status === 'today' && (
          <Act isTight={isCrowded} tone="main" label="Go to today" onPress={() => go(TODAY)}>
            {isCrowded ? 'Today' : 'Go to today'}
          </Act>
        )}
        {(canMove || canSkip) && !isMoving && (
          <Act
            isTight={isCrowded}
            label={canSkip ? 'Move or skip' : 'Move'}
            onPress={() => setIsMoving(true)}
          >
            {canSkip && !isCrowded ? 'Move or skip' : 'Move'}
          </Act>
        )}
        {undo !== null && !isMoving && (
          <Act
            isTight={isCrowded}
            isDisabled={isSending}
            onPress={() => void send({ kind: 'restore_day', dayId: day.dayId })}
          >
            {undo}
          </Act>
        )}
        {done !== null && <ResultsLink sessionId={done.sessionId} />}
      </OneRow>
      {isMoving && (
        <MovePanel
          view={view}
          isSending={isSending}
          onSend={(answer) => void send(answer)}
          onCancel={() => setIsMoving(false)}
        />
      )}
      <SendNote state={state} retry={retry} />
    </>
  );
}

function ResultsLink({ sessionId }: { sessionId: string }) {
  const { go } = useNavigation();
  return (
    <Act onPress={() => go({ screen: 'progress', at: 'workout', sessionId })}>See the results</Act>
  );
}

function Lifts({ lifts, done }: { lifts: readonly PlanLift[]; done: PastWorkout | null }) {
  const planned = new Set(lifts.map(({ lift }) => lift.exerciseId));
  const extra = done?.lifts.filter(({ lift }) => !planned.has(lift.exerciseId)) ?? [];
  const setsOf = (row: PlanLift) =>
    done?.lifts.find(({ lift }) => lift.exerciseId === row.lift.exerciseId)?.sets;
  return (
    <Panel gap={0}>
      {lifts.length === 0 && extra.length === 0 && <Words isDim>No lifts planned.</Words>}
      {lifts.map((row, i) =>
        done === null ? (
          <LiftRow key={row.rowId} row={row} isFirst={i === 0} />
        ) : (
          <LiftRow key={row.rowId} row={asDone(row, doneText(setsOf(row)))} isFirst={i === 0} />
        ),
      )}
      {extra.map(({ lift, sets }) => (
        <View key={lift.exerciseId} style={{ paddingVertical: 11, gap: 4 }}>
          <Words isTitle size={17}>
            {lift.name}
          </Words>
          <Words isDim size={15}>{`Not planned. ${doneText(sets)}`}</Words>
        </View>
      ))}
    </Panel>
  );
}

/** A finished lift says what was done in place of why it was planned, and drops the change badge. */
const asDone = (row: PlanLift, text: string): PlanLift => ({
  ...row,
  since: { kind: 'not_known' },
  reason: { code: 'done', text, numbers: [] },
});
