// What a dumbbell weight counts, in the plan builder (VW-1298): a choice beside the weight box, and
// the answer to "each or pair?" in one tap.

import React, { useState } from 'react';
import { Button, Chip } from '@titan-design/react-ui';

import type { TargetLoadBasis } from '../../../store/types';
import { ButtonLabel } from './PanelCard';
import { CONTROL_HEIGHT, SPACE } from './design';

const CHOICES: readonly { basis: TargetLoadBasis; label: string }[] = [
  { basis: 'dumbbell_each', label: 'Each' },
  { basis: 'dumbbell_pair', label: 'Pair' },
];

const LINE = { display: 'flex', gap: SPACE.xs, alignItems: 'center', flexWrap: 'wrap' } as const;

/** Beside the weight box. `null`: nobody has said, and nothing is filled in. */
export function BasisChoice(props: {
  name: string;
  value: TargetLoadBasis | null;
  onPick: (basis: TargetLoadBasis) => void;
}): React.JSX.Element {
  return (
    <div role="group" aria-label={`What the weight counts for ${props.name}`} style={LINE}>
      {CHOICES.map(({ basis, label }) => (
        <Chip
          key={basis}
          variant={props.value === basis ? 'solid' : 'outline'}
          color={props.value === basis ? 'primary' : 'default'}
          isSelected={props.value === basis}
          accessibilityLabel={`${label}, weight for ${props.name}`}
          onPress={() => props.onPick(basis)}
          style={{ height: CONTROL_HEIGHT }}
        >
          {label}
        </Chip>
      ))}
    </div>
  );
}

export interface BasisAnswer {
  readonly plannedExerciseIds: readonly string[];
  readonly targetLoadBasis: TargetLoadBasis;
  readonly undo?: true;
}

/**
 * Answers a row that asks. Then it offers the same answer for the lift's other rows that ask, and
 * one Undo for all of it.
 */
export function BasisQuestion(props: {
  name: string;
  rowId: string;
  isAsking: boolean;
  /** The lift's other rows in the plan that still ask. */
  others: readonly string[];
  busy: boolean;
  onAnswer: (answer: BasisAnswer) => Promise<boolean>;
}): React.JSX.Element | null {
  const { name, rowId, isAsking, others, busy, onAnswer } = props;
  const [said, setSaid] = useState<BasisAnswer | null>(null);

  const say = async (targetLoadBasis: TargetLoadBasis, ids: readonly string[]): Promise<void> => {
    if (!(await onAnswer({ plannedExerciseIds: ids, targetLoadBasis }))) return;
    setSaid((before) => ({
      plannedExerciseIds: [...(before?.plannedExerciseIds ?? []), ...ids],
      targetLoadBasis,
    }));
  };
  const undo = async (answer: BasisAnswer): Promise<void> => {
    if (await onAnswer({ ...answer, undo: true })) setSaid(null);
  };

  if (isAsking) {
    return (
      <div style={{ ...LINE, marginTop: SPACE.xs }}>
        {CHOICES.map(({ basis, label }) => (
          <Act
            key={basis}
            label={label}
            says={`${label}, weight for ${name}`}
            busy={busy}
            onPress={() => void say(basis, [rowId])}
          />
        ))}
      </div>
    );
  }
  if (said === null) return null;
  return (
    <div style={{ ...LINE, marginTop: SPACE.xs }}>
      {others.length > 0 && (
        <Act
          label={`Same for ${others.length} more`}
          says={`Same for ${others.length} more of ${name}`}
          busy={busy}
          onPress={() => void say(said.targetLoadBasis, others)}
        />
      )}
      <Act
        label="Undo"
        says={`Undo what the weight counts for ${name}`}
        busy={busy}
        onPress={() => void undo(said)}
      />
    </div>
  );
}

function Act(props: {
  label: string;
  says: string;
  busy: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Button
      size="sm"
      variant="outline"
      style={{ height: CONTROL_HEIGHT }}
      aria-label={props.says}
      isDisabled={props.busy}
      onPress={props.onPress}
    >
      <ButtonLabel>{props.label}</ButtonLabel>
    </Button>
  );
}
