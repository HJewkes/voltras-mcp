// What Today says first, when there is something to say.

import { dayDate, shortDate, weekdayName } from '../../../src/ui/planner/dates';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Buttons } from '../../../src/ui/planner/parts/Buttons';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { ReviewNews, TodayNews } from '../../../src/ui/planner/types';
import { usePlanner, usePlannerSend } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { useFrameSize } from '../../src/frame/sizes';
import { AnswerNote } from './AnswerNote';
import { Wrap } from './layout';
import { changedText, plural, skipText } from './today-model';

type News<K extends TodayNews['kind']> = Extract<TodayNews, { kind: K }>;

const keyOf = (one: TodayNews): string =>
  'day' in one ? `${one.kind}/${one.day.dayId}` : one.kind;

export function NewsCards({ news }: { news: readonly TodayNews[] }) {
  return (
    <>
      {news.map((one) => (
        <NewsCard key={keyOf(one)} news={one} />
      ))}
      <ReviewNewsCard />
    </>
  );
}

function NewsCard({ news }: { news: TodayNews }) {
  switch (news.kind) {
    case 'missed_day':
      return <MissedCard news={news} />;
    case 'day_changed':
      return <ChangedCard news={news} />;
    case 'back_after_break':
      return <BackCard news={news} />;
    case 'block_finished':
    case 'next_block_set':
      return <BlockCard news={news} />;
  }
}

function MissedCard({ news }: { news: News<'missed_day'> }) {
  const answer = usePlannerSend();
  const isPhone = useFrameSize() === 'phone';
  const { dayId, name, plannedOn } = news.day;
  const [free] = news.freeDays;
  const when = plannedOn === null ? '' : ` on ${weekdayName(plannedOn)}`;
  return (
    <Panel tone="warning" title={`You missed ${name}${when}`} testID="missed">
      <Buttons isOneRow={isPhone}>
        {free !== undefined && (
          <Act
            tone="main"
            isWide
            isTight={isPhone}
            label={`Move it to ${weekdayName(free.on)}`}
            onPress={() => void answer.send({ kind: 'move_day', dayId, to: free.on })}
          >
            {isPhone
              ? `Move to ${weekdayName(free.on).slice(0, 3)}`
              : `Move it to ${weekdayName(free.on)}`}
          </Act>
        )}
        <Act isWide onPress={() => void answer.send({ kind: 'skip_day', dayId })}>
          Skip it
        </Act>
      </Buttons>
      <AnswerNote answer={answer} />
      {free === undefined && <Words size={15}>No day is free this week.</Words>}
      {free !== undefined && free.nextTo !== null && (
        <Words size={15}>{`That is next to ${free.nextTo}, which trains the same muscles.`}</Words>
      )}
      <Words size={15} isDim>
        {skipText(news)}
      </Words>
    </Panel>
  );
}

function ChangedCard({ news: { day } }: { news: News<'day_changed'> }) {
  const answer = usePlannerSend();
  const { go } = useNavigation();
  const { dayId } = day;
  return (
    <Panel tone="success">
      <Words size={17}>{changedText(day)}</Words>
      <Wrap>
        <Act onPress={() => go({ screen: 'program', at: 'workout', dayId })}>See the week</Act>
        <Act tone="quiet" onPress={() => void answer.send({ kind: 'restore_day', dayId })}>
          Undo
        </Act>
      </Wrap>
      <AnswerNote answer={answer} />
    </Panel>
  );
}

function BackCard({ news }: { news: News<'back_after_break'> }) {
  const { go } = useNavigation();
  const { daysOff, blockId, blockEndsOn, reasons } = news;
  const [now, ...later] = reasons;
  return (
    <Panel tone="brand" title={`Welcome back. ${plural(daysOff, 'day')} off.`}>
      {now !== undefined && <Words size={17}>{now.text}</Words>}
      <Words isDim>
        {[...later.map(({ text }) => text), `The block ends ${shortDate(blockEndsOn)}.`].join(' ')}
      </Words>
      <Wrap>
        <Act onPress={() => go({ screen: 'program', at: 'block', blockId })}>See the new dates</Act>
      </Wrap>
    </Panel>
  );
}

/** Comes after the rest of the page, which does not wait for it. */
function ReviewNewsCard() {
  const look = usePlanner({ page: 'today_review' });
  return look.kind === 'found' ? <ReviewCard news={look.view} /> : null;
}

function ReviewCard({ news }: { news: ReviewNews }) {
  const { go } = useNavigation();
  const open = (): void => go({ screen: 'review', at: 'week' });
  if (news.kind === 'review_done') {
    return (
      <Panel tone="success" title={`Your week ${news.week} review is done`}>
        <Wrap>
          <Act onPress={open}>Look again</Act>
        </Wrap>
      </Panel>
    );
  }
  const { week, changes } = news;
  const offered = `${plural(changes, 'change')} for next week. You say yes or no to each.`;
  return (
    <Panel tone="brand" title={`Your week ${week} review is ready`}>
      <Words size={17}>{changes === 0 ? 'No changes for next week.' : offered}</Words>
      <Wrap>
        <Act tone="main" onPress={open}>
          Review the week
        </Act>
      </Wrap>
    </Panel>
  );
}

function BlockCard({ news }: { news: News<'block_finished' | 'next_block_set'> }) {
  const { go } = useNavigation();
  const { blockId, name, startsOn } = news.block;
  if (news.kind === 'next_block_set') {
    return (
      <Panel tone="success" title={`${name} starts ${dayDate(startsOn)}`}>
        <Wrap>
          <Act onPress={() => go({ screen: 'program', at: 'block', blockId })}>See the block</Act>
        </Wrap>
      </Panel>
    );
  }
  return (
    <Panel tone="brand" title={`${name} is finished`}>
      <Words size={17}>See what it gave you, then look at the next block.</Words>
      <Wrap>
        <Act tone="main" onPress={() => go({ screen: 'review', at: 'block' })}>
          See your results
        </Act>
      </Wrap>
    </Panel>
  );
}
