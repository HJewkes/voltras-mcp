import React from 'react';
import {
  Pill,
  TipTrigger,
  Typography,
  getSemanticColors,
  useSurfaceMode,
} from '@titan-design/react-ui';

import { SUMMARY_FRAGMENTS as LINES } from '../../../../coach-copy/dashboard.js';
import { fillSlots } from '../../../../coach-copy/fill.js';
import { TOUCH_TARGET_PX } from '../../checkin/CheckinSteps';
import { type MassUnit } from '../../../../ui/live/mass';
import {
  disagreement,
  lastSessionLine,
  nextLoadText,
  nextTimeChip,
  serverProse,
  usualRange,
  type Disagreement,
} from '../session-summary-model';
import { FIGURE, SPACE, TABULAR } from '../design';
import { TipLabel } from './TipLabel';
import type {
  SessionSummaryExercise,
  SessionSummaryProgression,
} from '../../../read-models/session-summary-view';

const DISAGREEMENT_COPY: Record<Disagreement, { label: string; tip: string }> = {
  'moved-well-missed-reps': {
    label: LINES.movedWellMissedRepsLabel.text,
    tip: LINES.movedWellMissedRepsTip.text,
  },
  'moved-well-plan-backs-off': {
    label: LINES.movedWellPlanBacksOffLabel.text,
    tip: LINES.movedWellPlanBacksOffTip.text,
  },
  'struggled-plan-adds': {
    label: LINES.struggledPlanAddsLabel.text,
    tip: LINES.struggledPlanAddsTip.text,
  },
};

type CardProps = { exercise: SessionSummaryExercise; displayUnit: MassUnit };

/** The load for next time and the step that lands on it, then the session before and any caveat. */
export function NextTime(props: CardProps): React.JSX.Element | null {
  // An old page: a later session sets the next load, so only the look back stays (VW-1212).
  const advises = !props.exercise.trainedSince;
  if (!advises && props.exercise.previous === null) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', paddingTop: SPACE.sm }}>
      {advises && <Advice {...props} />}
      <LastSession {...props} />
      {advises && <Caveats {...props} />}
    </div>
  );
}

function Advice(props: CardProps): React.JSX.Element {
  const colors = getSemanticColors(useSurfaceMode());
  const { progression } = props.exercise;
  return (
    <div
      data-testid="summary-next-time"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: SPACE.xs,
        paddingTop: SPACE.xxs,
        borderTop: `1px solid ${colors['hairline-default']}`,
      }}
    >
      <Typography
        variant="body2"
        color="secondary"
        numberOfLines={1}
        style={{ fontWeight: '600', flexShrink: 0 }}
      >
        {LINES.nextTimeKickerLabel.text}
      </Typography>
      {progression === null ? (
        <TipLabel
          size="touch"
          label="No recommendation"
          tip={props.exercise.progressionNote ?? 'Nothing to progress.'}
        />
      ) : (
        <Recommendation {...props} progression={progression} />
      )}
    </div>
  );
}

function Recommendation(
  props: CardProps & { progression: SessionSummaryProgression },
): React.JSX.Element {
  const chip = nextTimeChip(props.exercise, props.displayUnit) ?? '';
  const load = nextLoadText(props.exercise, props.displayUnit);
  return (
    <TipTrigger
      label={chip}
      content={
        <Typography variant="body2">
          {serverProse(props.progression.reasoning, props.displayUnit)}
        </Typography>
      }
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: SPACE.xs,
          minHeight: TOUCH_TARGET_PX,
        }}
      >
        {/* No load to move from (a band or damper lift): the step alone is the advice. */}
        {load !== null && <Load {...load} />}
        {/* Neutral, never a status tone: a back-off is a plan, not an alarm. */}
        <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          <Pill size="md" variant="outline" tone="neutral">
            {chip}
          </Pill>
        </div>
      </div>
    </TipTrigger>
  );
}

/** On a bar two units share, the total with what to set each unit to under it. */
function Load(props: { load: string; each: string | null }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
      <Typography variant="h6" numberOfLines={1} style={FIGURE}>
        {props.load}
      </Typography>
      {props.each !== null && (
        <Typography variant="body2" color="secondary" numberOfLines={1} style={TABULAR}>
          {props.each}
        </Typography>
      )}
    </div>
  );
}

function LastSession(props: CardProps): React.JSX.Element | null {
  const line = lastSessionLine(props.exercise, props.displayUnit);
  if (line === null) return null;
  return (
    <Typography variant="body2" color="secondary" style={TABULAR}>
      {line}
    </Typography>
  );
}

function Caveats(props: CardProps): React.JSX.Element {
  const kind = disagreement(props.exercise);
  const range = usualRange(props.exercise);
  const drift = props.exercise.loadDrift;
  return (
    <div style={{ display: 'flex', columnGap: SPACE.sm, flexWrap: 'wrap' }}>
      {range !== null && (
        <TipLabel
          size="touch"
          label={fillSlots(LINES.usualRangeLabel.text, {
            low: `${range.expectedLow}`,
            high: `${range.expectedHigh}`,
          })}
          tip={fillSlots(LINES.usualRangeTip.text, { basis: range.basis })}
        />
      )}
      {kind !== null && <TipLabel size="touch" {...DISAGREEMENT_COPY[kind]} />}
      {drift !== null && (
        <TipLabel
          size="touch"
          label={`Load drift ${signed(drift.deltaPct)} pts`}
          tip={serverProse(drift.reason, props.displayUnit)}
        />
      )}
    </div>
  );
}

function signed(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${rounded}` : rounded < 0 ? `−${-rounded}` : '0';
}
