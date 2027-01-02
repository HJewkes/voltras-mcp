import { useCallback, useState, type ReactNode } from 'react';
import type { Reason } from '../../../src/coaching/types';
import type { PlannerViews } from '../../../src/ui/planner/types';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { ReviewRoute } from '../../src/frame/routes';
import { Screen } from '../../src/frame/Screen';
import { BlockEndPage } from './BlockEndPage';
import { NextBlockPage } from './NextBlockPage';
import { WeekPage } from './WeekPage';

interface PageProps<P extends ReviewPage> {
  page: P;
  title: string;
  none: string;
  children: (view: PlannerViews[P]) => ReactNode;
}
type ReviewPage = 'week_review' | 'block_end' | 'next_block';

/** One view, or a plain word on why there is none. */
function Opened<P extends ReviewPage>(props: PageProps<P> & { onRetry: () => void }) {
  const { page, title, none, children, onRetry } = props;
  const look = usePlanner({ page } as { page: P });
  if (look.kind === 'found') return children(look.view as PlannerViews[P]);
  return (
    <Screen title={title}>
      {look.kind === 'none' && <Words isDim>{none}</Words>}
      {look.kind === 'failed' && (
        <>
          <Words>Your plan could not be read.</Words>
          <Act onPress={onRetry}>Try again</Act>
        </>
      )}
    </Screen>
  );
}

function Page<P extends ReviewPage>(props: PageProps<P>) {
  const [attempt, setAttempt] = useState(0);
  return <Opened key={attempt} {...props} onRetry={() => setAttempt(attempt + 1)} />;
}

/** A refused answer means the block may have moved on, so it is read again from the start. */
function NextBlock() {
  const [refused, setRefused] = useState<{ why: Reason; reads: number } | null>(null);
  const readAgain = useCallback(
    (why: Reason) => setRefused((last) => ({ why, reads: (last?.reads ?? 0) + 1 })),
    [],
  );
  return (
    <Page
      key={refused?.reads ?? 0}
      page="next_block"
      title="Next block"
      none="No next block is waiting."
    >
      {(view) => <NextBlockPage view={view} refused={refused?.why ?? null} onRefused={readAgain} />}
    </Page>
  );
}

export function ReviewScreen({ route }: { route: ReviewRoute }) {
  switch (route.at) {
    case 'week':
      return (
        <Page key="week" page="week_review" title="Your week" none="No weekly review is due.">
          {(view) => <WeekPage view={view} />}
        </Page>
      );
    case 'block':
      return (
        <Page key="block" page="block_end" title="Your block" none="No block has just ended.">
          {(view) => <BlockEndPage view={view} />}
        </Page>
      );
    case 'next':
      return <NextBlock />;
  }
}
