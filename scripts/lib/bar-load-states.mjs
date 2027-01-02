// The load states `scripts/bar-load-captures.mjs` renders (VW-1114, VW-1111).
// Synthetic numbers only: two finished sets of three reps at a made-up setting.

const SETTING_LBS = 40;
const RIG_LBS = 14;
const SPEEDS_MPS = [0.6, 0.58, 0.56];
const EXERCISE = 'VTS Squat';

const EMPTY_PHASE = {
  samples: [],
  startTime: 0,
  endTime: 0,
  startPosition: 0,
  endPosition: 0,
  _totalVelocity: 0,
  _totalForce: 0,
  _totalLoad: 0,
  _movementSampleCount: 0,
  _totalHoldDuration: 0,
  _peakVelocityTime: 0,
  _lastMovementVelocity: 0,
  peakVelocity: 0,
  peakForce: 0,
  peakLoad: 0,
};

const reps = SPEEDS_MPS.map((mps, i) => ({
  repNumber: i + 1,
  concentric: {
    ...EMPTY_PHASE,
    peakVelocity: mps,
    _totalVelocity: mps,
    _movementSampleCount: 1,
    endPosition: 0.5,
  },
  eccentric: {
    ...EMPTY_PHASE,
    samples: [
      { sequence: 0, timestamp: 0, phase: 'eccentric', position: 0, velocity: 0.3, force: 0 },
    ],
  },
}));

function device(weightLbs) {
  return { connected: true, ...(weightLbs !== null ? { weightLbs } : {}) };
}

function finishedSets(slotId, weightLbs, onBar) {
  return [1, 2].map((n) => ({
    set: { setId: `${slotId}-${n}`, reps, repCount: reps.length },
    device: device(weightLbs),
    exerciseName: EXERCISE,
    ...(onBar ? { bilateralGroupId: `pair-${n}`, side: slotId, coupling: 'rigid' } : {}),
  }));
}

function slot(slotId, weightLbs, onBar) {
  return {
    slotId,
    device: device(weightLbs),
    sets: { active: null, completed: finishedSets(slotId, weightLbs, onBar) },
  };
}

function snapshot(devices, extra) {
  return {
    session: { sessionId: 'capture', exerciseName: EXERCISE },
    devices,
    sets: { active: null, completed: devices[0].sets.completed },
    ...extra,
  };
}

function barSnapshot(partnerLbs, barRig) {
  return snapshot([slot('left', SETTING_LBS, true), slot('right', partnerLbs, true)], {
    unitCoupling: 'rigid',
    barRig,
  });
}

const CABLES_ONLY = '40 + 40 lbs · cables only, bar weight not measured';
const TREAT_AS_LOADED = '40 + ? lbs · unit setting unknown: treat the bar as loaded';
const ON_BAR = 'on the bar · 40 + 40 lbs cables + 14 bar';

/**
 * `rail` must show at every width, on a phone in the session sheet. `stage` must show on the
 * wall; a phone shows its last entry, the verdict, and leaves the recap table out.
 */
export const BAR_LOAD_STATES = [
  {
    name: 'weighed-bar',
    snapshot: barSnapshot(SETTING_LBS, {
      id: 'synthetic-rig',
      movingMassLbs: RIG_LBS,
      uncertaintyLbs: 1,
      method: 'bar_lift_test',
    }),
    rail: ['2 × 3 @ ≈ 94 lbs', `${EXERCISE} · ${ON_BAR}`],
    stage: [`1 3 ≈ 94 — ${ON_BAR} 2 3 ≈ 94 — ${ON_BAR}`, `3 Reps ≈ 94 lbs · ${ON_BAR}`],
    absent: ['@ 80 lbs', '3 80 —'],
  },
  {
    name: 'unweighed-bar',
    snapshot: barSnapshot(SETTING_LBS, { id: 'synthetic-rig' }),
    rail: ['2 × 3 @ 80 lbs', `${EXERCISE} · ${CABLES_ONLY}`],
    stage: [`1 3 80 — ${CABLES_ONLY} 2 3 80 — ${CABLES_ONLY}`, `3 Reps 80 lbs · ${CABLES_ONLY}`],
    absent: ['≈'],
  },
  {
    name: 'partner-setting-missing',
    snapshot: barSnapshot(null, null),
    rail: ['2 × 3 @ — lbs', `${EXERCISE} · ${TREAT_AS_LOADED}`],
    stage: [
      `1 3 — — ${TREAT_AS_LOADED} 2 3 — — ${TREAT_AS_LOADED}`,
      `3 Reps — lbs · ${TREAT_AS_LOADED}`,
    ],
    absent: ['@ 40 lbs', '3 40 —', '3 Reps 40 lbs'],
  },
  {
    // The snapshot carries only the current exercise's rig, so the recap may not say whether
    // the bar just left was weighed.
    name: 'bar-exercise-left',
    snapshot: {
      ...barSnapshot(SETTING_LBS, null),
      session: { sessionId: 'capture', exerciseName: 'VTS Curl' },
      unitCoupling: null,
    },
    rail: ['2 × 3 @ 80 lbs', `${EXERCISE} · 40 + 40 lbs · cables only`],
    stage: [
      '1 3 80 — 40 + 40 lbs · cables only 2 3 80',
      '3 Reps 80 lbs · 40 + 40 lbs · cables only',
    ],
    absent: ['≈', 'not measured'],
  },
  {
    name: 'ordinary-lift',
    snapshot: snapshot([slot('primary', SETTING_LBS, false)], {
      unitCoupling: null,
      barRig: null,
    }),
    rail: ['2 × 3 @ 40 lbs'],
    stage: ['1 3 40 — 2 3 40 —', '3 Reps 40 lbs'],
    absent: ['≈', 'cables', 'treat the bar as loaded'],
  },
];

/** A state's snapshot before its first set: the same units and loads, nothing logged. */
function beforeFirstSet(state) {
  const waiting = { active: null, completed: [] };
  return {
    ...state.snapshot,
    session: { sessionId: 'capture', exerciseName: EXERCISE },
    devices: state.snapshot.devices.map((entry) => ({ ...entry, sets: waiting })),
    sets: waiting,
  };
}

const waitingAs = (name) => beforeFirstSet(BAR_LOAD_STATES.find((state) => state.name === name));

/** One unit known to be disconnected, still carrying the weight it last reported. */
function disconnected(snapshot) {
  return {
    ...snapshot,
    devices: snapshot.devices.map((entry) => ({
      ...entry,
      device: { ...entry.device, connected: false },
    })),
  };
}

/** The same page with every unit saying this about its cable (VW-1143). */
function withLoadState(snapshot, loadState) {
  return { ...snapshot, devices: snapshot.devices.map((entry) => ({ ...entry, loadState })) };
}

const oneUnit = (loadState) => withLoadState(waitingAs('ordinary-lift'), loadState);
const onBar = (name, loadState) => withLoadState(waitingAs(name), loadState);

const MAY_BE_LOADED = 'May be loaded';

/**
 * What `scripts/loaded-weight-captures.mjs` looks for before the first set: the weight, the word
 * under it, which is blank while the cable is free, and `null` where no load may show.
 */
export const WAITING_STATES = [
  { name: 'one-unit', snapshot: oneUnit('unloaded'), load: 'Set to 40', label: '', caption: null },
  {
    name: 'one-unit-loaded',
    snapshot: oneUnit('loaded'),
    load: '40',
    label: 'Loaded',
    caption: null,
  },
  {
    name: 'one-unit-unknown',
    snapshot: oneUnit('unknown'),
    load: '40',
    label: MAY_BE_LOADED,
    caption: null,
  },
  {
    name: 'two-units',
    snapshot: onBar('unweighed-bar', 'unloaded'),
    load: 'Set to 80',
    label: '',
    caption: CABLES_ONLY,
  },
  {
    name: 'two-units-unknown',
    snapshot: onBar('unweighed-bar', 'unknown'),
    load: '80',
    label: MAY_BE_LOADED,
    caption: CABLES_ONLY,
  },
  {
    name: 'two-units-weighed',
    snapshot: onBar('weighed-bar', 'loaded'),
    load: '≈ 94',
    label: 'Loaded',
    caption: ON_BAR,
  },
  {
    name: 'one-setting-missing',
    snapshot: onBar('partner-setting-missing', 'unloaded'),
    load: '—',
    label: MAY_BE_LOADED,
    caption: TREAT_AS_LOADED,
  },
  {
    name: 'one-unit-disconnected',
    snapshot: disconnected(waitingAs('ordinary-lift')),
    load: null,
    label: null,
    caption: null,
  },
];

/** A synthetic plan for the waiting page, so its heading takes the room a real one does. */
export const WAITING_PLAN = {
  source: 'prescribed',
  sets: 3,
  repsLow: 8,
  weightLbs: SETTING_LBS,
  tempo: [3, 1, 1, 0],
  title: 'Full body A · Block 1',
  tier: { tier: 'intermediate', confidence: 'assumed', source: 'default' },
  exercises: [
    { name: EXERCISE, order: 0, sets: 3, repsLow: 8, weightLbs: SETTING_LBS, active: true },
  ],
};
