/**
 * The changes between body-scan tests as a small table (VW-1100), for a phone or for tests
 * too close together to print the change between them on the chart.
 */
import React from 'react';

import type { LabChange } from '../../read-models/lab-masses.js';
import type { MassUnit } from '../../../ui/live/mass.js';
import { SPACE } from '../planner/design.js';
import { WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import { labChangeRows, TOO_SMALL, TOO_SMALL_NOTE } from './lab-change-text.js';
import { unitLabel } from './weight-model.js';

/** Caption-sized text set tight: titan's caption line height doubles every wrapped cell. */
function tight(colour: string): React.CSSProperties {
  return { fontSize: 12, lineHeight: '16px', color: colour, minWidth: 0 };
}

function Cell(props: { text: string; head?: boolean; note?: string | null; whole?: boolean }) {
  const style = tight(props.head === true ? C.label : C.strong);
  return (
    <div style={props.whole === true ? { ...style, whiteSpace: 'nowrap' } : style}>
      {props.text}
      {props.note != null && <div style={tight(C.label)}>{props.note}</div>}
    </div>
  );
}

export function LabChangeTable(props: {
  changes: readonly LabChange[];
  unit: MassUnit;
  today: string;
}): React.JSX.Element | null {
  if (props.changes.length === 0) return null;
  const heads = ['Between tests', 'Weight', 'Fat', 'Lean', 'Repeat test sees'];
  const rows = labChangeRows(props.changes, props.unit, props.today);
  const anyTooSmall = rows.some((r) => r.fat === TOO_SMALL || r.lean === TOO_SMALL);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xxs }}>
      <div style={tight(C.label)}>
        {`Change from one test to the next, ${unitLabel(props.unit)}`}
      </div>
      <div
        data-testid="weight-lab-change-table"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.3fr) repeat(4, minmax(min-content, 1fr))',
          columnGap: SPACE.xs,
          rowGap: SPACE.xxs,
        }}
      >
        {heads.map((h) => (
          <Cell key={h} text={h} head />
        ))}
        {rows.map((r) => (
          <React.Fragment key={`${r.from}-${r.to}`}>
            <Cell text={`${r.from} to ${r.to}`} note={r.note} />
            <Cell text={r.weight} whole />
            <Cell text={r.fat} whole />
            <Cell text={r.lean} whole />
            <Cell text={r.repeat} whole />
          </React.Fragment>
        ))}
      </div>
      {anyTooSmall && <div style={tight(C.label)}>{TOO_SMALL_NOTE}</div>}
    </div>
  );
}
