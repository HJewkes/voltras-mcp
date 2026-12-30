import { type ReactElement } from 'react';
import { Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { useStore } from 'zustand';
import {
  TopBar,
  getSemanticColors,
  primitiveBreakpoints,
  useOnSurfaceColor,
} from '@titan-design/react-ui';
import {
  DeviceIndicator,
  DeviceMenu,
  SessionStatePill,
  type SessionState,
} from '@titan-design/react-ui/workout';

import { buildTopBarDevices } from '../adapter';
import { loadStore } from '../control/load-taps';
import { dashboardStore } from '../store';
import { UnitToggle } from '../UnitToggle';
import { isAnyConnected, unitLines, type UnitLine, type UnitTone } from './unit-status';

const WARNING = getSemanticColors('dark')['status-warning'];

/**
 * titan's `WorkoutTopBar`, composed here from the same parts because it has no slot for what the
 * units hold (VW-1273).
 */
export function ChromeTopBar({
  state,
  subtitle,
  hasUnitToggle,
}: {
  state: SessionState;
  subtitle: string;
  hasUnitToggle: boolean;
}): ReactElement {
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const setDisplayUnit = useStore(dashboardStore, (s) => s.setDisplayUnit);
  return (
    <TopBar
      brand="voltras"
      subtitle={subtitle}
      trailing={[
        hasUnitToggle && (
          <UnitToggle key="unit" unit={displayUnit} onChange={setDisplayUnit} placement="inline" />
        ),
        <SessionStatePill key="state" state={state} testID="session-state-pill" />,
        <UnitReadout key="units" />,
      ]}
    />
  );
}

/** What the units hold, and the Bluetooth icon it belongs to. */
function UnitReadout(): ReactElement {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const status = useStore(dashboardStore, (s) => s.status);
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const hasLoadDoubt = useStore(loadStore, (s) => s.unconfirmed !== null);
  const lines = unitLines({ snapshot, status, hasLoadDoubt, displayUnit });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {snapshot !== null && isAnyConnected(snapshot) ? (
        <DeviceMenu devices={buildTopBarDevices(snapshot, status)} />
      ) : (
        // An empty DeviceMenu draws its icon green.
        <DeviceIndicator status="lost" className="text-text-tertiary" />
      )}
      <View testID="unit-status" role="status">
        {lines.map((line) => (
          <StatusLine key={line.text} line={line} />
        ))}
      </View>
    </View>
  );
}

const WEIGHTS: Record<UnitTone, TextStyle['fontWeight']> = {
  quiet: '400',
  missing: '600',
  loaded: '700',
  doubt: '700',
};

function StatusLine({ line }: { line: UnitLine }): ReactElement {
  const { width } = useWindowDimensions();
  const primary = useOnSurfaceColor('primary');
  const secondary = useOnSurfaceColor('secondary');
  const isPhone = width < primitiveBreakpoints.sm;
  const quiet = line.tone === 'quiet' ? secondary : primary;
  return (
    <Text
      numberOfLines={1}
      style={{
        color: line.tone === 'doubt' ? WARNING : quiet,
        fontSize: isPhone ? 14 : 16,
        lineHeight: isPhone ? 18 : 20,
        fontFamily: '"Nunito Sans", sans-serif',
        fontWeight: WEIGHTS[line.tone],
      }}
    >
      {line.text}
    </Text>
  );
}
