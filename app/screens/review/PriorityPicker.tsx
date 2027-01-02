// Another muscle first in the next block: one tap picks it, and Cancel leaves all as it was.

import { useState } from 'react';
import { View } from 'react-native';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { MuscleArea } from '../../../src/ui/planner/types';
import { areaName, CHANGE_FIRST, heldWords, type PriorityOffer } from './offers';
import type { Decision } from './use-decision';

export function PriorityPicker({ offer, decision }: { offer: PriorityOffer; decision: Decision }) {
  const [isPicking, setIsPicking] = useState(false);
  const { ref, name, choices } = offer;
  const close = (): void => setIsPicking(false);
  const pick = (to: MuscleArea): void => {
    close();
    decision.give({ kind: 'take_offer', offer: { kind: 'change_priority', ref, to } });
  };
  return (
    <View style={{ gap: 4 }}>
      <Act isDisabled={decision.isOpen} onPress={() => setIsPicking(true)}>
        {CHANGE_FIRST}
      </Act>
      <Words isDim>{heldWords(offer)}</Words>
      <Sheet title={`What comes first, not ${name}?`} isOpen={isPicking} onClose={close}>
        <Choice
          label="Priorities"
          options={choices.map((area) => ({ value: area, label: areaName(area) }))}
          value={null}
          onPick={pick}
        />
        <Act tone="quiet" onPress={close}>
          Cancel
        </Act>
      </Sheet>
    </View>
  );
}
