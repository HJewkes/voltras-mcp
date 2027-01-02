// Next week's changes, each one the lifter's to take or leave, then how this week's lifts went.

import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { LiftCompared, WeekReviewView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { ChangeCard, isInDoubt, type Tap } from './ChangeCard';
import { Between, NotSaved, Tiles } from './parts';
import { useSendOnce, type Outcome } from './use-send-once';
import { attendanceWords, count, movedWords, range } from './words';

/** By change: the last tap, until it is saved. */
type Taps = Readonly<Record<string, Tap | null>>;

export function WeekPage({ view }: { view: WeekReviewView }) {
  const { startsOn, endsOn, attendance, isSettled } = view;
  const [taps, setTaps] = useState<Taps>({});
  const keepTap = (key: string, tap: Tap | null): void =>
    setTaps((all) => ({ ...all, [key]: tap }));
  const isWide = useFrameSize() === 'wide';
  return (
    <Screen
      title="Your week"
      sub={`${range(startsOn, endsOn)}. ${attendanceWords(attendance)}`}
      footer={isSettled ? null : <SettleWeek view={view} taps={taps} />}
    >
      <Tiles columns={isWide ? 2 : 1}>
        <NextWeek view={view} taps={taps} onTap={keepTap} />
        <ThisWeek lifts={view.lifts} />
      </Tiles>
    </Screen>
  );
}

interface NextWeekProps {
  view: WeekReviewView;
  taps: Taps;
  onTap: (key: string, tap: Tap | null) => void;
}
function NextWeek({ view, taps, onTap }: NextWeekProps) {
  const { changes, kept, unknowns, isSettled } = view;
  const cards = [
    ...changes.map((offered) => ({ key: offered.change.key, offered })),
    // A refused change can be gone from the plan. Its card stays to say why.
    ...Object.keys(taps)
      .filter((key) => taps[key] !== null && !changes.some(({ change }) => change.key === key))
      .map((key) => ({ key, offered: null })),
  ];
  return (
    <View style={{ gap: 14 }}>
      <Between>
        <Words isTitle size={20}>
          Next week
        </Words>
        {isSettled && <Tag tone="success">set</Tag>}
      </Between>
      {cards.length === 0 && <Words isDim>Nothing changes.</Words>}
      {cards.map((card) => (
        <ChangeCard
          key={card.key}
          changeKey={card.key}
          offered={card.offered}
          isSettled={isSettled}
          tap={taps[card.key] ?? null}
          onTap={onTap}
        />
      ))}
      <Notes title="Stays the same" notes={kept.map(({ text }) => text)} />
      <Notes title="Not known" notes={unknowns.map(({ text }) => text)} />
    </View>
  );
}

function Notes({ title, notes }: { title: string; notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <Panel title={title} gap={6}>
      {notes.map((note) => (
        <Words key={note} isDim>
          {note}
        </Words>
      ))}
    </Panel>
  );
}

function SettleWeek({ view: { changes, week }, taps }: { view: WeekReviewView; taps: Taps }) {
  const { go } = useNavigation();
  const { state, send, retry } = useSendOnce();
  // Only what stood here is agreed to. If the plan has moved on, the week is refused.
  const seen = changes
    .filter(({ answer }) => answer === null)
    .map(({ change: { key, basedOn } }) => ({ key, basedOn }));
  // Settling says yes to what has no answer, so a "no" still on its way has to land first.
  const isWaiting = changes.some((one) => isInDoubt(taps[one.change.key] ?? null, one));
  const follow = (outcome: Outcome): void => {
    if (outcome === 'done') go({ screen: 'today', at: 'day' });
  };
  return (
    <>
      <NotSaved state={state} onRetry={() => void retry().then(follow)} />
      <Act
        isWide
        tone="main"
        isDisabled={isWaiting || state.kind === 'sending'}
        onPress={() => void send({ kind: 'settle_week', week, seen }).then(follow)}
      >
        {settleWords(seen.length, changes.length)}
      </Act>
    </>
  );
}
function settleWords(left: number, all: number): string {
  if (left === 0) return 'Set next week';
  if (all === 1) return 'Yes, and set next week';
  return left === all ? `Yes to all ${left}` : `Yes to the other ${left}, and set next week`;
}

const GROUPS: readonly {
  way: LiftCompared['way'];
  title: string;
  tone?: 'success' | 'warning';
}[] = [
  { way: 'up', title: 'Went up', tone: 'success' },
  { way: 'same', title: 'Stood still' },
  { way: 'down', title: 'Slipped', tone: 'warning' },
  { way: 'not_known', title: 'Nothing to compare' },
];

function ThisWeek({ lifts }: { lifts: readonly LiftCompared[] }) {
  return (
    <View style={{ gap: 14 }}>
      <Words isTitle size={20}>
        This week
      </Words>
      {lifts.length === 0 && <Words isDim>No lifts done.</Words>}
      {GROUPS.map(({ way, ...panel }) => {
        const rows = lifts.filter((one) => one.way === way);
        if (rows.length === 0) return null;
        return (
          <Panel
            key={way}
            {...panel}
            gap={2}
            side={<Words isDim>{count(rows.length, 'lift')}</Words>}
          >
            {rows.map((row) => (
              <ComparedRow key={row.lift.exerciseId} row={row} />
            ))}
          </Panel>
        );
      })}
    </View>
  );
}

function ComparedRow({ row }: { row: LiftCompared }) {
  const { go } = useNavigation();
  const { name, exerciseId } = row.lift;
  const moved = movedWords(row);
  return (
    <Pressable
      onPress={() => go({ screen: 'progress', at: 'lift', exerciseId })}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${moved}`}
      hitSlop={{ top: 4, bottom: 4 }}
      style={{ minHeight: 36, justifyContent: 'center' }}
    >
      <Between>
        <Words>{name}</Words>
        <Words isBold>{moved}</Words>
      </Between>
    </Pressable>
  );
}
