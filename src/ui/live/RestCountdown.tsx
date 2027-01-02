import { useState, type ReactElement } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useStore } from 'zustand';
import { Surface, TimerReadout, useOnSurfaceColor } from '@titan-design/react-ui';
import { RestTimer } from '@titan-design/react-ui/workout';
import { BODY_FONT } from '../fonts';

import { LOAD_LINES, REST_LINES } from '../../coach-copy/dashboard.js';
import type { Snapshot } from '../../dashboard/spa/adapter';
import { LoadCard } from '../control/LoadCard';
import { useHasLoadCard, useLoadDoubt } from '../control/use-load-card';
import { dashboardStore } from '../../dashboard/spa/store';
import { hasNextExercise, NextExerciseControl } from '../control/WorkoutButtons';
import { PlannedLockup } from '../../dashboard/spa/PlannedLockup';
import { useIsPhoneViewport } from '../../dashboard/spa/use-viewport';
import { BigButton } from './BigButton';
import { nextSetLine, restCaption } from './live-copy';
import { formatRepsRange, type DashboardModel, type RestTapModel } from './model';
import { restLayout, type RestLayout } from './rest-layout';
import { sendRestTap, type RestTapFailure, type RestTapKind } from './rest-taps';

type RestNext = NonNullable<Snapshot['restNext']>;

interface NextSet {
  line: string;
  /** The planned lift whose sets, reps and load go under the line. */
  lift?: RestNext;
  /** How to get to its load. */
  hint?: string;
}

interface RestLead {
  next: NextSet | undefined;
  /** Whether the load card is due. */
  hasCard: boolean;
  /** Whether the screen has a Next exercise button of its own. */
  hasNextButton: boolean;
}

/** What the server says this rest leads into. The page works out nothing about the plan itself. */
function useRestLead({ session }: DashboardModel): RestLead {
  const next = useStore(dashboardStore, ({ snapshot }) => snapshot?.restNext ?? null);
  const canMoveOn = useStore(dashboardStore, ({ snapshot }) => hasNextExercise(snapshot));
  const isNewLift = next?.move === 'next_exercise';
  const hasDoubt = useLoadDoubt() !== null;
  const hasLoadCard = useHasLoadCard();
  // A phone has the workout list, and its button, in a sheet.
  const isPhone = useIsPhoneViewport();
  // The card's buttons act on the lift just finished. "Do not lift" stays up whatever comes next.
  const hasCard = hasLoadCard && (hasDoubt || !isNewLift);
  // The card has the load of the lift in hand, and of no other.
  const isCovered = hasCard && next?.name === session.exerciseName;
  const isOffered = !hasDoubt && isNewLift && canMoveOn;
  const isHinted = isOffered && !isPhone && hasLoadCard;
  return {
    next: next === null ? undefined : nextSetInfo(next, isCovered, isHinted),
    hasCard,
    hasNextButton: isOffered && isPhone,
  };
}

function nextSetInfo(lift: RestNext, isCovered: boolean, isHinted: boolean): NextSet {
  const line = nextSetLine(lift.name, lift.setNumber, lift.sets);
  if (isCovered) return { line };
  return { line, lift, ...(isHinted ? { hint: REST_LINES.nextWeight.text } : {}) };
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
        fontFamily: BODY_FONT,
      }}
    >
      {children}
    </Text>
  );
}

function NextLines({
  next: { line, lift, hint },
  size,
  hintSize = size,
  tone = 'primary',
}: {
  next: NextSet;
  size: number;
  hintSize?: number;
  tone?: 'primary' | 'secondary';
}): ReactElement {
  return (
    <>
      <Line size={size} tone={tone}>
        {line}
      </Line>
      {lift !== undefined && (
        <PlannedLockup
          sets={lift.sets}
          reps={formatRepsRange(lift.repsLow, lift.repsHigh)}
          weightLbs={lift.weightLbs}
          reading={lift.weightReading}
          fontSize={Math.min(size, MAX_LOCKUP_TEXT)}
        />
      )}
      {lift !== undefined && lift.weightLbs === undefined && (
        <Line size={hintSize} tone="secondary">
          {LOAD_LINES.noOffer.text}
        </Line>
      )}
      {hint !== undefined && (
        <Line size={hintSize} tone="secondary">
          {hint}
        </Line>
      )}
    </>
  );
}

/**
 * The next lift and the button that moves on to it, on a phone. It goes under +30 s and Skip, so
 * neither one moves when the button becomes a question.
 */
function NextLiftCard({ next, size }: { next: NextSet; size: number }): ReactElement {
  return (
    <Surface raise={1} testID="next-lift-card" style={{ padding: 14, gap: 12 }}>
      <View style={{ gap: 2 }}>
        <NextLines next={next} size={size} />
      </View>
      <NextExerciseControl />
    </Surface>
  );
}

/** What comes next, how long the rest is, and why the last tap did not count if it did not. */
function RestLines({
  next,
  caption,
  failure,
  layout,
}: {
  next: NextSet | undefined;
  caption: string;
  failure: string | null;
  layout: RestLayout;
}): ReactElement {
  const { nextText, captionText } = layout;
  const nextLine = next !== undefined && (
    <View key="next" style={{ alignItems: layout.isBeside ? 'flex-start' : 'center' }}>
      <NextLines next={next} size={nextText} hintSize={captionText} />
    </View>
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

/** The longest load still fits beside an iPad's ring at this size. */
const MAX_LOCKUP_TEXT = 20;
const TIGHT_BUTTONS = { button: 64, buttonText: 24 };
/** The rest buttons are shorter than this on a phone only. */
const PHONE_BUTTON_BELOW = 100;

/** The ring, its lines and its buttons, for a rest whose length resolved (VW-441). */
function RestRing({
  model,
  totalSeconds,
  next,
  hasCard,
  hasNextButton,
}: {
  model: DashboardModel;
  totalSeconds: number;
} & RestLead): ReactElement {
  const layout = restLayout(useWindowDimensions());
  const rest = model.rest ?? null;
  const { tap, failure } = useRestTaps(rest);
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
        <RestLines
          next={hasNextButton ? undefined : next}
          caption={caption}
          failure={failure}
          layout={layout}
        />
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
        {hasNextButton && next && <NextLiftCard next={next} size={layout.nextText} />}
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
  const lead = useRestLead(model);
  const { next, hasCard, hasNextButton } = lead;
  const isPhone = restLayout(useWindowDimensions()).button < PHONE_BUTTON_BELOW;
  const card = hasCard && <LoadCard isPhone={isPhone} />;
  if (session.restSec !== null) {
    return <RestRing {...{ model, ...lead }} totalSeconds={session.restSec} />;
  }
  if (restElapsedMs === null) return card || null;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: eyebrowColor, fontSize: 11, fontWeight: '700', letterSpacing: 1 }}>
        REST
      </Text>
      <TimerReadout mode="up" elapsedMs={restElapsedMs} running />
      {hasNextButton && next && <NextLiftCard next={next} size={16} />}
      {!hasNextButton && next !== undefined && (
        <View>
          <NextLines next={next} size={13} tone="secondary" />
        </View>
      )}
      {card}
    </View>
  );
}
