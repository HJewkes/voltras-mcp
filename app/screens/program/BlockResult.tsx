import { useState } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Between, Wrap } from './Layout';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockView } from '../../../src/ui/planner/types';
import { gainText, plural } from './words';

const SHOWN = 3;

/** What a finished block gave. The source puts the big lifts first, so those show without a tap. */
export function BlockResult({ result }: { result: NonNullable<BlockView['result']> }) {
  const { attendance, gains } = result;
  const [isAll, setIsAll] = useState(false);
  return (
    <Panel tone="success" title="What it gave">
      {(isAll ? gains : gains.slice(0, SHOWN)).map((gain) => (
        <Between key={gain.lift.exerciseId}>
          <Words>{gain.lift.name}</Words>
          <Words isBold>{gainText(gain)}</Words>
        </Between>
      ))}
      <Words isDim size={15}>
        {`${attendance.done} of ${attendance.planned} workouts, ${plural(attendance.sets, 'set')}. First top set to the best one.`}
      </Words>
      {gains.length > SHOWN && !isAll && (
        <Wrap>
          <Act onPress={() => setIsAll(true)}>{`All ${gains.length} lifts`}</Act>
        </Wrap>
      )}
    </Panel>
  );
}
