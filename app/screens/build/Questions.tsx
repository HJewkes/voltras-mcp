// The questions that make a block. An iPad shows week 1 beside them as the answers change.

import { useState } from 'react';
import { View } from 'react-native';
import type { FreeWeight, Gear, Movement } from '../../../src/coaching/types';
import { shortDate } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockAnswers, BuildView, DraftView, MuscleArea } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { ListAndDetail } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { AttachmentsQuestion } from './Attachments';
import { Gaps, hasFailed, Needs, NotSaved, NoWeeks } from './Notices';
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
  MOVEMENTS,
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
  const footer = (isPhone || hasFailed(answering)) && (
    <>
      <NotSaved answering={answering} />
      {isPhone && action}
    </>
  );
  const list = (
    <>
      {hasDraft && <Words isDim>A new answer clears your weeks and their changes.</Words>}
      <PlanQuestions view={view} change={change} />
      <GearQuestion gear={answers.gear} onAnswer={(gear) => change({ gear })} />
      <AttachmentsQuestion
        asked={view.attachments}
        answers={answers.attachments}
        onAnswer={(attachments) => change({ attachments })}
      />
      <AvoidQuestion avoid={answers.avoid} onAnswer={(avoid) => change({ avoid })} />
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
  const { goal, days, first } = answers;
  const pickFirst = (area: MuscleArea): void =>
    change({ first: toggled(first, area).slice(-MOST_FIRST) });
  return (
    <>
      <Panel title="What is it for?">
        <Choice
          label="Goal"
          options={GOALS}
          value={[goal]}
          onPick={(one) => change({ goal: one })}
        />
      </Panel>
      <Panel title="Days a week">
        <Choice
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
      <Panel title="What comes first?">
        <Choice label="Priorities" options={AREAS} value={first} onPick={pickFirst} />
        <Words size={15} isDim>
          Up to two.
        </Words>
      </Panel>
    </>
  );
}

interface GearQuestionProps {
  gear: Gear | null;
  onAnswer: (gear: Gear) => void;
}
/** Two parts, one answer: it is sent once both are given, so neither is ever guessed. */
function GearQuestion({ gear, onAnswer }: GearQuestionProps) {
  const [units, setUnits] = useState<Units | null>(null);
  const [weights, setWeights] = useState<readonly FreeWeight[] | null>(null);
  const shownUnits = gear === null ? units : unitsOf(gear);
  const shownWeights = gear === null ? weights : gear.freeWeights;
  const give = (nextUnits: Units | null, nextWeights: readonly FreeWeight[] | null): void => {
    setUnits(nextUnits);
    setWeights(nextWeights);
    if (nextUnits !== null && nextWeights !== null) onAnswer(gearOf(nextUnits, nextWeights));
  };
  const isHalf = gear === null && (units === null) !== (weights === null);
  return (
    <Panel title="What can you use?">
      <Choice
        label="Units"
        options={UNITS}
        value={shownUnits === null ? [] : [shownUnits]}
        onPick={(one) => give(one, shownWeights)}
      />
      <Choice<OrNone<FreeWeight>>
        label="Free weights"
        options={[...FREE_WEIGHTS, { value: NONE, label: 'No free weights' }]}
        value={shownWeights?.length === 0 ? [NONE] : (shownWeights ?? [])}
        onPick={(one) => give(shownUnits, one === NONE ? [] : toggled(shownWeights ?? [], one))}
      />
      {isHalf && (
        <Words size={15}>{units === null ? 'Now your units.' : 'Now your free weights.'}</Words>
      )}
    </Panel>
  );
}

interface AvoidQuestionProps {
  avoid: readonly Movement[] | null;
  onAnswer: (avoid: readonly Movement[]) => void;
}
function AvoidQuestion({ avoid, onAnswer }: AvoidQuestionProps) {
  return (
    <Panel title="Any movement to leave out?">
      <Choice<OrNone<Movement>>
        label="Movements to leave out"
        options={[{ value: NONE, label: 'Nothing' }, ...MOVEMENTS]}
        value={avoid?.length === 0 ? [NONE] : (avoid ?? [])}
        onPick={(one) => onAnswer(one === NONE ? [] : toggled(avoid ?? [], one))}
      />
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
      <Choice
        label="Start"
        options={starts.map((day) => ({ value: day, label: shortDate(day) }))}
        value={[startsOn]}
        onPick={(one) => change({ startsOn: one })}
      />
      <Choice
        label="Weeks"
        options={numbersWith(USUAL_WEEKS, weeks).map((n) => ({ value: n, label: `${n} weeks` }))}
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
