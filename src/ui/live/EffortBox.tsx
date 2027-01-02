import { useRef, useState, type ReactElement } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import { Surface, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';
import { BODY_FONT, HEADING_FONT } from '../fonts';

import { REST_LINES } from '../../coach-copy/dashboard.js';
import type { ReportedRir } from '../../schemas/set.js';
import { dashboardStore } from '../../dashboard/spa/store';
import { BigButton } from './BigButton';
import { EFFORT_ANSWERS, UNDO_SECONDS, sendEffort, undoSecondsLeft } from './effort-taps';
import { effortAnswerLabel, effortSavedLine, effortUndoLine } from './live-copy';
import { recapCompletedSets, type DashboardModel } from './model';
import { effortLayout, type EffortLayout } from './rest-layout';
import type { RestTapFailure } from './rest-taps';

const t = getSemanticColors('dark');

function Line({
  size,
  tone,
  children,
}: {
  size: number;
  tone: 'primary' | 'secondary';
  children: string;
}): ReactElement {
  const color = useOnSurfaceColor(tone);
  return (
    <Text
      style={{
        color,
        fontSize: size,
        lineHeight: Math.round(size * 1.3),
        fontFamily: BODY_FONT,
      }}
    >
      {children}
    </Text>
  );
}

/** One tap at a time, and the moment this screen's own answer landed, which starts the undo. */
function useEffortTaps(setId: string) {
  const [saved, setSaved] = useState<{ setId: string; atMs: number } | null>(null);
  const [failure, setFailure] = useState<RestTapFailure | null>(null);
  const isBusy = useRef(false);
  const send = async (rir: ReportedRir | null): Promise<void> => {
    if (isBusy.current) return;
    isBusy.current = true;
    setFailure(null);
    const failed = await sendEffort(setId, rir);
    if (failed !== null) setFailure(failed);
    else setSaved(rir === null ? null : { setId, atMs: Date.now() });
    isBusy.current = false;
  };
  return {
    send: (rir: ReportedRir | null) => void send(rir),
    savedAtMs: saved?.setId === setId ? saved.atMs : null,
    failure: failure?.shownRestId === setId ? failure.line : null,
  };
}

function Question({
  layout,
  onAnswer,
}: {
  layout: EffortLayout;
  onAnswer: (rir: ReportedRir) => void;
}): ReactElement {
  return (
    <View style={{ gap: layout.gap }}>
      <Line size={layout.questionText} tone="primary">
        {REST_LINES.effortQuestion.text}
      </Line>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {EFFORT_ANSWERS.map((rir) => (
          <BigButton
            key={rir}
            label={String(rir)}
            accessibilityLabel={`${rir} ${effortAnswerLabel(rir)}`}
            onPress={() => onAnswer(rir)}
            height={layout.tile}
            fontSize={layout.tileText}
          />
        ))}
      </View>
    </View>
  );
}

function UndoBar({ secondsLeft, size }: { secondsLeft: number; size: number }): ReactElement {
  const track = { height: 4, borderRadius: 2 };
  return (
    <View style={{ gap: 6 }}>
      <View style={{ ...track, backgroundColor: t['hairline-default'] }}>
        <View
          style={{
            ...track,
            width: `${(secondsLeft / UNDO_SECONDS) * 100}%`,
            backgroundColor: t['text-secondary'],
          }}
        />
      </View>
      <Line size={size} tone="secondary">
        {effortUndoLine(secondsLeft)}
      </Line>
    </View>
  );
}

function Answer({
  rir,
  setNumber,
  secondsLeft,
  layout,
  onUndo,
}: {
  rir: ReportedRir;
  setNumber: number;
  secondsLeft: number;
  layout: EffortLayout;
  onUndo: () => void;
}): ReactElement {
  const color = useOnSurfaceColor('primary');
  return (
    <View testID="effort-answer" style={{ gap: layout.gap }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <Text
          style={{
            color,
            fontSize: layout.answerText,
            fontWeight: '700',
            fontFamily: HEADING_FONT,
          }}
        >
          {String(rir)}
        </Text>
        <View style={{ flex: 1 }}>
          <Line size={layout.bodyText} tone="primary">
            {effortAnswerLabel(rir)}
          </Line>
          <Line size={layout.smallText} tone="secondary">
            {effortSavedLine(setNumber)}
          </Line>
        </View>
        {secondsLeft > 0 && (
          <View style={{ flexDirection: 'row', width: layout.undoWidth }}>
            <BigButton
              label={REST_LINES.effortUndoButton.text}
              onPress={onUndo}
              height={layout.undo}
              fontSize={layout.undoText}
            />
          </View>
        )}
      </View>
      {secondsLeft > 0 && <UndoBar secondsLeft={secondsLeft} size={layout.smallText} />}
    </View>
  );
}

/**
 * "How many more reps could you do?" about the set just finished (VW-499). The answer takes the
 * question's place in a box of fixed height, so nothing below it moves. Optional: the rest runs
 * whether or not it is answered. Absent when that set takes no answer.
 */
export function EffortBox({ model }: { model: DashboardModel }): ReactElement | null {
  const { rest } = model;
  if (rest?.effort == null) return null;
  return <EffortCard model={model} setId={rest.restId} reported={rest.effort.reported} />;
}

function EffortCard({
  model,
  setId,
  reported,
}: {
  model: DashboardModel;
  setId: string;
  reported: ReportedRir | null;
}): ReactElement {
  const layout = effortLayout(useWindowDimensions());
  const nowMs = useStore(dashboardStore, (s) => s.nowMs);
  const { send, savedAtMs, failure } = useEffortTaps(setId);
  return (
    <Surface raise={1} testID="effort-box" style={{ padding: layout.pad, gap: 8 }}>
      <View style={{ minHeight: layout.height, justifyContent: 'center' }}>
        {reported === null ? (
          <Question layout={layout} onAnswer={send} />
        ) : (
          <Answer
            rir={reported}
            setNumber={recapCompletedSets(model.session).length}
            secondsLeft={savedAtMs === null ? 0 : undoSecondsLeft(savedAtMs, nowMs)}
            layout={layout}
            onUndo={() => send(null)}
          />
        )}
      </View>
      {failure !== null && (
        <View role="alert">
          <Line size={layout.smallText} tone="primary">
            {failure}
          </Line>
        </View>
      )}
    </Surface>
  );
}
