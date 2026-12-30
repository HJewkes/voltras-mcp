import React from 'react';
import { useStore } from 'zustand';
import { Pill, Typography } from '@titan-design/react-ui';

import { SUMMARY_FRAGMENTS as LINES } from '../../../../coach-copy/dashboard.js';
import { dashboardStore } from '../../store';
import { UnitToggle } from '../../UnitToggle';
import { type MassUnit } from '../../live-page/mass';
import {
  headerCells,
  headerTotals,
  sessionTimeLine,
  type HeaderCell,
} from '../session-summary-model';
import { SPACE, TABULAR } from '../design';
import { TipLabel } from './TipLabel';
import type { SessionSummaryView } from '../../../read-models/session-summary-view';

/** The totals share a phone's width, and stop spreading once they have room to breathe. */
const TOTALS_MIN_WIDTH = 320;
const TOTALS_MAX_WIDTH = 480;

/** Between titan's h6 and h5: five of these have to share a phone's width. */
const FIGURE = { ...TABULAR, fontSize: 20, lineHeight: 27, fontWeight: '700' } as const;

/** Title and when it ran beside the unit toggle, then the totals and what they leave out. */
export function SummaryHeader(props: {
  summary: SessionSummaryView;
  displayUnit: MassUnit;
}): React.JSX.Element {
  const setDisplayUnit = useStore(dashboardStore, (s) => s.setDisplayUnit);
  const totals = headerTotals(props.summary);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: SPACE.sm,
        }}
      >
        <Title session={props.summary.session} />
        <UnitToggle
          unit={props.displayUnit}
          onChange={setDisplayUnit}
          placement="inline"
          size="touch"
        />
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: SPACE.xl }}>
        <Totals cells={headerCells(totals, props.displayUnit)} />
        <div
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: SPACE.md }}
        >
          {totals.leftOutLabel !== null && (
            <Typography variant="body2" color="secondary">
              {`Lifted ${totals.leftOutLabel}`}
            </Typography>
          )}
          <TipLabel
            size="touch"
            label={LINES.rirCalibratingLabel.text}
            tip={LINES.rirCalibratingTip.text}
          />
        </div>
      </div>
    </div>
  );
}

function Title(props: { session: SessionSummaryView['session'] }): React.JSX.Element {
  const open = props.session.endedAt === null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <Typography variant="h5" style={{ fontWeight: '700' }}>
        {open ? 'Session in progress' : 'Session complete'}
      </Typography>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: SPACE.xs }}>
        <Typography variant="body2" color="secondary">
          {sessionTimeLine(props.session)}
        </Typography>
        {open && (
          <Pill size="sm" variant="subtle" tone="info">
            Session still open
          </Pill>
        )}
      </div>
    </div>
  );
}

function Totals(props: { cells: readonly HeaderCell[] }): React.JSX.Element {
  return (
    <div
      data-testid="summary-totals"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: SPACE.lg,
        flex: `1 1 ${TOTALS_MIN_WIDTH}px`,
        maxWidth: TOTALS_MAX_WIDTH,
      }}
    >
      {props.cells.map(({ value, label }) => (
        <div key={label} style={{ display: 'flex', flexDirection: 'column' }}>
          <Typography variant="h6" numberOfLines={1} style={FIGURE}>
            {value}
          </Typography>
          <Typography variant="body2" color="secondary">
            {label}
          </Typography>
        </div>
      ))}
    </div>
  );
}
