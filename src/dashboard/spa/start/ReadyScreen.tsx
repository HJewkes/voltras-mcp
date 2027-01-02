import { type ReactElement } from 'react';
import { View } from 'react-native';

import type { TodaysExercise } from '../../read-models/todays-workout.js';
import { TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { type MassUnit } from '../live-page/mass';
import { useIsWideViewport } from '../use-viewport';
import { LastTimeBlock } from './blocks';
import { TrendBlock } from './history-blocks';

/**
 * Between Start and the first set (VW-1273): how the lift on screen went before, under the load
 * card. Velocity and fatigue show when a set starts, and nothing stands in for them until then.
 */
export function ReadyScreen({
  lift,
  displayUnit,
  isPhone,
}: {
  lift: TodaysExercise;
  displayUnit: MassUnit;
  isPhone: boolean;
}): ReactElement {
  const isWide = useIsWideViewport();
  const column = isWide ? { flex: 1, minWidth: 0 } : {};
  const pad = isPhone ? 16 : 20;
  return (
    <div data-testid="ready-screen" style={{ height: '100%', overflowY: 'auto' }}>
      <View
        style={{
          flexDirection: isWide ? 'row' : 'column',
          gap: 14,
          paddingHorizontal: pad,
          paddingBottom: pad,
        }}
      >
        <View style={column}>
          <TrendBlock {...{ lift, displayUnit }} />
        </View>
        <View style={column}>
          <LastTimeBlock
            title={fillSlots(LINES.liftLastTime.text, { name: lift.name })}
            none={LINES.noLiftLastTime.text}
            last={lift.history.last}
            displayUnit={displayUnit}
          />
        </View>
      </View>
    </div>
  );
}
