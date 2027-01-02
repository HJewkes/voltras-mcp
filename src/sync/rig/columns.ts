// Every column of `rigs`, and what sync does with it (VW-1304). A test compares the list with a real
// store. Adding a `synced` column changes the document: raise `RIG_SCHEMA`, add an upgrade step and
// save a new example.

import { implied, realOrNull, text, textOrNull, type TableColumns } from '../document/columns.js';

export const RIG_KIND = 'rig';

export const RIG_COLUMNS = {
  id: implied, // the document id
  user_id: text,
  name: text,
  moving_mass_lbs: realOrNull,
  friction_lbs: realOrNull,
  uncertainty_lbs: realOrNull,
  method: textOrNull,
  measured_at: textOrNull,
  created_at: text,
} as const satisfies TableColumns[string];
