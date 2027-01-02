// The declared setup card (VW-275) — anchor landmark, mount hole, cable-length
// setting, and mode — as distinct from the ROM-INFERRED setup clustering in
// `store/exercise-setups.ts`. A card is only ever written by a human through
// `exercise.confirm_setup`, or by their answer on a screen of how the units are joined
// (`plan/units-joined.ts`); nothing here infers one.
//
// WHY A SECOND CONCEPT, NOT A REPLACEMENT
// ----------------------------------------
// The ROM cluster answers "did the cable travel the same distance as last
// time" without knowing why. A card answers what the rig was actually SET TO.
// The two agree in the common case (same bench, same cable length -> same
// travel) but diverge exactly when they are most useful apart: a lifter who
// nudges the mount hole without changing stance produces the same ROM but a
// different card, and the geometry gate in `setup-comparability.ts` (VW-272)
// would pass a pair the card correctly flags.
//
// THE EXERCISE'S REFERENCE CARD
// ------------------------------
// `getReferenceSetupCard` prefers the most recently confirmed card for
// (userId, exerciseId) — any side, since anchor/mount/mode are properties of
// the rig, not the limb. Absent a confirmed one, it falls back to
// {@link seededReferenceCard}, seeded as DATA from the layout research digest's
// per-exercise-family setup table (voltras-workspace initiative, 2026-09-13) so
// the wall has something to show and comparability something to gate on
// before anyone has confirmed a setup at all. A confirmed card always wins.
//
// Numeric anchor heights stay UNVERIFIED per the digest (no vendor publishes
// one) — `SetupCardAnchor` is a landmark ('low'/'mid'/'chest'/'high'), never a
// measurement, and nothing in this file invents one.

import type {
  ExerciseSetupFilter,
  SetupCard,
  SetupCardAnchor,
  StoredExerciseSetup,
  StoredSide,
  UnitCoupling,
} from '../store/types.js';

/** A card that says where the cable is anchored, which is what a reference card is for. */
export type AnchoredCard = SetupCard & { anchor: SetupCardAnchor };

/** What {@link compareSetupCards} may answer. Mirrors `SetupComparability`'s shape (VW-272). */
export type SetupCardComparability = 'comparable' | 'setup_card_mismatch' | 'setup_card_unverified';

/** The gate's answer: a verdict, why, and both cards it read. */
export interface SetupCardComparabilityVerdict {
  comparability: SetupCardComparability;
  reason: string;
  session?: SetupCard;
  reference?: SetupCard;
}

/**
 * May a session's declared card be read against the exercise's reference
 * card? DEGRADE, NEVER REFUSE SILENTLY, the same posture as
 * `compareSetupSignatures`: a missing card on either side is `setup_card_unverified`
 * (the check never ran), never treated as a match or a mismatch.
 */
export function compareSetupCards(
  session: SetupCard | undefined,
  reference: SetupCard | undefined,
): SetupCardComparabilityVerdict {
  if (session === undefined || reference === undefined) {
    return {
      comparability: 'setup_card_unverified',
      reason:
        `no ${missingSide(session, reference)} setup card is recorded, so the card gate ` +
        'could not run; a session that has not confirmed one has not been checked against the reference',
      ...(session !== undefined ? { session } : {}),
      ...(reference !== undefined ? { reference } : {}),
    };
  }
  const differing = differingFields(session, reference);
  if (differing.length > 0) {
    return {
      comparability: 'setup_card_mismatch',
      reason: `the session's card differs from the exercise's reference card on ${differing.join(', ')}`,
      session,
      reference,
    };
  }
  return {
    comparability: 'comparable',
    reason: "the session's card matches the exercise's reference card",
    session,
    reference,
  };
}

/**
 * Fields present on BOTH cards that disagree. A field named on only one side
 * carries no evidence either way — the reference may predate mount-hole
 * recording, say — so it is never counted as a difference.
 */
function differingFields(session: SetupCard, reference: SetupCard): string[] {
  const out: string[] = [];
  if (
    session.anchor !== undefined &&
    reference.anchor !== undefined &&
    session.anchor !== reference.anchor
  ) {
    out.push('anchor');
  }
  if (
    session.mountHole !== undefined &&
    reference.mountHole !== undefined &&
    session.mountHole !== reference.mountHole
  ) {
    out.push('mountHole');
  }
  if (
    session.cableLengthSetting !== undefined &&
    reference.cableLengthSetting !== undefined &&
    String(session.cableLengthSetting) !== String(reference.cableLengthSetting)
  ) {
    out.push('cableLengthSetting');
  }
  if (
    session.mode !== undefined &&
    reference.mode !== undefined &&
    session.mode !== reference.mode
  ) {
    out.push('mode');
  }
  return out;
}

function missingSide(session: SetupCard | undefined, reference: SetupCard | undefined): string {
  if (session === undefined && reference === undefined) return 'session or reference';
  return session === undefined ? 'session' : 'reference';
}

/**
 * Per-family anchor defaults seeded from the layout digest's per-family table.
 * Keyed by the catalog's own `cableSetup.cablePath` — the only per-exercise
 * geometry field the catalog already carries — because the digest's ten
 * families reduce to the same four landmarks the setup card uses. `'floor'`
 * (leg isolation, hip hinge) has no distinct value in {@link SetupCardAnchor}
 * and buckets into `'low'`, the nearest landmark. `'multiple'` (barbell/Twin
 * patterns, digest row 10) has no single reference anchor and is intentionally
 * unmapped — those exercises get no seeded default.
 */
const CABLE_PATH_ANCHOR: Partial<Record<string, SetupCardAnchor>> = {
  low: 'low',
  mid: 'mid',
  high: 'high',
  floor: 'low',
};

/**
 * The digest-seeded default for an exercise with no confirmed setup yet.
 * Anchor only — mount hole and cable-length setting are rig-specific with no
 * vendor default, and the digest does not prescribe a resistance mode per
 * family (Twin Mode for barbell patterns is the one exception, and those
 * exercises fall under `cablePath: 'multiple'`, which is unmapped above).
 */
export function seededReferenceCard(exercise: CableSetupSource): AnchoredCard | undefined {
  const cablePath = exercise.cableSetup?.cablePath;
  if (cablePath === undefined) return undefined;
  const anchor = CABLE_PATH_ANCHOR[cablePath];
  return anchor === undefined ? undefined : { anchor };
}

/**
 * The minimal shape {@link seededReferenceCard} reads — `Exercise`'s `cablePath`
 * only, not the rest of `cableSetup` — so callers with a narrower catalog view
 * (the dashboard's, which drops `attachments`/`notes`) can still supply one.
 */
export interface CableSetupSource {
  cableSetup?: { cablePath: string };
}

/** The slice of the store `getReferenceSetupCard` needs. */
export interface ReferenceSetupCardStore {
  listExerciseSetups(filter: ExerciseSetupFilter): Promise<StoredExerciseSetup[]>;
}

/** The slice of the exercise catalog `getReferenceSetupCard` needs. */
export interface ReferenceSetupCardCatalog {
  getById(id: string): CableSetupSource | undefined;
}

/**
 * The exercise's reference card: the most recently confirmed card for
 * (userId, exerciseId) across every side, or the digest-seeded default when
 * none has been confirmed yet. `undefined` when neither exists. A card that only says how the
 * units are joined does not hide an older one (VW-1298).
 */
export async function getReferenceSetupCard(
  store: ReferenceSetupCardStore,
  catalog: ReferenceSetupCardCatalog,
  key: ExerciseSetupFilter,
): Promise<AnchoredCard | undefined> {
  const confirmed = (await store.listExerciseSetups(key))
    .filter(
      (setup): setup is StoredExerciseSetup & { confirmedAt: string; card: AnchoredCard } =>
        setup.confirmedAt !== undefined && setup.card?.anchor !== undefined,
    )
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
  if (confirmed.length > 0) return confirmed[0].card;
  const exercise = catalog.getById(key.exerciseId);
  return exercise === undefined ? undefined : seededReferenceCard(exercise);
}

/** A unit count someone stated on a card (VW-1054). `unitSlot` is present exactly when `units` is 1. */
export type StatedUnits = { units: 1; unitSlot: StoredSide } | { units: 2 };

/**
 * The unit count from the most recently confirmed card that states one, across every side
 * of the exercise. A later card that leaves the count out does not erase an earlier answer.
 * `undefined` when no card states it: the count is never derived from the exercise name, and
 * the seeded default card never carries one.
 */
export async function getStatedUnits(
  store: ReferenceSetupCardStore,
  key: ExerciseSetupFilter,
): Promise<StatedUnits | undefined> {
  const stating = (await store.listExerciseSetups(key))
    .filter(
      (setup): setup is StoredExerciseSetup & { confirmedAt: string; card: SetupCard } =>
        setup.confirmedAt !== undefined && setup.card?.units !== undefined,
    )
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
  const card = stating[0]?.card;
  if (card === undefined) return undefined;
  if (card.units === 2) return { units: 2 };
  return card.unitSlot === undefined ? undefined : { units: 1, unitSlot: card.unitSlot };
}

/**
 * The coupling from the most recently confirmed card that states one (VW-1097), with the
 * same rule as {@link getStatedUnits}: a later card that leaves it out does not erase an
 * earlier answer. `undefined` when no card states it.
 */
export async function getStatedCoupling(
  store: ReferenceSetupCardStore,
  key: ExerciseSetupFilter,
): Promise<UnitCoupling | undefined> {
  return (await store.listExerciseSetups(key))
    .filter(
      (setup): setup is StoredExerciseSetup & { confirmedAt: string; card: SetupCard } =>
        setup.confirmedAt !== undefined && setup.card?.coupling !== undefined,
    )
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0]?.card.coupling;
}

/**
 * The rig id from the most recently confirmed card that names one (VW-1107), with the same
 * rule as {@link getStatedCoupling}. `undefined` when no card names a rig: the bar weight is
 * then unknown, and nothing picks a rig for the lifter.
 */
export async function getStatedRigId(
  store: ReferenceSetupCardStore,
  key: ExerciseSetupFilter,
): Promise<string | undefined> {
  return (await store.listExerciseSetups(key))
    .filter(
      (setup): setup is StoredExerciseSetup & { confirmedAt: string; card: SetupCard } =>
        setup.confirmedAt !== undefined && setup.card?.rigId !== undefined,
    )
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0]?.card.rigId;
}
