import { Pressable, View } from 'react-native';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Between, Wrap } from './Layout';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { WeekStrip } from '../../../src/ui/planner/parts/WeekStrip';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockView, PlanWeek } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { OpenHere } from '../../src/frame/Scroller';
import { useFrameSize } from '../../src/frame/sizes';
import { BlockResult } from './BlockResult';
import { DayCard } from './DayCard';
import { toWeek, toWorkout, weekNow } from './places';
import { weekLine, weekName, weekTag } from './words';

interface BlockWeeksProps {
  view: BlockView;
  /** Opened in place, on an iPad. */
  openWeekId?: string | undefined;
  openDayId?: string | undefined;
}

/** A block's weeks, one under the other. */
export function BlockWeeks({ view, openWeekId, openDayId }: BlockWeeksProps) {
  const { go } = useNavigation();
  return (
    <>
      {view.result !== null && <BlockResult result={view.result} />}
      {view.block.status === 'next' && (
        <Wrap>
          <Act onPress={() => go({ screen: 'build', at: 'questions' })}>Change this block</Act>
        </Wrap>
      )}
      {view.weeks.length === 0 && <Words isDim>No weeks planned.</Words>}
      {view.weeks.map((week, i) => {
        const isOpen = week.weekId === openWeekId;
        return (
          <OpenHere key={week.weekId} isOn={isOpen && i > 0}>
            <WeekPanel view={view} week={week} isOpen={isOpen} openDayId={openDayId} />
          </OpenHere>
        );
      })}
    </>
  );
}

interface WeekPanelProps {
  view: BlockView;
  week: PlanWeek;
  isOpen: boolean;
  openDayId: string | undefined;
}
function WeekPanel({ view, week, isOpen, openDayId }: WeekPanelProps) {
  const { go } = useNavigation();
  const isNow = weekNow(view) === week;
  const isPhone = useFrameSize() === 'phone';
  const tone = isNow ? ({ tone: 'brand' } as const) : {};
  const head = <WeekHead week={week} isNow={isNow} />;
  if (week.kind === 'away') return <Panel {...tone}>{head}</Panel>;
  return (
    <Panel {...tone}>
      <Pressable
        onPress={() => go(toWeek(view.block.blockId, week.weekId))}
        accessibilityRole="button"
        accessibilityLabel={`${weekName(week)} of ${view.block.name}`}
        style={isPhone ? { minHeight: 44, justifyContent: 'center' } : {}}
      >
        {head}
      </Pressable>
      {isOpen ? (
        <WeekDetail week={week} openDayId={openDayId} />
      ) : (
        <WeekStrip week={week} today={view.today} onOpen={({ dayId }) => go(toWorkout(dayId))} />
      )}
    </Panel>
  );
}

function WeekHead({ week, isNow }: { week: PlanWeek; isNow: boolean }) {
  const tag = weekTag(week);
  return (
    <Between>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Words isTitle size={17}>
          {weekName(week)}
        </Words>
        {isNow && <Tag tone="brand">this week</Tag>}
        {tag !== null && <Tag>{tag}</Tag>}
      </View>
      <Words isDim size={15}>
        {weekLine(week)}
      </Words>
    </Between>
  );
}

const MUSCLES_NAMED = 5;
/** A week's note, what it trains, and a card for each workout. */
export function WeekDetail({
  week,
  openDayId,
}: {
  week: PlanWeek;
  openDayId?: string | undefined;
}) {
  const { go } = useNavigation();
  const muscles = week.muscles
    .slice(0, MUSCLES_NAMED)
    .flatMap(({ muscle, planned }) =>
      planned === null ? [] : `${MUSCLE_WORDS[muscle]} ${planned}`,
    );
  return (
    <View style={{ gap: 12 }}>
      {week.note !== null && <Words>{week.note.text}</Words>}
      {muscles.length > 0 && <Words isDim size={15}>{`${muscles.join(', ')} sets`}</Words>}
      <View style={{ gap: 10 }}>
        {week.days.map((day) => (
          <DayCard
            key={day.dayId}
            day={day}
            isPicked={day.dayId === openDayId}
            onOpen={() => go(toWorkout(day.dayId))}
          />
        ))}
      </View>
    </View>
  );
}
