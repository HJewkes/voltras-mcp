// Font mapping: font-heading=Space Grotesk, font-body=Nunito Sans (UI), font-sans=Inter (body)
import { type ReactElement, type ReactNode } from 'react';
import { View, type TextStyle } from 'react-native';
import { Typography, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';
import { VelocityStrip, type SetRowProps } from '@titan-design/react-ui/workout';
import { type BarLoad } from '../../dashboard/spa/bar-lane';
import { BarLoadCaption } from './BarUnits';
import { NO_VALUE } from './model';

const t = getSemanticColors('dark');

/** Titan's `SetTableHeader` column widths, which it does not export; the cells sit under them. */
const COLUMN_WIDTH = { set: 36, reps: 44, load: 56, rpe: 36 } as const;

type BarRowProps = Omit<Extract<SetRowProps, { state: 'done' }>, 'weight'>;

/** Titan's set-type chip, for a warm-up or auto-opened set. */
const TYPE_CHIP = {
  color: t['brand-primary'],
  backgroundColor: t['brand-primary-subtle'],
  borderRadius: 3,
  paddingHorizontal: 4,
  fontSize: 10,
} as const;

function Cell({
  width,
  style,
  children,
}: {
  width: number;
  style: TextStyle;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={{ width, alignItems: 'center', justifyContent: 'center' }}>
      <Typography variant="boldLabel" color="inherit" style={{ fontWeight: '600', ...style }}>
        {children}
      </Typography>
    </View>
  );
}

/**
 * The recap table's row for a set on a bar two units share (VW-1114): titan's `done` `SetRow`
 * with the bar's load in the LBS cell and what that load covers under the strip. Titan's own
 * row takes a bare number, so it can draw neither `≈ 94` nor a dash, and it has no caption.
 */
export function BarSetRow({ row, load }: { row: BarRowProps; load: BarLoad }): ReactElement {
  const text = { color: useOnSurfaceColor('secondary') };
  const value = load.total?.value ?? NO_VALUE;
  return (
    <View
      testID="bar-set-row"
      accessibilityLabel={`Set ${row.setNumber}: ${row.reps} reps at ${value} ${row.unit}, ${load.caption}`}
      style={{ paddingHorizontal: 8, paddingVertical: 6, gap: 4 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Cell width={COLUMN_WIDTH.set} style={row.setType ? TYPE_CHIP : text}>
          {row.setType ?? row.setNumber}
        </Cell>
        <Cell width={COLUMN_WIDTH.reps} style={text}>
          {row.reps}
        </Cell>
        <Cell width={COLUMN_WIDTH.load} style={text}>
          {value}
        </Cell>
        <Cell width={COLUMN_WIDTH.rpe} style={text}>
          {NO_VALUE}
        </Cell>
      </View>
      <VelocityStrip
        variant="compact"
        height={8}
        set={{ type: 'straight', velocities: row.velocities, planned: row.velocities.length }}
      />
      <BarLoadCaption caption={load.caption} />
    </View>
  );
}
