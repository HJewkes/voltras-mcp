// Reading an older document (VW-1304). Each step turns one schema number into the next, in memory;
// the version on the server never changes.

import { type JsonObject } from './canonical-json.js';

/**
 * Turns a body of schema `from` into one of schema `from + 1`.
 *
 * Runs on a body some older build wrote, so it takes untyped JSON. It must be pure and give the
 * same result on every device: no clock, no random id, no look at the local store. A column the
 * older document did not have is added as `null`, meaning not known, never as a guess.
 *
 * It also gets deleted documents (`deleted: true`), which usually pass through unchanged.
 */
export interface UpgradeStep {
  readonly from: number;
  readonly upgrade: (body: JsonObject) => JsonObject;
}

/**
 * Runs the steps from `from` up to `to`. Equal numbers return the body as it is.
 *
 * @throws {Error} when `from` is newer than `to`, or a step is missing or listed twice.
 */
export function upgradeBody(
  body: JsonObject,
  from: number,
  to: number,
  steps: readonly UpgradeStep[],
): JsonObject {
  if (from > to) throw new Error(`schema ${from} is newer than ${to}`);
  let current = body;
  for (let schema = from; schema < to; schema += 1) {
    const matching = steps.filter((step) => step.from === schema);
    if (matching.length !== 1) {
      throw new Error(`expected one upgrade step from schema ${schema}, found ${matching.length}`);
    }
    current = matching[0]!.upgrade(current);
  }
  return current;
}
