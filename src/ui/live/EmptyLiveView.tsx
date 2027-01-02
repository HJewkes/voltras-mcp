// Font mapping: font-heading=Space Grotesk, font-body=Nunito Sans (UI), font-sans=Inter (body)
import { useEffect, useState, type ReactElement } from 'react';
import { Text, View, type LayoutChangeEvent } from 'react-native';
import { useStore } from 'zustand';
import {
  AwardIcon,
  BluetoothIcon,
  DumbbellIcon,
  EmptyState,
  Link,
  Metric,
  MetricGroup,
  Surface,
  getSemanticColors,
  panelLayout,
  useOnSurfaceColor,
} from '@titan-design/react-ui';
import { LiveAuraFrame, PlaceholderStrip } from '@titan-design/react-ui/workout';
import { type DashboardModel } from './model';
import { formatMass } from './mass';
import { BarLoadCaption } from './BarUnits';
import { type BarLoad } from '../../dashboard/spa/bar-lane';
import { canConnectUnplanned } from '../control/connect-view';
import { isWorkoutBusy, workoutStore } from '../control/workout-taps';
import { dashboardStore } from '../../dashboard/spa/store';
import { LATEST_SESSION, routeHash, type Route } from '../../dashboard/spa/routing';
import { MONO_FONT } from '../fonts';
import { openRoute } from './open-route';
import {
  IDLE_BAR_LOAD_HEIGHT,
  IDLE_COPY_GAP,
  IDLE_LOAD_HEIGHT,
  idleStageSplit,
  panelBodyHeight,
} from './panel-geometry';

/*
 * ⚠ PORTING RULE (see LivePage.tsx): layout via `style`, colour via className / tokens.
 * titan's own `EmptyState` expresses its padding and centring as Tailwind classes, which
 * this app silently drops (RNW's base View rules win), so every box it sits in centres it
 * through `style` here. Its COLOUR classNames resolve fine — that half is left to titan.
 *
 * The honest IDLE stage. `RestView` renders a blank padded box when nothing is streaming,
 * nothing is logged, and no rest clock is running (no-session, a session whose first set has
 * not begun, or a disconnected device). That barren view is what the operator hit. This
 * replaces it with a designed empty state — a "waiting for a set" hero plus only the device
 * facts the store can honestly source (the weight setting when the cascade reported one; hidden
 * under the mock adapter, and never a fabricated 0).
 *
 * STRUCTURALLY DERIVED FROM THE LIVE PANEL. The stage this precedes is titan's
 * `LiveFatiguePanel` (see `SingleFatigueStage`): an aura frame around a padded two-column
 * row — flexible velocity hero on the left, fatigue card on the right (stacked on a narrow
 * stage). The idle stage reproduces that skeleton from the SAME geometry (titan's `panelLayout`
 * and `panelBodySplit`, through `panel-geometry.ts`), down to
 * measuring the stage height the way `SingleFatigueStage` does, so the first set of a session
 * POPULATES the panel rather than replacing a centred blob with one. What the idle skeleton
 * holds are labels and placeholder rules, never numbers: a gap must read as a gap. On a stage too
 * short for all of it the skeleton gives way, never the loaded weight (`idleStageSplit`).
 *
 * READ-ONLY WALL: sets start on the machine / via MCP, never from this mirror, so there is no
 * button — the affordance is an instruction line. Battery + the connection glyph live in the
 * shell TopBar (VW-67); this only shifts its COPY on a known disconnect (VW-68), so a wall
 * that lost its cable says "connect a Voltra" rather than "waiting for a set".
 */

const t = getSemanticColors('dark');

/** titan's `FONT_MONO` for the panel eyebrow — the token itself is not exported. */

const NO_LABEL = '\u00a0';

/** The panel's `VELOCITY · this set` eyebrow, reproduced at its exact type spec. */
function PanelEyebrow({ children }: { children: string }): ReactElement {
  return (
    <Text
      style={{
        fontSize: 9,
        letterSpacing: 1.2,
        fontFamily: MONO_FONT,
        color: t['text-tertiary'],
      }}
    >
      {children}
    </Text>
  );
}

/**
 * One section of the fatigue card: its label over the empty region that section will occupy.
 *
 * The label names a real section of titan's `LiveFatigueCard`, and the region is an outlined
 * void with a `PlaceholderStrip` — the same "planned, not yet performed" mark the session rail
 * uses — resting in it. Reserving the AREA is what makes the card read as an outline rather
 * than a list of headings, and an outlined void cannot be mistaken for a reading the way a
 * greyed-out number or a flat zero could.
 */
function CardSectionGhost({
  label,
  height,
  grow,
}: {
  label: string;
  height?: number;
  grow?: boolean;
}): ReactElement {
  return (
    <View style={grow ? { flex: 1, gap: 8 } : { gap: 8 }}>
      <PanelEyebrow>{label}</PanelEyebrow>
      <View
        style={{
          ...(grow ? { flex: 1 } : { height }),
          borderRadius: 8,
          borderWidth: 1,
          borderColor: t['hairline-subtle'],
          justifyContent: 'center',
          paddingHorizontal: 14,
        }}
      >
        <PlaceholderStrip />
      </View>
    </View>
  );
}

/**
 * The idle right-hand column: the fatigue card's frame and section rhythm with no verdict,
 * no ROM and no rep shapes in it. Matches `LiveFatigueCard`'s own box (titan's card width, 14 radius,
 * 18 padding, hairline edge, `base` plane one step above the stage) so the real card lands
 * in the same rectangle, and lays its sections out in the same order: the exertion group at
 * the top, then ROM, then the rep-shape spark, the lower two sharing the leftover height.
 */
function IdleFatigueCard({ width, height }: { width: number; height: number }): ReactElement {
  return (
    <Surface
      level="base"
      testID="idle-fatigue-card"
      style={{
        width,
        height,
        borderRadius: 14,
        padding: 18,
        borderWidth: 1,
        borderColor: t['hairline-default'],
        gap: 18,
      }}
    >
      {/* Top group — where the RPE/verdict hero and its three why-lights sit. `FATIGUE` is
          the live card's OWN eyebrow (titan's `VerdictHero`), reused verbatim so the word
          in this slot does not change when the card populates. */}
      <View style={{ gap: 12 }}>
        <CardSectionGhost label="FATIGUE" height={56} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {['VEL', 'ROM', 'TEMPO'].map((dimension) => (
            <View key={dimension} style={{ flex: 1 }}>
              <CardSectionGhost label={dimension} height={18} />
            </View>
          ))}
        </View>
      </View>
      <CardSectionGhost label="ROM · PER REP" grow />
      <CardSectionGhost label="REP SHAPE · TEMPO" grow />
    </Surface>
  );
}

/** The idle-copy variant for the current model — the three cases of VW-68, unchanged. */
function idleCopy(
  model: DashboardModel,
  disconnected: boolean,
  hasConnectBar: boolean,
): { icon: typeof BluetoothIcon; title: string; description?: string } {
  if (disconnected) {
    const title = 'No Voltra connected';
    // The bar below says how to connect.
    if (hasConnectBar) return { icon: BluetoothIcon, title };
    return {
      icon: BluetoothIcon,
      title,
      description:
        'Connect a Voltra — live velocity, tempo and fatigue appear here once a set begins.',
    };
  }
  if (model.session.hasSession) {
    // A session is open — name it (a real name, or the neutral `Exercise N` ordinal;
    // the mapper never emits a bare em-dash here — VW-68).
    return {
      icon: DumbbellIcon,
      title: `Ready · ${model.session.exerciseName}`,
      description: 'Start the first set — live velocity, tempo and fatigue will appear here.',
    };
  }
  return { icon: DumbbellIcon, title: 'Waiting for a set' };
}

/** The idle copy on a stage too short for titan's `EmptyState`: the same words, no icon. */
function CompactIdleCopy({
  title,
  description,
}: {
  title: string;
  description?: string;
}): ReactElement {
  const titleColor = useOnSurfaceColor('primary');
  const descriptionColor = useOnSurfaceColor('secondary');
  return (
    <View style={{ alignItems: 'center', gap: 4 }}>
      <Text style={{ color: titleColor, fontSize: 18, lineHeight: 24, fontWeight: '600' }}>
        {title}
      </Text>
      {description !== undefined && (
        <Text
          style={{ color: descriptionColor, fontSize: 14, lineHeight: 20, textAlign: 'center' }}
        >
          {description}
        </Text>
      )}
    </View>
  );
}

type LoadState = DashboardModel['session']['loadState'];

/**
 * A weight the units are set to, and whether the cable holds it (VW-1143). The setting alone never
 * reads as loaded, and a cable nobody can vouch for never reads as free.
 */
function LoadReadout({
  value,
  unit,
  loadState,
}: {
  value: string;
  unit?: string;
  loadState: LoadState;
}): ReactElement {
  const isSetOnly = loadState === 'unloaded';
  const label = loadState === 'loaded' ? 'Loaded' : 'May be loaded';
  return (
    <View testID="idle-load">
      <MetricGroup>
        <Metric
          size="md"
          value={isSetOnly ? `Set to ${value}` : value}
          {...(unit === undefined ? {} : { unit })}
          // A blank label keeps the line, so nothing moves when the load goes on.
          label={isSetOnly ? NO_LABEL : label}
        />
      </MetricGroup>
    </View>
  );
}

/**
 * The load readout for a bar two units share (VW-1105): the cables' total large, their sum
 * small. Never hidden on a disconnect, because a silent unit may still hold its load: with
 * either unit unknown the total is a dash and the small text says to treat the bar as loaded.
 */
function BarLoadReadout({
  load,
  loadState,
}: {
  load: BarLoad;
  loadState: LoadState;
}): ReactElement {
  return (
    <View style={{ alignItems: 'center', gap: 4 }}>
      <LoadReadout
        value={load.total === null ? '—' : String(load.total.value)}
        unit={load.total?.unit}
        loadState={loadState}
      />
      <BarLoadCaption caption={load.caption} />
    </View>
  );
}

/** The designed idle stage — replaces the blank `RestView` when `stageIsEmpty` (VW-68). */
export function EmptyLiveView({
  model,
  barLoad: knownBarLoad = null,
  isBrief = false,
  hasLoadOnCard = false,
}: {
  model: DashboardModel;
  /** The load of a bar two units share (VW-1105); null for one unit or independent units. */
  barLoad?: BarLoad | null;
  /** The exercise alone, while nobody can say what is on the units (VW-1143). */
  isBrief?: boolean;
  /** The load card above says what is on the units, so this stage does not. */
  hasLoadOnCard?: boolean;
}): ReactElement {
  const { session, connection } = model;
  // A KNOWN disconnect (the mapper folded a real connection status that says so). Undefined
  // connection = unknown ⇒ do NOT claim disconnected; the shell owns the authoritative banner.
  const disconnected = connection?.connected === false;
  const barLoad = hasLoadOnCard ? null : knownBarLoad;
  const hasConnectBar = useStore(dashboardStore, (s) => canConnectUnplanned(s.snapshot));
  const copy = idleCopy(model, disconnected, hasConnectBar);
  const { icon, description } = copy;
  const title = isBrief && session.hasSession ? session.exerciseName : copy.title;

  // Measured exactly as `SingleFatigueStage` measures it, so the panel that replaces this
  // stage gets the same `bodyHeight` and the geometry does not jump on the first rep.
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const layout = panelLayout(stageSize.width);

  const axisColor = useOnSurfaceColor('tertiary');

  // The weight setting, converted to the wall's chosen display unit (VW-63) —
  // `session.weightLbs` stays lbs; only this readout's value/label change.
  const load =
    session.weightLbs !== null && !disconnected && !hasLoadOnCard
      ? formatMass(session.weightLbs, session.unit)
      : null;
  const oneUnitHeight = load === null ? 0 : IDLE_LOAD_HEIGHT;
  const bodyHeight = panelBodyHeight(stageSize.height);
  const split = idleStageSplit(
    bodyHeight,
    layout,
    barLoad === null ? oneUnitHeight : IDLE_BAR_LOAD_HEIGHT,
  );
  // An open workout has no stand-ins: velocity and fatigue show when a set starts (VW-1273).
  const hasOutline = !session.hasSession;
  const { heroHeight, cardHeight } = hasOutline
    ? split
    : { heroHeight: bodyHeight, cardHeight: null };

  return (
    <View
      // No taller than its slot, so the height measured is the height there is.
      style={{ flex: 1, minHeight: 0 }}
      onLayout={(e: LayoutChangeEvent) => setStageSize(e.nativeEvent.layout)}
    >
      {/* `productive` = no flood: the same quiet ground the panel sits on before a verdict
          exists. Radius/border zeroed to match `SingleFatigueStage`'s full-bleed panel. */}
      <LiveAuraFrame
        category="productive"
        style={{ borderRadius: 0, borderWidth: 0 }}
        testID="empty-live-stage"
      >
        <View style={{ flex: 1 }}>
          <View
            style={{
              padding: layout.padding,
              flexDirection: layout.stacked ? 'column' : 'row',
              gap: layout.gap,
              alignItems: 'stretch',
            }}
          >
            {/* PRIMARY — the velocity hero's footprint, holding the idle copy. */}
            <View style={{ flex: 1, gap: 8 }}>
              {hasOutline && <PanelEyebrow>VELOCITY · this set</PanelEyebrow>}
              <View style={{ height: heroHeight, justifyContent: 'space-between' }}>
                <View
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: IDLE_COPY_GAP,
                  }}
                >
                  {/* The copy is what gets cut if a stage is shorter than any we plan for. */}
                  <View style={{ flexShrink: 1, minHeight: 0, overflow: 'hidden' }}>
                    {isBrief ? (
                      <CompactIdleCopy title={title} />
                    ) : split.hasFullCopy ? (
                      <EmptyState icon={icon} title={title} description={description} />
                    ) : (
                      <CompactIdleCopy title={title} description={description} />
                    )}
                  </View>
                  {/* The weight the unit is set to, and whether the cable holds it. Shown only when
                      the settings cascade reported one; hidden under the mock adapter, never a
                      fabricated 0. Suppressed on a known disconnect (a stale weight would
                      mislead). */}
                  {barLoad !== null ? (
                    <BarLoadReadout load={barLoad} loadState={session.loadState} />
                  ) : (
                    load !== null && (
                      <LoadReadout
                        value={String(load.value)}
                        unit={load.unit}
                        loadState={session.loadState}
                      />
                    )
                  )}
                </View>
                {/* The hero's baseline, with the reps still to come sitting on it. Segmented
                    to the PLANNED rep count when the prescription gives one; otherwise a
                    single undifferentiated rule, because we do not know how many reps. */}
                {hasOutline && (
                  <View style={{ gap: 10 }}>
                    <PlaceholderStrip
                      mode={session.targetReps != null ? 'segmented' : 'single'}
                      segments={session.targetReps ?? undefined}
                    />
                    <View
                      style={{
                        height: 2,
                        borderRadius: 1,
                        backgroundColor: axisColor,
                        opacity: 0.35,
                      }}
                    />
                  </View>
                )}
              </View>
            </View>
            {/* SECONDARY — the fatigue card's outline. */}
            {cardHeight !== null && (
              <IdleFatigueCard width={layout.cardWidth} height={cardHeight} />
            )}
          </View>
        </View>
      </LiveAuraFrame>
    </View>
  );
}

/** How long the end-of-session stage sits before auto-navigating to the summary (VW-261). */
const SESSION_ENDED_AUTO_NAV_MS = 8000;

/** The hash the wall's summary page for the just-ended session resolves at (VW-261). */
const SUMMARY: Route = { name: 'summary', sessionId: LATEST_SESSION };

/**
 * The end-of-session stage (VW-261): `session.end` closed the session the lifter was on, so
 * neither the live stage nor the rest recap has anything current to show. Rather than falling
 * back through to the idle stage (which would read as "no session ever happened") or a stale
 * rest recap, this names what just happened and routes to the summary — a visible {@link Link}
 * for the lifter to follow now, plus an unattended auto-navigate for the wall (a kiosk display
 * with nobody there to tap).
 */
export function SessionEndedView(): ReactElement {
  // Not from under a finger, or an answer about the end that is still to be read (VW-1143).
  const isBusy = useStore(workoutStore, isWorkoutBusy);
  useEffect(() => {
    if (isBusy) return;
    const timer = setTimeout(() => {
      openRoute(SUMMARY);
    }, SESSION_ENDED_AUTO_NAV_MS);
    return () => clearTimeout(timer);
  }, [isBusy]);

  return (
    <View style={{ flex: 1 }} testID="session-ended-stage">
      <LiveAuraFrame category="productive" style={{ borderRadius: 0, borderWidth: 0 }}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 }}>
          <EmptyState
            icon={AwardIcon}
            title="Session complete"
            description="The recap is on the summary page."
          />
          <Link href={routeHash(SUMMARY)} onPress={() => openRoute(SUMMARY)}>
            View session summary
          </Link>
        </View>
      </LiveAuraFrame>
    </View>
  );
}
