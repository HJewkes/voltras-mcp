import { Pressable, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import { alpha, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';

import { type MassUnit } from './live-page/mass';

// Semantic reads for the toggle's own chrome — its translucent (alpha) overlay
// ground, active-segment plane, and border. These are NOT on-surface text roles, so they come
// from the token map rather than `useOnSurfaceColor`; the toggle's text uses the hook.
const t = getSemanticColors('dark');

const UNITS: readonly MassUnit[] = ['lbs', 'kg'];

// The live page floats the toggle in its corner; the summary page sets it in its header row.
const CORNER: ViewStyle = { position: 'absolute', bottom: 14, right: 18, zIndex: 10 };

// In the top bar, left of the session state. The corner would cover the load card's buttons, and
// titan's shell has no slot for it.
const TOP = {
  position: 'fixed',
  top: 'calc(env(safe-area-inset-top) + 8px)',
  right: 'calc(env(safe-area-inset-right) + 215px)',
  zIndex: 10,
} as unknown as ViewStyle;
const PLACES = { corner: CORNER, inline: {}, top: TOP };

type ToggleSize = 'compact' | 'touch';

const SEGMENT_BOX: Record<ToggleSize, ViewStyle> = {
  compact: { paddingHorizontal: 12, paddingVertical: 5 },
  touch: { minWidth: 52, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
};
const SEGMENT_TEXT: Record<ToggleSize, TextStyle> = {
  compact: { fontSize: 11, letterSpacing: 1.5 },
  touch: { fontSize: 14, fontFamily: '"Nunito Sans", sans-serif' },
};

/** A subtle segmented control toggling the wall's weight/force display unit (VW-63). */
export function UnitToggle(props: {
  unit: MassUnit;
  onChange: (unit: MassUnit) => void;
  placement?: 'corner' | 'inline' | 'top';
  /** `touch` is big enough for a finger on a phone or an iPad. */
  size?: ToggleSize;
}) {
  return (
    <View
      style={{
        ...PLACES[props.placement ?? 'corner'],
        flexDirection: 'row',
        borderRadius: 8,
        overflow: 'hidden',
        borderWidth: 1,
        // `border-default` was deleted in titan 0.12.0 — solid dark borders are
        // gone and separation is the alpha hairline family's job now. Same role,
        // and self-normalizing, so it holds up on whatever plane this floats over.
        borderColor: t['hairline-default'],
        backgroundColor: alpha(t['surface-overlay'], props.size === 'touch' ? 0.2 : 0.85),
      }}
    >
      {UNITS.map((u) => (
        <UnitSegment
          key={u}
          unit={u}
          active={u === props.unit}
          size={props.size ?? 'compact'}
          onPress={props.onChange}
        />
      ))}
    </View>
  );
}

function UnitSegment(props: {
  unit: MassUnit;
  active: boolean;
  size: ToggleSize;
  onPress: (unit: MassUnit) => void;
}) {
  const activeText = useOnSurfaceColor('primary');
  // Secondary, not tertiary: tertiary measures under 4.5:1 on the raised plane (VW-944).
  const inactiveText = useOnSurfaceColor('secondary');
  return (
    <Pressable
      onPress={() => props.onPress(props.unit)}
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      style={{
        ...SEGMENT_BOX[props.size],
        backgroundColor: props.active ? t['surface-raised'] : 'transparent',
      }}
    >
      <Text
        style={{
          color: props.active ? activeText : inactiveText,
          fontWeight: '700',
          ...SEGMENT_TEXT[props.size],
        }}
      >
        {props.size === 'touch' ? props.unit : props.unit.toUpperCase()}
      </Text>
    </Pressable>
  );
}
