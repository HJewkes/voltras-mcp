import { BodyMap, MuscleGroup } from '@titan-design/react-ui/bodymap';
import { View } from 'react-native';
import type { TitanMuscleGroup } from '../../../src/exercises/muscle-map';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { MuscleToday } from '../../../src/ui/planner/types';
import { Between } from './layout';
import { muscleName, plural } from './today-model';

const ON_THE_BACK: ReadonlySet<TitanMuscleGroup> = new Set([
  'triceps',
  'lats',
  'upper_back',
  'rear_delts',
  'hamstrings',
  'glutes',
  'calves',
]);
const GROUPS = new Map<string, MuscleGroup>(Object.values(MuscleGroup).map((one) => [one, one]));
const FIGURE = { width: 150, height: 320 };
/** titan's front and back buttons stand above the figure, and its list of muscles under it. */
const ABOVE_FIGURE = 32;

/** Which muscles today's lifts train. One colour: the numbers say how much. */
export function MusclesCard({ muscles }: { muscles: readonly MuscleToday[] }) {
  const today = muscles.filter((one) => one.today > 0);
  if (today.length === 0) return null;
  return (
    <Panel title="Muscles today" testID="muscles-today">
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 16 }}>
        <Figure view="front" muscles={today} />
        <Figure view="back" muscles={today} />
      </View>
      {today.map(({ muscle, today: sets, week }) => (
        <Between key={muscle}>
          <Words size={16}>{muscleName(muscle)}</Words>
          <Words size={16} isDim>{`${plural(sets, 'set')}, ${week} this week`}</Words>
        </Between>
      ))}
    </Panel>
  );
}

function Figure({ view, muscles }: { view: 'front' | 'back'; muscles: readonly MuscleToday[] }) {
  const data = muscles.flatMap(({ muscle, today }) => {
    const muscleGroup = GROUPS.get(muscle);
    if (muscleGroup === undefined || ON_THE_BACK.has(muscle) !== (view === 'back')) return [];
    return [{ muscleGroup, intensity: 0.8, volumeStatus: 'ontrack' as const, weeklySets: today }];
  });
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ ...FIGURE, overflow: 'hidden' }}
    >
      <BodyMap view={view} data={data} size="phone" style={{ marginTop: -ABOVE_FIGURE }} />
    </View>
  );
}
