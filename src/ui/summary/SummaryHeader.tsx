import React from 'react';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { Pill, Typography } from '@titan-design/react-ui';

import { SUMMARY_FRAGMENTS as LINES } from '../../coach-copy/dashboard.js';
import { dashboardStore } from '../../dashboard/spa/store';
import { UnitToggle } from '../../dashboard/spa/UnitToggle';
import { type MassUnit } from '../live/mass';
import {
  headerCells,
  headerTotals,
  sessionTimeLine,
  type HeaderCell,
} from './session-summary-model';
import { FIGURE, SPACE } from '../../dashboard/spa/planner/design';
import { TipLabel } from './TipLabel';
import type { SessionSummaryView } from '../../dashboard/read-models/session-summary-view';

/** The totals share a phone's width, and stop spreading once they have room to breathe. */
const TOTALS_MIN_WIDTH = 320;
const TOTALS_MAX_WIDTH = 480;

const WRAPPED_ROW = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' } as const;

/** Title and when it ran beside the unit toggle, then the totals and what they leave out. */
export function SummaryHeader(props: {
  summary: SessionSummaryView;
  displayUnit: MassUnit;
}): React.JSX.Element {
  const setDisplayUnit = useStore(dashboardStore, (s) => s.setDisplayUnit);
  const totals = headerTotals(props.summary);
  return (
    <View style={{ gap: SPACE.sm }}>
      <View
        style={{
          flexDirection: 'row',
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
      </View>
      <View style={{ ...WRAPPED_ROW, columnGap: SPACE.xl }}>
        <Totals cells={headerCells(totals, props.displayUnit)} />
        <View style={{ ...WRAPPED_ROW, flexShrink: 1, columnGap: SPACE.md }}>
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
        </View>
      </View>
    </View>
  );
}

function Title(props: { session: SessionSummaryView['session'] }): React.JSX.Element {
  const open = props.session.endedAt === null;
  return (
    <View style={{ flexShrink: 1 }}>
      <Typography variant="h5" style={{ fontWeight: '700' }}>
        {open ? 'Session in progress' : 'Session complete'}
      </Typography>
      <View style={{ ...WRAPPED_ROW, columnGap: SPACE.xs }}>
        <Typography variant="body2" color="secondary">
          {sessionTimeLine(props.session)}
        </Typography>
        {open && (
          <Pill size="sm" variant="subtle" tone="info">
            Session still open
          </Pill>
        )}
      </View>
    </View>
  );
}

function Totals(props: { cells: readonly HeaderCell[] }): React.JSX.Element {
  return (
    <View
      testID="summary-totals"
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        gap: SPACE.lg,
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: TOTALS_MIN_WIDTH,
        maxWidth: TOTALS_MAX_WIDTH,
      }}
    >
      {props.cells.map(({ value, label }) => (
        <View key={label}>
          <Typography variant="h6" numberOfLines={1} style={FIGURE}>
            {value}
          </Typography>
          <Typography variant="body2" color="secondary">
            {label}
          </Typography>
        </View>
      ))}
    </View>
  );
}
