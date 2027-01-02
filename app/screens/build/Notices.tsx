import { View } from 'react-native';
import type { Unknown } from '../../../src/coaching/types';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { Answering } from './use-answer';

export const hasFailed = ({ state }: Answering): boolean =>
  state.kind === 'refused' || state.kind === 'unknown';

/** An answer that was not saved, or may not have been. It stays until one is. */
export function NotSaved({ answering: { state, retry } }: { answering: Answering }) {
  if (state.kind !== 'refused' && state.kind !== 'unknown') return null;
  const words =
    state.kind === 'refused' ? `Not saved. ${state.why.text}` : 'This may not have been saved.';
  return (
    <View role="alert">
      <Panel tone="warning">
        <Words>{words}</Words>
        <View style={{ flexDirection: 'row' }}>
          <Act onPress={retry}>Try again</Act>
        </View>
      </Panel>
    </View>
  );
}

/** What is missing before there can be any weeks. */
export function Needs({ needs }: { needs: readonly Unknown[] }) {
  return (
    <Panel tone="warning">
      <Words isBold>No weeks yet</Words>
      {needs.map(({ field, text }) => (
        <Words key={field}>{text}</Words>
      ))}
    </Panel>
  );
}

/** Every muscle the rules could not fill. */
export function Gaps({ gaps }: { gaps: readonly string[] }) {
  return gaps.map((gap) => (
    <Panel key={gap} tone="warning">
      <Words>{gap}</Words>
    </Panel>
  ));
}
