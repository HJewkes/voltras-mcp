// What each catalog lift asks the body to do, so a movement the lifter avoids is never drafted
// (VW-1300).
//
// How a lift is tagged:
// - a press, row, pulldown, squat or hinge has that one tag. Its elbows and knees bend too, but
//   `elbow_bend` and the other single-joint tags mean work aimed at that joint;
// - a second tag says the lift really does a second movement from the list, or holds one under
//   load: a barbell row is a row held in a hinge. One avoided movement rules the lift out, so a
//   second tag is the cautious side;
// - every lift has at least one. `movements.test.ts` fails when a catalog lift has none.

import type { Movement } from './types.js';

type Movements = readonly [Movement, ...Movement[]];

const CABLE_MOVEMENTS: Readonly<Record<string, Movements>> = {
  'cable-chest-press': ['press_flat'],
  'cable-incline-chest-press': ['press_flat', 'press_overhead'],
  'cable-chest-fly': ['arms_across'],
  'cable-low-to-high-fly': ['arms_across', 'raise_front'],
  'cable-high-to-low-fly': ['arms_across'],
  'cable-shoulder-press': ['press_overhead'],
  'cable-lateral-raise': ['raise_side'],
  'cable-lateral-raise-behind-back': ['raise_side'],
  'cable-front-raise': ['raise_front'],
  'cable-rear-delt-fly': ['pull_apart'],
  'cable-tricep-pushdown': ['elbow_straighten'],
  'cable-overhead-tricep-extension': ['elbow_straighten'],
  'cable-row': ['row'],
  'cable-single-arm-row': ['row'],
  'cable-lat-pulldown': ['pull_overhead'],
  'cable-straight-arm-pulldown': ['sweep_down'],
  'cable-face-pull': ['pull_apart'],
  'cable-bicep-curl': ['elbow_bend'],
  'cable-hammer-curl': ['elbow_bend'],
  'cable-rope-curl': ['elbow_bend'],
  'cable-bayesian-curl': ['elbow_bend'],
  'cable-reverse-curl': ['elbow_bend'],
  'cable-wrist-curl': ['wrist_bend'],
  'cable-squat': ['squat'],
  'cable-romanian-deadlift': ['hinge'],
  'cable-glute-kickback': ['kick_back'],
  'cable-hip-abduction': ['hip_side'],
  'cable-hip-adduction': ['hip_side'],
  'cable-pull-through': ['hinge'],
  'cable-leg-extension': ['knee_straighten'],
  'cable-leg-curl': ['knee_bend'],
  'cable-calf-raise': ['calf_raise'],
  'cable-seated-calf-raise': ['calf_raise'],
  'cable-woodchopper': ['trunk_twist', 'trunk_bend'],
  // The trunk works to stop a twist, which loads it the same way.
  'cable-pallof-press': ['trunk_twist'],
  'cable-crunch': ['trunk_bend'],
  'cable-side-bend': ['trunk_bend'],
};

const SHARED_BAR_MOVEMENTS: Readonly<Record<string, Movements>> = {
  'vts-bench-press': ['press_flat'],
  'vts-overhead-press': ['press_overhead'],
  'vts-row': ['row', 'hinge'],
  'vts-squat': ['squat'],
  'vts-romanian-deadlift': ['hinge'],
};

const BARBELL_MOVEMENTS: Readonly<Record<string, Movements>> = {
  'barbell-overhead-press': ['press_overhead'],
  'barbell-bench-press': ['press_flat'],
  'barbell-close-grip-bench-press': ['press_flat'],
  'barbell-pin-bench-press': ['press_flat'],
  'barbell-incline-bench-press': ['press_flat', 'press_overhead'],
  'barbell-row': ['row', 'hinge'],
  'barbell-back-squat': ['squat'],
  'barbell-box-squat': ['squat'],
  'barbell-front-squat': ['squat'],
  'safety-squat-bar-squat': ['squat'],
  // From the floor the knees do squat work as well; a pull from the rack leaves it out.
  'barbell-deadlift': ['hinge', 'squat'],
  'barbell-sumo-deadlift': ['hinge', 'squat'],
  'barbell-trap-bar-deadlift': ['hinge', 'squat'],
  'barbell-rack-pull': ['hinge'],
  'barbell-stiff-legged-deadlift': ['hinge'],
  'barbell-romanian-deadlift': ['hinge'],
  'barbell-hip-thrust': ['hinge'],
  'barbell-curl': ['elbow_bend'],
  'barbell-overhead-triceps-extension': ['elbow_straighten'],
  'barbell-lying-triceps-extension': ['elbow_straighten'],
};

const DUMBBELL_MOVEMENTS: Readonly<Record<string, Movements>> = {
  'dumbbell-shoulder-press': ['press_overhead'],
  'dumbbell-bench-press': ['press_flat'],
  'dumbbell-incline-bench-press': ['press_flat', 'press_overhead'],
  'dumbbell-fly': ['arms_across'],
  'dumbbell-incline-fly': ['arms_across'],
  'dumbbell-chest-supported-row': ['row'],
  'dumbbell-one-arm-row': ['row'],
  'dumbbell-bent-over-upright-row': ['raise_side', 'elbow_bend', 'row', 'hinge'],
  'dumbbell-romanian-deadlift': ['hinge'],
  'dumbbell-goblet-squat': ['squat'],
  'dumbbell-bulgarian-split-squat': ['squat'],
  'dumbbell-curl': ['elbow_bend'],
  'dumbbell-hammer-curl': ['elbow_bend'],
  'dumbbell-incline-curl': ['elbow_bend'],
  'dumbbell-lying-triceps-extension': ['elbow_straighten'],
  'dumbbell-overhead-triceps-extension': ['elbow_straighten'],
  'dumbbell-triceps-kickback': ['elbow_straighten'],
  'dumbbell-lateral-raise': ['raise_side'],
};

const MACHINE_MOVEMENTS: Readonly<Record<string, Movements>> = {
  'machine-overhead-press': ['press_overhead'],
  'machine-smith-incline-bench-press': ['press_flat', 'press_overhead'],
  'machine-chest-fly': ['arms_across'],
  'machine-rear-delt-fly': ['pull_apart'],
  'machine-lat-pulldown': ['pull_overhead'],
  'machine-v-grip-lat-pulldown': ['pull_overhead'],
  'machine-flexion-row': ['row'],
  'machine-leg-press': ['squat'],
  'machine-pendulum-squat': ['squat'],
  'machine-knee-extension': ['knee_straighten'],
  'machine-lying-leg-curl': ['knee_bend'],
  'machine-standing-calf-raise': ['calf_raise'],
  'machine-seated-calf-raise': ['calf_raise'],
  'machine-donkey-calf-raise': ['calf_raise'],
  'machine-leg-press-calf-raise': ['calf_raise'],
};

export const LIFT_MOVEMENTS: Readonly<Record<string, Movements>> = {
  ...CABLE_MOVEMENTS,
  ...SHARED_BAR_MOVEMENTS,
  ...BARBELL_MOVEMENTS,
  ...DUMBBELL_MOVEMENTS,
  ...MACHINE_MOVEMENTS,
};

/** `undefined` for a lift with no tag: nobody has said what it does, so it is not safe to offer. */
export function movementsOf(exerciseId: string): Movements | undefined {
  return Object.hasOwn(LIFT_MOVEMENTS, exerciseId) ? LIFT_MOVEMENTS[exerciseId] : undefined;
}

/** One avoided movement is enough to rule a lift out. */
export function avoidedMovementsOf(exerciseId: string, avoid: readonly Movement[]): Movement[] {
  return (movementsOf(exerciseId) ?? []).filter((movement) => avoid.includes(movement));
}
