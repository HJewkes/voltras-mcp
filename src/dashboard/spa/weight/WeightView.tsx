/**
 * `#/weight` (VW-1010): one full-width chart of the bodyweight trend with its projection and
 * milestones, two small charts (the change each week, the waist), then body-scan tests as fat
 * and lean mass on one time axis with the weight and the waist.
 * Words are labels and numbers only. Pure over the read model and the display unit, apart
 * from the chosen range; `WeightPage` owns the fetch.
 *
 * Wall (768 px and up): the small charts sit two across. Phone: one column, the two
 * smaller figures on one row, a compact chart the card's full width (see `trend-chart-model`)
 * and the milestones listed by name under it. An empty small card is one short row.
 */
import React, { useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import {
  Card,
  EmptyState,
  Link,
  Surface,
  Typography,
  useMeasuredWidth,
} from '@titan-design/react-ui';

import type { WeightOverview } from '../../read-models/weight-overview.js';
import type { MassUnit } from '../../../ui/live/mass.js';
import { SPACE } from '../planner/design.js';
import { PAGE_PADDING } from '../planner/PlanBuilderPage.js';
import { routeHash } from '../routing.js';
import { HeldStrip } from './HeldStrip.js';
import { MilestoneList } from './MilestoneList.js';
import { RangeToggle } from './RangeToggle.js';
import { buildLabChart, LAB_LEGEND } from './lab-chart-model.js';
import { LabChangeTable } from './LabChangeTable.js';
import { LabChart } from './LabChart.js';
import { WaistChart, WeeklyChangeChart } from './SmallCharts.js';
import { buildTrendChart, type WeightRange } from './trend-chart-model.js';
import { WeightTrendChart } from './WeightTrendChart.js';
import {
  chartLegend,
  sourceLegend,
  fourWeekRate,
  FROM_WEEKLY,
  heldRateText,
  isStaleReading,
  type FourWeekRate,
  massNumber,
  milestoneRows,
  MONTH_ONLY_LEGEND,
  monthText,
  seriesDayText,
  NOT_ENOUGH_WEIGH_INS,
  signedNumber,
  TREND_NEEDS_LINE,
  unitLabel,
  weeklyHeadline,
  weightLead,
  dayText,
} from './weight-model.js';

const GOALS_HASH = routeHash({ name: 'goals' });
const CARD_PADDING = SPACE.md;
const NARROW_CARD_PADDING = SPACE.sm;
const NARROW_PAGE_PADDING = SPACE.sm;

/** A phone cannot spare the wall's gutters: page, card and plot each give some back. */
function cardPadding(narrow: boolean): number {
  return narrow ? NARROW_CARD_PADDING : CARD_PADDING;
}

/** Before the first layout pass, and in a server render, the box is assumed this wide. */
function fallbackWidth(narrow: boolean): number {
  return narrow ? 330 : 960;
}

function useBoxWidth(narrow: boolean): { width: number; onLayout: (e: LayoutChangeEvent) => void } {
  const measured = useMeasuredWidth();
  return { width: measured.width ?? fallbackWidth(narrow), onLayout: measured.onLayout };
}

function statVariant(props: { big?: boolean; small?: boolean }): 'h2' | 'h4' | 'h5' {
  if (props.big === true) return 'h2';
  return props.small === true ? 'h5' : 'h4';
}

function Stat(props: {
  value: string;
  label: string;
  big?: boolean;
  small?: boolean;
  testID?: string;
}) {
  return (
    <View
      testID={props.testID}
      style={{ flexDirection: 'row', alignItems: 'baseline', gap: SPACE.xs }}
    >
      <Typography variant={statVariant(props)}>{props.value}</Typography>
      <Typography variant="body2" color="secondary">
        {props.label}
      </Typography>
    </View>
  );
}

function LeadStat(props: { data: WeightOverview; unit: MassUnit }): React.JSX.Element | null {
  const { data, unit } = props;
  const lead = weightLead(data);
  if (lead.kind === 'trend') {
    return (
      <Stat
        big
        testID="weight-trend"
        value={massNumber(lead.trendLbs, unit)}
        label={unitLabel(unit)}
      />
    );
  }
  if (lead.kind === 'empty') return null;
  return (
    <View testID="weight-lead-reading" style={{ gap: SPACE.xxs }}>
      <Stat
        big
        value={massNumber(lead.lbs, unit)}
        label={`${unitLabel(unit)}, ${dayText(lead.on, data.today)}`}
      />
      <Typography variant="body2" color="secondary">
        {TREND_NEEDS_LINE}
      </Typography>
    </View>
  );
}

/** The rate's words; a phone has room only for "weekly" after a rate from weekly weigh-ins. */
function rateLabel(unit: string, narrow: boolean, weekly: boolean): string {
  if (narrow) return weekly ? `${unit}/wk, 4 weeks, weekly` : `${unit}/wk, 4 weeks`;
  const label = `${unit} a week, last 4 weeks`;
  return weekly ? `${label}, ${FROM_WEEKLY}` : label;
}

/** The 4-week slot without a number: held while readings settle, or not enough weigh-ins. */
function noRateLine(rate: FourWeekRate, today: string, narrow: boolean): string {
  if (rate.kind === 'held') return heldRateText(rate.resumesOn, today, narrow);
  return `${narrow ? '4 weeks' : 'Last 4 weeks'}: ${NOT_ENOUGH_WEIGH_INS.toLowerCase()}`;
}

function RateStat(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const rate = fourWeekRate(props.data, props.unit);
  const unit = unitLabel(props.unit);
  if (rate.kind !== 'rate') {
    return (
      <Typography testID="weight-rate" variant="body2" color="secondary">
        {noRateLine(rate, props.data.today, props.narrow)}
      </Typography>
    );
  }
  return (
    <Stat
      testID="weight-rate"
      small={props.narrow}
      value={rate.value}
      label={rateLabel(unit, props.narrow, rate.weekly)}
    />
  );
}

function ToNextStat(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const toNext = props.data.toNextMilestoneLbs;
  if (toNext === null) return null;
  return (
    <Stat
      testID="weight-to-next"
      small={props.narrow}
      value={massNumber(toNext, props.unit)}
      label={`${unitLabel(props.unit)} to ${props.narrow ? 'next' : 'next milestone'}`}
    />
  );
}

/** Wall: the three figures across one row. Phone: the lead, then the two smaller on one row. */
function HeroStats(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data, unit, narrow } = props;
  const row: React.CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    columnGap: narrow ? SPACE.sm : SPACE.md,
  };
  if (!narrow) {
    return (
      <div style={row}>
        <LeadStat data={data} unit={unit} />
        <ToNextStat {...props} />
        <RateStat {...props} />
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.xxs }}>
      <LeadStat data={data} unit={unit} />
      <div style={row} data-testid="weight-hero-row">
        <ToNextStat {...props} />
        <RateStat {...props} />
      </div>
    </div>
  );
}

function chartLabel(data: WeightOverview, unit: MassUnit): string {
  const lead = weightLead(data);
  if (lead.kind !== 'trend') return 'Bodyweight readings';
  return `Bodyweight trend ${massNumber(lead.trendLbs, unit)} ${unitLabel(unit)}`;
}

/** The legend's sentences as one line of small text, wrapping only when the card is narrow. */
function ChartLegend(props: { lines: string[] }): React.JSX.Element | null {
  if (props.lines.length === 0) return null;
  return (
    <Typography testID="weight-chart-legend" variant="caption" color="secondary">
      {props.lines.join(' ')}
    </Typography>
  );
}

function TrendCard(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data, unit, narrow } = props;
  const [range, setRange] = useState<WeightRange>('3M');
  const box = useBoxWidth(narrow);
  const model = buildTrendChart(data, unit, range, {
    width: box.width,
    height: narrow ? 300 : 420,
    compact: narrow,
  });
  const held = data.milestones.filter((m) => m.kind === 'held_below');
  const padding = cardPadding(narrow);
  return (
    <Card testID="weight-trend-card" style={{ padding, gap: SPACE.sm }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography variant="overline" color="secondary">
          Bodyweight trend
        </Typography>
        <RangeToggle range={range} onChange={setRange} />
      </View>
      <HeroStats data={data} unit={unit} narrow={narrow} />
      <View onLayout={box.onLayout} style={{ width: '100%' }}>
        <WeightTrendChart model={model} label={chartLabel(data, unit)} />
      </View>
      <ChartLegend lines={[...chartLegend(data), ...sourceLegend(model)]} />
      {narrow && <MilestoneList rows={milestoneRows(data, unit)} />}
      {held.map((m) => (
        <HeldStrip key={m.id} m={m} unit={unit} today={data.today} />
      ))}
    </Card>
  );
}

/** The latest reading a small card leads with, and the day it was taken. */
interface LatestReading {
  /** One line, or several stacked, each kept whole. */
  text: string | readonly string[];
  on: string;
  /** The date is known only to its month: it prints as "Jan 2025", never as a day. */
  monthOnly?: boolean;
}

function SmallCard(props: {
  title: string;
  value: string | null;
  latest?: LatestReading | null;
  today?: string;
  note: string | null;
  empty: string | null;
  testID: string;
  children: (width: number) => React.ReactNode;
  narrow: boolean;
}) {
  const box = useBoxWidth(props.narrow);
  if (props.empty !== null) return <EmptySmallCard {...props} empty={props.empty} />;
  return (
    <Card
      testID={props.testID}
      style={{ padding: cardPadding(props.narrow), gap: SPACE.xs, minWidth: 0 }}
    >
      <Typography variant="overline" color="secondary">
        {props.title}
      </Typography>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          gap: SPACE.xs,
        }}
      >
        {props.value !== null && <Typography variant="h4">{props.value}</Typography>}
        {props.latest != null && props.today !== undefined && (
          <LatestValue latest={props.latest} today={props.today} testID={props.testID} />
        )}
        {props.note !== null && (
          <Typography variant="body2" color="secondary">
            {props.note}
          </Typography>
        )}
      </View>
      <View onLayout={box.onLayout} style={{ width: '100%' }}>
        {props.children(box.width)}
      </View>
    </Card>
  );
}

/** The reading and its date; muted once it is too old to read as now. */
function LatestValue(props: { latest: LatestReading; today: string; testID: string }) {
  const stale = isStaleReading(props.latest.on, props.today);
  return (
    <View
      testID={`${props.testID}-latest`}
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        flexShrink: 1,
        minWidth: 0,
        alignItems: 'baseline',
        columnGap: SPACE.xs,
      }}
    >
      <View>
        {(typeof props.latest.text === 'string' ? [props.latest.text] : props.latest.text).map(
          (line) => (
            <Typography key={line} variant="h4" color={stale ? 'secondary' : 'primary'}>
              {line}
            </Typography>
          ),
        )}
      </View>
      <Typography variant="body2" color="secondary">
        {props.latest.monthOnly === true
          ? monthText(props.latest.on)
          : seriesDayText(props.latest.on, props.latest.on, props.today)}
      </Typography>
    </View>
  );
}

/** One short row: it does not stretch to the height of the cards beside it. */
function EmptySmallCard(props: { title: string; empty: string; testID: string; narrow: boolean }) {
  return (
    <Card
      testID={props.testID}
      style={{
        paddingHorizontal: cardPadding(props.narrow),
        paddingVertical: SPACE.sm,
        minWidth: 0,
        alignSelf: 'flex-start',
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        flexWrap: 'wrap',
        gap: SPACE.xs,
      }}
    >
      <Typography variant="overline" color="secondary">
        {props.title}
      </Typography>
      <Typography variant="body2" color="secondary" testID={`${props.testID}-empty`}>
        {props.empty}
      </Typography>
    </Card>
  );
}

function WeeklyCard(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const headline = weeklyHeadline(props.data, props.unit);
  return (
    <SmallCard
      testID="weight-weekly-card"
      title="Change each week"
      value={headline?.value ?? null}
      note={headline?.label ?? null}
      empty={props.data.weeklyChanges.length === 0 ? NOT_ENOUGH_WEIGH_INS : null}
      narrow={props.narrow}
    >
      {(width) => (
        <WeeklyChangeChart
          weeks={props.data.weeklyChanges}
          unit={props.unit}
          width={width}
          phaseStartOn={props.data.phase?.startedOn ?? null}
        />
      )}
    </SmallCard>
  );
}

function WaistCard(props: { data: WeightOverview; narrow: boolean }) {
  const { waist, today } = props.data;
  const first = waist[0];
  const last = waist[waist.length - 1];
  return (
    <SmallCard
      testID="weight-waist-card"
      title="Waist"
      value={null}
      latest={last === undefined ? null : { text: `${last.inches.toFixed(1)} in`, on: last.on }}
      today={today}
      note={waist.length > 1 ? `${signedNumber(last.inches - first.inches)} in` : null}
      empty={waist.length === 0 ? 'No waist readings' : null}
      narrow={props.narrow}
    >
      {(width) => (
        <WaistChart readings={waist} mean={props.data.waistMean} width={width} today={today} />
      )}
    </SmallCard>
  );
}

/** The latest test's masses: one line on the wall, one line each on a phone. */
function latestMasses(data: WeightOverview, unit: MassUnit, narrow: boolean): LatestReading | null {
  const last = data.lab.tests.at(-1);
  if (last === undefined) return null;
  const u = unitLabel(unit);
  const fat = `fat ${massNumber(last.fatLbs, unit)}`;
  const lean = `lean ${massNumber(last.leanLbs, unit)}`;
  return {
    text: narrow ? [`${fat} ${u}`, `${lean} ${u}`] : `${fat} · ${lean} ${u}`,
    on: last.on,
    monthOnly: last.datePrecision === 'month',
  };
}

/** The body-scan legend, and what a hollow test means when one is drawn (VW-1101). */
function labLegend(data: WeightOverview): string {
  const monthOnly = data.lab.tests.some((t) => t.datePrecision === 'month');
  return monthOnly ? `${LAB_LEGEND} ${MONTH_ONLY_LEGEND}` : LAB_LEGEND;
}

function LabCard(props: { data: WeightOverview; unit: MassUnit; narrow: boolean }) {
  const { data, unit } = props;
  return (
    <SmallCard
      testID="weight-lab-card"
      title="Body scans: fat and lean mass"
      value={null}
      latest={latestMasses(data, unit, props.narrow)}
      today={data.today}
      note={null}
      empty={data.lab.tests.length === 0 ? 'No body-scan tests' : null}
      narrow={props.narrow}
    >
      {(width) => {
        const model = buildLabChart(data, unit, width);
        return (
          <View style={{ gap: SPACE.xs }}>
            {model !== null && <LabChart model={model} />}
            <Typography variant="caption" color="secondary">
              {labLegend(data)}
            </Typography>
            {model?.massBand.changes === null && (
              <LabChangeTable changes={data.lab.changes} unit={unit} today={data.today} />
            )}
          </View>
        );
      }}
    </SmallCard>
  );
}

function Header(): React.JSX.Element {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: SPACE.md }}>
      <Typography variant="h5">Weight</Typography>
      <Link
        color="primary"
        onPress={() => {
          window.location.hash = GOALS_HASH;
        }}
      >
        Back to goals
      </Link>
    </View>
  );
}

function smallGrid(narrow: boolean): React.CSSProperties {
  return {
    display: 'grid',
    gridTemplateColumns: narrow ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))',
    gap: narrow ? SPACE.sm : SPACE.md,
  };
}

export function WeightView(props: {
  data: WeightOverview;
  unit: MassUnit;
  narrow: boolean;
}): React.JSX.Element {
  const empty = weightLead(props.data).kind === 'empty';
  return (
    <Surface
      level="base"
      style={{
        minHeight: '100%',
        padding: props.narrow ? NARROW_PAGE_PADDING : PAGE_PADDING,
        gap: props.narrow ? SPACE.sm : SPACE.md,
      }}
    >
      <Header />
      {empty ? (
        <EmptyState
          testID="weight-empty"
          title="No weigh-ins yet"
          description="Weigh-ins logged at the check-in show here."
        />
      ) : (
        <TrendCard {...props} />
      )}
      <div style={smallGrid(props.narrow)}>
        <WeeklyCard {...props} />
        <WaistCard data={props.data} narrow={props.narrow} />
      </div>
      <LabCard {...props} />
    </Surface>
  );
}
