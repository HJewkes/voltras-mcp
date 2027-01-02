import { CheckMark, getSemanticColors } from '@titan-design/react-ui';
import { Pressable, View } from 'react-native';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DayStatus } from '../../../src/ui/planner/types';
import type { WeekCells, WorkoutCell } from './week-cells';
import { statusWord } from './words';

const t = getSemanticColors('dark');
const LOOKS: Record<DayStatus, { edge: string; fill: string }> = {
  done: { edge: 'transparent', fill: t['status-success-subtle'] },
  today: { edge: t['brand-primary'], fill: t['brand-primary-subtle'] },
  missed: { edge: t['status-warning'], fill: 'transparent' },
  skipped: { edge: t['hairline-default'], fill: 'transparent' },
  planned: { edge: t['hairline-strong'], fill: 'transparent' },
};
/** More than four names need smaller letters to stay whole on a phone. */
const nameSize = (cells: number): number => (cells > 4 ? 12 : 14);

interface WeekRowProps {
  week: WeekCells;
  onOpen: (dayId: string) => void;
}

/** One week: its number, and a cell of the same width for each workout. titan's row wraps them. */
export function WeekRow({ week: { index, isNow, isEasy, cells }, onOpen }: WeekRowProps) {
  return (
    <View
      accessibilityLabel={`Week ${index}`}
      style={{
        ...{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
        ...{ marginHorizontal: -6, paddingHorizontal: 6, borderRadius: 10 },
        backgroundColor: isNow ? t['brand-primary-subtle'] : 'transparent',
      }}
    >
      <View style={{ width: 30 }}>
        <Words isBold size={14}>{`W${index}`}</Words>
        {isEasy && (
          <Words isDim size={12}>
            easy
          </Words>
        )}
      </View>
      {cells.map((cell) => (
        <Cell
          key={cell.dayId}
          cell={cell}
          size={nameSize(cells.length)}
          onPress={() => onOpen(cell.dayId)}
        />
      ))}
    </View>
  );
}

function Cell({ cell, size, onPress }: { cell: WorkoutCell; size: number; onPress: () => void }) {
  const { name, label, status } = cell;
  const { edge, fill } = LOOKS[status];
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        ...{ flex: 1, minWidth: 0, height: 46, borderRadius: 8, borderWidth: 1 },
        ...{ alignItems: 'center', justifyContent: 'center', gap: 1 },
        ...{ borderColor: edge, backgroundColor: fill },
      }}
    >
      <Words isBold size={size} isDim={status === 'skipped'} lines={1}>
        {name}
      </Words>
      <State status={status} />
    </Pressable>
  );
}

/** A tick, or a word when the day is not simply still to come. */
function State({ status }: { status: DayStatus }) {
  if (status === 'planned') return null;
  if (status === 'done') return <CheckMark size={12} strokeWidth={3} color={t['status-success']} />;
  return (
    <Words isDim size={11} lines={1}>
      {statusWord(status)}
    </Words>
  );
}
