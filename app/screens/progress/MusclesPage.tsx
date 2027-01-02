import { Progress } from '@titan-design/react-ui';
import { useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { mondayOf, shortDate } from '../../../src/ui/planner/dates';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { MusclesView, MuscleSets, MuscleWeek } from '../../../src/ui/planner/types';
import { useFrameSize } from '../../src/frame/sizes';
import { Between, Grid } from './layout';
import { Look } from './Look';
import { Bodies } from '../../../src/ui/planner/parts/Bodies';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import { muscleText } from './words';

/** Sets done and planned. No rule says how many are enough, so this does not either. */
export function MusclesPage(): ReactElement {
  return (
    <Look query={{ page: 'muscles' }} none="No sets on record yet.">
      {(view) => <Weeks {...view} />}
    </Look>
  );
}

function Weeks({ today, weeks }: MusclesView): ReactElement {
  const [picked, setPicked] = useState<string | null>(null);
  const isPhone = useFrameSize() === 'phone';
  const week = weeks.find(({ startsOn }) => startsOn === picked) ?? weeks[0];
  if (week === undefined) return <Words size={17}>No sets on record yet.</Words>;
  const newest = weeks[0]?.startsOn === mondayOf(today) ? 'This week' : 'Last week';
  return (
    <>
      <Choice
        isOneRow={isPhone}
        label="Week"
        options={weeks.map(({ startsOn }, i) => ({
          value: startsOn,
          label: i === 0 ? newest : shortDate(startsOn),
        }))}
        value={week.startsOn}
        onPick={setPicked}
      />
      <Week {...week} />
    </>
  );
}

function Week({ startsOn, endsOn, isEasy, muscles }: MuscleWeek): ReactElement {
  const title = `${shortDate(startsOn)} to ${shortDate(endsOn)}`;
  if (muscles.length === 0) {
    return (
      <Panel title={title}>
        <Words size={17}>A week off.</Words>
      </Panel>
    );
  }
  const most = Math.max(...muscles.map(({ done }) => done));
  const trained = muscles.filter(({ done }) => done > 0).map(({ muscle }) => muscle);
  return (
    <Grid min={350}>
      <Panel title={title} side={isEasy && <Tag>easy week</Tag>}>
        <Bodies muscles={trained} />
      </Panel>
      <Panel title="Sets for each muscle">
        {muscles.map((row) => (
          <MuscleRow key={row.muscle} row={row} most={most} />
        ))}
      </Panel>
    </Grid>
  );
}

function MuscleRow({ row, most }: { row: MuscleSets; most: number }): ReactElement {
  const name = MUSCLE_WORDS[row.muscle];
  return (
    <View style={{ gap: 4 }}>
      <Between>
        <Words>{name}</Words>
        <Words isDim size={15}>
          {muscleText(row)}
        </Words>
      </Between>
      <Progress value={row.done} max={Math.max(most, 1)} accessibilityLabel={name} />
    </View>
  );
}
