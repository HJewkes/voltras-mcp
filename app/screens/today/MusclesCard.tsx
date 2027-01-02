import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { Bodies } from '../../../src/ui/planner/parts/Bodies';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { MuscleToday } from '../../../src/ui/planner/types';
import { Between } from './layout';
import { plural } from './today-model';

/** Which muscles today's lifts train, and how much. */
export function MusclesCard({ muscles }: { muscles: readonly MuscleToday[] }) {
  const today = muscles.filter((one) => one.today > 0);
  if (today.length === 0) return null;
  return (
    <Panel title="Muscles today" testID="muscles-today">
      <Bodies muscles={today.map(({ muscle }) => muscle)} />
      {today.map(({ muscle, today: sets, week }) => (
        <Between key={muscle}>
          <Words size={16}>{MUSCLE_WORDS[muscle]}</Words>
          <Words size={16} isDim>{`${plural(sets, 'set')}, ${week} this week`}</Words>
        </Between>
      ))}
    </Panel>
  );
}
