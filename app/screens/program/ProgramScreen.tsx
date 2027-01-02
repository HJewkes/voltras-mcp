import { ListAndDetail } from '../../src/frame/Screen';
import type { ProgramRoute } from '../../src/frame/routes';

const LIST_WIDTH = { wide: 500, tall: 290 };

export function ProgramScreen({ route }: { route: ProgramRoute }) {
  return (
    <ListAndDetail
      title="Program"
      isOpen={route.at === 'workout'}
      listWidth={LIST_WIDTH}
      list={null}
      detail={null}
    />
  );
}
