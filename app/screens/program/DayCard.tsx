import { getSemanticColors } from '@titan-design/react-ui';
import { WorkoutCard, type WorkoutStatus } from '@titan-design/react-ui/workout';
import { View } from 'react-native';
import { dayDate } from '../../../src/ui/planner/dates';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DayStatus, PlanDay } from '../../../src/ui/planner/types';
import { dayNote, daySets, minutesText } from './words';

const t = getSemanticColors('dark');
const CARDS: Record<DayStatus, WorkoutStatus> = {
  done: 'completed',
  today: 'today',
  missed: 'upcoming',
  skipped: 'upcoming',
  planned: 'upcoming',
};
const CHIPS = 3;

interface DayCardProps {
  day: PlanDay;
  /** Open beside the week, on an iPad. */
  isPicked: boolean;
  onOpen: () => void;
}

/** titan's WorkoutCard. It has no word for missed, skipped or moved, so those go above it. */
export function DayCard({ day, isPicked, onOpen }: DayCardProps) {
  const note = dayNote(day);
  const muscles = [...new Set(day.lifts.flatMap(({ lift }) => lift.muscles))].slice(0, CHIPS);
  const outline = { outlineWidth: 2, outlineStyle: 'solid', outlineColor: t['brand-primary'] };
  return (
    <View style={{ gap: 4 }}>
      {note !== null && (
        <Words isBold size={14}>
          {note}
        </Words>
      )}
      <View style={{ borderRadius: 10, ...(isPicked ? (outline as object) : {}) }}>
        <WorkoutCard
          name={day.name}
          date={day.on === null ? 'No day yet' : dayDate(day.on)}
          duration={minutesText(day)}
          status={CARDS[day.status]}
          unit="lbs"
          muscleGroups={muscles.map((group) => ({ group, label: MUSCLE_WORDS[group] }))}
          totalSets={daySets(day)}
          onToggle={onOpen}
          // titan fades a coming day until it is hard to read.
          style={{ opacity: 1 }}
        />
      </View>
    </View>
  );
}
