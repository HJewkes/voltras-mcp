import { type ReactElement } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import {
  BluetoothIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TopBar,
  getSemanticColors,
  primitiveBreakpoints,
  useOnSurfaceColor,
} from '@titan-design/react-ui';
import { DeviceRow, SessionStatePill, type SessionState } from '@titan-design/react-ui/workout';

import { buildTopBarDevices } from '../adapter';
import { loadStore } from '../../../ui/control/load-taps';
import { dashboardStore } from '../store';
import { UnitToggle } from '../UnitToggle';
import { unitReadings, type UnitLink, type UnitReading } from './unit-status';

const t = getSemanticColors('dark');
const LINK_COLORS: Record<UnitLink, string> = {
  connected: t['status-success'],
  lost: t['status-error-vivid'],
  none: t['text-tertiary'],
};

/**
 * titan's `WorkoutTopBar`, composed here from the same parts because it has one Bluetooth logo for
 * all units and no slot for what each one holds (VW-1273).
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
          <UnitToggle key="mass" unit={displayUnit} onChange={setDisplayUnit} placement="inline" />
        ),
        <SessionStatePill key="state" state={state} testID="session-state-pill" />,
        <UnitsMenu key="units" />,
      ]}
    />
  );
}

/** A logo and a load per unit. A tap lists the units, as titan's own device menu does. */
function UnitsMenu(): ReactElement {
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const status = useStore(dashboardStore, (s) => s.status);
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const doubt = useStore(loadStore, (s) => s.unconfirmed);
  const doubtedSlots = doubt?.doubted.map(({ slot }) => slot) ?? [];
  const readings = unitReadings({ snapshot, status, doubtedSlots, displayUnit });
  const devices = snapshot === null ? [] : buildTopBarDevices(snapshot, status);
  const logos = (
    <View testID="unit-status" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {readings.map((reading) => (
        <UnitLogo key={reading.key} reading={reading} />
      ))}
    </View>
  );
  if (devices.length === 0) return logos;
  return (
    <Popover placement="bottom">
      <PopoverTrigger>{logos}</PopoverTrigger>
      <PopoverContent className="right-0 left-auto mt-2.5 w-[326px] bg-surface-elevated border border-hairline-strong rounded-[10px] p-inset-sm">
        {devices.map((device) => (
          <DeviceRow key={device.id} device={device} />
        ))}
      </PopoverContent>
    </Popover>
  );
}

function UnitLogo({ reading }: { reading: UnitReading }): ReactElement {
  const { link, load, isDoubt, label } = reading;
  const { width } = useWindowDimensions();
  const ink = useOnSurfaceColor('primary');
  const isPhone = width < primitiveBreakpoints.sm;
  return (
    <View
      role="img"
      aria-label={label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}
    >
      {link === 'connected' ? (
        <BluetoothIcon size={18} color={LINK_COLORS.connected} />
      ) : (
        <CrossedLogo color={LINK_COLORS[link]} />
      )}
      {load !== null && (
        <Text
          numberOfLines={1}
          style={{
            color: isDoubt ? t['status-warning'] : ink,
            fontSize: isPhone ? 14 : 17,
            fontFamily: '"Nunito Sans", sans-serif',
            fontWeight: '700',
          }}
        >
          {load}
        </Text>
      )}
    </View>
  );
}

/** titan has no crossed Bluetooth logo, so this one is drawn to match its 24-unit stroke set. */
function CrossedLogo({ color }: { color: string }): ReactElement {
  return (
    <svg
      data-testid="unit-logo-crossed"
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m17 17-5 5V12l-5 5M2 2l20 20M14.5 9.5 17 7l-5-5v4.5" />
    </svg>
  );
}
