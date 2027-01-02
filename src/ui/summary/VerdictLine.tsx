import React from 'react';
import { View } from 'react-native';
import {
  STATE_LABEL,
  TONE_TOKEN,
  Typography,
  getSemanticColors,
  useSurfaceMode,
} from '@titan-design/react-ui';

import { SUMMARY_FRAGMENTS as LINES } from '../../coach-copy/dashboard.js';
import { TOUCH_TARGET_PX } from '../../dashboard/spa/checkin/CheckinSteps';
import { FIGURE, SPACE, TABULAR } from '../../dashboard/spa/planner/design';
import { verdictReason, type CardRow } from './session-card-model';
import { absentReason, type AbsentReason } from './session-summary-model';
import { TipLabel } from './TipLabel';
import type { SessionSummaryExercise } from '../../dashboard/read-models/session-summary-view';

const ABSENT_COPY: Record<AbsentReason, { label: string; tip: string }> = {
  'not-scored': { label: LINES.notScoredLabel.text, tip: LINES.notScoredTip.text },
  'no-bar-speed': { label: LINES.noBarSpeedLabel.text, tip: LINES.noBarSpeedTip.text },
  'no-verdict': { label: LINES.noVerdictLabel.text, tip: LINES.noVerdictTip.text },
};

/** titan's dark `status-error` is too dim on the raised plane, so alarm uses its light step. */
const TONE_INK = { ...TONE_TOKEN, alarm: 'status-error-light' } as const;

/** A tone bar, the verdict's word, and what it read. The bar only repeats what the words say. */
export function VerdictLine(props: {
  exercise: SessionSummaryExercise;
  rows: readonly CardRow[];
}): React.JSX.Element {
  const { exercise, rows } = props;
  const colors = getSemanticColors(useSurfaceMode());
  const absent = absentReason(exercise);
  const tone = exercise.verdict === null ? 'text-tertiary' : TONE_INK[exercise.verdict.tone];
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: SPACE.sm,
        minHeight: TOUCH_TARGET_PX,
        marginTop: SPACE.sm,
      }}
    >
      <View style={{ width: 6, borderRadius: 3, backgroundColor: colors[tone] }} />
      {absent !== null && <TipLabel size="touch" variant="body1" {...ABSENT_COPY[absent]} />}
      {exercise.verdict !== null && (
        <View style={{ flexShrink: 1, justifyContent: 'center' }}>
          <Typography variant="h6" style={FIGURE}>
            {STATE_LABEL[exercise.verdict.state]}
          </Typography>
          <Typography variant="body2" color="secondary" style={TABULAR}>
            {verdictReason(exercise, rows)}
          </Typography>
        </View>
      )}
    </View>
  );
}
