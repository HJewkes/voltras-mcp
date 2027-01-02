// A made-up rig for tests. Every name, weight and time here is invented.

import { type RigBody } from '../schema.js';

export const madeUpRig = (name: string, changes: Partial<RigBody> = {}): RigBody => ({
  user_id: 'local',
  name,
  moving_mass_lbs: null,
  friction_lbs: null,
  uncertainty_lbs: null,
  method: null,
  measured_at: null,
  created_at: '2026-03-02T12:00:00.000Z',
  ...changes,
});

/** A whole measurement. */
export const weighed = (lbs: number): Partial<RigBody> => ({
  moving_mass_lbs: lbs,
  friction_lbs: 1.5,
  uncertainty_lbs: 0.5,
  method: 'bar_lift_test',
  measured_at: '2026-03-03T12:00:00.000Z',
});
