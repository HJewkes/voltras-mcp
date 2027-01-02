import { Screen } from '../../src/frame/Screen';
import type { BuildRoute } from '../../src/frame/routes';

export function BuildScreen({ route }: { route: BuildRoute }) {
  return <Screen title={route.at === 'draft' ? 'Your block' : 'Build a block'} />;
}
