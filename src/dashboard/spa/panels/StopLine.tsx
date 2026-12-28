import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import {
  Surface,
  getSemanticColors,
  primitiveBreakpoints,
  useOnSurfaceColor,
} from '@titan-design/react-ui';

import { hasOpenSet } from '../adapter';
import { dashboardStore } from '../store';

const WALL_MIN_WIDTH = 1600;
/** Inline, because react-native-web's own border colour beats a `border-*` class. */
const HAIRLINE = getSemanticColors('dark')['hairline-default'];

function fontSizeFor(width: number): number {
  if (width < primitiveBreakpoints.sm) return 18;
  return width < WALL_MIN_WIDTH ? 24 : 30;
}

/**
 * How to stop, on every route while any unit has a set open (VW-1130). Deliberately not a
 * control: a plain full-width band with no handler, icon or alarm colour, because the page
 * cannot stop a unit and must not look as if it can.
 */
export function StopLine(): React.JSX.Element | null {
  const isSetOpen = useStore(dashboardStore, (s) => s.snapshot !== null && hasOpenSet(s.snapshot));
  return isSetOpen ? <StopBand /> : null;
}

function StopBand(): React.JSX.Element {
  const { width } = useWindowDimensions();
  const fontSize = fontSizeFor(width);
  const isPhone = width < primitiveBreakpoints.sm;
  return (
    <Surface level="background">
      <View
        testID="stop-line"
        style={{
          pointerEvents: 'none',
          paddingHorizontal: isPhone ? 16 : 24,
          paddingVertical: isPhone ? 9 : 12,
          borderBottomWidth: 1,
          borderBottomColor: HAIRLINE,
        }}
      >
        <StopText fontSize={fontSize} />
      </View>
    </Surface>
  );
}

function StopText({ fontSize }: { fontSize: number }): React.JSX.Element {
  const color = useOnSurfaceColor('primary');
  return (
    <Text
      style={{
        color,
        fontSize,
        lineHeight: Math.round(fontSize * 1.25),
        // Inline: react-native-web's own Text font beats a `font-*` class.
        fontFamily: '"Nunito Sans", sans-serif',
        fontWeight: '600',
      }}
    >
      Stop: use the unit&apos;s controls
    </Text>
  );
}
