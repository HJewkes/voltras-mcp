import { Surface, TimerReadout, Typography } from '@titan-design/react-ui';
import { paceTone, paceToneColor, SegmentedProgressBar } from '@titan-design/react-ui/workout';
import { View } from 'react-native';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { TodayWorkout } from '../../../src/ui/planner/types';
import { setsIn } from './today-model';

const MINUTE_MS = 60_000;
const BAR = { height: 9, gap: 3 };

/**
 * The workout's name, its sets and its time. titan's SessionHeader puts a clock sign before the
 * time that none of the app's fonts has, and gives no way to leave it out.
 */
export function RailHeader({ workout }: { workout: TodayWorkout }) {
  const { name, lifts, minutes } = workout;
  const done = lifts.reduce((sum, { logged }) => sum + logged.length, 0);
  const planned = setsIn(workout);
  // Nothing has started, so no time is used up.
  const target = minutes === null ? undefined : 0;
  const color = paceToneColor(paceTone(planned > 0 ? done / planned : 0, target), 'dark');
  return (
    <Surface level="background" style={{ padding: 12, gap: 10 }} testID="rail-header">
      <View accessible accessibilityRole="header">
        <Words isTitle>{name}</Words>
      </View>
      <SegmentedProgressBar
        {...{ value: done, ...BAR, ...(target === undefined ? {} : { target }) }}
        segments={lifts.map(({ sets }) => ({ weight: sets }))}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Typography variant="mono" color="inherit" style={{ color, fontSize: 11 }}>
          {`${done}/${planned} sets`}
        </Typography>
        <TimerReadout
          {...{ elapsedMs: 0, glyph: null, showTotal: minutes !== null }}
          {...(minutes === null ? {} : { durationMs: minutes * MINUTE_MS })}
        />
      </View>
    </Surface>
  );
}
