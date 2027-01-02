import { type ReactElement } from 'react';
import { View } from 'react-native';
import { getSemanticColors } from '@titan-design/react-ui';
import { SetStrip } from '@titan-design/react-ui/workout';

import type { TodaysExercise } from '../../dashboard/read-models/todays-workout.js';
import { formatRepsRange, plannedSetStates } from '../../dashboard/spa/live-page/model';
import { PlannedLockup } from '../../dashboard/spa/PlannedLockup';
import { loadNote } from './start/start-model';
import { HEADING, Line } from './card-parts';

const HAIRLINE = getSemanticColors('dark')['hairline-default'];

/** Today's lifts in the plan's order, for a phone, which has no session rail to show them. */
export function TodaysList({ exercises }: { exercises: readonly TodaysExercise[] }): ReactElement {
  return (
    <View testID="todays-list">
      {exercises.map((exercise) => (
        <ExerciseRow key={exercise.order} exercise={exercise} />
      ))}
    </View>
  );
}

/** Sets and reps, the planned load, what changed, and a bar for each set. */
function ExerciseRow({ exercise }: { exercise: TodaysExercise }): ReactElement {
  const { sets, repsLow, repsHigh, weightLbs, weightReading } = exercise;
  // The planned load beside it is in pounds whatever the switch says, as on the load card.
  const note = loadNote(exercise, 'lbs');
  const strip = plannedSetStates(sets, repsLow, repsHigh);
  return (
    <View style={{ gap: 5, paddingVertical: 8, borderTopWidth: 1, borderColor: HAIRLINE }}>
      <Line size={17} weight="700" font={HEADING}>
        {exercise.name}
      </Line>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          columnGap: 12,
        }}
      >
        <PlannedLockup
          {...{ sets, weightLbs }}
          reps={formatRepsRange(repsLow, repsHigh)}
          reading={weightReading}
          fontSize={16}
        />
        {note !== null && (
          <Line size={15} isDim>
            {note}
          </Line>
        )}
      </View>
      {strip.length > 0 && <SetStrip sets={strip} height={6} />}
    </View>
  );
}
