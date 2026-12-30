import { useState, type ReactElement } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { TimerReadout, useOnSurfaceColor } from '@titan-design/react-ui';
import { RestTimer } from '@titan-design/react-ui/workout';

import { REST_LINES } from '../../../coach-copy/dashboard.js';
import { LoadCard } from '../control/LoadCard';
import { useHasLoadCard } from '../control/use-load-card';
import { BigButton } from './BigButton';
import { nextSetLine, restCaption, setCountLine } from './live-copy';
import { activeCompletedSets, type DashboardModel, type RestTapModel } from './model';
import { restLayout, type RestLayout } from './rest-layout';
import { sendRestTap, type RestTapFailure, type RestTapKind } from './rest-taps';

/**
 * The honest "next up" line, or undefined when the store can't name one. Same exercise while
 * sets remain; otherwise the next planned exercise (VW-49). Never invented.
 */
function nextSetInfo(model: DashboardModel): string | undefined {
  const { session } = model;
  const doneCount = activeCompletedSets(session).length;
  if (session.plannedSets !== null && doneCount < session.plannedSets) {
    return setCountLine(
      nextSetLine(session.exerciseName, doneCount + 1, session.plannedSets),
      session,
    );
  }
  const activeIndex = session.plannedExercises.findIndex((e) => e.active);
  const next = activeIndex >= 0 ? session.plannedExercises[activeIndex + 1] : undefined;
  return next && nextSetLine(next.name, 1, next.plannedSets);
}

/**
 * +30 s and Skip, and the line to show when the last tap did not count. The line stays until
 * the next tap or until another rest is on screen.
 */
function useRestTaps(rest: RestTapModel | null) {
  const [failure, setFailure] = useState<RestTapFailure | null>(null);
  const tap = (kind: RestTapKind): void => {
    if (rest === null) return;
    setFailure(null);
    void sendRestTap(kind, rest).then(setFailure);
  };
  const isCurrent = failure?.shownRestId === (rest?.restId ?? null);
  return { tap, failure: isCurrent ? (failure?.line ?? null) : null };
}

function RestButtons({
  rest,
  layout,
  isInRow,
  onTap,
}: {
  rest: RestTapModel;
  layout: RestLayout;
  isInRow: boolean;
  onTap: (kind: RestTapKind) => void;
}): ReactElement {
  const size = { height: layout.button, fontSize: layout.buttonText };
  const extend = (
    <BigButton label={REST_LINES.extendButton.text} onPress={() => onTap('extend')} {...size} />
  );
  const skip = (
    <BigButton
      label={REST_LINES.skipButton.text}
      onPress={() => onTap('skip')}
      tone="brand"
      isDisabled={rest.skipped}
      {...size}
    />
  );
  if (isInRow) {
    return (
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {extend}
        {skip}
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row' }}>{extend}</View>
      <View style={{ flexDirection: 'row' }}>{skip}</View>
    </View>
  );
}

function Line({
  size,
  tone,
  children,
}: {
  size: number;
  tone: 'primary' | 'secondary';
  children: string;
}) {
  const color = useOnSurfaceColor(tone);
  return (
    <Text
      style={{
        color,
        fontSize: size,
        lineHeight: Math.round(size * 1.3),
        fontFamily: '"Nunito Sans", sans-serif',
      }}
    >
      {children}
    </Text>
  );
}

/** What comes next, how long the rest is, and why the last tap did not count if it did not. */
function RestLines({
  next,
  caption,
  failure,
  layout,
}: {
  next: string | undefined;
  caption: string;
  failure: string | null;
  layout: RestLayout;
}): ReactElement {
  const { nextText, captionText } = layout;
  const nextLine = next !== undefined && (
    <Line key="next" size={nextText} tone="primary">
      {next}
    </Line>
  );
  const captionLine = (
    <View key="caption" testID="rest-caption">
      <Line size={captionText} tone="secondary">
        {caption}
      </Line>
    </View>
  );
  return (
    <View style={{ gap: 4, alignItems: layout.isBeside ? 'flex-start' : 'center' }}>
      {layout.isBeside ? [nextLine, captionLine] : [captionLine, nextLine]}
      {failure !== null && (
        <View testID="rest-tap-failure" role="alert">
          <Line size={captionText} tone="primary">
            {failure}
          </Line>
        </View>
      )}
    </View>
  );
}

const TIGHT_BUTTONS = { button: 64, buttonText: 24 };
/** The rest buttons are shorter than this on a phone only. */
const PHONE_BUTTON_BELOW = 100;

/** The ring, its lines and its buttons, for a rest whose length resolved (VW-441). */
function RestRing({
  model,
  totalSeconds,
  next,
}: {
  model: DashboardModel;
  totalSeconds: number;
  next: string | undefined;
}): ReactElement {
  const layout = restLayout(useWindowDimensions());
  const rest = model.rest ?? null;
  const { tap, failure } = useRestTaps(rest);
  const hasCard = useHasLoadCard();
  // Beside the ring there is room for the card or for tall buttons, not for both.
  const isTight = hasCard && layout.isBeside;
  const buttons = isTight ? { ...layout, ...TIGHT_BUTTONS } : layout;
  const card = hasCard && <LoadCard isPhone={layout.button < PHONE_BUTTON_BELOW} />;
  const caption = restCaption(totalSeconds, model.session.restBasis, rest);
  return (
    <View
      testID="rest-countdown"
      style={{
        flexDirection: layout.isBeside ? 'row' : 'column',
        alignItems: layout.isBeside ? 'center' : 'stretch',
        gap: layout.isBeside ? 32 : 16,
      }}
    >
      <View style={{ alignItems: 'center' }}>
        <RestTimer
          variant="ring"
          size={layout.ring}
          totalSeconds={totalSeconds}
          elapsedMs={model.restElapsedMs ?? 0}
          visible
          displayOnly
          onSkip={() => {}}
          onAddTime={() => {}}
        />
      </View>
      <View style={{ ...(layout.isBeside ? { flex: 1 } : {}), gap: 16 }}>
        <RestLines next={next} caption={caption} failure={failure} layout={layout} />
        {layout.isBeside && card}
        {rest !== null && (
          <RestButtons
            rest={rest}
            layout={buttons}
            isInRow={isTight || !layout.isBeside}
            onTap={tap}
          />
        )}
        {!layout.isBeside && card}
      </View>
    </View>
  );
}

/**
 * The rest countdown. A draining ring whenever a rest length resolved
 * ({@link DashboardModel.session.restSec}), with +30 s and Skip once there is a rest to change
 * (VW-1128). Without a length (no session) an honest count-UP readout. Hidden entirely before
 * any rest clock is running.
 */
export function RestCountdown({ model }: { model: DashboardModel }): ReactElement | null {
  const { session, restElapsedMs } = model;
  const eyebrowColor = useOnSurfaceColor('tertiary');
  const next = nextSetInfo(model);
  const isPhone = restLayout(useWindowDimensions()).button < PHONE_BUTTON_BELOW;
  const card = <LoadCard isPhone={isPhone} />;
  if (session.restSec !== null) {
    return <RestRing model={model} totalSeconds={session.restSec} next={next} />;
  }
  if (restElapsedMs === null) return card;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: eyebrowColor, fontSize: 11, fontWeight: '700', letterSpacing: 1 }}>
        REST
      </Text>
      <TimerReadout mode="up" elapsedMs={restElapsedMs} running />
      {next !== undefined && (
        <Line size={13} tone="secondary">
          {next}
        </Line>
      )}
      {card}
    </View>
  );
}
