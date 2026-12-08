/**
 * The changes between body-scan tests as a small table (VW-1100), for a phone or for tests
 * too close together to print the change between them on the chart.
 */
import React from 'react';
import { Typography } from '@titan-design/react-ui';

import type { LabChange } from '../../read-models/lab-masses.js';
import type { MassUnit } from '../live-page/mass.js';
import { SPACE } from '../planner/design.js';
import { labChangeRows } from './lab-change-text.js';
import { unitLabel } from './weight-model.js';

function Cell(props: { text: string; head?: boolean; note?: string | null }) {
  return (
    <div style={{ minWidth: 0 }}>
      <Typography variant="caption" color={props.head === true ? 'secondary' : 'primary'}>
        {props.text}
      </Typography>
      {props.note != null && (
        <Typography variant="caption" color="secondary">
          {` ${props.note}`}
        </Typography>
      )}
    </div>
  );
}

export function LabChangeTable(props: {
  changes: readonly LabChange[];
  unit: MassUnit;
  today: string;
}): React.JSX.Element | null {
  if (props.changes.length === 0) return null;
  const u = unitLabel(props.unit);
  const heads = ['Period', `Weight (${u})`, `Fat (${u})`, `Lean (${u})`, `Repeat test sees (${u})`];
  return (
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
  );
}
