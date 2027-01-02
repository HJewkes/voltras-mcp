// One lift of today's workout: why these numbers, a change for today, and another lift in its place.

import { SetsRepsLoad } from '@titan-design/react-ui/workout';
import { View } from 'react-native';
import type { UnitsJoined } from '../../../src/plan/units-joined';
import { shortDate } from '../../../src/ui/planner/dates';
import { loadCells, loadText, repsText, unitText } from '../../../src/ui/planner/load-words';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { LiftBadge } from '../../../src/ui/planner/parts/LiftRow';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { Stepper } from '../../../src/ui/planner/parts/Stepper';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { ReadLbs, TodayLift } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { AnswerNote, type Send } from './AnswerNote';
import { LogSet } from './LogSet';
import { liftDayText, readAsOf, startLbs } from './today-model';

interface PartProps {
  row: TodayLift;
  dayId: string;
}

export function LiftSheet({ row, dayId, onClose }: PartProps & { onClose: () => void }) {
  const { go } = useNavigation();
  const { lift } = row;
  const { exerciseId } = lift;
  return (
    <Sheet title={lift.name} isOpen onClose={onClose}>
      {/* Another lift starts from its own numbers. */}
      {lift.freeWeight !== null && <LogSet key={exerciseId} {...{ row, dayId }} />}
      <PlanPart row={row} />
      {lift.freeWeight === null && <ChangePart {...{ row, dayId }} />}
      {row.joined !== null && <JoinedPart {...{ row, dayId }} joined={row.joined} />}
      <SwapPart {...{ row, dayId }} />
      <Act onPress={() => go({ screen: 'progress', at: 'lift', exerciseId })}>
        See all its history
      </Act>
    </Sheet>
  );
}

function PlanPart({ row }: { row: TodayLift }) {
  const { sets, load, reason, last, lift } = row;
  const reps = repsText(row);
  return (
    <View style={{ gap: 6 }}>
      <SetsRepsLoad
        {...{ sets, reps, fontSize: 22 }}
        {...loadCells(load)}
        accessibilityLabel={`${sets} sets of ${reps} reps, ${loadText(load)}`}
        style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' }}
      />
      {load.kind === 'projected' && (
        <View style={{ flexDirection: 'row' }}>
          <LiftBadge row={row} />
        </View>
      )}
      {reason !== null && <Words size={17}>{reason.text}</Words>}
      <Words isDim>
        {last === null ? 'Not done before.' : `${shortDate(last.on)}: ${liftDayText(last)}`}
      </Words>
      <Words isDim>{lift.muscles.map((muscle) => MUSCLE_WORDS[muscle]).join(', ')}</Words>
    </View>
  );
}
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** Each tap is one answer, and the number moves only once it is saved. */
function ChangePart({ row, dayId }: PartProps) {
  const answer = usePlannerSend();
  const { rowId, sets, stepLbs } = row;
  const readAs = readAsOf(row);
  const lbs = startLbs(row);
  const isBusy = answer.state.kind === 'sending';
  const setLoad = (next: number): void => {
    if (isBusy || readAs === null) return;
    const load = { lbs: next, ...readAs } as ReadLbs;
    void answer.send({ kind: 'load_today', dayId, rowId, load });
  };
  const setSets = (next: number): void => {
    if (!isBusy) void answer.send({ kind: 'sets_today', dayId, rowId, sets: next });
  };
  return (
    <View style={{ gap: 10 }} testID="change-today">
      <Words isTitle size={17}>
        Change it for today
      </Words>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
        {readAs !== null && lbs !== null && (
          <Stepper
            {...{ label: 'Load', value: lbs, unit: unitText(readAs) }}
            {...{ step: stepLbs, min: stepLbs, onChange: setLoad }}
          />
        )}
        <Stepper label="Sets" value={sets} step={1} min={1} onChange={setSets} />
      </View>
      <AnswerNote answer={answer} />
    </View>
  );
}

const JOINED = {
  one_bar: 'Both units are on one bar. Its weight is in lb total.',
  each_side: 'One unit on each side. Its weight is in lb each.',
} as const;
const CHANGE_TO = {
  one_bar: { to: 'each_side', label: 'Change to one each side' },
  each_side: { to: 'one_bar', label: 'Change to one bar' },
} as const;

/** The same number means another weight then, so none is carried over. */
function JoinedPart({ row, dayId, joined }: PartProps & { joined: UnitsJoined }) {
  const answer = usePlannerSend();
  const { to, label } = CHANGE_TO[joined];
  const change = (): void => {
    if (answer.state.kind === 'sending') return;
    void answer.send({ kind: 'join_units', dayId, rowId: row.rowId, joined: to });
  };
  return (
    <View style={{ gap: 8 }} testID="units-joined">
      <Words isTitle size={17}>
        How the units are joined
      </Words>
      <Words>{JOINED[joined]}</Words>
      <Act onPress={change}>{label}</Act>
      <Words isDim>You then pick its weight again.</Words>
      <AnswerNote answer={answer} />
    </View>
  );
}

function SwapPart({ row, dayId }: PartProps) {
  const answer: Send = usePlannerSend();
  const { rowId, insteadOf, swaps } = row;
  const swap = (to: string | null): void =>
    void answer.send({ kind: 'swap_today', dayId, rowId, to });
  if (insteadOf === null && swaps.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      {insteadOf !== null ? (
        <Act onPress={() => swap(null)}>{`Go back to ${insteadOf.name}`}</Act>
      ) : (
        <View>
          <Words isTitle size={17}>
            Swap it, today only
          </Words>
          {swaps.map(({ lift, reason, load }, i) => (
            <Row
              key={lift.exerciseId}
              label={`Swap to ${lift.name}`}
              isLast={i === swaps.length - 1}
              onPress={() => swap(lift.exerciseId)}
            >
              <Words isBold size={17}>
                {lift.name}
              </Words>
              <Words isDim size={15}>{`${reason.text}. ${sentence(loadText(load))}`}</Words>
            </Row>
          ))}
        </View>
      )}
      <AnswerNote answer={answer} />
    </View>
  );
}
