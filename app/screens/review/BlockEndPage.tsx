// A finished block against its goals, then what it gave each lift.

import { View } from 'react-native';
import { lbsText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { BlockEndView, LiftGain, LiftGoal } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { Between, Tiles } from './parts';
import { attendanceWords, gainWords, range, setWords } from './words';

const GOAL_COLUMNS = { phone: 1, tall: 2, wide: 3 } as const;

export function BlockEndPage({ view }: { view: BlockEndView }) {
  const { go } = useNavigation();
  const size = useFrameSize();
  const { block, attendance, goals, gains } = view;
  const next = (): void => go({ screen: 'review', at: 'next' });
  return (
    <Screen
      title={block.name}
      sub={`${range(block.startsOn, block.endsOn)}. ${attendanceWords(attendance)}`}
      footer={
        <Act isWide tone="main" onPress={next}>
          See the next block
        </Act>
      }
    >
      <Words isTitle size={20}>
        {goalsWords(goals)}
      </Words>
      <Tiles columns={GOAL_COLUMNS[size]}>
        {goals.map((goal) => (
          <GoalPanel key={goal.goalId} goal={goal} />
        ))}
      </Tiles>
      <Panel title="Every lift" gap={8}>
        <Tiles columns={size === 'wide' ? 2 : 1} gap={36} rowGap={8}>
          {gains.map((gain) => (
            <GainRow key={gain.lift.exerciseId} gain={gain} />
          ))}
        </Tiles>
        <Words isDim size={15}>
          First top set to best top set, load × reps.
        </Words>
      </Panel>
    </Screen>
  );
}

const VERDICTS = {
  met: { text: 'met', tone: 'success' },
  missed: { text: 'not met', tone: 'warning' },
  too_little_data: { text: 'not known', tone: 'neutral' },
  not_measurable: { text: 'not known', tone: 'neutral' },
  open: { text: 'still open', tone: 'neutral' },
} as const;

function goalsWords(goals: readonly LiftGoal[]): string {
  if (goals.length === 0) return 'No goals were set';
  const words = goals.map(({ verdict }) => VERDICTS[verdict].text);
  const met = words.filter((word) => word === 'met').length;
  const unknown = words.filter((word) => word === 'not known').length;
  return `${met} of ${goals.length} goals met${unknown === 0 ? '' : `, ${unknown} not known`}`;
}

/** With too little to judge, "not done" would read as a miss. */
function bestWords({ best, verdict }: LiftGoal): string {
  if (best !== null) return setWords(best);
  return VERDICTS[verdict].text === 'not known' ? 'Not known' : 'Not done';
}

function GoalPanel({ goal }: { goal: LiftGoal }) {
  const { lift, target, verdict } = goal;
  const { text, tone } = VERDICTS[verdict];
  return (
    <Panel
      title={lift.name}
      side={<Tag tone={tone}>{text}</Tag>}
      {...(tone === 'neutral' ? {} : { tone })}
    >
      <View>
        <Words isTitle size={24}>
          {bestWords(goal)}
        </Words>
        <Words isDim>{`Goal: ${lbsText(target.load)} for ${target.reps}`}</Words>
      </View>
    </Panel>
  );
}

function GainRow({ gain }: { gain: LiftGain }) {
  const { text, isGain } = gainWords(gain);
  return (
    <Between>
      <Words>{gain.lift.name}</Words>
      <Words isDim={!isGain} isBold={isGain}>
        {text}
      </Words>
    </Between>
  );
}
