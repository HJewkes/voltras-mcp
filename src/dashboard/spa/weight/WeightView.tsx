/**
 * `#/weight` (VW-1010, V1): the trend, the last reading, the 4- and 8-week change, the
 * weigh-ins in the last 28 days, the declared phase and the milestones. Pure over the read
 * model and the display unit; `WeightPage` owns the fetch.
 *
 * Wall (768 px and up): cards in a grid. Phone: one column.
 */
import React from 'react';
import { Card, EmptyState, Link, Surface, Typography } from '@titan-design/react-ui';

import type {
  WeightMilestoneView,
  WeightOverview,
  WeightPhaseView,
  WeightRate,
} from '../../read-models/weight-overview.js';
import type { MassUnit } from '../live-page/mass.js';
import { SPACE } from '../planner/design.js';
import { PAGE_PADDING } from '../planner/PlanBuilderPage.js';
import { routeHash } from '../routing.js';
import {
  CHANGE_COLOR,
  massText,
  milestoneCurrent,
  milestoneReached,
  milestoneTitle,
  phaseName,
  rateDetail,
  rateHeadline,
  sinceHeadline,
  TREND_NEEDS_LINE,
  weeksInText,
  weighInsText,
  weightLead,
  whenText,
} from './weight-model.js';

const CARD_MIN_WIDTH = 240;
const GOALS_HASH = routeHash({ name: 'goals' });

function gridStyle(narrow: boolean): React.CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: narrow
      ? 'minmax(0, 1fr)'
      : `repeat(auto-fill, minmax(${CARD_MIN_WIDTH}px, 1fr))`,
    gap: SPACE.md,
  };
}

function PageSection(props: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: SPACE.sm }}>
      <Typography variant="h6" style={{ textTransform: 'uppercase' }}>
        {props.title}
      </Typography>
      {props.children}
    </section>
  );
}

/** A label, the figure, and an optional line under it. */
function Fact(props: {
  label: string;
  value: string;
  line?: string | null;
  testID?: string;
}): React.JSX.Element {
  return (
    <Card testID={props.testID} style={{ padding: SPACE.md, gap: SPACE.xxs }}>
      <Typography variant="overline" color="secondary">
        {props.label}
      </Typography>
      <Typography variant="h4" color={CHANGE_COLOR}>
        {props.value}
      </Typography>
      {props.line != null && (
        <Typography variant="body2" color="secondary">
          {props.line}
        </Typography>
      )}
    </Card>
  );
}

/** The trend first; after a gap, the reading first and then what a trend needs. */
function NowSection(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data, unit } = props;
  const lead = weightLead(data);
  const last = data.lastReading;
  return (
    <PageSection title="Now">
      <div style={gridStyle(props.narrow)}>
        {lead.kind === 'reading_only' && (
          <Fact
            testID="weight-lead-reading"
            label={
              lead.on === data.today ? 'Today' : `Last reading, ${whenText(lead.on, data.today)}`
            }
            value={massText(lead.lbs, unit)}
            line={TREND_NEEDS_LINE}
          />
        )}
        {lead.kind === 'trend' && (
          <Fact testID="weight-trend" label="Trend, 7 days" value={massText(lead.trendLbs, unit)} />
        )}
        {lead.kind === 'trend' && last !== null && (
          <Fact
            label="Last reading"
            value={massText(last.lbs, unit)}
            line={whenText(last.on, data.today)}
          />
        )}
        <Fact
          testID="weight-weigh-ins"
          label="Last 28 days"
          value={weighInsText(data.weighInsLast28Days)}
        />
      </div>
    </PageSection>
  );
}

function RateCard(props: { rate: WeightRate; unit: MassUnit }): React.JSX.Element {
  const { rate, unit } = props;
  return (
    <Fact
      testID={`weight-rate-${String(rate.weeks)}`}
      label={`${String(rate.weeks)} weeks`}
      value={rateHeadline(rate.change, rate.weeks, unit)}
      line={rateDetail(rate.change, unit)}
    />
  );
}

function PhaseCard(props: { phase: WeightPhaseView; unit: MassUnit; today: string }) {
  const { phase } = props;
  return (
    <Fact
      testID="weight-phase"
      label={`${phaseName(phase.phase)}, ${weeksInText(phase.weeksIn)}`}
      value={sinceHeadline(phase.change, props.unit, props.today)}
    />
  );
}

function MilestoneCard(props: { m: WeightMilestoneView; unit: MassUnit; today: string }) {
  const { m, unit, today } = props;
  return (
    <Card testID={`weight-milestone-${m.id}`} style={{ padding: SPACE.md, gap: SPACE.xxs }}>
      <Typography variant="subtitle1">{milestoneTitle(m, unit)}</Typography>
      <Typography variant="body1" color={CHANGE_COLOR}>
        {milestoneReached(m, today)}
      </Typography>
      <Typography variant="body2" color="secondary">
        {milestoneCurrent(m, unit, today)}
      </Typography>
    </Card>
  );
}

function MilestoneSection(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data } = props;
  return (
    <PageSection title="Milestones">
      {data.milestones.length === 0 ? (
        <Typography variant="body2" color="secondary">
          No milestones set.
        </Typography>
      ) : (
        <div style={gridStyle(props.narrow)}>
          {data.milestones.map((m) => (
            <MilestoneCard key={m.id} m={m} unit={props.unit} today={data.today} />
          ))}
        </div>
      )}
    </PageSection>
  );
}

function ChangeSection(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data, unit } = props;
  return (
    <PageSection title="Change">
      <div style={gridStyle(props.narrow)}>
        {data.rates.map((rate) => (
          <RateCard key={rate.weeks} rate={rate} unit={unit} />
        ))}
        {data.phase !== null && <PhaseCard phase={data.phase} unit={unit} today={data.today} />}
      </div>
    </PageSection>
  );
}

function Header(): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: SPACE.md }}>
      <Typography variant="h5">Weight</Typography>
      <Link
        color="primary"
        onPress={() => {
          window.location.hash = GOALS_HASH;
        }}
      >
        Back to goals
      </Link>
    </div>
  );
}

export function WeightView(props: {
  data: WeightOverview;
  unit: MassUnit;
  narrow: boolean;
}): React.JSX.Element {
  const empty = weightLead(props.data).kind === 'empty';
  return (
    <Surface level="base" style={{ minHeight: '100%', padding: PAGE_PADDING, gap: SPACE.xl }}>
      <Header />
      {empty ? (
        <EmptyState
          testID="weight-empty"
          title="No weigh-ins yet"
          description="Weigh-ins logged at the check-in show here."
        />
      ) : (
        <>
          <NowSection {...props} />
          <ChangeSection {...props} />
        </>
      )}
      <MilestoneSection {...props} />
    </Surface>
  );
}
