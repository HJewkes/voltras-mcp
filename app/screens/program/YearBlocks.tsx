import { Act } from '../../../src/ui/planner/parts/Act';
import { Between, Wrap } from './Layout';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { WeekStrip } from '../../../src/ui/planner/parts/WeekStrip';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockSummary, BlockView, ProgramView } from '../../../src/ui/planner/types';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { toBlock, toWorkout, weekNow } from './places';
import { Waiting } from './Waiting';
import { isNumbered, weekCells } from './week-cells';
import { WeekRow } from './WeekRow';
import { blockDates, goalText, plural, weekName, weekTag } from './words';

/** This block and the next as cards, then the finished ones, newest first. */
export function YearBlocks({ blocks }: Pick<ProgramView, 'blocks'>) {
  const open = blocks.filter(({ status }) => status !== 'done');
  const done = blocks.filter(({ status }) => status === 'done').reverse();
  return (
    <>
      {blocks.length === 0 && <Words isDim>No blocks yet.</Words>}
      {open.map((block) => (
        <BlockCard key={block.blockId} block={block} />
      ))}
      {done.length > 0 && (
        <Panel title="Finished" gap={0}>
          {done.map((block, i) => (
            <DoneRow key={block.blockId} block={block} isLast={i === done.length - 1} />
          ))}
        </Panel>
      )}
    </>
  );
}

function DoneRow({ block, isLast }: { block: BlockSummary; isLast: boolean }) {
  const { go } = useNavigation();
  return (
    <Row label={block.name} isLast={isLast} onPress={() => go(toBlock(block.blockId))}>
      <Words isBold size={17}>
        {block.name}
      </Words>
      <Words isDim size={15}>{`${goalText(block)}. ${blockDates(block)}`}</Words>
    </Row>
  );
}

function BlockCard({ block }: { block: BlockSummary }) {
  const look = usePlanner({ page: 'block', blockId: block.blockId });
  const { go } = useNavigation();
  if (look.kind !== 'found') return <Waiting look={look} what={block.name} />;
  const { view } = look;
  const open = () => go(toBlock(block.blockId));
  if (!isNumbered(view)) return <BreakCard view={view} onOpen={open} />;
  const days = view.weeks[0]?.days.length;
  const split = days === undefined ? 'No days yet' : `${plural(days, 'day')} a week`;
  const isNow = block.status === 'now';
  const dates = blockDates(block);
  // A block the lifter has not named is called after its goal.
  const isSaid = goalText(block) === block.name;
  return (
    <Panel {...(isNow ? { tone: 'brand' } : {})} gap={4}>
      <Row label={block.name} isLast onPress={open}>
        <Words isTitle size={17}>
          {block.name}
        </Words>
        <Words isDim size={15}>
          {isSaid ? dates : `${goalText(block)}. ${dates}`}
        </Words>
        <Words isDim size={15}>
          {split}
        </Words>
      </Row>
      {isNow &&
        weekCells(view).map((week) => (
          <WeekRow key={week.weekId} week={week} onOpen={(dayId) => go(toWorkout(dayId))} />
        ))}
    </Panel>
  );
}

/** The weeks around a break have no number, so the year shows only the one it is. */
function BreakCard({ view, onOpen }: { view: BlockView; onOpen: () => void }) {
  const { go } = useNavigation();
  const week = weekNow(view);
  const tag = week === undefined ? null : weekTag(week);
  const dates = (
    <Words isDim size={15}>
      {blockDates(view.block)}
    </Words>
  );
  return (
    <Panel tone="brand" title={view.block.name} side={dates}>
      {week !== undefined && (
        <Between>
          <Words isTitle size={17}>
            {weekName(week)}
          </Words>
          {tag !== null && <Tag>{tag}</Tag>}
        </Between>
      )}
      {week !== undefined && week.kind !== 'away' && (
        <WeekStrip week={week} today={view.today} onOpen={({ dayId }) => go(toWorkout(dayId))} />
      )}
      <Wrap>
        <Act onPress={onOpen}>See the block</Act>
      </Wrap>
    </Panel>
  );
}
