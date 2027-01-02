import { ThemeProvider } from '@titan-design/react-ui/theme';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createMadeUpSource } from '../../src/ui/planner/made-up/source';
import { PlannerProvider } from '../../src/ui/planner/use-planner';
import { BuildScreen } from '../screens/build/BuildScreen';
import { ProgramScreen } from '../screens/program/ProgramScreen';
import { ProgressScreen } from '../screens/progress/ProgressScreen';
import { ReviewScreen } from '../screens/review/ReviewScreen';
import { TodayScreen } from '../screens/today/TodayScreen';
import { WorkoutScreen } from '../screens/workout/WorkoutScreen';
import { useTitanFonts } from './fonts';
import { Frame } from './frame/Frame';
import { NavigationProvider, useNavigation } from './frame/navigation';
import { keptAnswers } from './kept-answers';
import { shareThemeWithSheets } from './theme-variables';

shareThemeWithSheets();

const source = createMadeUpSource('workout', keptAnswers);

function OpenScreen() {
  const { route } = useNavigation();
  switch (route.screen) {
    case 'today':
      return <TodayScreen route={route} />;
    case 'workout':
      return <WorkoutScreen />;
    case 'program':
      return <ProgramScreen route={route} />;
    case 'build':
      return <BuildScreen route={route} />;
    case 'review':
      return <ReviewScreen route={route} />;
    case 'progress':
      return <ProgressScreen route={route} />;
  }
}

export function App() {
  const areFontsSettled = useTitanFonts();
  if (!areFontsSettled) return null;
  return (
    <SafeAreaProvider>
      <ThemeProvider mode="dark">
        <StatusBar barStyle="light-content" />
        <PlannerProvider source={source}>
          <NavigationProvider>
            <Frame>
              <OpenScreen />
            </Frame>
          </NavigationProvider>
        </PlannerProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
