// Today with no workout left to do: a rest day, a finished workout, or no plan.

import { dayDate } from '../../../src/ui/planner/dates';
import { loadText, repsText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { WeighIn } from '../../../src/ui/planner/parts/WeighIn';
import { WeekStrip } from '../../../src/ui/planner/parts/WeekStrip';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { PlanDay, PlanWeek, TodayView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { useFrameSize } from '../../src/frame/sizes';
import { Between, TwoColumns, Wrap } from './layout';
import { NewsCards } from './NewsCards';
import { plural, weekTitle } from './today-model';

export function DoneDay({ view, day }: { view: TodayView; day: PlanDay }) {
  const { go } = useNavigation();
  const { name, lifts, minutes, sessionId } = day;
  const length = minutes === null ? '' : `, ${minutes} min`;
  return (
    <>
      <Panel tone="success" title={`${name} is done`}>
        <Words size={17}>{`${plural(lifts.length, 'exercise')}${length}.`}</Words>
        {sessionId !== null && (
          <Wrap>
            <Act tone="main" onPress={() => go({ screen: 'progress', at: 'workout', sessionId })}>
              See the summary
            </Act>
          </Wrap>
        )}
      </Panel>
      <NewsCards news={view.news} />
      <NextUp next={view.next} />
    </>
  );
}

export function RestDay({ view }: { view: TodayView }) {
  const { go } = useNavigation();
  const isWide = useFrameSize() === 'wide';
  return (
    <TwoColumns
      isWide={isWide}
      left={
        <>
          <NewsCards news={view.news} />
          {view.week === null ? <NoPlan /> : <ThisWeek week={view.week} today={view.today} />}
        </>
      }
      right={
        <>
          <NextUp next={view.next} />
          <WeighIn
            now={view.bodyweight}
            onSeeTrend={() => go({ screen: 'progress', at: 'weight' })}
          />
        </>
      }
    />
  );
}

function NoPlan() {
  const { go } = useNavigation();
  return (
    <Panel title="No block covers today">
      <Wrap>
        <Act tone="main" onPress={() => go({ screen: 'build', at: 'questions' })}>
          Build a block
        </Act>
      </Wrap>
    </Panel>
  );
}

function ThisWeek({ week, today }: { week: PlanWeek; today: string }) {
  const { go } = useNavigation();
  return (
    <Panel title={weekTitle(week)}>
      <WeekStrip
        {...{ week, today }}
        onOpen={({ dayId }) => go({ screen: 'program', at: 'workout', dayId })}
      />
      {week.note !== null && (
        <Words size={15} isDim>
          {week.note.text}
        </Words>
      )}
    </Panel>
  );
}

function NextUp({ next }: { next: PlanDay | null }) {
  const { go } = useNavigation();
  if (next === null) return null;
  const { dayId, name, on, lifts } = next;
  return (
    <Panel
      title={`Next: ${name}`}
      side={on === null ? undefined : <Words isDim>{dayDate(on)}</Words>}
      testID="next-up"
    >
      {lifts.map((row) => (
        <Between key={row.rowId}>
          <Words>{row.lift.name}</Words>
          <Words isDim>{`${row.sets} × ${repsText(row)}, ${loadText(row.load)}`}</Words>
        </Between>
      ))}
      <Wrap>
        <Act onPress={() => go({ screen: 'program', at: 'workout', dayId })}>Open it</Act>
      </Wrap>
    </Panel>
  );
}
