import { ListAndDetail } from '../../src/frame/Screen';
import type { ProgressRoute } from '../../src/frame/routes';

const LIST_WIDTH = { wide: 290, tall: 230 };

export function ProgressScreen({ route }: { route: ProgressRoute }) {
  return (
    <ListAndDetail
      title="Progress"
      isOpen={route.at !== 'list'}
      listWidth={LIST_WIDTH}
      list={null}
      detail={null}
    />
  );
}
