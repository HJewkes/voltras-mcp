// The rig document: one per bar and carriage, with what it weighs (VW-1304). Workouts name a rig by
// its id, so weighing one again changes this document and no workout.
//
// A rig is never deleted, so there is no deleted form.

import { rowCheck } from '../document/checks.js';
import { type CarriedRow } from '../document/columns.js';
import { type UpgradeStep } from '../document/upgrade.js';
import { type DocumentType } from '../document/version.js';
import { RIG_COLUMNS, RIG_KIND } from './columns.js';

/** Rises only when the contents below change, not with the store's schema version. */
export const RIG_SCHEMA = 1;

/** One step per schema number below `RIG_SCHEMA`. Never edit a step that has shipped. */
export const RIG_UPGRADES: readonly UpgradeStep[] = [];

/** The row's own columns. Its id is the document id. */
export type RigBody = CarriedRow<typeof RIG_COLUMNS>;

/** What weighing a rig finds. These mean something only together. */
export const MEASUREMENT = [
  'moving_mass_lbs',
  'friction_lbs',
  'uncertainty_lbs',
  'method',
  'measured_at',
] as const satisfies readonly (keyof RigBody)[];

const SHAPE = rowCheck(RIG_COLUMNS);

/** Everything wrong with a body of the current schema. Names columns, never values. */
export function rigProblems(body: unknown): string[] {
  const problems = SHAPE(body, 'body');
  return problems.length > 0 ? problems : measurementProblems(body as RigBody);
}

/** The rules the table holds its rows to. */
function measurementProblems(body: RigBody): string[] {
  const isWeighed = body.moving_mass_lbs !== null;
  const whole = (['method', 'measured_at'] as const).every(
    (name) => (body[name] !== null) === isWeighed,
  );
  const extra = body.friction_lbs !== null || body.uncertainty_lbs !== null;
  return [
    ...(whole && (isWeighed || !extra) ? [] : ['body holds part of a measurement']),
    ...((body.uncertainty_lbs ?? 0) < 0 ? ['body.uncertainty_lbs is below 0'] : []),
  ];
}

export const RIG_DOCUMENT: DocumentType<RigBody> = {
  kind: RIG_KIND,
  schema: RIG_SCHEMA,
  upgrades: RIG_UPGRADES,
  arrange: (body) => body,
  problems: rigProblems,
};
