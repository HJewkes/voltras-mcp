import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import {
  Alert,
  AlertTriangleIcon,
  getSemanticColors,
  primitiveBreakpoints,
} from '@titan-design/react-ui';
import { BODY_FONT } from '../fonts';

import { dashboardStore } from '../../dashboard/spa/store';
import { loadBannerWords } from './load-banner';

const ON_WARNING = getSemanticColors('dark')['on-status-warning'];

/**
 * At the top of every page while a unit that is not connected may hold a load, and while the
 * server is stopping (VW-1281). It has no close button: that would hide a weight that may be on.
 * The last snapshot stays after the server has ended, so the page goes on saying it.
 *
 * Layout and type are inline, because react-native-web's base rules beat titan's classes here.
 */
export function LoadBanner(): React.JSX.Element | null {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const unit = useStore(dashboardStore, (s) => s.displayUnit);
  const staleMs = useStore(dashboardStore, (s) => Math.max(0, s.nowMs - s.lastSuccessMs));
  const { width } = useWindowDimensions();
  const words = loadBannerWords(snapshot, unit, staleMs);
  if (words === null) return null;
  const isPhone = width < primitiveBreakpoints.sm;
  return (
    <Alert
      status="warning"
      variant="solid"
      showIcon={false}
      testID="load-banner"
      style={{
        flexDirection: 'column',
        alignItems: 'stretch',
        borderRadius: 0,
        paddingHorizontal: isPhone ? 16 : 24,
        paddingVertical: isPhone ? 10 : 14,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: isPhone ? 12 : 16 }}>
        <AlertTriangleIcon size={isPhone ? 26 : 34} color={ON_WARNING} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Line size={isPhone ? 19 : 26} weight="700" text={words.title} />
          {words.detail !== null && (
            <Line size={isPhone ? 16 : 19} weight="500" text={words.detail} />
          )}
        </View>
      </View>
    </Alert>
  );
}

function Line(props: { size: number; weight: '500' | '700'; text: string }): React.JSX.Element {
  return (
    <Text
      style={{
        color: ON_WARNING,
        fontSize: props.size,
        lineHeight: Math.round(props.size * 1.25),
        fontFamily: BODY_FONT,
        fontWeight: props.weight,
      }}
    >
      {props.text}
    </Text>
  );
}
