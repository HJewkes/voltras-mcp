// The drafted block: one week at a time on a phone, every week in one table on an iPad.

import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';
import { dayDate } from '../../../src/ui/planner/dates';
import { loadText, unitText } from '../../../src/ui/planner/load-words';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { sharedReason, shortReason } from '../../../src/ui/planner/reason-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Cells } from '../../../src/ui/planner/parts/Cells';
import { LiftRow } from '../../../src/ui/planner/parts/LiftRow';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DraftDayView, DraftLiftView, DraftView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { LiftSheet } from './LiftSheet';
import { Gaps, hasFailed, Needs, NotSaved } from './Notices';
import { useAnswer } from './use-answer';
import {
  dateRange,
  doseWords,
  hasNeeds,
  numberIn,
  SAY_ATTACHMENTS,
  throughWeeks,
  withoutNeeds,
  type LiftInWeek,
  type Spot,
} from './words';

const t = getSemanticColors('dark');

interface DraftProps {
  draft: DraftView;
  /** Ask once, above the weeks, for what the lifts need, and not on each lift. */
  asksOnce: boolean;
}
export function Draft({ draft, asksOnce }: DraftProps) {
  const isPhone = useFrameSize() === 'phone';
  const { go } = useNavigation();
  const answering = useAnswer();
  const [spot, setSpot] = useState<Spot | null>(null);
  const approve = (
    <Act
      tone="main"
      isWide={isPhone}
      isDisabled={draft.blockedBy !== null}
      onPress={() =>
        answering.give({ kind: 'approve_draft' }, () => go({ screen: 'program', at: 'year' }))
      }
    >
      Use this block
    </Act>
  );
  const isFailureHere = spot === null && hasFailed(answering);
  const footer = (isPhone || isFailureHere) && (
    <>
      {isFailureHere && <NotSaved answering={answering} />}
      {isPhone && approve}
    </>
  );
  const sub = `${dateRange(draft)}. Tap a lift to change it.`;
  const shown = asksOnce ? withoutNeeds(draft) : draft;
  return (
    <Screen
      title={draft.name}
      sub={sub}
      {...(!isPhone && { action: approve })}
      footer={footer || null}
    >
      <Blocked
        draft={draft}
        isAsking={asksOnce && hasNeeds(draft)}
        onAnswer={() => go({ screen: 'build', at: 'questions' })}
      />
      {isPhone ? (
        <ByWeek draft={shown} onOpen={setSpot} />
      ) : (
        <BlockTable draft={shown} onOpen={setSpot} />
      )}
      <Gaps gaps={draft.gaps} />
      <BusiestWeek busiest={draft.busiestWeek} />
      {spot !== null && (
        <LiftSheet
          through={throughWeeks(draft, spot)}
          answering={answering}
          onClose={() => setSpot(null)}
        />
      )}
    </Screen>
  );
}

interface BlockedProps {
  draft: DraftView;
  isAsking: boolean;
  onAnswer: () => void;
}
/** What the rules were not told, and why the block cannot be used yet. */
function Blocked({ draft, isAsking, onAnswer }: BlockedProps) {
  const { blockedBy, unknowns } = draft;
  const isAvoidSaid = blockedBy?.code === 'avoid_not_asked';
  const unsaid = unknowns.filter(({ field }) => !(isAvoidSaid && field === 'avoid'));
  const isWarning = blockedBy !== null || unsaid.length > 0;
  if (!isWarning && !isAsking) return null;
  return (
    <Panel {...(isWarning && { tone: 'warning' })}>
      {unsaid.map(({ field, text }) => (
        <Words key={field}>{text}</Words>
      ))}
      {blockedBy !== null && <Words isBold>{blockedBy.text}</Words>}
      {isAsking && <Words>{SAY_ATTACHMENTS}</Words>}
      <View style={{ flexDirection: 'row' }}>
        <Act onPress={onAnswer}>Go to the questions</Act>
      </View>
    </Panel>
  );
}

/** Shows whether a priority worked. */
function BusiestWeek({ busiest }: { busiest: DraftView['busiestWeek'] }) {
  const { index, muscles } = busiest;
  if (muscles.length === 0) return null;
  return (
    <Panel title={`Sets in week ${index}`}>
      <Words>
        {muscles.map(({ muscle, sets }) => `${MUSCLE_WORDS[muscle]} ${sets}`).join(', ')}
      </Words>
    </Panel>
  );
}

function ChangedMark({ lift }: { lift: DraftLiftView }) {
  if (!lift.isChanged) return null;
  return (
    <View style={{ flexDirection: 'row' }}>
      <Tag tone="brand">You changed this</Tag>
    </View>
  );
}

interface WeeksProps {
  draft: DraftView;
  onOpen: (spot: Spot) => void;
}

// --- one week at a time ---

function ByWeek({ draft, onOpen }: WeeksProps) {
  const [at, setAt] = useState(0);
  const week = draft.weeks[at];
  const options = draft.weeks.map(({ index, isEasy }, i) => ({
    value: i,
    label: String(index),
    spoken: `Week ${index}${isEasy ? ', easy' : ''}`,
    ...(isEasy && { note: 'easy' }),
  }));
  const lifts = week?.days.flatMap((day) => day.lifts) ?? [];
  const shared = sharedReason(lifts);
  const line = lifts.some(isFromLastBlock) ? 'Weights are from your last block.' : shared;
  return (
    <>
      <Cells label="Week" hasLabel options={options} value={[at]} onPick={setAt} />
      {line !== null && <Words isDim>{line}</Words>}
      {week?.days.map((day, i) => (
        <Panel
          key={day.on}
          title={day.name}
          gap={0}
          side={
            <Words size={15} isDim>
              {dayDate(day.on)}
            </Words>
          }
        >
          {day.lifts.map((lift, index) => (
            <LiftRow
              key={lift.rowId}
              row={shared === null ? withoutSaidReason(lift) : { ...lift, reason: null }}
              isFirst={index === 0}
              onPress={() => onOpen({ day: i, index })}
            >
              <Needs lift={lift} />
              <ChangedMark lift={lift} />
            </LiftRow>
          ))}
        </Panel>
      ))}
    </>
  );
}

const isFromLastBlock = ({ reason }: DraftLiftView): boolean => reason?.code === 'load_last_block';

/** Leaves out a reason that the line above the days, or the mark on an edited lift, already says. */
function withoutSaidReason(lift: DraftLiftView): DraftLiftView {
  const isMarked = lift.isChanged && lift.reason?.code === 'you_changed';
  return isMarked || isFromLastBlock(lift) ? { ...lift, reason: null } : lift;
}

// --- the whole block at once ---

function BlockTable({ draft, onOpen }: WeeksProps) {
  const name = useFrameSize() === 'wide' ? 300 : 230;
  return (
    <>
      {draft.weeks[0]?.days.map((day, i) => (
        <DayTable key={day.on} {...{ draft, onOpen, day, i, name }} />
      ))}
      <Words size={15} isDim>
        Numbers marked ~ are estimates.
      </Words>
    </>
  );
}

interface DayTableProps extends WeeksProps {
  day: DraftDayView;
  i: number;
  name: number;
}
function DayTable({ draft, onOpen, day, i, name }: DayTableProps) {
  return (
    <Panel gap={0}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingBottom: 6 }}>
        <View style={{ width: name }}>
          <Words isTitle size={17}>
            {day.name}
          </Words>
        </View>
        {draft.weeks.map(({ index, isEasy }) => (
          <Cell key={index}>
            <Words size={13} isDim>
              {isEasy ? 'Easy' : `Wk ${index}`}
            </Words>
          </Cell>
        ))}
      </View>
      {day.lifts.map((lift, index) => (
        <TableRow
          key={lift.rowId}
          through={throughWeeks(draft, { day: i, index })}
          first={lift}
          name={name}
          onPress={() => onOpen({ day: i, index })}
        />
      ))}
    </Panel>
  );
}

function Cell({ children }: { children: ReactNode }) {
  return <View style={{ flex: 1, minWidth: 0, alignItems: 'center' }}>{children}</View>;
}

interface TableRowProps {
  through: readonly LiftInWeek[];
  first: DraftLiftView;
  name: number;
  onPress: () => void;
}
function TableRow({ through, first, name, onPress }: TableRowProps) {
  const hasNumbers = through.some(({ lift }) => numberIn(lift.load) !== null);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Change ${first.lift.name}`}
      style={{
        ...{ flexDirection: 'row', alignItems: 'center', minHeight: 58, paddingVertical: 6 },
        ...{ borderTopWidth: 1, borderColor: t['hairline-default'] },
      }}
    >
      <View style={{ width: name, paddingRight: 8, gap: 2 }}>
        <Words size={15} isBold>
          {first.lift.name}
        </Words>
        <Words size={14} isDim>
          {doseWords(first)}
        </Words>
        <Needs lift={first} />
        <ChangedMark lift={first} />
      </View>
      {hasNumbers ? (
        through.map((one, i) => <LoadCell key={one.week} lift={one.lift} before={through[i - 1]} />)
      ) : (
        <View style={{ flex: 1 }}>
          <Words size={15} isDim>
            {first.reason?.code === 'load_find_it'
              ? shortReason(first.reason)
              : sentence(loadText(first.load))}
          </Words>
        </View>
      )}
    </Pressable>
  );
}

const sentence = (words: string): string => `${words[0]?.toUpperCase()}${words.slice(1)}.`;

interface LoadCellProps {
  lift: DraftLiftView;
  /** The week before. What a number counts, and the sets, are said again only when they change. */
  before: LiftInWeek | undefined;
}
/** An estimate is dim and has a `~`, so it never looks like a settled load. */
function LoadCell({ lift, before }: LoadCellProps) {
  const load = numberIn(lift.load);
  const isEstimate = lift.load.kind === 'projected';
  const last = before && numberIn(before.lift.load);
  const isNewUnit = load !== null && (!last || unitText(last) !== unitText(load));
  const isNewDose = before !== undefined && doseWords(before.lift) !== doseWords(lift);
  return (
    <Cell>
      <Words
        size={load === null ? 13 : 16}
        isBold={load !== null && !isEstimate}
        isDim={load === null || isEstimate}
      >
        {load === null ? loadText(lift.load) : `${isEstimate ? '~' : ''}${load.lbs}`}
      </Words>
      {isNewUnit && (
        <Words size={13} isDim>
          {unitText(load)}
        </Words>
      )}
      {isNewDose && (
        <Words size={13} isDim>
          {doseWords(lift)}
        </Words>
      )}
    </Cell>
  );
}
