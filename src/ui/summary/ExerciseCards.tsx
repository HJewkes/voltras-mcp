import React from 'react';
import { View } from 'react-native';

import type { MassUnit } from '../live/mass';
import { useIsNarrowViewport, useIsWideViewport } from '../../dashboard/spa/use-viewport';
import { SPACE } from '../../dashboard/spa/planner/design';
import { columnOfEach } from './session-card-model';
import { ExerciseCard } from './ExerciseCard';
import type { SessionSummaryExercise } from '../../dashboard/read-models/session-summary-view';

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
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: SPACE.sm }}>
      {Array.from({ length: columns }, (_, column) => (
        <View key={column} testID="summary-column" style={{ gap: SPACE.sm, flex: 1, minWidth: 0 }}>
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
        </View>
      ))}
    </View>
  );
}
