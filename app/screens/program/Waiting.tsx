import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PlannerLook } from '../../../src/ui/planner/use-planner';
import { Wrap } from './Layout';

/** What stands in for a view that is not there. Nothing while it loads: that takes a moment. */
export function Waiting({ look, what }: { look: PlannerLook<unknown>; what: string }) {
  if (look.kind === 'none') return <Words isDim>{`${what} is not in your plan.`}</Words>;
  if (look.kind !== 'failed') return null;
  return (
    <Wrap>
      <Words isBold>{`${what} could not be read.`}</Words>
      <Act onPress={look.retry}>Try again</Act>
    </Wrap>
  );
}
