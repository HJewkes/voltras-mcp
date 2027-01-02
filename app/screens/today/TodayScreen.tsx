import { Screen } from '../../src/frame/Screen';
import type { TodayRoute } from '../../src/frame/routes';

export function TodayScreen({ route }: { route: TodayRoute }) {
  return <Screen title={route.at === 'lift' ? 'Lift' : 'Today'} />;
}
