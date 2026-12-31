import { type ReactElement } from 'react';
import { SetsRepsLoad } from '@titan-design/react-ui/workout';

import type { PlannedWeightReading } from '../../plan/planned-weight-view';
import { plannedLoadCells } from './planned-weight-text';

/**
 * A planned lift's `3 × 8–10 @ 140 lb`, in the component the page header and the session rail use.
 * A load too long for its row goes under the counts instead of off the screen.
 */
export function PlannedLockup({
  sets,
  reps,
  weightLbs,
  reading,
  fontSize,
}: {
  sets: number;
  reps: number | string;
  weightLbs: number | null | undefined;
  reading: PlannedWeightReading | undefined;
  fontSize: number;
}): ReactElement {
  return (
    <SetsRepsLoad
      {...{ sets, reps, fontSize }}
      {...plannedLoadCells(weightLbs, reading)}
      style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' }}
    />
  );
}
