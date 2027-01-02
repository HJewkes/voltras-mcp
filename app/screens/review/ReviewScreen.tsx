import { Screen } from '../../src/frame/Screen';
import type { ReviewRoute } from '../../src/frame/routes';

const TITLES = { week: 'Your week', block: 'Your block', next: 'Next block' } as const;

export function ReviewScreen({ route }: { route: ReviewRoute }) {
  return <Screen title={TITLES[route.at]} />;
}
