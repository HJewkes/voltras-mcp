import { ThemeProvider } from '@titan-design/react-ui/theme';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BuildScreen } from '../screens/build/BuildScreen';
import { PlanChoiceScreen } from '../screens/plan-choice/PlanChoiceScreen';
import { ProgramScreen } from '../screens/program/ProgramScreen';
import { ProgressScreen } from '../screens/progress/ProgressScreen';
import { ReviewScreen } from '../screens/review/ReviewScreen';
import { SyncScreen } from '../screens/sync/SyncScreen';
import { TodayScreen } from '../screens/today/TodayScreen';
import { WorkoutScreen } from '../screens/workout/WorkoutScreen';
import { AppEngine, PageSources } from './engine/AppEngine';
import { madeUpSources } from './engine/sources';
import { isMadeUp } from './engine/store-choice';
import { useTitanFonts } from './fonts';
import { Frame } from './frame/Frame';
import { NavigationProvider, useNavigation } from './frame/navigation';
import { shareThemeWithSheets } from './theme-variables';

shareThemeWithSheets();

const madeUp = isMadeUp() ? madeUpSources() : null;

function OpenScreen() {
  const { route } = useNavigation();
  switch (route.screen) {
    case 'today':
      return <TodayScreen route={route} />;
    case 'workout':
      return <WorkoutScreen />;
    case 'program':
      return <ProgramScreen route={route} />;
    case 'plan-choice':
      return <PlanChoiceScreen />;
    case 'build':
      return <BuildScreen route={route} />;
    case 'review':
      return <ReviewScreen route={route} />;
    case 'progress':
      return <ProgressScreen route={route} />;
    case 'sync':
      return <SyncScreen />;
  }
}

const Pages = () => (
  <NavigationProvider>
    <Frame>
      <OpenScreen />
    </Frame>
  </NavigationProvider>
);

export function App() {
  const areFontsSettled = useTitanFonts();
  if (!areFontsSettled) return null;
  return (
    <SafeAreaProvider>
      <ThemeProvider mode="dark">
        <StatusBar barStyle="light-content" />
        {madeUp === null ? (
          <AppEngine>
            <Pages />
          </AppEngine>
        ) : (
          <PageSources sources={madeUp}>
            <Pages />
          </PageSources>
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
