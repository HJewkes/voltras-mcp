// What a stored set says about the device at one moment (VW-1060), and nothing else about it.
//
// A row keeps ONE copy of each setting for a set that ran for a minute, so no value may be
// read as "what it was at t" without asking when it was last written and what would show it
// moved. {@link readingAt} is the only place that question is answered: every setting it
// returns has evidence on both sides of the moment, and every other one is a named gap.
//
//   - Before the first rep the bridge re-takes the start snapshot whenever the weight moves
//     (`refreshPreFirstRepSnapshot`), so until then the row describes a later moment.
//   - At each rep's close `markSettingChange` compares the settings in the settings hash with
//     that snapshot. It stores the first rep that differed, inside the effort context, so a
//     row without a context cannot say whether anything changed.
//   - The hash leaves out the weight, the mode and the battery. The unit's own rep events date
//     the weight. Nothing dates the other two.

import type { Rep } from '@voltras/workout-analytics';

import type { StoredSet } from '../store/types.js';
import type { ActiveSet, DeviceSnapshot, FirmwareRep } from './live-state.js';

export interface SettingsReading {
  settings: Partial<DeviceSnapshot>;
  effort: Pick<ActiveSet, 'effortContext' | 'settingChangedAtRep'>;
  /** Names of the {@link settings} the row cannot answer for. */
  settingGaps: string[];
  /** Names of the {@link effort} fields the row cannot answer for. */
  effortGaps: string[];
}

/** The settings `markSettingChange` compares (`readSettingsContext`, set-capture.ts). */
const COMPARED = [
  'chainSettingLbs',
  'inverseChainSettingLbs',
  'damperLevel',
  'eccentricPercentTenths',
  'assistMode',
] as const;

/** Every setting a row holds a copy of. */
export const ROW_SETTINGS = [...COMPARED, 'weightLbs', 'trainingMode', 'batteryPercent'] as const;

/** PURE. The device and the pinned context as `stored` can vouch for them at `at`. */
export function readingAt(stored: StoredSet, at: number | 'close'): SettingsReading {
  const recorded = recordedSettings(stored);
  const known = knownSettings(stored, at);
  const { effort, effortGaps } = effortAt(stored, at);
  return {
    settings: Object.fromEntries(Object.entries(recorded).filter(([name]) => known.has(name))),
    effort,
    settingGaps: ROW_SETTINGS.filter((name) => !known.has(name)),
    effortGaps,
  };
}

function knownSettings(stored: StoredSet, at: number | 'close'): ReadonlySet<string> {
  // `finalizeSet` stores these sets' settings as they were at the close, not at the start.
  if (closedOnLiveSettings(stored)) return new Set(at === 'close' ? ROW_SETTINGS : []);
  return new Set([
    ...(comparedHeld(stored, at) ? COMPARED : []),
    ...(at !== 'close' && weightHeld(stored, at) ? ['weightLbs'] : []),
  ]);
}

function closedOnLiveSettings(stored: StoredSet): boolean {
  return stored.autoCreatedBy === 'guided_load' || stored.partialReason === 'guided_load_exited';
}

/** Whether every comparison around `at` found the start settings. The last one is at the close. */
function comparedHeld(stored: StoredSet, at: number | 'close'): boolean {
  if (stored.effortContext === undefined || snapshotFrozenAt(stored) === undefined) return false;
  const changedAt = changedAtRep(stored);
  if (at === 'close') return changedAt === undefined;
  if (!frozenBy(stored, at)) return false;
  // Rep N was the first to close under other settings, so they moved after rep N-1 closed.
  return changedAt === undefined || at <= lastSampleBefore(stored, changedAt);
}

/** Whether the unit reported the row's weight at its first rep event after `at`, and at all before. */
function weightHeld(stored: StoredSet, at: number): boolean {
  if (stored.weightLbs === undefined || !frozenBy(stored, at)) return false;
  const events = unitReps(stored);
  const next = events.findIndex((rep) => rep.ts > at);
  if (next === -1) return false;
  const reported = Math.round(stored.weightLbs * 10);
  return events.slice(0, next + 1).every((rep) => rep.targetWeightTenths === reported);
}

function effortAt(
  stored: StoredSet,
  at: number | 'close',
): Pick<SettingsReading, 'effort' | 'effortGaps'> {
  if (stored.effortContext === undefined) {
    return { effort: {}, effortGaps: ['effortContext', 'settingChangedAtRep'] };
  }
  // The context is pinned again with every refresh of the snapshot it describes.
  if (at !== 'close' && !frozenBy(stored, at)) return { effort: {}, effortGaps: ['effortContext'] };
  const { settingChangedAtRep: _stored, ...effortContext } = stored.effortContext;
  const changedAt = changedAtRep(stored);
  if (changedAt === undefined) return { effort: { effortContext }, effortGaps: [] };
  if (at !== 'close' && !numberedInOrder(stored)) {
    return { effort: { effortContext }, effortGaps: ['settingChangedAtRep'] };
  }
  const marked = at === 'close' || closedBy(stored, changedAt, at);
  return {
    effort: { effortContext, ...(marked ? { settingChangedAtRep: changedAt } : {}) },
    effortGaps: [],
  };
}

function changedAtRep(stored: StoredSet): number | undefined {
  const value = stored.effortContext?.settingChangedAtRep;
  return typeof value === 'number' ? value : undefined;
}

// --- when things happened ---

/**
 * When the start snapshot stopped moving: the first rep to begin under this set. Reps already
 * under way when an auto-armed set opened were adopted, and do not freeze it.
 */
function snapshotFrozenAt(stored: StoredSet): number | undefined {
  const openedAt = Date.parse(stored.startedAt);
  return repSpans(stored).find((span) => span.from > openedAt)?.from;
}

function frozenBy(stored: StoredSet, at: number): boolean {
  const frozenAt = snapshotFrozenAt(stored);
  return frozenAt !== undefined && frozenAt <= at;
}

/** A rep closes when the next one begins. */
function closedBy(stored: StoredSet, repNumber: number, at: number): boolean {
  return repSpans(stored).some((span) => span.repNumber > repNumber && span.from <= at);
}

/** The end of the last rep before `repNumber`, or -Infinity when none can be placed. */
function lastSampleBefore(stored: StoredSet, repNumber: number): number {
  if (!numberedInOrder(stored)) return -Infinity;
  const earlier = repSpans(stored).filter((span) => span.repNumber < repNumber);
  return earlier.at(-1)?.to ?? -Infinity;
}

/** False for reps rebuilt from the unit's events, which do not carry the bridge's numbers. */
function numberedInOrder({ reps }: StoredSet): boolean {
  return reps.every((rep, index) => index === 0 || rep.repNumber > reps[index - 1]!.repNumber);
}

interface RepSpan {
  repNumber: number;
  from: number;
  to: number;
}

/** When each rep ran. A rep stored without samples has no dates and is left out. */
function repSpans(stored: StoredSet): RepSpan[] {
  return stored.reps.flatMap((rep: Rep) => {
    const times = [...rep.concentric.samples, ...rep.eccentric.samples].map((s) => s.timestamp);
    if (times.length === 0) return [];
    return [{ repNumber: rep.repNumber, from: Math.min(...times), to: Math.max(...times) }];
  });
}

/** The unit's own rep events, in order. */
export function unitReps(stored: StoredSet): FirmwareRep[] {
  if (stored.firmwareRepsJson === undefined) return [];
  return JSON.parse(stored.firmwareRepsJson) as FirmwareRep[];
}

/** The row's settings under their live names. */
function recordedSettings(stored: StoredSet): Partial<DeviceSnapshot> {
  const assistMode = stored.assistMode === undefined ? NaN : Number(stored.assistMode);
  return {
    ...(stored.weightLbs !== undefined ? { weightLbs: stored.weightLbs } : {}),
    ...(stored.trainingMode !== undefined
      ? { trainingMode: stored.trainingMode as NonNullable<DeviceSnapshot['trainingMode']> }
      : {}),
    ...(stored.batteryPct !== undefined ? { batteryPercent: stored.batteryPct } : {}),
    ...(stored.damperLevel !== undefined ? { damperLevel: stored.damperLevel } : {}),
    ...(stored.chainsLbs !== undefined ? { chainSettingLbs: stored.chainsLbs } : {}),
    ...(stored.inverseChainsLbs !== undefined
      ? { inverseChainSettingLbs: stored.inverseChainsLbs }
      : {}),
    ...(stored.eccentricPct !== undefined
      ? { eccentricPercentTenths: Math.round(stored.eccentricPct * 10) }
      : {}),
    ...(Number.isFinite(assistMode) ? { assistMode } : {}),
  };
}
