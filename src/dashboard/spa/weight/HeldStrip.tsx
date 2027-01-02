/**
 * A held milestone's window as one mark a day (VW-1010): filled for a reading under the
 * value, outlined for one at or over it, and nothing at all for a day without a weigh-in. A
 * blank is a blank, never a miss, and there is no count of days in a row. No projected date.
 */
import React from 'react';
import { Typography } from '@titan-design/react-ui';

import type { HeldDay, WeightMilestoneView } from '../../read-models/weight-overview.js';
import type { MassUnit } from '../../../ui/live/mass.js';
import { SPACE } from '../planner/design.js';
import { WEIGHT_CHART_COLORS as C } from './chart-colors.js';
import { dayText, massText, milestoneLabel, reachedText } from './weight-model.js';

const MARK_HEIGHT = 18;
/** The strip's key. A blank day needs none: it is simply empty. */
const HELD_KEY = 'filled: under · outline: at or over';

function DayMark(props: { day: HeldDay }): React.JSX.Element {
  const { mark } = props.day;
  const base: React.CSSProperties = { flex: 1, height: MARK_HEIGHT, borderRadius: 3 };
  const look: Record<HeldDay['mark'], React.CSSProperties> = {
    under: { backgroundColor: C.series },
    at_or_over: { border: `2px solid ${C.series}`, boxSizing: 'border-box' },
    none: {},
    before_start: {},
  };
  return (
    <div data-testid={`held-day-${mark}`} title={props.day.on} style={{ ...base, ...look[mark] }} />
  );
}

function heldFacts(m: WeightMilestoneView, unit: MassUnit): string {
  const window = m.state.current.window;
  const count = window?.readingCount ?? 0;
  const highest = window?.highestLbs ?? null;
  const weighIns = `${String(count)} ${count === 1 ? 'weigh-in' : 'weigh-ins'}`;
  return highest === null ? weighIns : `${weighIns} · highest ${massText(highest, unit)}`;
}

export function HeldStrip(props: {
  m: WeightMilestoneView;
  unit: MassUnit;
  today: string;
}): React.JSX.Element | null {
  const { m, unit, today } = props;
  const days = m.heldDays ?? [];
  if (days.length === 0) return null;
  return (
    <div
      data-testid={`weight-held-${m.id}`}
      style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xs }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          gap: SPACE.sm,
        }}
      >
        <Typography variant="subtitle2">{milestoneLabel(m, unit)}</Typography>
        <Typography variant="body2" color="secondary">
          {reachedText(m, today) ?? heldFacts(m, unit)}
        </Typography>
      </div>
      <div style={{ display: 'flex', gap: 3 }}>
        {days.map((day) => (
          <DayMark key={day.on} day={day} />
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <Typography variant="caption" color="secondary">
          {dayText(days[0].on, today)}
        </Typography>
        <Typography variant="caption" color="secondary">
          {HELD_KEY}
        </Typography>
        <Typography variant="caption" color="secondary">
          {dayText(days[days.length - 1].on, today)}
        </Typography>
      </div>
    </div>
  );
}
