// Build a block: the questions, the weeks made from them, the lifter's edits, and yes.

import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import type { BuildRoute } from '../../src/frame/routes';
import { Screen } from '../../src/frame/Screen';
import { Draft } from './Draft';
import { Questions } from './Questions';
import { isNothingSaid } from './words';

export function BuildScreen({ route }: { route: BuildRoute }) {
  return route.at === 'draft' ? <DraftPage /> : <QuestionsPage />;
}

function QuestionsPage() {
  const build = usePlanner({ page: 'build' });
  const draft = usePlanner({ page: 'draft' });
  if (build.kind !== 'found') return <Empty title="Build a block" kind={build.kind} />;
  if (draft.kind === 'loading' || draft.kind === 'failed')
    return <Empty title="Build a block" kind={draft.kind} />;
  return <Questions view={build.view} hasDraft={draft.kind === 'found'} />;
}

function DraftPage() {
  const draft = usePlanner({ page: 'draft' });
  const build = usePlanner({ page: 'build' });
  if (draft.kind !== 'found') return <Empty title="Your block" kind={draft.kind} />;
  if (build.kind === 'loading') return <Empty title="Your block" kind="loading" />;
  const asksOnce = build.kind === 'found' && isNothingSaid(build.view);
  return <Draft draft={draft.view} asksOnce={asksOnce} />;
}

function Empty({ title, kind }: { title: string; kind: 'loading' | 'failed' | 'none' }) {
  const { go } = useNavigation();
  return (
    <Screen title={title}>
      {kind === 'failed' && (
        <Panel tone="warning">
          <Words>Your plan could not be read. Close the app and open it again.</Words>
        </Panel>
      )}
      {kind === 'none' && (
        <Panel>
          <Words>No weeks yet.</Words>
          <Act onPress={() => go({ screen: 'build', at: 'questions' })}>Go to the questions</Act>
        </Panel>
      )}
    </Screen>
  );
}
