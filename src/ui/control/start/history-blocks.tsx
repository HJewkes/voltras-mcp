import { useEffect, useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { Carousel, CarouselSlide } from '@titan-design/react-ui';
import { LineChart } from '@titan-design/react-ui/line-chart';
import { SegmentedProgressBar } from '@titan-design/react-ui/workout';

import type { MusclePlanMuscleView } from '../../../dashboard/read-models/index.js';
import type { TodaysMuscle } from '../../../dashboard/read-models/todays-look.js';
import type { TodaysExercise } from '../../../dashboard/read-models/todays-workout.js';
import { TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';
import { fetchMusclePlan } from '../../../dashboard/spa/body/body-client';
import { muscleLabel } from '../../../dashboard/spa/body/body-model';
import { Line } from '../card-parts';
import { convertMass, type MassUnit } from '../../../dashboard/spa/live-page/mass';
import { Block } from './blocks';
import { count, dateText } from './start-model';

/** Two points are a comparison and not a trend. */
const MIN_WEEKS = 3;
const CHART_HEIGHT = 170;

/** One lift's chart at a time, in the plan's order. It moves only when the lifter moves it. */
export function TrendCarousel({
  exercises,
  displayUnit,
}: {
  exercises: readonly TodaysExercise[];
  displayUnit: MassUnit;
}): ReactElement {
  // A lift planned twice has one history.
  const lifts = [...new Map(exercises.map((lift) => [lift.exerciseId, lift])).values()];
  return (
    <Carousel label={LINES.trends.text} loop={false} testID="start-trends">
      {lifts.map((lift) => (
        <CarouselSlide key={lift.exerciseId} value={lift.exerciseId} label={lift.name}>
          <TrendBlock {...{ lift, displayUnit }} isSlide />
        </CarouselSlide>
      ))}
    </Carousel>
  );
}

export function TrendBlock({
  lift,
  displayUnit,
  isSlide = false,
}: {
  lift: Pick<TodaysExercise, 'name' | 'history'>;
  displayUnit: MassUnit;
  isSlide?: boolean;
}): ReactElement {
  const { weeks, isBarTotal } = lift.history;
  const title = fillSlots(LINES.trend.text, { name: lift.name });
  if (weeks.length < MIN_WEEKS) {
    const short = fillSlots(LINES.trendShort.text, { weeks: count(weeks.length, 'week') });
    return (
      <Block testID="start-trend" {...{ title, isSlide }}>
        <Line size={16} isDim>
          {weeks.length === 0 ? LINES.noTrend.text : short}
        </Line>
      </Block>
    );
  }
  return (
    <Block testID="start-trend" {...{ title, isSlide }}>
      <Line size={15} isDim>
        {(isBarTotal ? LINES.trendBar : LINES.trendOne).text}
      </Line>
      <WeeksChart {...{ title, weeks, displayUnit }} />
    </Block>
  );
}

function WeeksChart({
  title,
  weeks,
  displayUnit,
}: {
  title: string;
  weeks: TodaysExercise['history']['weeks'];
  displayUnit: MassUnit;
}): ReactElement {
  const [width, setWidth] = useState(0);
  const points = weeks.map(({ startsAt, lbs }) => ({
    x: new Date(startsAt),
    y: convertMass(lbs, displayUnit),
  }));
  return (
    <View
      testID="weeks-chart"
      style={{ height: CHART_HEIGHT }}
      onLayout={(event) => setWidth(Math.floor(event.nativeEvent.layout.width))}
    >
      {width > 0 && (
        <LineChart
          width={width}
          height={CHART_HEIGHT}
          unit={displayUnit === 'kg' ? 'kg' : 'lb'}
          size="compact"
          metricLabel={title}
          animate={false}
          xScale="time"
          formatX={(x) => dateText(localDate(new Date(x).toISOString()))}
          series={[{ id: 'load', label: LINES.trendLine.text, points }]}
        />
      )}
    </View>
  );
}

/** Today's muscles in the plan's week: sets done, today's, and the week's planned total. */
export function WeekBlock({ muscles }: { muscles: readonly TodaysMuscle[] }): ReactElement | null {
  const week = useMuscleWeek();
  const rows = muscles.flatMap(({ muscle, sets }) => {
    const row = week?.find((other) => other.muscle === muscle);
    return row === undefined ? [] : [{ ...row, today: sets }];
  });
  if (rows.length === 0) return null;
  return (
    <Block title={LINES.week.text} testID="start-week">
      {rows.map((row) => (
        <WeekRow key={row.muscle} row={row} />
      ))}
    </Block>
  );
}

function WeekRow({ row }: { row: MusclePlanMuscleView & { today: number } }): ReactElement {
  const { muscle, today, doneSetsThisWeek: done, plannedSetsThisWeek: planned } = row;
  const words = { done: String(done), today: String(today), planned: String(planned) };
  const later = Math.max(0, planned - done - today);
  const segments = [
    { key: 'done', weight: done },
    { key: 'today', weight: today },
    { key: 'later', weight: later },
  ].filter(({ weight }) => weight > 0);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Line size={16}>{muscleLabel(muscle)}</Line>
        <Line size={15} isDim>
          {fillSlots(LINES.weekRow.text, words)}
        </Line>
      </View>
      <SegmentedProgressBar segments={segments} value={done} height={8} />
    </View>
  );
}

function useMuscleWeek(): readonly MusclePlanMuscleView[] | null {
  const [week, setWeek] = useState<readonly MusclePlanMuscleView[] | null>(null);
  useEffect(() => {
    let isGone = false;
    fetchMusclePlan().then(
      (plan) => !isGone && setWeek(plan?.muscles ?? null),
      // The block is left out: nothing on the start screen waits for it.
      () => undefined,
    );
    return () => void (isGone = true);
  }, []);
  return week;
}
