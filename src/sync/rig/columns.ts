// Every column of `rigs`, and what sync does with it (VW-1304). A test compares the list with a real
// store. Adding a `synced` column changes the rig document.

import { type ColumnRule } from '../workout/columns.js';

export const RIG_KIND = 'rig';

const text = { use: 'synced', type: 'text', nullable: false } as const;
const textOrNull = { use: 'synced', type: 'text', nullable: true } as const;
const realOrNull = { use: 'synced', type: 'real', nullable: true } as const;

export const RIG_COLUMNS = {
  id: { use: 'implied' }, // the document id
  user_id: text,
  name: text,
  moving_mass_lbs: realOrNull,
  friction_lbs: realOrNull,
  uncertainty_lbs: realOrNull,
  method: textOrNull,
  measured_at: textOrNull,
  created_at: text,
} as const satisfies Record<string, ColumnRule>;
