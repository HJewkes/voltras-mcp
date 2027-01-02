import {
  AppShell,
  ChartIcon,
  DumbbellIcon,
  LayersIcon,
  type SideNavItem,
} from '@titan-design/react-ui';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import { buildSessionState } from '../../../src/dashboard/spa/adapter';
import { dashboardStore } from '../../../src/dashboard/spa/store';
import { reportTouch } from '../../../src/ui/control/lock-signals';
import { ChromeTopBar } from '../../../src/ui/live/ChromeTopBar';
import { LoadBanner } from '../../../src/ui/live/LoadBanner';
import { StopLine } from '../../../src/ui/live/StopLine';
import { PlanQuestionNotice } from '../../../src/ui/plan-choice/PlanQuestionNotice';
import { UnitsStrip } from '../../screens/workout/UnitsStrip';
import { useWorkoutOpen } from '../../screens/workout/use-workout-open';
import { useStayAwake } from '../stay-awake';
import { useNavigation } from './navigation';
import { placeOf, TODAY, type Place, type Route } from './routes';
import { useSharedRoutes } from './shared-routes';
import { useFrameSize } from './sizes';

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
export function Frame({ children }: { children: ReactNode }) {
  const { route, go } = useNavigation();
  const insets = useSafeAreaInsets();
  // titan pads its own bottom bar.
  const paddingBottom = useFrameSize() === 'phone' ? 0 : insets.bottom;
  useStayAwake(useWorkoutOpen());
  useSharedRoutes(go);
  const { top: paddingTop, left: paddingLeft, right: paddingRight } = insets;
  return (
    <View
      className="flex-1 bg-background-base"
      onTouchStart={reportTouch}
      style={{ paddingTop, paddingRight, paddingBottom, paddingLeft }}
    >
      <AppShell
        brand="voltras"
        contentPadding="none"
        navItems={PLACES}
        activeKey={placeOf(route)}
        onNavigate={(key) => go(HOME[key as Place])}
        topBar={<FrameBar />}
      >
        <LoadBanner />
        <StopLine />
        <UnitsStrip />
        {asksAboutPlan(route) && (
          <PlanQuestionNotice onOpen={() => go({ screen: 'plan-choice' })} />
        )}
        {children}
      </AppShell>
    </View>
  );
}

/** The corner switch of the live page would cover its load buttons. A phone has it in its strip. */
function FrameBar() {
  const { route } = useNavigation();
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const isPhone = useFrameSize() === 'phone';
  return (
    <ChromeTopBar
      state={snapshot === null ? 'idle' : buildSessionState(snapshot)}
      subtitle={null}
      hasUnitToggle={route.screen === 'workout' && !isPhone && snapshot?.control === 'load'}
    />
  );
}
