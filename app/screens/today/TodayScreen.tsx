import { Act } from '../../../src/ui/planner/parts/Act';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { TodayView } from '../../../src/ui/planner/types';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { TODAY, type TodayRoute } from '../../src/frame/routes';
import { Screen } from '../../src/frame/Screen';
import { Wrap } from './layout';
import { LiftSheet } from './LiftSheet';
import { DoneDay, RestDay } from './QuietDay';
import { pageOf, subOf } from './today-model';
import { WorkoutDay } from './WorkoutDay';

export function TodayScreen({ route }: { route: TodayRoute }) {
  const look = usePlanner({ page: 'today' });
  switch (look.kind) {
    case 'loading':
      return <Screen onBack={null} title="Today" />;
    case 'failed':
      return (
        <Screen onBack={null} title="Today">
          <Words size={17}>Your plan could not be read.</Words>
          <Wrap>
            <Act onPress={look.retry}>Try again</Act>
          </Wrap>
        </Screen>
      );
    case 'none':
      return (
        <Screen onBack={null} title="Today">
          <Words size={17}>There is nothing to show for today.</Words>
        </Screen>
      );
    case 'found':
      return <FoundDay view={look.view} route={route} />;
  }
}

function FoundDay({ view, route }: { view: TodayView; route: TodayRoute }) {
  const { go } = useNavigation();
  const page = pageOf(view);
  if (page.kind === 'workout') {
    const { workout } = page;
    // A short day or an old link can name a lift that is not there; then no sheet opens.
    const row =
      route.at === 'lift' ? workout.lifts.find(({ rowId }) => rowId === route.rowId) : undefined;
    return (
      <>
        <WorkoutDay
          {...{ view, workout }}
          onOpen={(rowId) => go({ screen: 'today', at: 'lift', rowId })}
        />
        {row !== undefined && (
          <LiftSheet
            key={row.lift.exerciseId}
            {...{ row, dayId: workout.dayId }}
            onClose={() => go(TODAY)}
          />
        )}
      </>
    );
  }
  return (
    <Screen onBack={null} title="Today" sub={subOf(view)}>
      {page.kind === 'done' ? <DoneDay view={view} day={page.day} /> : <RestDay view={view} />}
    </Screen>
  );
}
