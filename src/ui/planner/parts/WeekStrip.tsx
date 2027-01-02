import { type ReactElement } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { getSemanticColors, primitiveBreakpoints } from '@titan-design/react-ui';

import { addDays, dayDate, weekdayName } from '../dates';
import { shortWord } from '../short-names';
import type { DayStatus, PlanDay, PlanWeek } from '../types';
import { Words } from './Words';

const t = getSemanticColors('dark');
const EDGE: Record<DayStatus, string> = {
  done: t['status-success'],
  today: t['brand-primary'],
  missed: t['status-warning'],
  skipped: t['hairline-strong'],
  planned: t['hairline-strong'],
};
const DAYS = [0, 1, 2, 3, 4, 5, 6];

interface StripProps {
  week: Pick<PlanWeek, 'startsOn' | 'days'>;
  today: string;
  /** The day that is open beside the strip, or the free day that was picked. */
  picked?: string | null;
  onOpen?: (day: PlanDay) => void;
  /** While a workout is moved: only these days can be tapped. */
  freeDays?: readonly string[];
  onPickFree?: (on: string) => void;
}

/** Seven days of one week. titan's WeekRow names workouts and not days, so a move has no place. */
export function WeekStrip(props: StripProps): ReactElement {
  return (
    <View style={{ flexDirection: 'row', gap: 5 }}>
      {DAYS.map((n) => {
        const on = addDays(props.week.startsOn, n);
        return <DayTile key={on} on={on} {...props} />;
      })}
    </View>
  );
}

/** What a tap on the day does. `undefined`: nothing. */
function pressFor(on: string, day: PlanDay | undefined, props: StripProps) {
  const { freeDays, onPickFree, onOpen } = props;
  if (freeDays !== undefined) {
    return freeDays.includes(on) ? () => onPickFree?.(on) : undefined;
  }
  return day === undefined || onOpen === undefined ? undefined : () => onOpen(day);
}

/** A workout moved onto a skipped day stands there in its place. */
function dayOn(on: string, days: readonly PlanDay[]): PlanDay | undefined {
  const here = days.filter((one) => one.on === on);
  return here.find(({ status }) => status !== 'skipped') ?? here[0];
}

function DayTile({ on, ...props }: StripProps & { on: string }): ReactElement {
  const { week, today, picked, freeDays } = props;
  const isFree = freeDays?.includes(on) === true;
  const day = isFree ? undefined : dayOn(on, week.days);
  const press = pressFor(on, day, props);
  const empty = isFree ? 'Free' : 'Rest';
  const movedAway = week.days.find((one) => one.plannedOn === on && one.on !== on);
  const words =
    day === undefined
      ? movedAway
        ? `${movedAway.name} moved away`
        : empty
      : `${day.name}, ${day.status}`;
  const background =
    picked === on
      ? t['brand-primary-subtle']
      : day === undefined && !isFree
        ? 'transparent'
        : t['surface-raised'];
  return (
    <Pressable
      onPress={press}
      disabled={press === undefined}
      accessibilityRole={press === undefined ? 'text' : 'button'}
      accessibilityLabel={`${dayDate(on)}, ${words}`}
      style={{
        ...{ flex: 1, minWidth: 0, minHeight: 66, paddingBottom: 8, gap: 3 },
        ...{ alignItems: 'center', borderRadius: 8, overflow: 'hidden' },
        backgroundColor: background,
      }}
    >
      <View
        style={{
          ...{ alignSelf: 'stretch', height: 5, marginBottom: 3 },
          backgroundColor: day === undefined ? 'transparent' : EDGE[day.status],
        }}
      />
      <DayWords {...{ on, day, empty, isToday: on === today, hasMoved: movedAway !== undefined }} />
    </Pressable>
  );
}

const SAID: readonly DayStatus[] = ['done', 'missed', 'skipped'];
const wordFor = (status: DayStatus): string | null => (SAID.includes(status) ? status : null);
/** Seven names share a phone's width. */
const NAME_SIZE = { phone: 12, ipad: 14 };

function DayWords(props: {
  on: string;
  day: PlanDay | undefined;
  empty: string;
  isToday: boolean;
  /** A workout was planned here and is on another day now. */
  hasMoved: boolean;
}): ReactElement {
  const { on, day, empty, isToday, hasMoved } = props;
  const isPhone = useWindowDimensions().width < primitiveBreakpoints.sm;
  const said = day === undefined ? (hasMoved ? 'moved' : null) : wordFor(day.status);
  return (
    <>
      <Words size={13} isDim={!isToday} isBold={isToday} lines={1}>
        {isToday ? 'Today' : weekdayName(on).slice(0, 3)}
      </Words>
      <Words
        size={isPhone ? NAME_SIZE.phone : NAME_SIZE.ipad}
        isDim={day === undefined}
        isBold={day !== undefined}
        lines={1}
      >
        {day === undefined ? empty : shortWord(day.name)}
      </Words>
      {said !== null && (
        <Words size={11} isDim lines={1}>
          {said}
        </Words>
      )}
    </>
  );
}
