import { Words } from '../../../src/ui/planner/parts/Words';
import { ListAndDetail } from '../../src/frame/Screen';
import type { ProgressRoute } from '../../src/frame/routes';
import { SyncRow } from '../sync/SyncRow';
import { useListNote } from '../sync/use-sync';

const LIST_WIDTH = { wide: 290, tall: 230 };

export function ProgressScreen({ route }: { route: ProgressRoute }) {
  const note = useListNote();
  return (
    <ListAndDetail
      title="Progress"
      isOpen={route.at !== 'list'}
      listWidth={LIST_WIDTH}
      top={note === null ? undefined : <Words isDim>{note}</Words>}
      list={<SyncRow />}
      detail={null}
    />
  );
}
