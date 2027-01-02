import { useState } from 'react';
import { View } from 'react-native';
import { dayDate } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Words } from '../../../src/ui/planner/parts/Words';
import { YearBar } from '../../../src/ui/planner/parts/YearBar';
import type { BlockSummary, BlockView, PlanWeek, ProgramView } from '../../../src/ui/planner/types';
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
  const blockId = useBlockId(route, program.kind === 'found' ? program.view.blocks : []);
  const look = usePlanner({ page: 'block', blockId: blockId ?? NOTHING });
  const shown = look.kind === 'found' ? openIn(look.view, route) : null;
  const dayId = route.at === 'workout' ? route.dayId : isWide ? shown?.day?.dayId : undefined;

  const head = { title: 'Program', action: <BuildLink />, onBack: null };
  const bar = <Year look={program} picked={blockId} />;
  const name = look.kind === 'found' ? <BlockName block={look.view.block} /> : null;
  const isEmpty = program.kind === 'found' && program.view.blocks.length === 0;
  const weeks = isEmpty ? (
    <Words isDim>No blocks yet.</Words>
  ) : program.kind === 'failed' ? null : (
    <Weeks look={look} week={shown?.week} dayId={dayId} />
  );
  if (!isWide && route.at !== 'workout') {
    const top = (
      <View style={{ gap: 8 }}>
        {bar}
        {name}
      </View>
    );
    return (
      <Screen {...head} top={top}>
        {weeks}
      </Screen>
    );
  }
  const picker =
    !isWide && look.kind === 'found' && shown?.week !== undefined ? (
      <WeekPicker view={look.view} week={shown.week} dayId={dayId} />
    ) : null;
  return (
    <ListAndDetail
      {...head}
      top={bar}
      listTop={picker === null ? name : null}
      list={picker ?? weeks}
      detail={dayId === undefined ? null : <Workout dayId={dayId} isBesideWeek={isWide} />}
      isOpen={dayId !== undefined}
      listWidth={LIST_WIDTH}
    />
  );
}

function Year({ look, picked }: { look: PlannerLook<ProgramView>; picked: string | null }) {
  const { go } = useNavigation();
  if (look.kind !== 'found') return <Waiting look={look} what="Your plan" />;
  const { blocks, today } = look.view;
  return <YearBar {...{ blocks, today, picked }} onPick={(id) => go(toBlock(id))} />;
}

const BlockName = ({ block }: { block: BlockSummary }) => (
  <Heading title={block.name} sub={blockLine(block)} />
);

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

interface WeeksProps {
  look: PlannerLook<BlockView>;
  week: PlanWeek | undefined;
  dayId: string | undefined;
}
function Weeks({ look, week, dayId }: WeeksProps) {
  if (look.kind !== 'found') return <Waiting look={look} what="That block" />;
  const { view } = look;
  return (
    <BlockWeeks key={view.block.blockId} view={view} openWeekId={week?.weekId} openDayId={dayId} />
  );
}

/** Only sideways does the open week beside the workout have room for its sentence. */
function Workout({ dayId, isBesideWeek }: { dayId: string; isBesideWeek: boolean }) {
  const look = usePlanner({ page: 'workout', dayId });
  if (look.kind !== 'found') return <Waiting look={look} what="That workout" />;
  const { day, done } = look.view;
  return (
    <>
      <Heading title={day.name} sub={dayLine(day, done)} />
      <WorkoutDetail view={look.view} isBesideWeek={isBesideWeek} />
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
