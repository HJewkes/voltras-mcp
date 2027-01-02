import { Progress } from '@titan-design/react-ui';
import { GoalCard, type GoalCardProps } from '@titan-design/react-ui/workout';
import type { ReactElement } from 'react';
import { shortDate } from '../../../src/ui/planner/dates';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { Attendance, GoalsView, LiftGoal } from '../../../src/ui/planner/types';
import { useFrameSize } from '../../src/frame/sizes';
import { goalCardProps, goalText } from './goal-card';
import { Grid } from './layout';
import { Look } from './Look';
import { bodyweightText } from './words';

export function GoalsPage(): ReactElement {
  return (
    <Look query={{ page: 'goals' }} none="No goals yet.">
      {(view) => (
        <>
          <Words isDim>{introText(view)}</Words>
          <LiftGoals {...view} />
          <Grid min={330}>
            <Panel title="Bodyweight">
              <Words size={17}>{bodyweightText(view.bodyweight)}</Words>
            </Panel>
            <Workouts {...view.attendance} />
          </Grid>
        </>
      )}
    </Look>
  );
}

/** titan's goal card has no room for "lb total", so the page says it once. */
function introText({ block, goals }: GoalsView): string {
  if (block === null) return 'No block is running, so there are no lift goals.';
  const totals = goals
    .filter(({ target }) => target.load.reads === 'bar_total')
    .map(({ lift }) => lift.name);
  const counts = totals.length === 1 ? 'counts' : 'count';
  const note = totals.length === 0 ? '' : ` ${totals.join(' and ')} ${counts} both units together.`;
  return `For ${block.name}, which ends ${shortDate(block.endsOn)}.${note}`;
}

function LiftGoals({ block, goals, week }: GoalsView): ReactElement | null {
  const isPhone = useFrameSize() === 'phone';
  if (block === null) return null;
  if (goals.length === 0) return <Words size={17}>No lift goals in this block.</Words>;
  const [lead, ...rest] = goals.map((goal, i) => (
    <OneGoal
      key={goal.goalId}
      goal={goal}
      card={goalCardProps(goal, block, week, i === 0 && !isPhone ? 'full' : 'compact')}
    />
  ));
  return (
    <>
      {lead}
      {rest.length > 0 && <Grid min={330}>{rest}</Grid>}
    </>
  );
}

/** A goal that titan's card does not fit is said in words. */
function OneGoal(props: { goal: LiftGoal; card: GoalCardProps | null }): ReactElement {
  const { goal, card } = props;
  if (card !== null) return <GoalCard {...card} />;
  return (
    <Panel
      title={goal.lift.name}
      side={goal.verdict === 'missed' && <Tag tone="warning">Missed</Tag>}
    >
      <Words size={17}>{goalText(goal)}</Words>
    </Panel>
  );
}

function Workouts({ done, planned }: Attendance): ReactElement {
  const text = planned === 0 ? `${done} done, none planned` : `${done} of ${planned} planned`;
  return (
    <Panel title="Workouts, last 4 weeks">
      <Words size={17}>{text}</Words>
      {planned > 0 && (
        <Progress value={Math.min(done, planned)} max={planned} accessibilityLabel="Workouts" />
      )}
    </Panel>
  );
}
