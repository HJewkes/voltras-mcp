import { getSemanticColors, Surface } from '@titan-design/react-ui';
import { useState } from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { hasOpenSet } from '../../../src/dashboard/spa/adapter';
import { dashboardStore } from '../../../src/dashboard/spa/store';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PracticePair } from '../../runtime/practice-units';
import { UNIT_CONTROLS } from '../../runtime/real-units';
import { useRuntime } from '../../src/engine/AppEngine';
import { useNavigation } from '../../src/frame/navigation';
import { useWorkoutOpen } from './use-workout-open';

const t = getSemanticColors('dark');
/** When neither the plan nor last time says how many. */
const REPS_WITHOUT_A_PLAN = 8;

/** Says which units are in use, on the workout page and on every page while a workout is open. */
export function UnitsStrip() {
  const { route, go } = useNavigation();
  const runtime = useRuntime();
  const isOpen = useWorkoutOpen();
  const isOnWorkout = route.screen === 'workout';
  if (runtime === null || !(isOpen || isOnWorkout)) return null;
  return (
    <Surface level="elevated">
      <View
        style={{
          ...{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
          ...{ gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 4 },
          ...{ borderBottomWidth: 1, borderColor: t['hairline-default'] },
        }}
      >
        <Words isBold size={16}>
          {UNIT_CONTROLS.label}
        </Words>
        {!isOnWorkout && <Act onPress={() => go({ screen: 'workout' })}>Go to the workout</Act>}
        {isOnWorkout && isOpen && runtime.practice !== null && <DoSet pair={runtime.practice} />}
      </View>
    </Surface>
  );
}

/** Practice units move by themselves only when told to, so this is the lifter's part of a set. */
function DoSet({ pair }: { pair: PracticePair }) {
  const reps = useStore(
    dashboardStore,
    ({ prescription }) => prescription?.repsHigh ?? prescription?.repsLow ?? REPS_WITHOUT_A_PLAN,
  );
  const isConnected = useStore(
    dashboardStore,
    ({ snapshot }) => snapshot?.devices.some(({ device }) => device.connected === true) ?? false,
  );
  const isSetOpen = useStore(
    dashboardStore,
    ({ snapshot }) => snapshot !== null && hasOpenSet(snapshot),
  );
  const [isLifting, setLifting] = useState(false);
  if (!isConnected) return null;
  if (isLifting || isSetOpen) return <Words isDim>Lifting</Words>;
  const lift = (): void => {
    setLifting(true);
    void pair.doSet(reps).finally(() => setLifting(false));
  };
  return <Act onPress={lift}>{`Do a set of ${reps}`}</Act>;
}
