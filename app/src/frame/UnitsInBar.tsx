import { BluetoothIcon, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';
import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

const t = getSemanticColors('dark');
/** `lost` was here and is not now; `none` is no unit at all. */
type UnitLink = 'connected' | 'lost' | 'none';

/** One unit as the dashboard's `unitReadings` says it. Its file leads to the server's types. */
export interface UnitReading {
  key: string;
  link: UnitLink;
  load: string | null;
  isDoubt: boolean;
  label: string;
}

const LINK_COLORS: Record<UnitLink, string> = {
  connected: t['status-success'],
  lost: t['status-error-vivid'],
  none: t['text-tertiary'],
};

/** What the bar says while this app has no way to reach a unit. */
export const NO_UNITS: readonly UnitReading[] = [
  { key: 'none', link: 'none', load: null, isDoubt: false, label: 'No unit connected' },
];

/** A logo and a load for each unit, as on the dashboard. */
export function UnitsInBar({ units }: { units: readonly UnitReading[] }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {units.map((unit) => (
        <UnitLogo key={unit.key} unit={unit} />
      ))}
    </View>
  );
}

function UnitLogo({ unit: { link, load, isDoubt, label } }: { unit: UnitReading }) {
  const ink = useOnSurfaceColor('primary');
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}
    >
      {link === 'connected' ? (
        <BluetoothIcon size={18} color={LINK_COLORS.connected} />
      ) : (
        <CrossedLogo color={LINK_COLORS[link]} />
      )}
      {load !== null && (
        <Text
          className="font-body"
          style={{ color: isDoubt ? t['status-warning'] : ink, fontSize: 15, fontWeight: '700' }}
        >
          {load}
        </Text>
      )}
    </View>
  );
}

/** titan has no crossed Bluetooth logo, so this one is drawn to match its 24-unit stroke set. */
function CrossedLogo({ color }: { color: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path
        d="m17 17-5 5V12l-5 5M2 2l20 20M14.5 9.5 17 7l-5-5v4.5"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
