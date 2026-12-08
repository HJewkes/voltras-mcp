/**
 * The changes between body-scan tests as a small table (VW-1100), for a phone or for tests
 * too close together to print the change between them on the chart.
 */
import React from 'react';

import type { LabChange } from '../../read-models/lab-masses.js';
import type { MassUnit } from '../live-page/mass.js';
import { SPACE } from '../planner/design.js';
import { WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import { labChangeRows } from './lab-change-text.js';
import { unitLabel } from './weight-model.js';

/** Caption-sized text set tight: titan's caption line height doubles every wrapped cell. */
function tight(colour: string): React.CSSProperties {
  return { fontSize: 12, lineHeight: '16px', color: colour, minWidth: 0 };
}

function Cell(props: { text: string; head?: boolean; note?: string | null }) {
  return (
    <div style={tight(props.head === true ? C.label : C.strong)}>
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
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xxs }}>
      <div style={tight(C.label)}>
        {`Change from one test to the next, ${unitLabel(props.unit)}`}
      </div>
      <div
        data-testid="weight-lab-change-table"
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.6fr) repeat(4, minmax(0, 1fr))',
          columnGap: SPACE.xs,
          rowGap: SPACE.xxs,
        }}
      >
        {heads.map((h) => (
          <Cell key={h} text={h} head />
        ))}
        {labChangeRows(props.changes, props.unit, props.today).map((r) => (
          <React.Fragment key={`${r.from}-${r.to}`}>
            <Cell text={`${r.from} to ${r.to}`} note={r.note} />
            <Cell text={r.weight} />
            <Cell text={r.fat} />
            <Cell text={r.lean} />
            <Cell text={r.repeat} />
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
