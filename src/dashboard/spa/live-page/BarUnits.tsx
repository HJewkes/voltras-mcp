// The wall's pieces for a bar two units share (VW-1105): the agreement chip that stands in
// for a left/right callout, and the small load text under the bar's total.
import { type ReactElement } from 'react';
import { Text, View } from 'react-native';
import { getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';
import { barChipText, type BarChip } from '../bar-lane';

const t = getSemanticColors('dark');

/**
 * The "units agree" chip. Amber when the units disagree or one is not reporting; an
 * instrument note about the units, never a finding about the lifter's sides.
 */
export function BarUnitsChip({ chip }: { chip: BarChip }): ReactElement {
  const amber = chip.state !== 'agree';
  const tone = amber ? t['status-warning'] : t['hairline-default'];
  const text = useOnSurfaceColor('secondary');
  return (
    <View
      testID="bar-units-chip"
      style={{
        alignSelf: 'flex-start',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderWidth: 1,
        borderColor: tone,
        borderRadius: 4,
      }}
    >
      <Text style={{ color: amber ? tone : text, fontSize: 13, fontWeight: '600' }}>
        {barChipText(chip)}
      </Text>
    </View>
  );
}

/** The small text under a bar's total: the cables' sum and what the total leaves out. */
export function BarLoadCaption({ caption }: { caption: string }): ReactElement {
  const color = useOnSurfaceColor('tertiary');
  return (
    <Text testID="bar-load-caption" style={{ color, fontSize: 13 }}>
      {caption}
    </Text>
  );
}
