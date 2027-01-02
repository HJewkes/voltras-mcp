// Font mapping: font-heading=Space Grotesk, font-body=Nunito Sans (UI), font-sans=Inter (body)
import { useState } from 'react';
import { Text, View, type LayoutChangeEvent } from 'react-native';
import { useStore } from 'zustand';
import { LiveFatiguePanel, Surface, useOnSurfaceColor } from '@titan-design/react-ui';
import { SessionRail } from '@titan-design/react-ui/workout';
import { ExerciseHeader } from './ExerciseHeader';
import { DivergingLiveStage } from './DivergingLiveStage';
import { hasBoundSide, settledOnBothSides } from './diverging-stage-model';
import { RestView } from './RestView';
import { EmptyLiveView, SessionEndedView } from './EmptyLiveView';
import { setFatigueState } from './fatigue-state';
import { IsometricWalkthrough } from './IsometricWalkthrough';
import { IsometricVerdictCard } from './IsometricVerdictCard';
import { deriveIsometricVerdictCard } from './isometric-verdict-model';
import {
  deriveMissedSetsMetric,
  derivePaceMetrics,
  derivePaceSuggestion,
  deriveRailExercises,
  railBarLoads,
  railPlannedCaptions,
  withFirstWeight,
  withLoadInDoubt,
  deriveRailMetrics,
  liveRepCount,
  stageIsEmpty,
  stageIsEnded,
  workingCompletedSets,
  type DashboardModel,
  type LiveDashboardModel,
} from './model';
import { FATIGUE_PANEL_CHROME, FATIGUE_PANEL_FALLBACK_BODY } from './panel-geometry';
import type { DivergingHeroModel, LimbAsymmetry, LiveFatigueModel } from './fatigue-model';
import { BarLoadCaption, BarUnitsChip } from './BarUnits';
import { AlertCue } from './LiveControlsRow';
import { exertionMessage } from './live-copy';
import { type BarLoad, type BarView } from '../../dashboard/spa/bar-lane';
import { UnfinishedCard } from '../control/Connect';
import { unfinishedWorkout } from '../control/unfinished-view';
import {
  offeredWorkout,
  StartWorkoutCard,
  WorkoutListButtons,
  WorkoutNoticeCard,
} from '../control/WorkoutButtons';
import { dashboardStore } from '../../dashboard/spa/store';
import { UnitToggle } from '../../dashboard/spa/UnitToggle';
import { useTodaysWorkout } from '../control/use-todays-workout';
import { ReadyScreen } from '../control/start/ReadyScreen';
import { ConnectBar, StartScreen } from '../control/start/StartScreen';
import { withTodaysPlan } from '../control/start/start-model';
import { StageLoadCard } from '../control/LoadCard';
import { useCardGivesLoad, useHasLoadCard, useLoadDoubt } from '../control/use-load-card';
import { readFirstWeight, readLoadView } from '../control/load-view';
import { useIsPhoneViewport } from '../../dashboard/spa/use-viewport';
import { OpenSetLine, PhoneFatigueStage } from './PhoneFatigue';
import { PhoneSessionStrip, stripCount } from './PhoneSessionStrip';
import { type MassUnit } from './mass';

export type LivePageVariant = 'live' | 'live-dual';

/**
 * ⚠ PORTING RULE: LAYOUT GOES THROUGH `style`, NEVER A TAILWIND CLASS.
 *
 * The lab original expressed layout as `className="flex-1 flex-row"`, which works in
 * titan's Storybook (nativewind's babel transform turns className into styles). This app
 * has no such transform — it generates titan's Tailwind CSS instead and lets
 * react-native-web consume the class strings. That works for COLOUR
 * (`bg-surface-base` has nothing to fight) but silently loses for LAYOUT: RNW injects its
 * own base View rules (`flex-direction: column; flex-shrink: 0; flex-basis: auto`) at the
 * SAME CSS specificity and LATER in the sheet, so `.flex-row`/`.flex-1` never win. The
 * failure is silent — the page renders, just stacked and collapsed to its min width.
 *
 * Colour classNames are fine and stay. Layout must be a `style` prop.
 */

/** Floor the live panel around phone width so it stops collapsing on a narrow window. */
const PANEL_MIN_WIDTH = 390;
/** Rail title fallback — a generic label, never an invented session name (VW-43). */
const UNTITLED_SESSION = 'Session';
/** The pace read-model speaks in minutes; `SessionRail` takes milliseconds. */
const MS_PER_MINUTE = 60_000;

// The panel's own geometry (chrome, body default, column widths) now lives in
// `panel-geometry.ts` — the IDLE stage prefigures this exact skeleton and the two must not
// drift apart. Imported above.

/**
 * The single-Voltra live stage (VMCP-05.02): titan's `LiveFatiguePanel` — the velocity
 * hero and the athlete-level fatigue card (RPE + verdict lights + ROM progression +
 * ghost-spark) as one aura-flooded organism.
 *
 * No `header` prop: the exercise identity and targets are the PAGE-level
 * {@link ExerciseHeader} above this, and the panel's own lite header would duplicate it.
 *
 * The panel sizes its body in fixed px rather than flexing, so the stage height is
 * measured and fed down — otherwise it renders at titan's 508 default and either
 * underfills a wall display or overflows a short one.
 */
function SingleFatigueStage({
  model,
  fatigue,
  bar,
}: {
  model: LiveDashboardModel;
  fatigue: LiveFatigueModel;
  /** A bar two units share (VW-1105): its agreement chip sits above the one lane. */
  bar: BarView | null;
}) {
  const [stageH, setStageH] = useState(0);
  const bodyHeight =
    stageH > 0 ? Math.max(0, stageH - FATIGUE_PANEL_CHROME) : FATIGUE_PANEL_FALLBACK_BODY;
  const { live, session } = model;
  const verdict = setFatigueState({
    lossPct: live.velocityLossPct,
    stop: live.fatigueStop,
    verdict: fatigue.verdict,
  });
  return (
    // The chip sits OUTSIDE the measured view, so the panel's body is sized to what is left
    // under it rather than overflowing the stage by the chip's height.
    <View style={{ flex: 1 }}>
      {bar !== null && (
        // The set's exertion verdict keeps its place beside the units chip: a bar moves from
        // the two-sided stage (whose controls row carried it) to this one (VW-1105).
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            paddingHorizontal: 16,
            paddingVertical: 8,
          }}
        >
          <AlertCue
            status={verdict}
            message={exertionMessage(live.velocityLossPct, live.fatigueStop.pct)}
            mode="full"
          />
          <BarUnitsChip chip={bar.chip} />
        </View>
      )}
      <View
        style={{ flex: 1 }}
        onLayout={(e: LayoutChangeEvent) => setStageH(e.nativeEvent.layout.height)}
      >
        <LiveFatiguePanel
          model={fatigue}
          aura={verdict}
          // The hero's own source — per-rep MEAN concentric velocity, not on the fatigue
          // model. `liveRepIndex` marks the latest settled rep (`settledReps`).
          velocity={{
            velocities: live.repVelocities,
            targetReps: session.targetReps ?? undefined,
            liveRepIndex: live.repVelocities.length - 1,
            lossThresholds: live.fatigueStop.bands,
          }}
          bodyHeight={bodyHeight}
        />
      </View>
    </View>
  );
}

export interface LivePageProps {
  /** Which stage to show in the main region. */
  variant?: LivePageVariant;
  /** The dashboard store snapshot, projected by `ui/live/live-view.ts`. */
  model: DashboardModel;
  /**
   * The diverging dual hero (VMCP-04.05), projected by `mapStoreToDivergingHeroModel`.
   * Required for `variant === 'live-dual'`; ignored otherwise. A null SIDE is an unbound
   * slot and renders an awaiting wing, never a fabricated or mirrored limb.
   */
  hero?: DivergingHeroModel;
  /**
   * The L/R imbalance callout, off `mapStoreToFatigueModel`. Null whenever it cannot be
   * computed honestly, in which case the stage simply declines to draw it — except on a
   * `setup_confounded` gate (VW-272), where it renders `fatigue.asymmetrySetup`'s reason
   * instead.
   */
  asymmetry?: LimbAsymmetry | null;
  /**
   * The athlete-level fatigue read-model, off `mapStoreToFatigueModel`. Drives the single
   * stage's {@link LiveFatiguePanel}. `null` when no set is active — the stage switch has
   * already fallen through to rest/empty by then, so the panel never sees it.
   */
  fatigue?: LiveFatigueModel | null;
  /**
   * The set just finished, off `mapLastSetToFatigueModel`. The phone's rest screen reads its
   * line and charts from it (VW-1118); null while a set is open or before one has closed.
   */
  lastSet?: LiveFatigueModel | null;
  /**
   * A bar two units share (VW-1105), off `deriveBarView`: one lane with the agreement chip,
   * and the cables' total in place of one unit's load. Null for one unit or two handles,
   * which render exactly as before.
   */
  bar?: BarView | null;
}

/**
 * The North Star wall-dashboard CONTENT (mounts inside `DashboardShell`'s children slot):
 * the persistent {@link SessionRail} context beside the live stage.
 *
 * PORTED from titan's `Lab/North Star` specimen, now store-fed. One deliberate reduction
 * against the lab original, because the store cannot honestly supply the data:
 *   - The REST stage IS now ported ({@link RestView}, VW-60), but only shows what the store
 *     can source between sets: the recap comes from the completed-set log (the `live`
 *     overlay is null while resting), peak force / ROM are hidden (no `CompletedSet`
 *     source), and the countdown ring draws only when a rest TARGET is prescribed (VW-51) —
 *     otherwise it falls back to the honest count-up, never the lab's hardcoded 120s.
 *   - `live-dual` renders the DIVERGING hero ({@link DivergingLiveStage}, VMCP-04.05) off
 *     real per-slot telemetry (VW-71). An unbound slot shows an honest awaiting wing, never
 *     a fabricated or mirrored limb. It replaced a stacked two-voltra stage (each in its
 *     own full live view) that duplicated every shared read-out and scrolled on a short wall.
 *
 * The rail footer pace read-out IS now wired (VW-290): the snapshot carries a
 * plan-derived `sessionPace`, so the rail shows sets left, a projected finish, and
 * a clock against the planned budget. A session with no plan attached carries no
 * pace, and the footer stays as absent as it was before.
 */
export function LivePage({
  variant = 'live',
  model,
  hero,
  asymmetry = null,
  fatigue = null,
  lastSet = null,
  bar = null,
}: LivePageProps) {
  // The wall's DISPLAY unit (VW-63) — a store slice so it persists across reloads
  // (`store.ts`'s `setDisplayUnit`); never mutates the model, only how it's read.
  const displayUnit = useStore(dashboardStore, (s) => s.displayUnit);
  const setDisplayUnit = useStore(dashboardStore, (s) => s.setDisplayUnit);
  // The isometric walkthrough is SSE-fed independently of `model` (VW-198) — it hides
  // itself when no hold is in progress, so it's safe to always mount here.
  const isometric = useStore(dashboardStore, (s) => s.isometric);
  // The verdict card (VW-264) is SSE-fed the same way, and dwells on its own clock — the
  // store's 1 s tick is what expires it, so no timer lives in the component.
  const isometricResult = useStore(dashboardStore, (s) => s.isometricResult);
  const nowMs = useStore(dashboardStore, (s) => s.nowMs);
  const setStartMs = useStore(dashboardStore, (s) => s.accumulator.setStartMs);
  const verdict = deriveIsometricVerdictCard({
    result: isometricResult,
    hold: isometric,
    setStartMs,
    nowMs,
  });
  // While a load is in doubt, the header and the rail give the plan and not the units' last word.
  const hasLoadDoubt = useLoadDoubt() !== null;
  // The live readout outlasts its set, and in a rest it would count as one more set (VW-1260).
  const isSetOpen = model.live !== null && fatigue !== null;
  const isBeforeWorkout = stageIsEmpty(model) && !model.session.hasSession;
  const todaysWorkout = useTodaysWorkout();
  const today = isBeforeWorkout ? todaysWorkout : null;
  const snapshot = useStore(dashboardStore, (s) => s.snapshot);
  const unfinished = unfinishedWorkout(snapshot);
  // Its sets are in the store alone, and the plan shown is its plan.
  const cutOff = unfinished?.canContinue === true ? unfinished : null;
  const session =
    today === null ? model.session : withTodaysPlan(model.session, today, nowMs, cutOff);
  const firstWeight = isSetOpen ? null : readFirstWeight(snapshot);
  const weighed = withFirstWeight(session, firstWeight);
  const told = {
    ...model,
    live: isSetOpen ? model.live : null,
    session: hasLoadDoubt ? withLoadInDoubt(weighed) : weighed,
  };
  const barLoads = railBarLoads(told.session, displayUnit, bar?.load ?? null, isSetOpen);
  const plannedCaptions = railPlannedCaptions(told.session, displayUnit, barLoads);
  const exercises = deriveRailExercises(told, displayUnit, barLoads);
  // Volume/Tonnage rollup (VW-52), plus a "Missed: N" tile (VW-262) when at
  // least one set missed its rep floor — appended, never replacing, so a
  // session with nothing to flag keeps the plain rollup.
  const missedTile = deriveMissedSetsMetric(model);
  // The plan-derived pace footer (VW-290) — "Left" / "ETA" tiles, and the
  // minutes half of the same estimate as the rail's own clock + budget below.
  // Empty with no plan attached, which is what keeps the footer hidden.
  const pace = session.sessionPace;
  const metrics = [
    ...(deriveRailMetrics(model, displayUnit) ?? []),
    ...(missedTile ? [missedTile] : []),
    ...derivePaceMetrics(pace),
  ];
  // Working sets only (VW-260) — warmup/probe/technique sets are real and logged, but
  // don't advance the header's "sets done" pace figure.
  const completedSets = workingCompletedSets(model.session).length;
  const isPhone = useIsPhoneViewport();
  const isResting = !isSetOpen && !stageIsEmpty(model) && !stageIsEnded(model);
  // The load card says what is on the units, so the line above it gives the plan. A rest before a
  // new lift has no card.
  const hasPlannedLine =
    isResting &&
    readLoadView(snapshot) !== null &&
    snapshot?.restNext?.move !== 'next_exercise' &&
    model.session.plannedExercises.some((e) => e.active && e.weightLbs !== null);
  const hasOwnLine = hasPlannedLine || hasLoadDoubt || told.session.isWeightToFind === true;
  const headerLoad = hasOwnLine ? null : (bar?.load ?? null);
  const hasLoadOnCard = useCardGivesLoad(model.session);
  const isCardDue = useHasLoadCard() && (stageIsEmpty(model) || hasLoadDoubt);
  const loadCard = !isResting && isCardDue && <StageLoadCard isPhone={isPhone} />;
  const rail = {
    title: session.title ?? UNTITLED_SESSION,
    exercises,
    // Fractional credit for the set in progress — the lab's 0.75 stood in for
    // "part-way through"; with real reps we know how far.
    setsDone: completedSets + liveSetProgress(model) + (cutOff?.setsDone ?? 0),
    running: model.live !== null,
    // The pace estimate's minutes half (VW-290): the header's ⏱ readout and
    // its pace marker. Both omitted without a plan, so the rail renders
    // exactly as it did before rather than clocking against nothing.
    ...(pace
      ? {
          elapsedMs: pace.elapsedMinutes * MS_PER_MINUTE,
          budgetMs: pace.plannedMinutes * MS_PER_MINUTE,
        }
      : {}),
    // Session rollup tiles (Volume / Load), folded from the exercise-tagged set log
    // (VW-52). Undefined before the first set closes, so the header hides them rather
    // than showing zeros. No Fatigue tile — no honest session-wide signal to source it.
    metrics: metrics.length > 0 ? metrics : undefined,
  };
  const isPlanned = session.plannedExercises.length > 0;
  const workoutButtons = <WorkoutListButtons setsDone={stripCount(rail, isPlanned)} />;
  const workoutCards = today === null && (stageIsEmpty(model) || stageIsEnded(model)) && (
    <>
      <StartWorkoutCard isPhone={isPhone} isAfterWorkout={stageIsEnded(model)} />
      {offeredWorkout(snapshot) === null && <UnfinishedCard isPhone={isPhone} />}
    </>
  );
  const railNotes = (
    <>
      <RailBarCaptions
        loads={barLoads}
        planned={plannedCaptions}
        shown={exercises.map((exercise) => exercise.name)}
      />
      <PaceSuggestionCaption
        sentence={derivePaceSuggestion(pace, model.session.plannedExercises)}
      />
    </>
  );
  // The load card has to say what is on the units, because this screen does not.
  const isReady = stageIsEmpty(model) && isCardDue && hasLoadOnCard && !hasLoadDoubt;
  const readyLift = isReady
    ? todaysWorkout?.exercises.find(({ name }) => name === model.session.exerciseName)
    : undefined;
  const stage =
    today !== null ? (
      <StartScreen {...{ today, isPhone }} />
    ) : readyLift !== undefined ? (
      <ReadyScreen lift={readyLift} {...{ displayUnit, isPhone }} />
    ) : (
      <LiveStage
        {...{ variant, model, hero, asymmetry, fatigue, lastSet, bar, displayUnit, isPhone }}
      />
    );
  const connectBar = isBeforeWorkout && today === null && <ConnectBar isPhone={isPhone} />;
  const overlays = (
    <>
      <IsometricWalkthrough signal={isometric} />
      <IsometricVerdictCard card={verdict.visible ? verdict.card : null} />
    </>
  );

  if (isPhone) {
    // The strip carries the session's title, and the rest screen names the next set itself.
    const untitled = { ...told, session: { ...told.session, title: null } };
    return (
      <Surface level="base" style={{ flex: 1 }}>
        <PhoneSessionStrip
          // A workout that ends closes its list, which would cover what comes after it.
          key={snapshot?.session?.sessionId ?? 'none'}
          rail={rail}
          isPlanned={isPlanned}
          below={
            <>
              {railNotes}
              {workoutButtons}
              {/* The corner spot would cover the fatigue line, so the switch lives in here. */}
              <View style={{ alignItems: 'flex-end', padding: 16 }}>
                <UnitToggle unit={displayUnit} onChange={setDisplayUnit} placement="inline" />
              </View>
            </>
          }
        />
        {!isResting && today === null && (
          <ExerciseHeader model={untitled} displayUnit={displayUnit} barLoad={headerLoad} />
        )}
        {loadCard}
        <WorkoutNoticeCard isPhone />
        {workoutCards}
        <View style={{ flex: 1, minHeight: 0 }}>{stage}</View>
        {connectBar}
        {overlays}
      </Surface>
    );
  }

  return (
    // The page's charcoal plane (surface-base) and the on-surface colour context root: every
    // stage below (header, live/rest/empty) resolves its text colour from this Surface instead
    // of grabbing a token. Layout still via `style` — see the PORTING RULE above.
    <Surface level="base" style={{ flex: 1, flexDirection: 'row' }}>
      {/* With no workout and no plan there is no session to show. */}
      {!(isBeforeWorkout && today === null) && (
        <View style={{ width: 272 }}>
          {/* Fills the wrapper's height the way it filled the page row before the caption. */}
          <SessionRail {...rail} width={272} style={{ flex: 1 }} />
          {railNotes}
          {workoutButtons}
        </View>
      )}
      {/* The lab hardcoded 76% / 7.3k / MOD here; the tiles above are the real rollup. */}

      {/* Panel floors at ~phone width so the live view stops collapsing; rail-aware
          breakpoints below this are a later pass. */}
      <View style={{ flex: 1, minWidth: PANEL_MIN_WIDTH }}>
        {/* workout title + targets + the active exercise's set strip — page-level, always
            visible, independent of single/dual. */}
        {today === null && (
          <ExerciseHeader model={told} displayUnit={displayUnit} barLoad={headerLoad} />
        )}
        {loadCard}
        <WorkoutNoticeCard isPhone={false} />
        {workoutCards}
        <View style={{ flex: 1, minHeight: 0 }}>{stage}</View>
        {connectBar}
      </View>
      {/* Subtle wall-corner unit toggle — overlays the stage, out of the reading path. A page that
          can set a load has it in the top bar, clear of the buttons. */}
      {snapshot?.control !== 'load' && <UnitToggle unit={displayUnit} onChange={setDisplayUnit} />}
      {overlays}
    </Surface>
  );
}

/** The main region's one stage: the open set (two-sided or single), idle, ended or rest. */
function LiveStage({
  variant,
  model,
  hero,
  asymmetry,
  fatigue,
  lastSet,
  bar,
  displayUnit,
  isPhone,
}: Omit<Required<LivePageProps>, 'hero'> &
  Pick<LivePageProps, 'hero'> & { displayUnit: MassUnit; isPhone: boolean }) {
  // "Do not lift" is above the stage then, so it must not say to start a set.
  const hasLoadDoubt = useLoadDoubt() !== null;
  const hasLoadOnCard = useCardGivesLoad(model.session);
  return variant === 'live-dual' && model.live !== null && fatigue && hero && hasBoundSide(hero) ? (
    // Dual + a set streaming + at least one BOUND slot ⇒ the diverging hero
    // (VMCP-04.05). Three guards worth keeping straight:
    //   - a LIVE set, because rest and idle are SESSION-level rather than
    //     per-limb, so both variants fall through to the same stages below
    //     instead of each growing a bilateral copy of them. `fatigue` is what
    //     actually carries "a set is OPEN" — see the note on the single stage
    //     below for why `model.live` alone does not;
    //   - a bound side, because an ordinary single-Voltra session runs on the
    //     `primary` slot and leaves BOTH sides null — drawing the diverging
    //     stage there gives an empty axis and an "awaiting both" note while the
    //     athlete is mid-set and the single view would have shown the lift.
    <DivergingLiveStage
      model={model as LiveDashboardModel}
      hero={hero}
      asymmetry={asymmetry ?? null}
      asymmetrySetup={fatigue?.asymmetrySetup ?? null}
      fatigueVerdict={fatigue?.verdict ?? null}
      phoneLine={
        isPhone ? (
          <OpenSetLine
            model={model as LiveDashboardModel}
            fatigue={fatigue}
            settledReps={settledOnBothSides(hero)}
          />
        ) : null
      }
    />
  ) : model.live !== null && fatigue ? (
    // The single-Voltra stage (VMCP-05.02) — velocity hero + the real fatigue card.
    // It needs no display unit: the body is velocity/RPE/ROM only, and the page
    // header + rest stage are the mass consumers.
    //
    // `fatigue` is the ACTIVE-SET signal here, not decoration. It is derived from
    // `snapshot.sets.active`, which ends when the set ends. `model.live` does NOT:
    // on `set ended` the SSE controller deliberately keeps the terminal rep's
    // readout and only drops the motion anchor (`live-stream.ts`, VW-57), so the
    // overlay stays non-null for the WHOLE rest period. Gating a "is a set
    // streaming" decision on it alone reads "streamed recently" as "streaming now".
    isPhone ? (
      <PhoneFatigueStage model={model as LiveDashboardModel} fatigue={fatigue} bar={bar} />
    ) : (
      <SingleFatigueStage model={model as LiveDashboardModel} fatigue={fatigue} bar={bar} />
    )
  ) : stageIsEmpty(model) ? (
    // Nothing streaming, logged, or resting ⇒ the designed idle stage, not a blank
    // RestView (the barren no-session / pre-first-set view).
    <EmptyLiveView
      model={model}
      barLoad={bar?.load ?? null}
      isBrief={hasLoadDoubt}
      // With no workout and the cables free, the weight they are set to does not matter.
      hasLoadOnCard={hasLoadOnCard || isFreeBetweenWorkouts(model)}
    />
  ) : stageIsEnded(model) ? (
    // The session that produced this recap has since ended (VW-261) ⇒ route to the
    // summary instead of leaving the rest recap on screen with no session behind it.
    <SessionEndedView />
  ) : (
    // No OPEN set, session still open ⇒ the rest stage: recap of the set just
    // finished + countdown. Reachable again as of an earlier change: while the stage
    // was gated on the stale `model.live` overlay, this branch was effectively dead
    // between sets and the wall showed a frozen velocity stage for the whole rest
    // period instead.
    <RestView model={model} displayUnit={displayUnit} isPhone={isPhone} lastSet={lastSet} />
  );
}

const isFreeBetweenWorkouts = ({ session }: DashboardModel): boolean =>
  !session.hasSession && session.loadState === 'unloaded';

/**
 * What each bar row's load covers, and what a planned row's number counts (VW-1176), under the
 * rail and named by exercise (VW-1114): titan's `SessionRail` rows take a load but no caption.
 * Renders nothing when no row needs one.
 */
function RailBarCaptions({
  loads,
  planned,
  shown,
}: {
  loads: ReadonlyMap<string, BarLoad>;
  planned: ReadonlyMap<string, string>;
  shown: readonly string[];
}) {
  const captions = shown.flatMap((name) => {
    const caption = loads.get(name)?.caption ?? planned.get(name);
    return caption === undefined ? [] : [{ name, caption }];
  });
  if (captions.length === 0) return null;
  return (
    <View testID="rail-bar-captions" style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6 }}>
      {captions.map(({ name, caption }) => (
        <BarLoadCaption key={name} caption={`${name} · ${caption}`} />
      ))}
    </View>
  );
}

/**
 * The pace suggestion under the rail (VMCP-02.76). Titan's `SessionRail` has no footer
 * slot yet, so the sentence sits in its own caption; nothing renders without one.
 */
function PaceSuggestionCaption({ sentence }: { sentence: string | null }) {
  const color = useOnSurfaceColor('secondary');
  if (sentence === null) return null;
  return (
    <Text
      className="font-body"
      style={{ color, fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingVertical: 10 }}
    >
      {sentence}
    </Text>
  );
}

/**
 * How far into the current set we are, as a fraction of a set (0 when not mid-set).
 *
 * Needs a rep target to be a fraction of anything; without one the set contributes 0 to
 * the pace bar rather than a guess.
 */
function liveSetProgress(model: DashboardModel): number {
  const { live, session } = model;
  if (!live || session.targetReps === null || session.targetReps === 0) return 0;
  return Math.min(liveRepCount(live) / session.targetReps, 1);
}
