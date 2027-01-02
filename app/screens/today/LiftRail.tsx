import { getSemanticColors, Surface } from '@titan-design/react-ui';
import { SetsRepsLoad } from '@titan-design/react-ui/workout';
import { Pressable, ScrollView, View } from 'react-native';
import { loadCells, loadText, repsText } from '../../../src/ui/planner/load-words';
import { LiftBadge } from '../../../src/ui/planner/parts/LiftRow';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { TodayLift, TodayWorkout } from '../../../src/ui/planner/types';
import { LiftStrip } from './LiftStrip';
import { RailHeader } from './RailHeader';

const t = getSemanticColors('dark');
const WIDTH = 272;

/**
 * The list that stays at the side of an iPad. titan's SessionRail can only write `lbs` after a
 * load, so the rows are drawn here, where each load says what it counts.
 */
export function LiftRail({ workout, onOpen }: { workout: TodayWorkout; onOpen: OpenLift }) {
  return (
    <Surface level="elevated" style={{ width: WIDTH }} testID="lift-rail">
      <RailHeader workout={workout} />
      <Surface level="base" style={{ flex: 1 }}>
        <ScrollView>
          {workout.lifts.map((row) => (
            <RailRow key={row.rowId} row={row} onPress={() => onOpen(row.rowId)} />
          ))}
        </ScrollView>
      </Surface>
    </Surface>
  );
}
export type OpenLift = (rowId: string) => void;

function RailRow({ row, onPress }: { row: TodayLift; onPress: () => void }) {
  const reps = repsText(row);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${row.lift.name}, in the list`}
      style={{
        ...{ gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
        ...{ borderBottomWidth: 1, borderColor: t['hairline-default'] },
      }}
    >
      <Words isTitle isDim size={15}>
        {row.lift.name}
      </Words>
      <View style={{ marginBottom: 2 }}>
        <SetsRepsLoad
          {...{ sets: row.sets, reps, fontSize: 12 }}
          {...loadCells(row.load, { hasRoom: false })}
          accessibilityLabel={`${row.sets} sets of ${reps} reps, ${loadText(row.load)}`}
          style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' }}
        />
      </View>
      {row.load.kind === 'projected' && (
        <View style={{ flexDirection: 'row' }}>
          <LiftBadge row={row} />
        </View>
      )}
      <LiftStrip row={row} />
    </Pressable>
  );
}
