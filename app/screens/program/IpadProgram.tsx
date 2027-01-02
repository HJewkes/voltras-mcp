import { useState } from 'react';
import { View } from 'react-native';
import { dayDate } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Words } from '../../../src/ui/planner/parts/Words';
import { YearBar } from '../../../src/ui/planner/parts/YearBar';
import type { BlockSummary, BlockView, PlanWeek } from '../../../src/ui/planner/types';
import { usePlanner, type PlannerLook } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import type { ProgramRoute } from '../../src/frame/routes';
import { ListAndDetail, Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { BlockWeeks } from './BlockWeeks';
import { BuildLink } from './BuildLink';
import { openIn, toBlock, toWorkout } from './places';
import { Waiting } from './Waiting';
import { WorkoutDetail } from './WorkoutDetail';
import { blockLine, dayLine, weekDates, weekName } from './words';

const LIST_WIDTH = { wide: 500, tall: 290 };
/** No id is empty, so the source answers `none` for it. */
const NOTHING = '';

/** An iPad keeps the year above, and the block beside the workout that is open. */
export function IpadProgram({ route }: { route: ProgramRoute }) {
  const isWide = useFrameSize() === 'wide';
  const program = usePlanner({ page: 'program' });
  const { go } = useNavigation();
  const blockId = useBlockId(route, program.kind === 'found' ? program.view.blocks : []);
  const look = usePlanner({ page: 'block', blockId: blockId ?? NOTHING });
  const shown = look.kind === 'found' ? openIn(look.view, route) : null;
  const dayId = route.at === 'workout' ? route.dayId : isWide ? shown?.day?.dayId : undefined;

  const head = { title: 'Program', action: <BuildLink />, onBack: null };
  const bar =
    program.kind === 'found' ? (
      <YearBar
        {...{ blocks: program.view.blocks, today: program.view.today, picked: blockId }}
        onPick={(id) => go(toBlock(id))}
      />
    ) : (
      <Waiting look={program} what="Your plan" />
    );
  const hasNoBlocks = program.kind === 'found' && blockId === null && route.at !== 'workout';
  const block = hasNoBlocks ? (
    <Words isDim>No blocks yet.</Words>
  ) : (
    <Block look={look} week={shown?.week} dayId={dayId} />
  );
  if (!isWide && route.at !== 'workout') {
    return (
      <Screen {...head}>
        {bar}
        {block}
      </Screen>
    );
  }
  const week = look.kind === 'found' ? shown?.week : undefined;
  return (
    <ListAndDetail
      {...head}
      top={bar}
      list={
        !isWide && look.kind === 'found' && week !== undefined ? (
          <WeekPicker view={look.view} week={week} dayId={dayId} />
        ) : (
          block
        )
      }
      detail={dayId === undefined ? null : <Workout dayId={dayId} />}
      isOpen={dayId !== undefined}
      listWidth={LIST_WIDTH}
    />
  );
}

/** The block a route is in. The last one stays while the next workout is read. */
function useBlockId(route: ProgramRoute, blocks: readonly BlockSummary[]): string | null {
  const dayId = route.at === 'workout' ? route.dayId : NOTHING;
  const workout = usePlanner({ page: 'workout', dayId });
  const [held, setHeld] = useState<string | null>(null);
  const first = blocks.find(({ status }) => status === 'now') ?? blocks.at(-1);
  const inRoute = 'blockId' in route ? route.blockId : null;
  const found = workout.kind === 'found' ? workout.view.block.blockId : null;
  const isReading = route.at === 'workout' && workout.kind === 'loading';
  const now = inRoute ?? found ?? (isReading ? held : (first?.blockId ?? null));
  if (now !== null && now !== held) setHeld(now);
  return now;
}

function Heading({ title, sub }: { title: string; sub: string }) {
  return (
    <View>
      <Words isTitle size={22}>
        {title}
      </Words>
      <Words isDim>{sub}</Words>
    </View>
  );
}

interface BlockProps {
  look: PlannerLook<BlockView>;
  week: PlanWeek | undefined;
  dayId: string | undefined;
}
function Block({ look, week, dayId }: BlockProps) {
  if (look.kind !== 'found') return <Waiting look={look} what="That block" />;
  const { block } = look.view;
  return (
    <>
      <Heading title={block.name} sub={blockLine(block)} />
      <BlockWeeks
        key={block.blockId}
        {...{ view: look.view, openWeekId: week?.weekId, openDayId: dayId }}
      />
    </>
  );
}

function Workout({ dayId }: { dayId: string }) {
  const look = usePlanner({ page: 'workout', dayId });
  if (look.kind !== 'found') return <Waiting look={look} what="That workout" />;
  const { day, done } = look.view;
  return (
    <>
      <Heading title={day.name} sub={dayLine(day, done)} />
      <WorkoutDetail view={look.view} />
    </>
  );
}

interface WeekPickerProps {
  view: BlockView;
  week: PlanWeek;
  dayId: string | undefined;
}
/** Upright there is no room for the block, so its open week stands beside the workout. */
function WeekPicker({ view, week, dayId }: WeekPickerProps) {
  const { go } = useNavigation();
  const { block } = view;
  return (
    <>
      <Act tone="quiet" onPress={() => go(toBlock(block.blockId))}>{`All of ${block.name}`}</Act>
      <Heading title={weekName(week)} sub={weekDates(week)} />
      <View>
        {week.days.map((day) => (
          <Row
            key={day.dayId}
            label={day.name}
            isPicked={day.dayId === dayId}
            onPress={() => go(toWorkout(day.dayId))}
          >
            <Words isBold size={17}>
              {day.name}
            </Words>
            <Words isDim size={15}>
              {day.on === null ? 'No day yet' : dayDate(day.on)}
            </Words>
          </Row>
        ))}
      </View>
    </>
  );
}
