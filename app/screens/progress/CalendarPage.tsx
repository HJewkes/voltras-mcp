import { getSemanticColors } from '@titan-design/react-ui';
import { useState, type ReactElement } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';
import { dayDate } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { CalendarView, PastWorkoutSummary } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Grid } from './layout';
import { Look } from './Look';
import { firstOfMonth, monthOf, type MonthDay } from './month';
import { monthName, plural, workoutText } from './words';

const t = getSemanticColors('dark');
const LAST_SHOWN = 8;
const CALENDAR = { page: 'calendar' } as const;
const NONE = 'No workouts yet.';

export function CalendarPage(): ReactElement {
  return (
    <Look query={CALENDAR} none={NONE}>
      {(view) => (
        <Grid min={360}>
          <Month {...view} />
          <LastWorkouts workouts={view.workouts.slice(0, LAST_SHOWN)} />
        </Grid>
      )}
    </Look>
  );
}

/** The month on its own, as the first page on an iPhone has it. */
export function MonthCard(): ReactElement {
  return (
    <Look query={CALENDAR} none={NONE}>
      {(view) => <Month {...view} />}
    </Look>
  );
}

function LastWorkouts({ workouts }: Pick<CalendarView, 'workouts'>): ReactElement {
  const { go } = useNavigation();
  return (
    <Panel title="Last workouts" gap={0}>
      {workouts.length === 0 && <Words size={17}>{NONE}</Words>}
      {workouts.map((one, i) => (
        <Row
          key={one.sessionId}
          label={`${one.name} on ${dayDate(one.on)}`}
          isLast={i === workouts.length - 1}
          onPress={() => go({ screen: 'progress', at: 'workout', sessionId: one.sessionId })}
        >
          <Words isBold size={17}>
            {one.name}
          </Words>
          <Words isDim size={15}>{`${dayDate(one.on)}. ${workoutText(one)}`}</Words>
        </Row>
      ))}
    </Panel>
  );
}

// --- one month; titan has no month calendar ---

const WEEK = [0, 1, 2, 3, 4, 5, 6];
const LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function Month({ today, workouts }: CalendarView): ReactElement {
  const [first, setFirst] = useState(() => firstOfMonth(today));
  const month = monthOf(first, today, workouts);
  const weeks = month.days.filter((_, i) => i % WEEK.length === 0).map(({ on }) => on);
  return (
    <Panel
      title={monthName(first)}
      side={
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <MonthButton label="Month before" sign="‹" to={month.before} onPick={setFirst} />
          <MonthButton label="Month after" sign="›" to={month.after} onPick={setFirst} />
        </View>
      }
    >
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: 'row', gap: 4 }}>
          {LETTERS.map((letter, i) => (
            <View key={i} style={{ flex: 1, alignItems: 'center' }}>
              <Words isDim size={14}>
                {letter}
              </Words>
            </View>
          ))}
        </View>
        {weeks.map((monday, row) => (
          <View key={monday} style={{ flexDirection: 'row', gap: 4 }}>
            {WEEK.map((n) => month.days[row * WEEK.length + n]!).map((day) => (
              <DayCell key={day.on} day={day} />
            ))}
          </View>
        ))}
      </View>
      <Words isDim size={15}>
        {plural(month.count, 'workout')}
      </Words>
    </Panel>
  );
}

function MonthButton(props: {
  label: string;
  sign: string;
  to: string | null;
  onPick: (first: string) => void;
}): ReactElement {
  const { label, sign, to, onPick } = props;
  return (
    <Act label={label} isDisabled={to === null} onPress={() => to !== null && onPick(to)}>
      {sign}
    </Act>
  );
}

const PART_LOOKS = {
  upper: { word: 'Upper', edge: t['brand-primary'] },
  lower: { word: 'Lower', edge: t['status-success'] },
  full: { word: 'Full', edge: t['brand-secondary'] },
} as const;

function lookOf({ part, name }: PastWorkoutSummary): { word: string; edge: string } {
  return part === null ? { word: name, edge: t['hairline-strong'] } : PART_LOOKS[part];
}

function DayCell({ day }: { day: MonthDay }): ReactElement {
  const { go } = useNavigation();
  const { on, isInMonth, isToday, workouts } = day;
  const [latest, ...more] = workouts;
  const box: ViewStyle = {
    ...{ flex: 1, minWidth: 0, height: 50, gap: 1, borderRadius: 8, overflow: 'hidden' },
    ...{ alignItems: 'center', justifyContent: 'center' },
    opacity: isInMonth ? 1 : 0.25,
    borderWidth: isToday ? 2 : 0,
    borderColor: t['text-primary'],
  };
  const number = String(Number(on.slice(-2)));
  if (latest === undefined) {
    return (
      <View style={box} accessible accessibilityLabel={`${dayDate(on)}${isToday ? ', today' : ''}`}>
        <Words isDim size={15}>
          {number}
        </Words>
      </View>
    );
  }
  const { word, edge } = lookOf(latest);
  const text = more.length === 0 ? word : `${workouts.length} done`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${workouts.map(({ name }) => name).join(' and ')}, ${dayDate(on)}`}
      onPress={() => go({ screen: 'progress', at: 'workout', sessionId: latest.sessionId })}
      style={{ ...box, backgroundColor: t['surface-raised'] }}
    >
      <View
        style={{
          ...{ position: 'absolute', top: 0, left: 0, right: 0, height: 4 },
          backgroundColor: edge,
        }}
      />
      <Words isBold size={15}>
        {number}
      </Words>
      <Words isDim size={12} lines={1}>
        {text}
      </Words>
    </Pressable>
  );
}
