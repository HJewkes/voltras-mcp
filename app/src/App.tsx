import { ThemeProvider } from '@titan-design/react-ui/theme';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createMadeUpSource } from '../../src/ui/planner/made-up/source';
import { createMadeUpPlanChoices } from '../../src/ui/plan-choice/made-up/source';
import { PlanChoiceProvider } from '../../src/ui/plan-choice/use-plan-choice';
import { PlannerProvider } from '../../src/ui/planner/use-planner';
import { BuildScreen } from '../screens/build/BuildScreen';
import { PlanChoiceScreen } from '../screens/plan-choice/PlanChoiceScreen';
import { ProgramScreen } from '../screens/program/ProgramScreen';
import { ProgressScreen } from '../screens/progress/ProgressScreen';
import { ReviewScreen } from '../screens/review/ReviewScreen';
import { createMadeUpSync } from '../screens/sync/made-up-sync';
import { SyncScreen } from '../screens/sync/SyncScreen';
import { SyncProvider } from '../screens/sync/use-sync';
import { TodayScreen } from '../screens/today/TodayScreen';
import { WorkoutScreen } from '../screens/workout/WorkoutScreen';
import { useTitanFonts } from './fonts';
import { Frame } from './frame/Frame';
import { NavigationProvider, useNavigation } from './frame/navigation';
import { keptAnswers } from './kept-answers';
import { madeUpSyncState } from './made-up-sync-state';
import { madeUpQuestion } from './made-up-question';
import { shareThemeWithSheets } from './theme-variables';

shareThemeWithSheets();

const source = createMadeUpSource('workout', keptAnswers);
const sync = createMadeUpSync(madeUpSyncState());
const planChoices = createMadeUpPlanChoices(madeUpQuestion());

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

export function App() {
  const areFontsSettled = useTitanFonts();
  if (!areFontsSettled) return null;
  return (
    <SafeAreaProvider>
      <ThemeProvider mode="dark">
        <StatusBar barStyle="light-content" />
        <PlannerProvider source={source}>
          <SyncProvider source={sync}>
            <PlanChoiceProvider source={planChoices}>
              <NavigationProvider>
                <Frame>
                  <OpenScreen />
                </Frame>
              </NavigationProvider>
            </PlanChoiceProvider>
          </SyncProvider>
        </PlannerProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
