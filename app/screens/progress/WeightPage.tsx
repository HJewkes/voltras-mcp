import type { ReactElement } from 'react';
import { shortDate } from '../../../src/ui/planner/dates';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BodyweightView } from '../../../src/ui/planner/types';
import { Grid } from './layout';
import { Look } from './Look';
import { WeighIn } from '../../../src/ui/planner/parts/WeighIn';
import { TrendChart } from './TrendChart';

export function WeightPage(): ReactElement {
  return (
    <Look query={{ page: 'bodyweight' }} none="Not weighed yet.">
      {(view) => (
        <Grid min={360}>
          <Averages {...view} />
          <WeighIn now={view.now} />
        </Grid>
      )}
    </Look>
  );
}

function Averages({ weeks, change }: BodyweightView): ReactElement {
  const points = weeks.map(({ startsOn, averageLbs }) => ({ on: startsOn, lbs: averageLbs }));
  return (
    <Panel title="Each week, averaged" side={change !== null && <Tag>{changeText(change)}</Tag>}>
      {points.some(({ lbs }) => lbs !== null) ? (
        <TrendChart name="Bodyweight" label="Weight" unit="lb" points={points} height={240} />
      ) : (
        <Words size={17}>Not weighed yet.</Words>
      )}
    </Panel>
  );
}

function changeText({ byLbs, since }: NonNullable<BodyweightView['change']>): string {
  if (byLbs === 0) return `same as ${shortDate(since)}`;
  return `${byLbs > 0 ? 'up' : 'down'} ${Math.abs(byLbs)} lb since ${shortDate(since)}`;
}
