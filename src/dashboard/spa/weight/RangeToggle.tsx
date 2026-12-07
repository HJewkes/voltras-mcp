/**
 * The 3M / 1Y / All switch over the `#/weight` chart (VW-1010), in the wall's segmented look
 * (`UnitToggle`). Every range draws the same chart; only the span back from today changes.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

import { WEIGHT_RANGES, type WeightRange } from './trend-chart-model.js';

const t = getSemanticColors('dark');

function Segment(props: {
  range: WeightRange;
  active: boolean;
  onPress: (r: WeightRange) => void;
}) {
  const activeText = useOnSurfaceColor('primary');
  const inactiveText = useOnSurfaceColor('secondary');
  return (
    <Pressable
      testID={`weight-range-${props.range}`}
      onPress={() => props.onPress(props.range)}
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: props.active ? t['surface-overlay'] : 'transparent',
      }}
    >
      <Text
        style={{ color: props.active ? activeText : inactiveText, fontSize: 13, fontWeight: '700' }}
      >
        {props.range}
      </Text>
    </Pressable>
  );
}

export function RangeToggle(props: {
  range: WeightRange;
  onChange: (range: WeightRange) => void;
}): React.JSX.Element {
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 2 }}>
      {WEIGHT_RANGES.map((r) => (
        <Segment key={r} range={r} active={r === props.range} onPress={props.onChange} />
      ))}
    </View>
  );
}
