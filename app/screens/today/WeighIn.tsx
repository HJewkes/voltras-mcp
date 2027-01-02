import { useState } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Stepper } from '../../../src/ui/planner/parts/Stepper';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BodyweightNow } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { AnswerNote } from './AnswerNote';
import { Wrap } from './layout';

const STEP_LBS = 0.5;

export function WeighIn({ bodyweight }: { bodyweight: BodyweightNow }) {
  const { today, last, weekAverageLbs } = bodyweight;
  const [isChanging, setIsChanging] = useState(false);
  const { go } = useNavigation();
  const side = weekAverageLbs === null ? undefined : <Tag>{`${weekAverageLbs} lb this week`}</Tag>;
  const seeTrend = (): void => go({ screen: 'progress', at: 'weight' });
  if (last === null) {
    return (
      <Panel title="Bodyweight">
        <Words isDim>Not weighed yet.</Words>
        <Wrap>
          <Act onPress={seeTrend}>Weigh in</Act>
        </Wrap>
      </Panel>
    );
  }
  return (
    <Panel title="Bodyweight" side={side}>
      {today !== null && !isChanging ? (
        <Wrap>
          <Words size={17}>{`${today.lbs} lb saved.`}</Words>
          <Act tone="quiet" onPress={() => setIsChanging(true)}>
            Change
          </Act>
        </Wrap>
      ) : (
        <Weigh from={last.lbs} onSaved={() => setIsChanging(false)} onSeeTrend={seeTrend} />
      )}
    </Panel>
  );
}

function Weigh(props: { from: number; onSaved: () => void; onSeeTrend: () => void }) {
  const [lbs, setLbs] = useState(props.from);
  const answer = usePlannerSend();
  const save = async (): Promise<void> => {
    const { outcome } = await answer.send({ kind: 'weigh_in', lbs });
    if (outcome === 'done') props.onSaved();
  };
  return (
    <>
      <Stepper label="This morning" value={lbs} unit="lb" step={STEP_LBS} onChange={setLbs} />
      <Wrap>
        <Act onPress={() => void save()}>Save</Act>
        <Act tone="quiet" onPress={props.onSeeTrend}>
          See the trend
        </Act>
      </Wrap>
      <AnswerNote answer={answer} />
    </>
  );
}
