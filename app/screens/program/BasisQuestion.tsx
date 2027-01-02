import { useState } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import type { BasisAnswer, PlanLift } from '../../../src/ui/planner/types';
import { usePlannerSend } from '../../../src/ui/planner/use-planner';
import { Wrap } from './Layout';
import { SendNote } from './SendNote';

type Said = Omit<BasisAnswer, 'kind'>;

interface BasisQuestionProps {
  row: PlanLift;
  /** Every row of this lift in the plan that asks. */
  unsaid: readonly string[];
}

/** Answers "each or pair?" for this row, then offers the same for the lift's other rows. */
export function BasisQuestion({ row, unsaid }: BasisQuestionProps) {
  const { rowId, lift, load } = row;
  const { state, send, retry } = usePlannerSend();
  const [said, setSaid] = useState<Said | null>(null);
  const isAsking = load.kind === 'unclear' && load.asks === 'each_or_pair';
  const others = unsaid.filter((id) => id !== rowId);
  const isDisabled = state.kind === 'sending';

  const say = (basis: Said['basis'], rowIds: readonly string[]): void => {
    // Kept before the answer is in: one that may not be saved can then still be undone.
    setSaid({ basis, rowIds: [...(isAsking ? [] : (said?.rowIds ?? [])), ...rowIds] });
    void send({ kind: 'say_basis', basis, rowIds });
  };
  if (!isAsking && said === null) return null;
  return (
    <>
      <Wrap>
        {isAsking && (
          <>
            <Act
              {...{ isDisabled, label: `Each, ${lift.name}` }}
              onPress={() => say('dumbbell_each', [rowId])}
            >
              Each
            </Act>
            <Act
              {...{ isDisabled, label: `Pair, ${lift.name}` }}
              onPress={() => say('dumbbell_pair', [rowId])}
            >
              Pair
            </Act>
          </>
        )}
        {!isAsking && said !== null && others.length > 0 && (
          <Act
            {...{ isDisabled, label: `Same for ${others.length} more, ${lift.name}` }}
            onPress={() => say(said.basis, others)}
          >
            {`Same for ${others.length} more`}
          </Act>
        )}
        {!isAsking && said !== null && (
          <Act
            {...{ isDisabled, label: `Undo, ${lift.name}` }}
            tone="quiet"
            onPress={() => void send({ kind: 'unsay_basis', ...said })}
          >
            Undo
          </Act>
        )}
      </Wrap>
      <SendNote state={state} retry={retry} />
    </>
  );
}
