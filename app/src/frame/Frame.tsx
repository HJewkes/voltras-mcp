import {
  AppShell,
  ChartIcon,
  DumbbellIcon,
  LayersIcon,
  TopBar,
  type SideNavItem,
} from '@titan-design/react-ui';
import { SessionStatePill } from '@titan-design/react-ui/workout';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PlanQuestionNotice } from '../../../src/ui/plan-choice/PlanQuestionNotice';
import { useNavigation } from './navigation';
import { placeOf, TODAY, type Place, type Route } from './routes';
import { useFrameSize } from './sizes';
import { NO_UNITS, UnitsInBar } from './UnitsInBar';

const PLACES: (SideNavItem & { key: Place })[] = [
  { key: 'today', label: 'Today', icon: <DumbbellIcon size={20} /> },
  { key: 'program', label: 'Program', icon: <LayersIcon size={20} /> },
  { key: 'progress', label: 'Progress', icon: <ChartIcon size={20} /> },
];
const HOME: Record<Place, Route> = {
  today: TODAY,
  program: { screen: 'program', at: 'year' },
  progress: { screen: 'progress', at: 'list' },
};

/** The first page of Today and of Program. */
const asksAboutPlan = (route: Route): boolean =>
  (route.screen === 'today' && route.at === 'day') ||
  (route.screen === 'program' && route.at === 'year');

/** titan's AppShell, clear of the notch and the home bar, with the three places and the units. */
export function Frame({ units = NO_UNITS, children }: FrameProps) {
  const { route, go } = useNavigation();
  const insets = useSafeAreaInsets();
  // titan pads its own bottom bar.
  const paddingBottom = useFrameSize() === 'phone' ? 0 : insets.bottom;
  const { top: paddingTop, left: paddingLeft, right: paddingRight } = insets;
  return (
    <View
      className="flex-1 bg-background-base"
      style={{ paddingTop, paddingRight, paddingBottom, paddingLeft }}
    >
      <AppShell
        brand="voltras"
        contentPadding="none"
        navItems={PLACES}
        activeKey={placeOf(route)}
        onNavigate={(key) => go(HOME[key as Place])}
        topBar={
          <TopBar
            brand="voltras"
            showSubtitle={false}
            trailing={[
              <SessionStatePill key="state" state="idle" />,
              <UnitsInBar key="units" units={units} />,
            ]}
          />
        }
      >
        {asksAboutPlan(route) && (
          <PlanQuestionNotice onOpen={() => go({ screen: 'plan-choice' })} />
        )}
        {children}
      </AppShell>
    </View>
  );
}
interface FrameProps {
  units?: Parameters<typeof UnitsInBar>[0]['units'];
  children: ReactNode;
}
