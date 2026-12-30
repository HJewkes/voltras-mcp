// Whether a `bilateral.cascade` did what a tap asked for, on every unit (VW-1172).
//
// The tool answers without an error when one side fails, and its own `ok` covers the writes
// only: a unit that then reports another load still reads `ok: true`. The coach reads the
// detail. A command reads this, so anything short of a match on every unit is `failed`.

import { TrainingMode } from '@voltras/node-sdk';

import type { SlotResult } from '../state/bilateral-cascade.js';
import type { StoppedCascade } from '../tools/cascade-stop.js';
import type { CommandResult } from './run-command.js';

/**
 * `failed` when a write failed or a unit did not report what was asked; otherwise `ok`. The
 * whole answer stays in `result`, one entry per unit. The message names units and never a load.
 */
export function judgeCascade(result: unknown): CommandResult {
  const { ok, results, stopped } = (result ?? {}) as {
    ok?: unknown;
    results?: SlotResult[];
    stopped?: StoppedCascade;
  };
  if (stopped !== undefined) {
    return { outcome: 'failed', error: stopped.code, message: stopped.message, result };
  }
  const units = Array.isArray(results) ? results : [];
  const notWritten = units.filter(({ applied }) => Object.values(applied).some((s) => !s.ok));
  if (ok !== true || units.length === 0 || notWritten.length > 0) {
    return failed('CASCADE_FAILED', 'Not every setting was written', notWritten, result);
  }
  const unlike = units.filter((unit) => !isReadBack(unit));
  if (unlike.length === 0) return { outcome: 'ok', result };
  return failed('READ_BACK_MISMATCH', 'Not every setting was confirmed', unlike, result);
}

function failed(
  error: string,
  what: string,
  units: readonly SlotResult[],
  result: unknown,
): CommandResult {
  const where = units.length === 0 ? '' : ` on ${units.map(({ slot }) => slot).join(' and ')}`;
  return { outcome: 'failed', error, message: `${what}${where}.`, result };
}

/**
 * Every setting written is the setting the unit then reported, and nothing else adds load.
 * A setting that nobody asked for and the unit did not report stays in the detail only.
 */
function isReadBack({ applied, modeEcho, readBack }: SlotResult): boolean {
  if (readBack === undefined || readBack.leftover !== undefined) return false;
  const { mode, weightLbs, eccentricPercent, chainsLbs } = applied;
  // A unit already in the mode need not report it again. A later change would be reported.
  const isModeKept = modeEcho === 'skipped' && readBack.mode === 'unconfirmed';
  return (
    (isModeKept || isSame(mode && TrainingMode[mode.value as number], readBack.mode)) &&
    isSame(weightLbs?.value, readBack.weightLbs) &&
    isSame(eccentricPercent?.value, readBack.eccentricOverloadLbs) &&
    isSame(chainsLbs?.value, readBack.chainsLbs)
  );
}

function isSame(asked: number | string | undefined, reported: number | string): boolean {
  return asked === undefined || asked === reported;
}
