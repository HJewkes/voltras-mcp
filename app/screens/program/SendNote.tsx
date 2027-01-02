import { Act } from '../../../src/ui/planner/parts/Act';
import { Between } from './Layout';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { usePlannerSend } from '../../../src/ui/planner/use-planner';

type Sending = Pick<ReturnType<typeof usePlannerSend>, 'state' | 'retry'>;

/** An answer that did not go through stays in sight until one does. */
export function SendNote({ state, retry }: Sending) {
  if (state.kind === 'refused') return <Words isBold>{state.why.text}</Words>;
  if (state.kind !== 'unknown') return null;
  return (
    <Between>
      <Words isBold>This may not be saved.</Words>
      <Act onPress={() => void retry()}>Try again</Act>
    </Between>
  );
}
