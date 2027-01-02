import { PrHistoryModal, type PrRecord } from '@titan-design/react-ui/workout';
import { useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { addDays, shortDate } from '../../../src/ui/planner/dates';
import { setText, unitText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { LiftDay, LiftView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { useFrameSize } from '../../src/frame/sizes';
import { liftLine } from './chart-points';
import { Between, Fact } from './layout';
import { Look } from './Look';
import { estimateText, RecordsPage } from './RecordsPage';
import { TrendChart } from './TrendChart';
import { longDate, plural, setsText } from './words';

const RANGES = [
  { value: 16, label: '16 weeks' },
  { value: 53, label: 'Year' },
] as const;
const DAYS_SHOWN = 8;
const RECORDS_SHOWN = 12;
const RECENT_DAYS = 30;

const isHard = ({ isEasy }: LiftDay): boolean => !isEasy;

/** One lift over the year. Its name is the page's title. */
export function LiftPage({ exerciseId }: { exerciseId: string }): ReactElement {
  return (
    <Look query={{ page: 'lift', exerciseId }} none="This lift is not in your workouts.">
      {(view) => <LiftStory {...view} />}
    </Look>
  );
}

/** On an iPad held sideways the lifts stay listed beside the one that is open. */
export function LiftBesideList({ exerciseId }: { exerciseId: string }): ReactElement {
  const { go } = useNavigation();
  const story = (
    <Look query={{ page: 'lift', exerciseId }} none="This lift is not in your workouts.">
      {(view) => (
        <>
          <Words isTitle size={22}>
            {view.record.lift.name}
          </Words>
          <LiftStory {...view} />
        </>
      )}
    </Look>
  );
  if (useFrameSize() === 'wide') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
        <View style={{ width: 300 }}>
          <RecordsPage picked={exerciseId} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 14 }}>{story}</View>
      </View>
    );
  }
  return (
    <>
      <View style={{ alignItems: 'flex-start' }}>
        <Act onPress={() => go({ screen: 'progress', at: 'records' })}>All lifts</Act>
      </View>
      {story}
    </>
  );
}

function LiftStory(view: LiftView): ReactElement {
  if (view.days.length === 0) {
    return (
      <Panel title="Not done yet">
        <Words isDim>This lift has no sets on record.</Words>
      </Panel>
    );
  }
  return (
    <>
      <Trend {...view} />
      <Bests {...view} />
      <EachTime days={view.days} />
    </>
  );
}

function Trend({ record, days, today }: LiftView): ReactElement {
  const [weeks, setWeeks] = useState<number>(RANGES[1].value);
  const { reads, points, leftOut } = liftLine(days, addDays(today, -weeks * 7));
  return (
    <Panel
      title="Most you could lift once"
      side={<Choice label="How far back" options={RANGES} value={weeks} onPick={setWeeks} />}
    >
      {reads === null ? (
        <Words isDim>No load recorded in a hard week here.</Words>
      ) : (
        <>
          <TrendChart
            key={weeks}
            name={`Most you could lift once, ${record.lift.name}`}
            label={unitText({ reads })}
            color="brand-primary"
            unit={unitText({ reads })}
            points={points}
            height={220}
          />
          <Words
            isDim
            size={15}
          >{`Worked out from your best set each time, in ${unitText({ reads })}. Never tested.`}</Words>
        </>
      )}
      {reads !== null && leftOut > 0 && (
        <Words
          isDim
          size={15}
        >{`${plural(leftOut, 'day')} left out: no load recorded, or it counts something else.`}</Words>
      )}
    </Panel>
  );
}

function Bests({ record, days, today }: LiftView): ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  const { lift, heaviest, bestSingle } = record;
  const started = days.find((day) => isHard(day) && day.top !== null);
  const records = recordRows(days, today);
  return (
    <Panel
      title="Your best"
      side={
        records.length > 0 && (
          <Act tone="quiet" onPress={() => setIsOpen(true)}>
            All records
          </Act>
        )
      }
    >
      <Fact name="Heaviest set">
        {heaviest === null
          ? 'No load recorded'
          : `${setText(heaviest.set)}, ${shortDate(heaviest.on)}`}
      </Fact>
      {bestSingle !== null && (
        <Fact name="Most you could lift once">
          {`${estimateText(bestSingle.estimate)}, ${shortDate(bestSingle.on)}`}
        </Fact>
      )}
      {started?.top != null && (
        <Fact name="Where you started">{`${setText(started.top)}, ${shortDate(started.on)}`}</Fact>
      )}
      {isOpen && (
        <PrHistoryModal
          exerciseId={lift.exerciseId}
          exerciseName={lift.name}
          records={records}
          isOpen
          onClose={() => setIsOpen(false)}
        />
      )}
    </Panel>
  );
}

/** The days that beat every day before them, newest first. An easy week is never one. */
function recordRows(days: readonly LiftDay[], today: string): PrRecord[] {
  const recent = addDays(today, -RECENT_DAYS);
  return days
    .filter((day) => day.isRecord && isHard(day))
    .flatMap(({ on, top }) =>
      top === null
        ? []
        : [
            {
              type: 'weight' as const,
              value: setText(top),
              date: longDate(on),
              isRecent: on >= recent,
            },
          ],
    )
    .slice(-RECORDS_SHOWN)
    .reverse();
}

function EachTime({ days }: { days: readonly LiftDay[] }): ReactElement {
  const { go } = useNavigation();
  const last = days.slice(-DAYS_SHOWN).reverse();
  return (
    <Panel title="Each time" gap={0}>
      {last.map((day, i) => (
        <Row
          key={day.sessionId}
          label={`Workout on ${shortDate(day.on)}`}
          isLast={i === last.length - 1}
          onPress={() => go({ screen: 'progress', at: 'workout', sessionId: day.sessionId })}
        >
          <Between>
            <Words size={17}>{setsText(day.sets)}</Words>
            {day.isEasy && <Tag>easy week</Tag>}
            {day.isRecord && isHard(day) && <Tag tone="success">best yet</Tag>}
          </Between>
          <Words isDim size={15}>
            {shortDate(day.on)}
          </Words>
        </Row>
      ))}
    </Panel>
  );
}
