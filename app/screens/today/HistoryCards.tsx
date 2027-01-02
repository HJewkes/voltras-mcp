import { Carousel, CarouselSlide, Metric, MetricGroup, space } from '@titan-design/react-ui';
import { LineChart } from '@titan-design/react-ui/line-chart';
import { useState } from 'react';
import { View } from 'react-native';
import { shortDate } from '../../../src/ui/planner/dates';
import { unitText } from '../../../src/ui/planner/load-words';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PastWorkout, TodayLift } from '../../../src/ui/planner/types';
import { useFrameSize } from '../../src/frame/sizes';
import { plural, trendOf } from './today-model';

/** Two points are a comparison and not a trend. */
const MIN_POINTS = 3;
const CHART_HEIGHT = 170;

/** titan keeps this much of the cards on both sides in view, which moves a card off its column. */
const CAROUSEL_SIDE = space.inset.md + space.inline.lg;

/** One lift's loads at a time, in the workout's order, as wide as the cards above it. */
export function TrendCards({ lifts }: { lifts: readonly TodayLift[] }) {
  // A lift planned twice has one history.
  const once = [...new Map(lifts.map((row) => [row.lift.exerciseId, row])).values()];
  // A single card has nothing beside it and no room kept for that.
  const side = once.length > 1 ? -CAROUSEL_SIDE : 0;
  return (
    <View style={{ overflow: 'hidden' }}>
      <View style={{ marginHorizontal: side }}>
        <Carousel label="Load over the last 12 weeks" loop={false} testID="trends">
          {once.map((row) => (
            <CarouselSlide
              key={row.lift.exerciseId}
              value={row.lift.exerciseId}
              label={row.lift.name}
            >
              <TrendCard row={row} />
            </CarouselSlide>
          ))}
        </Carousel>
      </View>
    </View>
  );
}

export function TrendCard({ row }: { row: Pick<TodayLift, 'lift' | 'recent'> }) {
  const { points, reads } = trendOf(row.recent);
  const title = `${row.lift.name}, last 12 weeks`;
  if (reads === null || points.length < MIN_POINTS) {
    const few = `Done ${plural(points.length, 'time')}. A trend needs ${MIN_POINTS}.`;
    return (
      <Panel title={title}>
        <Words isDim>{points.length === 0 ? 'No loads on record.' : few}</Words>
      </Panel>
    );
  }
  const unit = unitText({ reads });
  return (
    <Panel title={title}>
      <Words size={15} isDim>{`Top set each time, in ${unit}`}</Words>
      <LoadChart {...{ title, points, unit }} />
    </Panel>
  );
}

/** Noon here, so no time zone moves a day on the axis. */
const noon = (day: string): Date => new Date(`${day}T12:00:00`);
const pad = (n: number): string => String(n).padStart(2, '0');
function axisDate(x: number | Date): string {
  const at = new Date(x);
  return shortDate(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`);
}

function LoadChart(props: {
  title: string;
  points: readonly { on: string; lbs: number }[];
  unit: string;
}) {
  const { title, points, unit } = props;
  const [width, setWidth] = useState(0);
  const series = [
    { id: 'load', label: 'Load', points: points.map(({ on, lbs }) => ({ x: noon(on), y: lbs })) },
  ];
  return (
    <View
      style={{ height: CHART_HEIGHT }}
      onLayout={({ nativeEvent }) => setWidth(Math.floor(nativeEvent.layout.width))}
    >
      {width > 0 && (
        <LineChart
          {...{ series, width, unit }}
          height={CHART_HEIGHT}
          size="compact"
          metricLabel={title}
          animate={false}
          showLegend={false}
          xScale="time"
          formatX={axisDate}
        />
      )}
    </View>
  );
}

/** The same workout the time before. */
export function LastTimeCard({ name, last }: { name: string; last: PastWorkout | null }) {
  const size = useFrameSize() === 'phone' ? 'sm' : 'md';
  const title = `${name} last time`;
  if (last === null) {
    return (
      <Panel title={title}>
        <Words isDim>Not done yet.</Words>
      </Panel>
    );
  }
  return (
    <Panel title={title}>
      <Words size={17}>{shortDate(last.on)}</Words>
      <MetricGroup>
        <Metric align="start" size={size} label="Sets" value={String(last.sets)} />
        <Metric align="start" size={size} label="Reps" value={String(last.reps)} />
        {last.liftedLbs !== null && (
          <Metric
            {...{ align: 'start', size, label: 'Total', unit: 'lb' }}
            value={Math.round(last.liftedLbs).toLocaleString('en-US')}
          />
        )}
      </MetricGroup>
      {last.liftedLbs === null && (
        <Words size={15} isDim>
          Total not known: a set has no load on record.
        </Words>
      )}
    </Panel>
  );
}
