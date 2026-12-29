import React from 'react';
import { Surface, useMeasuredWidth } from '@titan-design/react-ui';

import { type MassUnit } from '../../live-page/mass';
import { useIsNarrowViewport } from '../../use-viewport';
import { RADIUS, SPACE } from '../design';
import { EVIDENCE_COLUMN_MIN_WIDTH, EvidenceColumn } from './EvidenceColumn';
import { NEXT_TIME_COLUMN_WIDTH, NextTimeColumn } from './NextTimeColumn';
import { VERDICT_COLUMN_WIDTH, VerdictColumn } from './VerdictColumn';
import type { SessionSummaryExercise } from '../../../read-models/session-summary-view';

const BAND_PADDING = SPACE.lg;
const COLUMN_GAP = SPACE.xl;

/** The narrowest band that holds all three columns side by side. */
const ROW_MIN_WIDTH =
  2 * BAND_PADDING +
  VERDICT_COLUMN_WIDTH +
  EVIDENCE_COLUMN_MIN_WIDTH +
  NEXT_TIME_COLUMN_WIDTH +
  2 * COLUMN_GAP;

/**
 * One exercise, read left to right: how it moved, the sets behind that, and
 * what next time holds. One raised plane per band and no tone border; the
 * verdict word carries the tone. A band too narrow for the three stacks them top
 * to bottom at full width, since the two fixed columns leave the evidence a few
 * pixels wide. It asks its own width, not the viewport's, which the nav rail shares.
 */
export function ExerciseBand(props: {
  exercise: SessionSummaryExercise;
  displayUnit: MassUnit;
}): React.JSX.Element {
  const narrowViewport = useIsNarrowViewport();
  const { width, onLayout } = useMeasuredWidth();
  // The viewport only answers for the first render, before the band is measured.
  const narrow = width === null ? narrowViewport : width < ROW_MIN_WIDTH;
  return (
    <Surface
      level="raised"
      onLayout={onLayout}
      style={{ borderRadius: RADIUS.card, overflow: 'hidden' }}
    >
      <div
        data-testid="summary-band"
        style={{
          display: 'flex',
          flexDirection: narrow ? 'column' : 'row',
          alignItems: narrow ? 'stretch' : 'flex-start',
          gap: narrow ? SPACE.sm : COLUMN_GAP,
          paddingLeft: BAND_PADDING,
          paddingRight: BAND_PADDING,
          paddingTop: SPACE.sm,
          paddingBottom: SPACE.sm,
        }}
      >
        <VerdictColumn exercise={props.exercise} narrow={narrow} />
        <EvidenceColumn exercise={props.exercise} displayUnit={props.displayUnit} />
        <NextTimeColumn exercise={props.exercise} displayUnit={props.displayUnit} narrow={narrow} />
      </div>
    </Surface>
  );
}
