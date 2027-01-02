import { useState } from 'react';
import { setText, unitText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Stepper } from '../../../src/ui/planner/parts/Stepper';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { ReadLbs, TodayLift } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { View } from 'react-native';
import { AnswerNote } from './AnswerNote';
import { Between, Wrap } from './layout';
import { readAsOf, startLbs } from './today-model';

const COUNTS = {
  each_dumbbell: 'Load is for one dumbbell. Both count in your totals.',
  whole_weight: 'Load is the whole weight.',
} as const;

/** One set of a free weight, written down by hand. */
export function LogSet({ row, dayId }: { row: TodayLift; dayId: string }) {
  const { rowId, logged, sets, stepLbs } = row;
  const readAs = readAsOf(row);
  const [reps, setReps] = useState(row.repsHigh ?? row.repsLow ?? row.last?.top?.reps ?? 1);
  const [lbs, setLbs] = useState(() => startLbs(row) ?? row.last?.top?.load?.lbs ?? null);
  const answer = usePlannerSend();
  const load = readAs === null || lbs === null ? null : ({ lbs, ...readAs } as ReadLbs);
  const reads = readAs?.reads;
  const log = (): void => {
    if (load === null) return;
    void answer.send({ kind: 'log_set', dayId, rowId, set: { reps, load, repsLeft: null } });
  };
  return (
    <View style={{ gap: 8 }} testID="log-set">
      <Between>
        <Words isTitle size={17}>
          Log a set
        </Words>
        <Tag
          tone={logged.length >= sets ? 'success' : 'neutral'}
        >{`${logged.length} of ${sets} done`}</Tag>
      </Between>
      {(reads === 'each_dumbbell' || reads === 'whole_weight') && (
        <Words size={15} isDim>
          {COUNTS[reads]}
        </Words>
      )}
      {logged.map((set, i) => (
        <Words key={i} size={17}>{`Set ${i + 1}: ${setText(set)}`}</Words>
      ))}
      <Wrap gap={10} align="flex-end">
        <Stepper isSmall label="Reps" value={reps} step={1} min={1} onChange={setReps} />
        {readAs !== null && lbs !== null && (
          <Stepper
            {...{ isSmall: true, label: 'Load', value: lbs, unit: unitText(readAs) }}
            {...{ step: stepLbs, min: stepLbs, onChange: setLbs }}
          />
        )}
        {readAs !== null && lbs === null && <Act onPress={() => setLbs(stepLbs)}>Set the load</Act>}
      </Wrap>
      <Act tone="main" isWide isDisabled={load === null} onPress={log}>
        Log this set
      </Act>
      {logged.length > 0 && (
        <Act tone="quiet" onPress={() => void answer.send({ kind: 'undo_set', dayId, rowId })}>
          Undo the last set
        </Act>
      )}
      <AnswerNote answer={answer} />
    </View>
  );
}
