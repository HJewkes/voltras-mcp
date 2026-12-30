import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import { Surface, getSemanticColors, primitiveBreakpoints } from '@titan-design/react-ui';

import { dashboardStore } from '../store';
import { lastLoadWords } from './last-load';

const COLORS = getSemanticColors('dark');

/**
 * On every route: the load a unit was last seen with, while it is not connected, and that the
 * server is stopping (VW-1281). The last snapshot stays after the server has ended, so the page
 * goes on saying it.
 */
export function LastLoadBand(): React.JSX.Element | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const unit = useStore(dashboardStore, (s) => s.displayUnit);
  const staleMs = useStore(dashboardStore, (s) => Math.max(0, s.nowMs - s.lastSuccessMs));
  const { width } = useWindowDimensions();
  const words = lastLoadWords(snapshot, unit, staleMs);
  if (words === null) return null;
  const isPhone = width < primitiveBreakpoints.sm;
  const fontSize = isPhone ? 18 : 22;
  return (
    <Surface level="background">
      <View
        testID="last-load"
        role="status"
        style={{
          paddingHorizontal: isPhone ? 16 : 24,
          paddingVertical: isPhone ? 9 : 12,
          borderBottomWidth: 1,
          borderBottomColor: COLORS['hairline-default'],
        }}
      >
        <Text
          style={{
            color: COLORS['status-warning'],
            fontSize,
            lineHeight: Math.round(fontSize * 1.25),
            fontFamily: '"Nunito Sans", sans-serif',
            fontWeight: '700',
          }}
        >
          {words}
        </Text>
      </View>
    </Surface>
  );
}
