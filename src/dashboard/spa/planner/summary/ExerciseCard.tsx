import React, { useState } from 'react';
import { Pressable } from 'react-native';
import {
  ChevronRightIcon,
  Pill,
  Surface,
  Typography,
  useMeasuredWidth,
  useOnSurfaceColor,
} from '@titan-design/react-ui';

import { TOUCH_TARGET_PX } from '../../checkin/CheckinSteps';
import type { MassUnit } from '../../live-page/mass';
import { RADIUS, SPACE, TABULAR } from '../design';
import { cardRows } from '../session-card-model';
import { repScheme, strengthFact } from '../session-summary-model';
import { NextTime } from './NextTime';
import { LineRows, StackedRows } from './SetRows';
import { VerdictLine } from './VerdictLine';
import type { SessionSummaryExercise } from '../../../read-models/session-summary-view';

/** A card this wide also shows best speed and estimated max on every row. */
const WIDE_CARD_PX = 480;

/** One lift, finished: the plan, each set, how it moved, and next time's load. */
export function ExerciseCard(props: {
  exercise: SessionSummaryExercise;
  displayUnit: MassUnit;
  /** One line per set, for a phone. */
  hasLineRows: boolean;
}): React.JSX.Element {
  const { exercise, displayUnit } = props;
  const [isOpen, setOpen] = useState(false);
  const { width, onLayout } = useMeasuredWidth();
  const rows = cardRows(exercise, displayUnit);
  const shared = { rows, displayUnit, isOpen };
  return (
    <Surface level="raised" onLayout={onLayout} style={{ borderRadius: RADIUS.card }}>
      <div
        data-testid="summary-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          padding: `${SPACE.xs}px ${props.hasLineRows ? SPACE.sm : SPACE.md}px`,
        }}
      >
        <CardHead
          exercise={exercise}
          canOpen={rows.some((row) => row.speeds.length > 0)}
          isOpen={isOpen}
          onPress={() => setOpen(!isOpen)}
        />
        <Plan exercise={exercise} />
        {props.hasLineRows ? (
          <LineRows {...shared} />
        ) : (
          <StackedRows {...shared} isWide={(width ?? 0) >= WIDE_CARD_PX} />
        )}
        <VerdictLine exercise={exercise} rows={rows} />
        <Strength exercise={exercise} displayUnit={displayUnit} />
        <NextTime exercise={exercise} displayUnit={displayUnit} />
      </div>
    </Surface>
  );
}

const HEAD_ROW = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: SPACE.xs,
  minHeight: TOUCH_TARGET_PX,
} as const;

/** The whole head is the button, so the tap lands anywhere on the lift's name. */
function CardHead(props: {
  exercise: SessionSummaryExercise;
  canOpen: boolean;
  isOpen: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const title = <Title exercise={props.exercise} />;
  if (!props.canOpen) return <div style={HEAD_ROW}>{title}</div>;
  return (
    <Pressable role="button" aria-expanded={props.isOpen} onPress={props.onPress}>
      <div style={HEAD_ROW}>
        {title}
        <div style={{ display: 'flex', alignItems: 'center', gap: SPACE.xxs, flexShrink: 0 }}>
          <Typography variant="body2" color="secondary">
            Reps
          </Typography>
          <Disclosure isOpen={props.isOpen} />
        </div>
      </div>
    </Pressable>
  );
}

function Title(props: { exercise: SessionSummaryExercise }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: SPACE.xs }}>
      <Typography variant="h6" style={{ fontWeight: '700' }}>
        {props.exercise.name}
      </Typography>
      {props.exercise.exerciseId === null && (
        <Pill size="sm" variant="outline" tone="neutral">
          no exercise named
        </Pill>
      )}
    </div>
  );
}

/** titan 0.24 exports no down or up chevron, so its right chevron turns. */
function Disclosure(props: { isOpen: boolean }): React.JSX.Element {
  const ink = useOnSurfaceColor('secondary');
  const turn = props.isOpen ? '-90deg' : '90deg';
  return (
    <span style={{ display: 'inline-flex', transform: `rotate(${turn})` }}>
      <ChevronRightIcon size={18} color={ink} />
    </span>
  );
}

function Plan(props: { exercise: SessionSummaryExercise }): React.JSX.Element | null {
  const scheme = repScheme(props.exercise);
  if (scheme === null) return null;
  return (
    <Typography variant="body2" color="secondary" style={TABULAR}>
      {`Plan ${scheme}`}
    </Typography>
  );
}

/** Lines up with the verdict's words, past its tone bar. */
const STRENGTH_INDENT = 18;

function Strength(props: {
  exercise: SessionSummaryExercise;
  displayUnit: MassUnit;
}): React.JSX.Element | null {
  const fact = strengthFact(props.exercise, props.displayUnit);
  if (fact === null) return null;
  return (
    <div style={{ paddingLeft: STRENGTH_INDENT }}>
      <Typography variant="body2" color="secondary" style={TABULAR}>
        {fact}
      </Typography>
    </div>
  );
}
