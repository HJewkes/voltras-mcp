import type { ReactElement } from 'react';
import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PlannerQuery, ViewOf } from '../../../src/ui/planner/types';
import { usePlanner } from '../../../src/ui/planner/use-planner';

interface LookProps<Q extends PlannerQuery> {
  query: Q;
  /** What to say when there is nothing like it, such as behind an old link. */
  none: string;
  children: (view: ViewOf<Q>) => ReactElement;
}

/** One view, or a word on why it is not there. A view that could not be read can be asked again. */
export function Look<Q extends PlannerQuery>({
  query,
  none,
  children,
}: LookProps<Q>): ReactElement {
  const look = usePlanner(query);
  switch (look.kind) {
    case 'found':
      return children(look.view);
    case 'loading':
      return <Words isDim>Loading</Words>;
    case 'none':
      return (
        <Panel>
          <Words size={17}>{none}</Words>
        </Panel>
      );
    case 'failed':
      return (
        <Panel tone="warning">
          <Words size={17}>This could not be read.</Words>
          <View style={{ alignItems: 'flex-start' }}>
            <Act onPress={look.retry}>Try again</Act>
          </View>
        </Panel>
      );
  }
}
