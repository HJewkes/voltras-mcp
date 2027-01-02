import { type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Metric, MetricGroup, Surface } from '@titan-design/react-ui';
import { BodyMap } from '@titan-design/react-ui/bodymap';

import type { LastTime, TodaysMuscle } from '../../../dashboard/read-models/todays-look.js';
import type { TodaysExercise } from '../../../dashboard/read-models/todays-workout.js';
import { TODAY_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../coach-copy/fill.js';
import { localDate } from '../../../analytics/training-days.js';
import { muscleGroupOf, muscleLabel } from '../../../dashboard/spa/body/body-model';
import { HEADING, Line } from '../card-parts';
import { formatMass, type MassUnit } from '../../../dashboard/spa/live-page/mass';
import { useIsPhoneViewport } from '../../../dashboard/spa/use-viewport';
import { count, dateText, loadNote } from './start-model';

export function Block({
  title,
  testID,
  isSlide = false,
  children,
}: {
  title: string;
  testID: string;
  /** As tall as the tallest card beside it. */
  isSlide?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <Surface
      raise={1}
      testID={testID}
      style={{ padding: 16, gap: 10, borderRadius: 12, ...(isSlide ? { flexGrow: 1 } : {}) }}
    >
      <Line size={17} weight="700" font={HEADING}>
        {title}
      </Line>
      {children}
    </Surface>
  );
}

/** Every lift and how its load moved. Lifts with nothing to compare are named, not left out. */
export function ChangedBlock({
  exercises,
  displayUnit,
}: {
  exercises: readonly TodaysExercise[];
  displayUnit: MassUnit;
}): ReactElement {
  const rows = exercises.flatMap((exercise) => {
    const note = loadNote(exercise, displayUnit);
    return note === null ? [] : [{ order: exercise.order, name: exercise.name, note }];
  });
  const unknown = exercises.filter((exercise) => loadNote(exercise, displayUnit) === null);
  return (
    <Block title={LINES.changed.text} testID="start-changed">
      {rows.map(({ order, name, note }) => (
        <View
          key={order}
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            columnGap: 12,
          }}
        >
          <Line size={17}>{name}</Line>
          <Line size={17} weight="700">
            {note}
          </Line>
        </View>
      ))}
      {unknown.length > 0 && (
        <Line size={16} isDim>
          {fillSlots(LINES.notLogged.text, { names: unknown.map(({ name }) => name).join(', ') })}
        </Line>
      )}
    </Block>
  );
}

/** The date and totals of a workout, or of one lift, last time. */
export function LastTimeBlock({
  title,
  none,
  last,
  displayUnit,
}: {
  title: string;
  /** What to say when there is no last time. */
  none: string;
  last: LastTime | null;
  displayUnit: MassUnit;
}): ReactElement {
  const isPhone = useIsPhoneViewport();
  if (last === null) {
    return (
      <Block title={title} testID="start-last-time">
        <Line size={16} isDim>
          {none}
        </Line>
      </Block>
    );
  }
  const { value, unit } = formatMass(last.volumeLbs ?? 0, displayUnit);
  const metric = {
    align: 'start',
    valueStyle: { fontFamily: HEADING },
    // A five-digit total runs into its neighbour on a phone at the larger size.
    size: isPhone ? 'sm' : 'md',
  } as const;
  return (
    <Block title={title} testID="start-last-time">
      <Line size={17}>{dateText(localDate(last.startedAt))}</Line>
      <MetricGroup>
        <Metric label="Sets" value={String(last.sets)} {...metric} />
        <Metric label="Reps" value={String(last.reps)} {...metric} />
        {last.volumeLbs !== null && (
          <Metric
            label="Total"
            value={Math.round(value).toLocaleString('en-US')}
            unit={unit === 'kg' ? 'kg' : 'lb'}
            {...metric}
          />
        )}
      </MetricGroup>
      {last.leftOutSets > 0 && (
        <Line size={15} isDim>
          {fillSlots(LINES.leftOut.text, { sets: count(last.leftOutSets, 'set') })}
        </Line>
      )}
    </Block>
  );
}

/** The face each muscle is seen best on. The others are on the front. */
const ON_THE_BACK: ReadonlySet<string> = new Set([
  'triceps',
  'lats',
  'upper_back',
  'rear_delts',
  'hamstrings',
  'glutes',
  'calves',
]);
const FIGURE_WIDTH = 157;

/** The muscles the lifts target, on the body page's figure. One colour: it says which, not how much. */
export function MusclesBlock({
  muscles,
}: {
  muscles: readonly TodaysMuscle[];
}): ReactElement | null {
  if (muscles.length === 0) return null;
  const words = muscles.map(({ muscle, sets }) => `${muscleLabel(muscle)} ${count(sets, 'set')}`);
  return (
    <Block title={LINES.muscles.text} testID="start-muscles">
      <Line size={17}>{words.join(', ')}</Line>
      {/* titan's labels count the week's sets, and these are today's. */}
      <View
        aria-hidden
        style={{ flexDirection: 'row', justifyContent: 'center', gap: 12, pointerEvents: 'none' }}
      >
        {(['front', 'back'] as const).map((view) => (
          <Figure key={view} {...{ muscles, view }} />
        ))}
      </View>
    </Block>
  );
}

/** One face of the figure, left out when nothing on it is trained today. */
function Figure({
  muscles,
  view,
}: {
  muscles: readonly TodaysMuscle[];
  view: 'front' | 'back';
}): ReactElement | null {
  const data = muscles.flatMap(({ muscle, sets }) => {
    const muscleGroup = muscleGroupOf(muscle);
    if (muscleGroup === null || ON_THE_BACK.has(muscle) !== (view === 'back')) return [];
    return [{ muscleGroup, intensity: 0.8, volumeStatus: 'ontrack' as const, weeklySets: sets }];
  });
  if (data.length === 0) return null;
  return <BodyMap {...{ data, view }} size="phone" style={{ width: FIGURE_WIDTH }} />;
}
