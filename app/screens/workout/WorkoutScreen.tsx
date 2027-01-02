import { View } from 'react-native';
import { LiveScreen } from '../../../src/ui/live/LiveScreen';
import { Words } from '../../../src/ui/planner/parts/Words';
import { useRuntime } from '../../src/engine/AppEngine';
import { Screen } from '../../src/frame/Screen';

/** The shared live and rest screens. They fill what the frame leaves and never scroll as a page. */
export function WorkoutScreen() {
  if (useRuntime() === null) {
    return (
      <Screen title="Workout">
        <Words size={17}>A made-up year has no workout to do.</Words>
      </Screen>
    );
  }
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <LiveScreen />
    </View>
  );
}
