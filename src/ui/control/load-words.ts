import { LOAD_LINES as LINES, WORKOUT_LINES } from '../../coach-copy/dashboard.js';
import { fillSlots } from '../../coach-copy/fill.js';
import type { LoadUnits } from './load-view';
import { noticeWords } from './workout-words';

/**
 * One unit's setting in words: `40 lb`, `40 lb each`, or on a shared bar `80 lb total (40 each)`.
 * Always pounds, whatever the page shows: the units are set in pounds.
 */
export function loadWords(perUnitLbs: number, units: LoadUnits): string {
  const line = { one: LINES.one, each: LINES.each, bar: LINES.total }[units];
  return fillSlots(line.text, { lbs: String(perUnitLbs), total: String(perUnitLbs * 2) });
}

/** A bar's total with no share, or the same words as {@link loadWords}. */
export function totalWords(perUnitLbs: number, units: LoadUnits): string {
  if (units !== 'bar') return loadWords(perUnitLbs, units);
  return fillSlots(LINES.totalAlone.text, { total: String(perUnitLbs * 2) });
}

/** The same load, short enough for half a phone's width. A bar gives its total. */
export function shortLoad(perUnitLbs: number, units: LoadUnits): string {
  if (units !== 'bar') return loadWords(perUnitLbs, units);
  return fillSlots(LINES.totalShort.text, { total: String(perUnitLbs * 2) });
}

const REFUSED: Readonly<Record<string, string>> = {
  offer_changed: LINES.changed.text,
  load_changed: LINES.changed.text,
  release_pending: LINES.releasing.text,
  may_be_loaded: LINES.mayBeLoaded.text,
  other_mode: LINES.otherMode.text,
  extra_load: LINES.extraLoad.text,
  unit_missing: LINES.unitMissing.text,
  settings_unknown: LINES.settingsUnknown.text,
  loads_differ: LINES.loadsDiffer.text,
  out_of_range: LINES.outOfRange.text,
  over_tap_ceiling: LINES.tooHeavy.text,
  over_load_limit: LINES.overLimit.text,
  over_return_load: LINES.afterBreak.text,
  question_changed: LINES.answeredAlready.text,
};

/** Why nothing was changed. A refusal the workout buttons share says the same thing here. */
export function refusalWords(error: string): { title: string; detail: string } {
  const detail = REFUSED[error];
  return detail === undefined
    ? noticeWords({ outcome: 'refused', error })
    : { title: WORKOUT_LINES.notChanged.text, detail };
}
