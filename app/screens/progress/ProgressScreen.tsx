import type { ReactElement, ReactNode } from 'react';
import { View } from 'react-native';
import { dayDate } from '../../../src/ui/planner/dates';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useRuntime } from '../../src/engine/AppEngine';
import { ListAndDetail, Screen } from '../../src/frame/Screen';
import type { ProgressPart, ProgressRoute } from '../../src/frame/routes';
import { useFrameSize } from '../../src/frame/sizes';
import { SyncRow } from '../sync/SyncRow';
import { useListNote } from '../sync/use-sync';
import { CalendarPage, MonthCard } from './CalendarPage';
import { GoalsPage } from './GoalsPage';
import { LiftBesideList, LiftPage } from './LiftPage';
import { MusclesPage } from './MusclesPage';
import { PART_NAMES, PartCard, PartList } from './PartList';
import { PastWorkoutPage, useSessionId } from './PastWorkoutPage';
import { RecordsPage } from './RecordsPage';
import { WeightPage } from './WeightPage';

const PRACTICE_NOTE = 'With practice workouts.';
const LIST_WIDTH = { wide: 290, tall: 230 };

/** Looking back. An iPhone opens one thing at a time; an iPad keeps the list beside it. */
export function ProgressScreen({ route }: { route: ProgressRoute }): ReactElement {
  const isPhone = useFrameSize() === 'phone';
  const note = useListNote();
  const hasPractice = useRuntime()?.practice != null;
  const notes = [hasPractice ? PRACTICE_NOTE : null, note].filter((one) => one !== null);
  const top = notes.length === 0 ? undefined : <Words isDim>{notes.join(' ')}</Words>;
  if (isPhone) return <PhoneProgress route={route} top={top} />;
  return (
    <ListAndDetail
      title="Progress"
      isOpen={route.at !== 'list'}
      listWidth={LIST_WIDTH}
      top={top}
      list={
        <View>
          <PartList picked={partOf(route)} />
          <SyncRow />
        </View>
      }
      detail={<Detail route={route} />}
    />
  );
}

/** The row to mark beside the page. */
function partOf({ at }: ProgressRoute): ProgressPart {
  if (at === 'lift') return 'records';
  return at === 'list' || at === 'workout' ? 'calendar' : at;
}

function Detail({ route }: { route: ProgressRoute }): ReactElement {
  switch (route.at) {
    case 'lift':
      return <LiftBesideList key={route.exerciseId} exerciseId={route.exerciseId} />;
    case 'workout':
      return <PastWorkoutPage key={route.sessionId} sessionId={route.sessionId} hasHead />;
    case 'list':
      return <CalendarPage />;
    default:
      return <PartPage part={route.at} />;
  }
}

function PartPage({ part }: { part: ProgressPart }): ReactElement {
  switch (part) {
    case 'calendar':
      return <CalendarPage />;
    case 'records':
      return <RecordsPage />;
    case 'muscles':
      return <MusclesPage />;
    case 'goals':
      return <GoalsPage />;
    case 'weight':
      return <WeightPage />;
  }
}

function PhoneProgress({ route, top }: { route: ProgressRoute; top: ReactNode }): ReactElement {
  switch (route.at) {
    case 'list':
      return (
        <Screen title="Progress" top={top}>
          <MonthCard />
          <PartCard />
          <Panel gap={0}>
            <SyncRow />
          </Panel>
        </Screen>
      );
    case 'lift':
      return <PhoneLift key={route.exerciseId} exerciseId={route.exerciseId} />;
    case 'workout':
      return <PhoneWorkout key={route.sessionId} sessionId={route.sessionId} />;
    default:
      return (
        <Screen title={PART_NAMES[route.at]}>
          <PartPage part={route.at} />
        </Screen>
      );
  }
}

function PhoneLift({ exerciseId }: { exerciseId: string }): ReactElement {
  const look = usePlanner({ page: 'lift', exerciseId });
  return (
    <Screen title={look.kind === 'found' ? look.view.record.lift.name : 'Lift'}>
      <LiftPage exerciseId={exerciseId} />
    </Screen>
  );
}

function PhoneWorkout({ sessionId: asked }: { sessionId: string }): ReactElement {
  const sessionId = useSessionId(asked);
  const look = usePlanner({ page: 'past_workout', sessionId });
  const workout = look.kind === 'found' ? look.view.workout : null;
  return (
    <Screen
      title={workout?.name ?? 'Workout'}
      {...(workout === null ? {} : { sub: dayDate(workout.on) })}
    >
      <PastWorkoutPage sessionId={sessionId} />
    </Screen>
  );
}
