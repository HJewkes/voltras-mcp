// The questions that make a block. An iPad shows week 1 beside them as the answers change.

import { useState } from 'react';
import { View } from 'react-native';
import type { FreeWeight, Gear, Movement } from '../../../src/coaching/types';
import { shortDate } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Cells } from '../../../src/ui/planner/parts/Cells';
import { Checklist } from '../../../src/ui/planner/parts/Checklist';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockAnswers, BuildView, DraftView, MuscleArea } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { ListAndDetail } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { AttachmentsRow } from './Attachments';
import { Gaps, hasFailed, Needs, NotSaved, NoWeeks } from './Notices';
import { PickRow, type SheetName, type Sheets } from './PickRow';
import { useAnswer } from './use-answer';
import {
  AREAS,
  dateRange,
  FREE_WEIGHTS,
  gearOf,
  GOALS,
  hasNeeds,
  isNothingSaid,
  liftWords,
  listed,
  MOVEMENT_GROUPS,
  MOVEMENTS,
  namesOf,
  NOT_ANSWERED,
  numbersWith,
  SAY_ATTACHMENTS,
  UNITS,
  unitsOf,
  withoutNeeds,
  type Units,
} from './words';

const USUAL_DAYS = [2, 3, 4, 5];
const USUAL_WEEKS = [4, 5, 6];
const MOST_FIRST = 2;
const NONE = 'none';
type OrNone<T> = T | typeof NONE;

const toggled = <T,>(list: readonly T[], one: T): T[] =>
  list.includes(one) ? list.filter((other) => other !== one) : [...list, one];

interface QuestionsProps {
  view: BuildView;
  /** The weeks were made from these answers and may hold edits. */
  hasDraft: boolean;
}
export function Questions({ view, hasDraft }: QuestionsProps) {
  const isPhone = useFrameSize() === 'phone';
  const { go } = useNavigation();
  const answering = useAnswer();
  const [open, setOpen] = useState<SheetName | null>(null);
  const sheets: Sheets = { open, setOpen, answering };
  const toDraft = (): void => go({ screen: 'build', at: 'draft' });
  const { answers, preview } = view;
  const draft = 'needs' in preview ? null : preview;
  const change = (part: Partial<BlockAnswers>): void =>
    answering.give({ kind: 'answer_block', answers: { ...answers, ...part } });
  const action = hasDraft ? (
    <Act tone="main" isWide={isPhone} onPress={toDraft}>
      See the weeks
    </Act>
  ) : (
    <Act
      tone="main"
      isWide={isPhone}
      isDisabled={draft === null}
      onPress={() => answering.give({ kind: 'make_draft' }, toDraft)}
    >
      Make the weeks
    </Act>
  );
  // An open sheet covers the footer, and says itself what was not saved.
  const isFailureHere = open === null && hasFailed(answering);
  const footer = (isPhone || isFailureHere) && (
    <>
      {isFailureHere && <NotSaved answering={answering} />}
      {isPhone && action}
    </>
  );
  const list = (
    <>
      {hasDraft && <Words isDim>A new answer clears your weeks and their changes.</Words>}
      <PlanQuestions view={view} change={change} />
      <FirstQuestion
        first={answers.first}
        onAnswer={(first) => change({ first })}
        sheets={sheets}
      />
      <Panel title="What can you use?">
        <GearQuestion gear={answers.gear} onAnswer={(gear) => change({ gear })} sheets={sheets} />
        <AttachmentsRow
          asked={view.attachments}
          answers={answers.attachments}
          onAnswer={(attachments) => change({ attachments })}
          sheets={sheets}
        />
      </Panel>
      <AvoidQuestion
        avoid={answers.avoid}
        onAnswer={(avoid) => change({ avoid })}
        sheets={sheets}
      />
      <WhenQuestion view={view} draft={draft} change={change} />
      {isPhone && 'needs' in preview && <NoWeeks needs={preview.needs} />}
    </>
  );
  return (
    <ListAndDetail
      title="Build a block"
      {...(!isPhone && { action })}
      footer={footer || null}
      list={list}
      detail={<Preview preview={preview} asksOnce={isNothingSaid(view)} />}
      isOpen={false}
      listWidth={{ wide: 520, tall: 400 }}
    />
  );
}

type Change = (part: Partial<BlockAnswers>) => void;

function PlanQuestions({ view, change }: { view: BuildView; change: Change }) {
  const { answers, usualDays } = view;
  const { goal, days } = answers;
  return (
    <>
      <Panel title="What is it for?">
        <Cells
          label="Goal"
          options={GOALS}
          value={[goal]}
          onPick={(one) => change({ goal: one })}
        />
      </Panel>
      <Panel title="Days a week">
        <Cells
          label="Days a week"
          options={numbersWith(USUAL_DAYS, days).map((n) => ({ value: n, label: String(n) }))}
          value={[days]}
          onPick={(one) => change({ days: one })}
        />
        <Words size={15} isDim>
          {usualDays === null
            ? 'Too little history to say what you usually do.'
            : `You usually train ${usualDays} ${usualDays === 1 ? 'day' : 'days'} a week.`}
        </Words>
      </Panel>
    </>
  );
}

interface FirstQuestionProps {
  first: readonly MuscleArea[];
  onAnswer: (first: readonly MuscleArea[]) => void;
  sheets: Sheets;
}
/** "Shoulders" is too wide for a fifth of a phone or of an upright iPad's list. */
function FirstQuestion({ first, onAnswer, sheets }: FirstQuestionProps) {
  const isWide = useFrameSize() === 'wide';
  const title = 'What comes first?';
  const pick = (area: MuscleArea): void => onAnswer(toggled(first, area).slice(-MOST_FIRST));
  const limit = (
    <Words size={15} isDim>
      Up to two.
    </Words>
  );
  if (isWide) {
    return (
      <Panel title={title}>
        <Cells label="Priorities" options={AREAS} value={first} onPick={pick} isByLength />
        {limit}
      </Panel>
    );
  }
  const picked = namesOf(AREAS, first);
  return (
    <Panel>
      <PickRow
        name="first"
        title={title}
        isTitle
        summary={picked.length === 0 ? 'Nothing' : listed(picked)}
        sheets={sheets}
      >
        {limit}
        <Checklist label="Priorities" options={AREAS} value={first} onPick={pick} />
      </PickRow>
    </Panel>
  );
}

interface GearQuestionProps {
  gear: Gear | null;
  onAnswer: (gear: Gear) => void;
  sheets: Sheets;
}
/** Two parts, one answer: it is sent once both are given, so neither is ever guessed. */
function GearQuestion({ gear, onAnswer, sheets }: GearQuestionProps) {
  const [units, setUnits] = useState<Units | null>(null);
  const [weights, setWeights] = useState<readonly FreeWeight[] | null>(null);
  const shownUnits = gear === null ? units : unitsOf(gear);
  const shownWeights = gear === null ? weights : gear.freeWeights;
  const give = (nextUnits: Units | null, nextWeights: readonly FreeWeight[] | null): void => {
    setUnits(nextUnits);
    setWeights(nextWeights);
    if (nextUnits !== null && nextWeights !== null) onAnswer(gearOf(nextUnits, nextWeights));
  };
  const named = shownWeights && namesOf(FREE_WEIGHTS, shownWeights);
  return (
    <>
      <Cells
        label="Units"
        hasLabel
        options={UNITS}
        value={shownUnits === null ? [] : [shownUnits]}
        onPick={(one) => give(one, shownWeights)}
      />
      {shownUnits === null && <NotAnswered />}
      <PickRow
        name="weights"
        title="Free weights"
        summary={named && (named.length === 0 ? 'None' : listed(named))}
        open={named === null ? NOT_ANSWERED : null}
        sheets={sheets}
      >
        <Checklist<OrNone<FreeWeight>>
          label="Free weights"
          options={[...FREE_WEIGHTS, { value: NONE, label: 'No free weights' }]}
          value={shownWeights?.length === 0 ? [NONE] : (shownWeights ?? [])}
          onPick={(one) => give(shownUnits, one === NONE ? [] : toggled(shownWeights ?? [], one))}
        />
      </PickRow>
    </>
  );
}

const NotAnswered = () => (
  <View style={{ flexDirection: 'row' }}>
    <Tag tone="warning">{NOT_ANSWERED}</Tag>
  </View>
);

interface AvoidQuestionProps {
  avoid: readonly Movement[] | null;
  onAnswer: (avoid: readonly Movement[]) => void;
  sheets: Sheets;
}
function AvoidQuestion({ avoid, onAnswer, sheets }: AvoidQuestionProps) {
  const named = avoid && namesOf(MOVEMENTS, avoid);
  return (
    <Panel>
      <PickRow
        name="avoid"
        title="Any movement to leave out?"
        isTitle
        summary={named && (named.length === 0 ? 'Nothing' : listed(named))}
        open={named === null ? NOT_ANSWERED : null}
        sheets={sheets}
      >
        <Checklist
          label="Nothing to leave out"
          options={[{ value: NONE, label: 'Nothing' }]}
          value={avoid?.length === 0 ? [NONE] : []}
          onPick={() => onAnswer([])}
        />
        {MOVEMENT_GROUPS.map(({ label, options }) => (
          <Checklist
            key={label}
            label={label}
            hasLabel
            options={options}
            value={avoid ?? []}
            onPick={(one) => onAnswer(toggled(avoid ?? [], one))}
          />
        ))}
      </PickRow>
      {avoid === null && <Words size={15}>Answer this before you use the block.</Words>}
    </Panel>
  );
}

interface WhenQuestionProps {
  view: BuildView;
  draft: DraftView | null;
  change: Change;
}
function WhenQuestion({ view, draft, change }: WhenQuestionProps) {
  const { startsOn, weeks } = view.answers;
  const starts = [...new Set([...view.starts, startsOn])].sort();
  const ending = draft?.weeks.at(-1)?.isEasy ? ' The last week is easy.' : '';
  return (
    <Panel title="When?">
      <Cells
        label="Start"
        hasLabel
        options={starts.map((day) => ({ value: day, label: shortDate(day) }))}
        value={[startsOn]}
        onPick={(one) => change({ startsOn: one })}
      />
      <Cells
        label="Weeks"
        hasLabel
        options={numbersWith(USUAL_WEEKS, weeks).map((n) => ({
          ...{ value: n, label: String(n), spoken: `${n} weeks` },
        }))}
        value={[weeks]}
        onPick={(one) => change({ weeks: one })}
      />
      {draft !== null && <Words size={15} isDim>{`${dateRange(draft)}.${ending}`}</Words>}
    </Panel>
  );
}

interface PreviewProps {
  preview: BuildView['preview'];
  /** Ask once for what the lifts need, and not on each lift. */
  asksOnce: boolean;
}
function Preview({ preview, asksOnce }: PreviewProps) {
  if ('needs' in preview) return <NoWeeks needs={preview.needs} />;
  const { weeks, gaps } = asksOnce ? withoutNeeds(preview) : preview;
  return (
    <>
      <Words isTitle size={20}>{`Week 1 of ${weeks.length}`}</Words>
      {asksOnce && hasNeeds(preview) && <Words>{SAY_ATTACHMENTS}</Words>}
      {weeks[0]?.days.map((day) => (
        <Panel
          key={day.on}
          title={day.name}
          gap={6}
          side={
            <Words size={15} isDim>
              {day.weekday.slice(0, 3)}
            </Words>
          }
        >
          {day.lifts.map((lift) => (
            <View key={lift.rowId}>
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  columnGap: 12,
                }}
              >
                <Words>{lift.lift.name}</Words>
                <Words isDim>{liftWords(lift)}</Words>
              </View>
              <Needs lift={lift} />
            </View>
          ))}
        </Panel>
      ))}
      <Gaps gaps={gaps} />
    </>
  );
}
