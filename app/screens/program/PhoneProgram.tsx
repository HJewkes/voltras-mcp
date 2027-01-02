import { YearBar } from '../../../src/ui/planner/parts/YearBar';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import type { ProgramRoute } from '../../src/frame/routes';
import { Screen } from '../../src/frame/Screen';
import { BlockWeeks, WeekDetail } from './BlockWeeks';
import { BuildLink } from './BuildLink';
import { toBlock, toWeek } from './places';
import { Waiting } from './Waiting';
import { WorkoutDetail } from './WorkoutDetail';
import { YearBlocks } from './YearBlocks';
import { blockLine, dayLine, weekDates, weekName } from './words';

/** An iPhone goes one step deeper at a time: the year, a block, a week, a workout. */
export function PhoneProgram({ route }: { route: ProgramRoute }) {
  switch (route.at) {
    case 'year':
      return <YearPage />;
    case 'block':
      return <BlockPage blockId={route.blockId} />;
    case 'week':
      return <WeekPage blockId={route.blockId} weekId={route.weekId} />;
    case 'workout':
      return <WorkoutPage dayId={route.dayId} />;
  }
}

/** As many blocks as a phone has room to name. */
const ON_A_PHONE = 4;

function YearPage() {
  const look = usePlanner({ page: 'program' });
  const { go } = useNavigation();
  return (
    <Screen title="Program" action={<BuildLink />}>
      {look.kind === 'found' ? (
        <>
          <YearBar
            blocks={look.view.blocks.slice(-ON_A_PHONE)}
            today={look.view.today}
            onPick={(blockId) => go(toBlock(blockId))}
          />
          <YearBlocks blocks={look.view.blocks} />
        </>
      ) : (
        <Waiting look={look} what="Your plan" />
      )}
    </Screen>
  );
}

function BlockPage({ blockId }: { blockId: string }) {
  const look = usePlanner({ page: 'block', blockId });
  if (look.kind !== 'found') {
    return (
      <Screen title="Block">
        <Waiting look={look} what="That block" />
      </Screen>
    );
  }
  const { view } = look;
  return (
    <Screen title={view.block.name} sub={blockLine(view.block)}>
      <BlockWeeks view={view} />
    </Screen>
  );
}

function WeekPage({ blockId, weekId }: { blockId: string; weekId: string }) {
  const look = usePlanner({ page: 'block', blockId });
  const week =
    look.kind === 'found' ? look.view.weeks.find((one) => one.weekId === weekId) : undefined;
  if (look.kind !== 'found' || week === undefined) {
    const missing = look.kind === 'found' ? ({ kind: 'none' } as const) : look;
    return (
      <Screen title="Week">
        <Waiting look={missing} what="That week" />
      </Screen>
    );
  }
  return (
    <Screen title={weekName(week)} sub={`${look.view.block.name}. ${weekDates(week)}`}>
      <WeekDetail week={week} />
    </Screen>
  );
}

function WorkoutPage({ dayId }: { dayId: string }) {
  const look = usePlanner({ page: 'workout', dayId });
  const { go } = useNavigation();
  if (look.kind !== 'found') {
    return (
      <Screen title="Workout">
        <Waiting look={look} what="That workout" />
      </Screen>
    );
  }
  const { view } = look;
  const { block, week, day, done } = view;
  return (
    <Screen
      title={day.name}
      sub={dayLine(day, done)}
      onBack={() => go(toWeek(block.blockId, week.weekId))}
    >
      <WorkoutDetail view={view} />
    </Screen>
  );
}
