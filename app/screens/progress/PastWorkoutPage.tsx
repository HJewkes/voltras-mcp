import type { ReactElement } from 'react';
import { View } from 'react-native';
import { dayDate, shortDate } from '../../../src/ui/planner/dates';
import { lbsText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DoneSet, PastWorkout, PastWorkoutView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Between, Grid } from './layout';
import { Look } from './Look';
import { plural } from './words';

/** One workout as it was done. On an iPhone its name is the page's title. */
export function PastWorkoutPage({
  sessionId,
  hasHead = false,
}: {
  sessionId: string;
  hasHead?: boolean;
}): ReactElement {
  return (
    <Look query={{ page: 'past_workout', sessionId }} none="This workout is not on record.">
      {(view) => (
        <>
          {hasHead && <WorkoutHead {...view} />}
          <Totals {...view.workout} />
          <Grid min={250}>
            {view.workout.lifts.map(({ lift, sets }, i) => (
              <LiftCard key={`${lift.exerciseId}-${i}`} name={lift.name} sets={sets} />
            ))}
          </Grid>
          {!hasHead && <Turner {...view} />}
        </>
      )}
    </Look>
  );
}

function WorkoutHead(view: PastWorkoutView): ReactElement {
  return (
    <Between>
      <View>
        <Words isTitle size={22}>
          {view.workout.name}
        </Words>
        <Words isDim>{dayDate(view.workout.on)}</Words>
      </View>
      <Turner {...view} />
    </Between>
  );
}

/** The workouts before and after this one. */
function Turner({ before, after }: PastWorkoutView): ReactElement {
  const { go } = useNavigation();
  const open = (sessionId: string) => () => go({ screen: 'progress', at: 'workout', sessionId });
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      {before === null ? (
        <View />
      ) : (
        <Act onPress={open(before.sessionId)}>{`‹ ${shortDate(before.on)}`}</Act>
      )}
      {after !== null && <Act onPress={open(after.sessionId)}>{`${shortDate(after.on)} ›`}</Act>}
    </View>
  );
}

const withCommas = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',');

function Totals({ lifts, sets, reps, liftedLbs, minutes, isEasy }: PastWorkout): ReactElement {
  const totals = [
    { name: 'lifts', value: String(lifts.length) },
    { name: 'sets', value: String(sets) },
    { name: 'reps', value: String(reps) },
    { name: 'lifted', value: liftedLbs === null ? null : `${withCommas(liftedLbs)} lb` },
    { name: 'time', value: minutes === null ? null : `${minutes} min` },
  ];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 26, rowGap: 10 }}>
      {totals.map(({ name, value }) => (
        <View key={name} accessible accessibilityLabel={`${name}: ${value ?? 'not known'}`}>
          <Words isTitle size={20}>
            {value ?? 'Not known'}
          </Words>
          <Words isDim size={15}>
            {name}
          </Words>
        </View>
      ))}
      {isEasy && <Tag>easy week</Tag>}
    </View>
  );
}

const COLUMNS = { set: 1, load: 2.4, reps: 1 } as const;

function LiftCard({ name, sets }: { name: string; sets: readonly DoneSet[] }): ReactElement {
  return (
    <Panel title={name}>
      <SetCells isDim set="Set" load="Load" reps="Reps" />
      {sets.map(({ load, reps, repsLeft }, i) => (
        <View key={i} style={{ gap: 2 }}>
          <SetCells
            set={String(i + 1)}
            load={load === null ? 'not recorded' : lbsText(load)}
            reps={String(reps)}
          />
          {repsLeft !== null && <Words isDim size={15}>{`${plural(repsLeft, 'rep')} left`}</Words>}
        </View>
      ))}
    </Panel>
  );
}

function SetCells(props: {
  set: string;
  load: string;
  reps: string;
  isDim?: boolean;
}): ReactElement {
  const { isDim = false } = props;
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {(['set', 'load', 'reps'] as const).map((key) => (
        <View key={key} style={{ flex: COLUMNS[key], minWidth: 0 }}>
          <Words
            isDim={isDim || key === 'set'}
            isBold={!isDim && key !== 'set'}
            size={isDim ? 14 : 17}
          >
            {props[key]}
          </Words>
        </View>
      ))}
    </View>
  );
}
