import React from 'react';

import type { MassUnit } from '../../../../ui/live/mass';
import { useIsNarrowViewport, useIsWideViewport } from '../../use-viewport';
import { SPACE } from '../design';
import { columnOfEach } from '../session-card-model';
import { ExerciseCard } from './ExerciseCard';
import type { SessionSummaryExercise } from '../../../read-models/session-summary-view';

/** One card per exercise: a single column on a phone, two on an iPad held upright, then three. */
export function ExerciseCards(props: {
  exercises: readonly SessionSummaryExercise[];
  displayUnit: MassUnit;
}): React.JSX.Element {
  const isNarrow = useIsNarrowViewport();
  const isWide = useIsWideViewport();
  const columns = isNarrow ? 1 : isWide ? 3 : 2;
  const placed = columnOfEach(props.exercises, columns);
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: SPACE.sm }}>
      {Array.from({ length: columns }, (_, column) => (
        <div
          key={column}
          data-testid="summary-column"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: SPACE.sm,
            flex: '1 1 0',
            minWidth: 0,
          }}
        >
          {props.exercises
            .filter((_exercise, i) => placed[i] === column)
            .map((exercise) => (
              <ExerciseCard
                key={exercise.exerciseId ?? 'unattributed'}
                exercise={exercise}
                displayUnit={props.displayUnit}
                hasLineRows={isNarrow}
              />
            ))}
        </div>
      ))}
    </div>
  );
}
