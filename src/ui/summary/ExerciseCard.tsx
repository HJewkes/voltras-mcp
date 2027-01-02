import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import {
  ChevronRightIcon,
  Pill,
  Surface,
  Typography,
  useMeasuredWidth,
  useOnSurfaceColor,
} from '@titan-design/react-ui';

import { TOUCH_TARGET_PX } from '../../dashboard/spa/checkin/CheckinSteps';
import type { MassUnit } from '../live/mass';
import { RADIUS, SPACE, TABULAR } from '../../dashboard/spa/planner/design';
import { barLoadsLine, cardRows } from './session-card-model';
import { repScheme, strengthFact } from './session-summary-model';
import { NextTime } from './NextTime';
import { LineRows, StackedRows } from './SetRows';
import { VerdictLine } from './VerdictLine';
import type { SessionSummaryExercise } from '../../dashboard/read-models/session-summary-view';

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
  const scheme = repScheme(exercise);
  const shared = { rows, displayUnit, isOpen };
  return (
    <Surface level="raised" onLayout={onLayout} style={{ borderRadius: RADIUS.card }}>
      <View
        testID="summary-card"
        style={{
          paddingVertical: SPACE.xs,
          paddingHorizontal: props.hasLineRows ? SPACE.sm : SPACE.md,
        }}
      >
        <CardHead
          exercise={exercise}
          canOpen={rows.some((row) => row.speeds.length > 0)}
          isOpen={isOpen}
          onPress={() => setOpen(!isOpen)}
        />
        <QuietLine text={barLoadsLine(exercise, displayUnit)} />
        <QuietLine text={scheme === null ? null : `Plan ${scheme}`} />
        {props.hasLineRows ? (
          <LineRows {...shared} />
        ) : (
          <StackedRows {...shared} isWide={(width ?? 0) >= WIDE_CARD_PX} />
        )}
        <VerdictLine exercise={exercise} rows={rows} />
        <Strength exercise={exercise} displayUnit={displayUnit} />
        <NextTime exercise={exercise} displayUnit={displayUnit} />
      </View>
    </Surface>
  );
}

const HEAD_ROW = {
  flexDirection: 'row',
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
  if (!props.canOpen) return <View style={HEAD_ROW}>{title}</View>;
  return (
    <Pressable role="button" aria-expanded={props.isOpen} onPress={props.onPress}>
      <View style={HEAD_ROW}>
        {title}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.xxs }}>
          <Typography variant="body2" color="secondary">
            Reps
          </Typography>
          <Disclosure isOpen={props.isOpen} />
        </View>
      </View>
    </Pressable>
  );
}

function Title(props: { exercise: SessionSummaryExercise }): React.JSX.Element {
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        flexShrink: 1,
        alignItems: 'center',
        columnGap: SPACE.xs,
      }}
    >
      <Typography variant="h6" style={{ fontWeight: '700' }}>
        {props.exercise.name}
      </Typography>
      {props.exercise.exerciseId === null && (
        <Pill size="sm" variant="outline" tone="neutral">
          no exercise named
        </Pill>
      )}
    </View>
  );
}

/** titan 0.24 exports no down or up chevron, so its right chevron turns. */
function Disclosure(props: { isOpen: boolean }): React.JSX.Element {
  const ink = useOnSurfaceColor('secondary');
  const turn = props.isOpen ? '-90deg' : '90deg';
  return (
    <View style={{ transform: [{ rotate: turn }] }}>
      <ChevronRightIcon size={18} color={ink} />
    </View>
  );
}

function QuietLine(props: { text: string | null }): React.JSX.Element | null {
  if (props.text === null) return null;
  return (
    <Typography variant="body2" color="secondary" style={TABULAR}>
      {props.text}
    </Typography>
  );
}

/** Lines up with the verdict's words, past its tone bar. */
const STRENGTH_INDENT = 18;

function Strength(props: {
  exercise: SessionSummaryExercise;
  displayUnit: MassUnit;
}): React.JSX.Element {
  return (
    <View style={{ paddingLeft: STRENGTH_INDENT }}>
      <QuietLine text={strengthFact(props.exercise, props.displayUnit)} />
    </View>
  );
}
