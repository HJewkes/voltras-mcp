import { getSemanticColors } from '@titan-design/react-ui';
import { Pressable, View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { LiftBadge, LiftRow } from '../../../src/ui/planner/parts/LiftRow';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { liftedFor, shortReason } from '../../../src/ui/planner/reason-words';
import type { TodayLift, TodayView, TodayWorkout } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { BigButton } from '../../../src/ui/live/BigButton';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { useWorkoutOpen } from '../workout/use-workout-open';
import { AnswerNote } from './AnswerNote';
import { LastTimeCard, TrendCards } from './HistoryCards';
import { Between, TwoColumns, Wrap } from './layout';
import { LiftRail, type OpenLift } from './LiftRail';
import { LiftStrip } from './LiftStrip';
import { MusclesCard } from './MusclesCard';
import { NewsCards } from './NewsCards';
import { isReasonOnCard, shortText, subOf } from './today-model';

const t = getSemanticColors('dark');
/** Leaves the page's title its room beside the note. */
const NOTE_WIDTH = 330;

interface WorkoutProps {
  view: TodayView;
  workout: TodayWorkout;
  onOpen: OpenLift;
}

export function WorkoutDay({ view, workout, onOpen }: WorkoutProps) {
  const size = useFrameSize();
  const head = { title: 'Today', sub: subOf(view), footer: <StartBar />, onBack: null };
  const actions = <DayActions workout={workout} />;
  const rows = { lifts: workout.lifts, isReasonOnCard: isReasonOnCard(view.news, workout.lifts) };
  const lastTime = <LastTimeCard name={workout.name} last={workout.lastTime} />;
  if (size === 'phone') {
    return (
      <Screen {...head}>
        <NewsCards news={view.news} />
        <LiftList {...rows} onOpen={onOpen} />
        {actions}
        <TrendCards lifts={workout.lifts} />
        <MusclesCard muscles={view.muscles} />
        {lastTime}
      </Screen>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: 'row', minHeight: 0 }}>
      <LiftRail {...{ workout, onOpen }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Screen {...head} action={actions}>
          <NewsCards news={view.news} />
          <TwoColumns
            isWide={size === 'wide'}
            left={
              <>
                <WhyCard {...rows} onOpen={onOpen} />
                {lastTime}
              </>
            }
            right={
              <>
                <MusclesCard muscles={view.muscles} />
                <TrendCards lifts={workout.lifts} />
              </>
            }
          />
        </Screen>
      </View>
    </View>
  );
}

/** Opens the workout and does nothing else: no answer is sent and no unit is touched. */
function StartBar() {
  const { go } = useNavigation();
  const isPhone = useFrameSize() === 'phone';
  const isOpen = useWorkoutOpen();
  return (
    <>
      <View style={{ flexDirection: 'row' }}>
        <BigButton
          label={isOpen ? 'Go to the workout' : 'Start workout'}
          tone="brand"
          height={isPhone ? 72 : 84}
          fontSize={isPhone ? 22 : 28}
          onPress={() => go({ screen: 'workout' })}
        />
      </View>
      <Words size={15} isDim>
        Starting puts no load on the units.
      </Words>
    </>
  );
}

interface RowsProps {
  lifts: readonly TodayLift[];
  /** The rows leave their reason off. */
  isReasonOnCard: boolean;
  onOpen: OpenLift;
}

const isByHand = ({ lift }: TodayLift): boolean => lift.freeWeight !== null;

function LiftList({ lifts, isReasonOnCard, onOpen }: RowsProps) {
  return (
    <View testID="lift-list">
      {lifts.map((row) => (
        <LiftRow
          key={row.rowId}
          row={isReasonOnCard ? { ...row, reason: null } : row}
          onPress={() => onOpen(row.rowId)}
        >
          {isByHand(row) && (
            <Words size={15} isDim>
              You log this one.
            </Words>
          )}
          <LiftStrip row={row} />
        </LiftRow>
      ))}
    </View>
  );
}

/** The rail beside it has the sets and loads, so this has the change and its reason. */
function WhyCard({ lifts, isReasonOnCard, onOpen }: RowsProps) {
  return (
    <Panel title="What changed and why" gap={0}>
      {lifts.map((row, i) => (
        <Pressable
          key={row.rowId}
          onPress={() => onOpen(row.rowId)}
          accessibilityRole="button"
          accessibilityLabel={row.lift.name}
          style={{
            ...{ paddingVertical: 10, gap: 3, borderColor: t['hairline-default'] },
            borderTopWidth: i === 0 ? 0 : 1,
          }}
        >
          <Between>
            <Words isBold size={17}>
              {row.lift.name}
            </Words>
            <LiftBadge row={row} />
          </Between>
          <WhyWords {...{ row, isReasonOnCard }} />
        </Pressable>
      ))}
    </Panel>
  );
}

function WhyWords({ row, isReasonOnCard }: { row: TodayLift; isReasonOnCard: boolean }) {
  const { reason, load } = row;
  const why = reason === null ? 'No reason on record.' : shortReason(reason, liftedFor(load));
  const words = [...(isReasonOnCard ? [] : [why]), ...(isByHand(row) ? ['You log this one.'] : [])];
  if (words.length === 0) return null;
  return (
    <Words size={15} isDim>
      {words.join(' ')}
    </Words>
  );
}

function DayActions({ workout }: { workout: TodayWorkout }) {
  const answer = usePlannerSend();
  const { go } = useNavigation();
  const { dayId, isShort, shortDrops } = workout;
  return (
    <View style={{ gap: 8, alignItems: 'flex-start' }}>
      <Wrap>
        {(isShort || shortDrops.length > 0) && (
          <Act onPress={() => void answer.send({ kind: 'short_today', dayId, isShort: !isShort })}>
            {isShort ? 'Back to the full day' : 'Short on time'}
          </Act>
        )}
        <Act onPress={() => go({ screen: 'program', at: 'workout', dayId })}>Move it</Act>
      </Wrap>
      {isShort && (
        <View style={{ maxWidth: NOTE_WIDTH }}>
          <Words size={15} isDim>
            {shortText(workout)}
          </Words>
        </View>
      )}
      <AnswerNote answer={answer} />
    </View>
  );
}
