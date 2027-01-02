// Font mapping: font-heading=Space Grotesk, font-body=Nunito Sans (UI), font-sans=Inter (body)
import { useState } from 'react';
import { View, Text, type LayoutChangeEvent } from 'react-native';
import { Tooltip, getSemanticColors, useOnSurfaceColor } from '@titan-design/react-ui';
import { SetsRepsLoad, SetStrip, TempoDisplay } from '@titan-design/react-ui/workout';
import { BODY_FONT, HEADING_FONT } from '../fonts';
import {
  type DashboardModel,
  type SetupCard,
  AUTO_ARM_BADGE_TEXT,
  autoArmedBadge,
  autoArmedTitle,
  deriveActiveSetStates,
  derivePrescription,
  plannedLoadCaption,
  NO_VALUE,
  stageIsEnded,
  type EffortCell,
  type PrescriptionCells,
  type SessionModel,
} from './model';
import { type MassUnit } from './mass';
import { BarLoadCaption, BarLoadLockup } from './BarUnits';
import { type BarLoad } from '../../dashboard/spa/bar-lane';
import { WEIGHT_TO_FIND } from '../planner/load-words';
import { derivedTargetsCaption, effortAccessibleLabel, effortCaption } from './live-copy';

const t = getSemanticColors('dark');

/**
 * Raised-card separation, as a HAIRLINE rather than a shadow.
 *
 * titan 0.12.0 deleted `neumorphicShadows`, and the reason matters here: the
 * treatment needs a mid-tone ground (~75-90% L) for its dark half to fall onto.
 * These cards sit near 10% L, so that half was already collapsing and the cards
 * were carrying a one-sided smudge rather than the elevation they asked for.
 *
 * An INSET ring rather than a border, deliberately — a real `borderWidth` would
 * add a pixel to a card whose height is pinned to CONTROL_HEIGHT so it lines up
 * with its neighbour, and would push the inner content on a surface that is
 * already `overflow: 'hidden'`.
 */
const CARD_EDGE = { boxShadow: `inset 0 0 0 1px ${t['hairline-default']}` } as const;

/** Clamped linear interpolation of `v` between `vLo..vHi` as `w` runs `wLo..wHi`. */
function clampLerp(w: number, wLo: number, wHi: number, vLo: number, vHi: number): number {
  if (w <= wLo) return vLo;
  if (w >= wHi) return vHi;
  return vLo + ((w - wLo) / (wHi - wLo)) * (vHi - vLo);
}

/** "Last time · date" beside the lockup when its numbers are last time's (VW-643). */
function DerivedTargetsCaption({ session }: { session: SessionModel }) {
  const color = useOnSurfaceColor('tertiary');
  const caption = derivedTargetsCaption(session);
  if (caption === null) return null;
  return (
    <Text testID="derived-targets-caption" style={{ color, fontSize: 13, fontFamily: BODY_FONT }}>
      {caption}
    </Text>
  );
}

/**
 * The effort target caption (VW-670) in the rest-basis caption's style, with what it rests on
 * (the plan, or the tier and its corpus) on hover. Renders nothing without a target.
 */
export function EffortCaption({ effort }: { effort: EffortCell | null }) {
  const color = useOnSurfaceColor('tertiary');
  const caption = effortCaption(effort);
  if (effort === null || caption === null) return null;
  return (
    <Tooltip label={effort.basis} placement="bottom">
      <Text
        testID="effort-caption"
        accessibilityLabel={effortAccessibleLabel(caption, effort.basis)}
        style={{ color, fontSize: 13, fontFamily: BODY_FONT }}
      >
        {caption}
      </Text>
    </Tooltip>
  );
}

// --- Page-level exercise header -----------------------------------------------

/** Below this header width the targets line wraps under the name (at the set-heading ratio). */
const HEADER_WRAP = 480;
/** At/above this header width the targets render at full size. */
const HEADER_WIDE = 760;
/** Targets:name size ratio on the wrapped second line — matches ExerciseHeading (11 / 14). */
const SET_HEADING_RATIO = 11 / 14;
const HEADER_NAME_SIZE = 30;
/** With words for the load, the targets hold one line of a phone at this size. */
const WORDS_SIZE = 19;

/** Page-header strip height — the rail's 8px bar, thickened for the wall read. */
const HEADER_STRIP_HEIGHT = 10;
/** Tempo digit size in the header — the rail's compact chip, raised for the wall read. */
const HEADER_TEMPO_FONT = 13;
const SETUP_CARD_ANCHOR_LABEL: Record<NonNullable<SetupCard['anchor']>, string> = {
  low: 'Low',
  mid: 'Mid',
  chest: 'Chest',
  high: 'High',
};

/**
 * The expected setup card as one line: `Anchor: Mid · Hole 3 · Cable 36 · Normal`.
 * Each part is joined in only when present, so a
 * digest-seeded default (anchor only) reads as a short hint, not a padded row.
 */
function formatSetupCard(card: SetupCard): string {
  const parts =
    card.anchor === undefined ? [] : [`Anchor: ${SETUP_CARD_ANCHOR_LABEL[card.anchor]}`];
  if (card.mountHole !== undefined) parts.push(`Hole ${card.mountHole}`);
  if (card.cableLengthSetting !== undefined) parts.push(`Cable ${card.cableLengthSetting}`);
  if (card.mode !== undefined) parts.push(card.mode);
  return parts.join(' · ');
}

/**
 * The compact "AUTO" chip for an auto-armed active set (VW-265) — a hairline-outlined pill
 * matching the header's existing chrome ({@link CARD_EDGE}), with the auto-arm mechanism
 * (guided load vs the lifter's own reps) on hover rather than crowding the header with it.
 */
function AutoArmBadge({
  source,
  armSource,
}: {
  source: 'guided_load' | 'idle_rep';
  armSource: string | null;
}) {
  const textColor = useOnSurfaceColor('secondary');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Tooltip label={autoArmedTitle(source, armSource)} placement="bottom">
        <View
          testID="auto-arm-badge"
          style={{
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: 6,
            ...CARD_EDGE,
          }}
        >
          <Text
            style={{
              color: textColor,
              fontSize: 11,
              fontFamily: BODY_FONT,
              fontWeight: '700',
              letterSpacing: 1,
            }}
          >
            {AUTO_ARM_BADGE_TEXT}
          </Text>
        </View>
      </Tooltip>
      {/* VW-720: which source set this set's stop, so a plan number and an assumed one differ. */}
      {armSource !== null && (
        <Text
          testID="auto-arm-source"
          style={{ color: textColor, fontSize: 13, fontFamily: BODY_FONT }}
        >
          {armSource}
        </Text>
      )}
    </View>
  );
}

/**
 * The lockup's load for a bar two units share (VW-1105): the cables' total, or a dash when
 * either unit's setting is unknown, so the header never states a lighter bar than it holds.
 */
function withBarLoad(
  targets: PrescriptionCells | null,
  barLoad: BarLoad | null,
): PrescriptionCells | null {
  if (targets === null || barLoad === null) return targets;
  return barLoad.total === null
    ? { ...targets, load: NO_VALUE }
    : { ...targets, load: barLoad.total.value, unit: barLoad.total.unit };
}

/**
 * The workout title + targets — the exercise being performed, independent of how many
 * voltras drive it, so it lives at the TOP OF THE PAGE (above the live stage) and stays
 * visible across single/dual. NOT a published component.
 *
 * Two rows, per the north-star lockup: the name left with the `sets × reps @ load`
 * prescription pinned right at wall scale, then the per-set {@link SetStrip} running the
 * remaining width under the name with the prescribed tempo tucked right under the lockup.
 * The prescription shrinks with width and only wraps under the name (at the set-heading
 * size ratio) once too tight to shrink further.
 *
 * The strip is the ACTIVE exercise only — the rail keeps its own per-exercise rows, and
 * both read {@link deriveActiveSetStates} so they cannot disagree. Each element hides
 * independently when its data is absent: no prescription ⇒ no lockup, no sets ⇒ no strip,
 * no prescribed tempo ⇒ no tempo (a coach may genuinely leave it unset).
 */
export function ExerciseHeader({
  model,
  displayUnit = 'lbs',
  barLoad = null,
}: {
  model: DashboardModel;
  /** Client DISPLAY unit for the load readout (VW-63). Store weight stays lbs. */
  displayUnit?: MassUnit;
  /**
   * The load of a bar two units share (VW-1105): its total replaces the per-unit load in the
   * lockup, with the cables' sum in small text under it. Null for one unit or two handles.
   */
  barLoad?: BarLoad | null;
}) {
  const [w, setW] = useState(0);
  // On-surface primary text from the Surface context — see the note at the heading below.
  const nameColor = useOnSurfaceColor('primary');
  // Secondary, not primary: the lifter's name qualifies the exercise rather
  // than competing with it for the wall read.
  const lifterColor = useOnSurfaceColor('secondary');
  const onLayout = (e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width);
  const { session, connection, live } = model;
  // VW-265: the badge names the CURRENTLY ACTIVE set only — it disappears with the live
  // overlay once the set closes, same as the rest of this mid-set chrome.
  const autoArmSource = live ? autoArmedBadge(live) : null;
  const targets = withBarLoad(derivePrescription(session, displayUnit), barLoad);
  // The live bar's own caption, else what the planned number counts (VW-1176).
  const active = session.plannedExercises.find((planned) => planned.active);
  const loadCaption = barLoad?.caption ?? plannedLoadCaption(active, displayUnit);
  const setStates = deriveActiveSetStates(model);
  const wrap = w > 0 && w < HEADER_WRAP;
  const targetSize = wrap
    ? Math.round(HEADER_NAME_SIZE * SET_HEADING_RATIO) // set-heading ratio on the second line
    : Math.round(clampLerp(w || HEADER_WIDE, HEADER_WRAP, HEADER_WIDE, 22, 28));

  // A KNOWN disconnect (VW-68) — same reading EmptyLiveView uses. Unchanged: the shell owns
  // the disconnected messaging and this header stays hidden rather than duplicating it.
  const disconnected = connection?.connected === false;

  // No open session, but connected (or connection unknown) ⇒ no exercise to title (VMCP-03.08).
  // Keep the region rather than removing it — the wall's layout should not jump when a session
  // opens — but show the same idle copy EmptyLiveView's stage uses rather than the `Exercise N`
  // ordinal, which exists to name a genuinely open session and would misdescribe an idle wall.
  // A session that just ENDED (VW-261) gets its own heading rather than reusing the idle
  // "Waiting for a set" copy, which would misdescribe a wall that just finished a workout.
  const headingText = stageIsEnded(model)
    ? 'Session complete'
    : session.hasSession
      ? session.exerciseName
      : 'Waiting for a set';

  if (disconnected) return null;

  return (
    <View
      testID="exercise-header"
      onLayout={onLayout}
      className="border-border"
      style={{
        paddingHorizontal: 24,
        paddingTop: 20,
        paddingBottom: 16,
        borderBottomWidth: 1,
        gap: 10,
      }}
    >
      {/* The session-block title (VW-43) — only when the plan chain resolves one; no
          placeholder when it doesn't, so an ad-hoc/freestyle session shows no caption
          rather than an invented or generic label. */}
      {session.title !== null && (
        <Text
          testID="session-title"
          style={{
            color: lifterColor,
            fontSize: Math.round(HEADER_NAME_SIZE * SET_HEADING_RATIO),
            fontFamily: HEADING_FONT,
            fontWeight: '600',
          }}
        >
          {session.title}
        </Text>
      )}
      <View
        style={{
          flexDirection: wrap ? 'column' : 'row',
          alignItems: wrap ? 'flex-start' : 'baseline',
          justifyContent: 'space-between',
          gap: wrap ? 4 : 22,
        }}
      >
        <Text
          testID="exercise-header-name"
          style={{
            // On-surface primary text from the Surface context (LivePage's Surface root), not the
            // `text-text-primary` className — the className→CSS-var path renders black on the
            // standalone wall SPA (the var only exists inside titan's themed provider). The hook
            // returns literal hex, so the stage heading stays legible.
            color: nameColor,
            fontSize: HEADER_NAME_SIZE,
            fontFamily: HEADING_FONT,
            fontWeight: '700',
          }}
        >
          {headingText}
        </Text>
        {/* VW-265: only while the active set is streaming AND the server opened it itself. */}
        {autoArmSource && (
          <AutoArmBadge source={autoArmSource} armSource={live?.armSource ?? null} />
        )}
        {/* VW-169: whose set this is, shown ONLY for a guest working in — the wall is the
            owner's by default, and a name on every set would be noise that stops being read
            by the time it matters. */}
        {session.lifter !== null && (
          <Text
            style={{
              color: lifterColor,
              fontSize: Math.round(HEADER_NAME_SIZE * SET_HEADING_RATIO),
              fontFamily: HEADING_FONT,
              fontWeight: '600',
            }}
          >
            {session.lifter}
          </Text>
        )}
        {/* A bar with no prescription still shows its load (VW-1105): total big, sum small. */}
        {!targets && barLoad !== null && session.hasSession && (
          <BarLoadLockup load={barLoad} fontSize={targetSize} />
        )}
        {/* targets: pinned right when inline, tucked under the name (smaller) when wrapped. */}
        {targets && (
          <View style={{ alignItems: wrap ? 'flex-start' : 'flex-end', gap: 4 }}>
            <SetsRepsLoad
              sets={targets.sets}
              reps={targets.reps}
              load={session.isWeightToFind ? WEIGHT_TO_FIND : targets.load}
              unit={session.isWeightToFind ? '' : targets.unit}
              fontSize={wrap && session.isWeightToFind ? WORDS_SIZE : targetSize}
            />
            {loadCaption !== null && <BarLoadCaption caption={loadCaption} />}
            <DerivedTargetsCaption session={session} />
            <EffortCaption effort={targets.effort} />
          </View>
        )}
      </View>
      {/* The expected setup card at exercise start (VW-275) — anchor/mount/cable-length/mode,
          shown as a hint to check the rig before the first rep, never as a measurement of the
          set in progress. Hidden entirely with no session or no card resolved, same as the
          plan-title row above. */}
      {session.hasSession && session.expectedSetupCard != null && (
        <Text
          testID="expected-setup-card"
          style={{
            color: lifterColor,
            fontSize: Math.round(HEADER_NAME_SIZE * SET_HEADING_RATIO),
            fontFamily: HEADING_FONT,
            fontWeight: '600',
          }}
        >
          {formatSetupCard(session.expectedSetupCard)}
        </Text>
      )}
      {/* Strip + tempo. The whole row goes when it would carry neither, so the header
          collapses back to its one-line form rather than leaving a hairline of padding. */}
      {(setStates.length > 0 || session.tempo) && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
          <View style={{ flex: 1 }}>
            {setStates.length > 0 && <SetStrip sets={setStates} height={HEADER_STRIP_HEIGHT} />}
          </View>
          {/* The rail row's compact tempo chip verbatim (label + info off), sized up for
              the wall — the prescribed tempo, NOT the live phase-fill on the stage. */}
          {session.tempo && (
            <TempoDisplay
              tempo={session.tempo}
              size="sm"
              fontSize={HEADER_TEMPO_FONT}
              showLabel={false}
              showInfo={false}
            />
          )}
        </View>
      )}
    </View>
  );
}
