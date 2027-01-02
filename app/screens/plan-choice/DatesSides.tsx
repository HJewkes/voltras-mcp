import { View } from 'react-native';
import { SideCard, Sides } from '../../../src/ui/plan-choice/SideCard';
import type { DatedProgram, DatesQuestion } from '../../../src/ui/plan-choice/types';
import {
  arrivalText,
  datesText,
  deviceName,
  programNames,
} from '../../../src/ui/plan-choice/words';
import { Words } from '../../../src/ui/planner/parts/Words';

interface DatesSidesProps {
  question: DatesQuestion;
  picked: string | null;
  onPick: (side: 'here' | 'waiting') => void;
}

export function DatesSides({ question: { here, waiting }, picked, onPick }: DatesSidesProps) {
  return (
    <>
      <Sides label="Programs with the same dates">
        <SideCard
          title={programNames(here)}
          sub="In use here"
          isPicked={picked === 'here'}
          onPick={() => onPick('here')}
        >
          {here.map((program) => (
            <Blocks key={program.program} program={program} />
          ))}
        </SideCard>
        <SideCard
          title={waiting.program}
          sub={`${deviceName(waiting.from)}, ${arrivalText(waiting, [waiting])}`}
          isPicked={picked === 'waiting'}
          onPick={() => onPick('waiting')}
        >
          <Blocks program={waiting} />
        </SideCard>
      </Sides>
      <Words isDim size={15}>
        The other one is archived, not deleted. To keep both in use, move a block in Program.
      </Words>
    </>
  );
}

function Blocks({ program: { blocks } }: { program: DatedProgram }) {
  return (
    <View style={{ gap: 6 }}>
      {blocks.map(({ name, startsOn, endsOn }) => (
        <View key={startsOn}>
          <Words isBold>{name}</Words>
          <Words size={15}>{datesText(startsOn, endsOn)}</Words>
        </View>
      ))}
    </View>
  );
}
