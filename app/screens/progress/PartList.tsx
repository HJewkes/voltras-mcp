import type { ReactElement } from 'react';
import { View } from 'react-native';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Words } from '../../../src/ui/planner/parts/Words';
import { usePlanner } from '../../../src/ui/planner/use-planner';
import { useNavigation } from '../../src/frame/navigation';
import { PROGRESS_PARTS, type ProgressPart } from '../../src/frame/routes';
import { Look } from './Look';
import { goalsText, partTexts } from './words';

export const PART_NAMES: Record<ProgressPart, string> = {
  calendar: 'Calendar',
  records: 'Lifts and records',
  muscles: 'Muscles',
  goals: 'Goals',
  weight: 'Bodyweight',
};

/** The parts of Progress, each with its one line. `picked` is the one open beside the list. */
export function PartList({ picked }: { picked?: ProgressPart }): ReactElement {
  const { go } = useNavigation();
  const goals = useGoalsText();
  return (
    <Look query={{ page: 'progress' }} none="Nothing to look back on yet.">
      {(view) => {
        const texts = { ...partTexts(view), goals };
        return (
          <View>
            {PROGRESS_PARTS.map((part, i) => (
              <Row
                key={part}
                label={PART_NAMES[part]}
                isPicked={part === picked}
                isLast={i === PROGRESS_PARTS.length - 1}
                onPress={() => go({ screen: 'progress', at: part })}
              >
                <Words isTitle size={17}>
                  {PART_NAMES[part]}
                </Words>
                <Words isDim size={15}>
                  {texts[part]}
                </Words>
              </Row>
            ))}
          </View>
        );
      }}
    </Look>
  );
}

function useGoalsText(): string {
  const look = usePlanner({ page: 'goals' });
  switch (look.kind) {
    case 'found':
      return goalsText(look.view.goals);
    case 'none':
      return goalsText([]);
    case 'loading':
      return 'Loading';
    case 'failed':
      return 'Could not be read';
  }
}

export function PartCard(): ReactElement {
  return (
    <Panel gap={0}>
      <PartList />
    </Panel>
  );
}
