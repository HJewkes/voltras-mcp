// The eight made-up lifters. What a rule may know sits in `known`; the body is built behind
// `newBody`, so a lifter carries no strength to read.

import type { CoachInput, LoadScale } from '../../types.js';
import type { AttendancePattern } from './attendance.js';
import { HiddenBody, type BodyFacts } from './hidden-body.js';
import { scaleFor, unitsIn } from './observed.js';
import { streamFor } from './random.js';

/** What the lifter told the app once. The rest of the input is built from what they lift. */
export type KnownFacts = Pick<
  CoachInput,
  | 'tier'
  | 'tierConfidence'
  | 'tierSource'
  | 'daysReliable'
  | 'sessionMinutes'
  | 'priorities'
  | 'gear'
  | 'avoid'
>;

export type LifterName =
  | 'beginner'
  | 'intermediate-four-days'
  | 'misses-one-day-in-four'
  | 'stalls-on-one-lift'
  | 'returns-after-six-weeks'
  | 'one-unit'
  | 'avoids-overhead-pressing'
  | 'shared-bar';

export interface Lifter {
  readonly name: LifterName;
  readonly known: KnownFacts;
  readonly attendance: AttendancePattern;
  newBody(seed: number): HiddenBody;
}

/** True one-rep strength on one unit, in pounds, for a middling lifter. */
const ONE_UNIT_STRENGTH = {
  'cable-chest-press': 70,
  'cable-row': 85,
  'cable-lat-pulldown': 90,
  'cable-lateral-raise': 22,
  'cable-bicep-curl': 40,
  'cable-tricep-pushdown': 50,
  'cable-squat': 110,
  'cable-romanian-deadlift': 105,
  'cable-glute-kickback': 45,
  'vts-bench-press': 90,
  'vts-row': 95,
  'vts-squat': 140,
  'vts-romanian-deadlift': 130,
} as const;

const TWO_UNITS = { units: 2, bar: false, freeWeights: [] } as const;

const INTERMEDIATE: KnownFacts = {
  tier: 'intermediate',
  tierConfidence: 'confident',
  tierSource: 'declared',
  daysReliable: 3,
  priorities: [],
  gear: TWO_UNITS,
  avoid: [],
};

const STEADY: AttendancePattern = { missRate: 0.03, breaks: [] };

interface Sketch {
  readonly name: LifterName;
  readonly known?: Partial<KnownFacts>;
  readonly attendance?: Partial<AttendancePattern>;
  readonly body?: Partial<BodyFacts> & { readonly size?: number };
}

const inScale = (lbs: number, scale: LoadScale): number => lbs * unitsIn(scale);

/** Each seed is a slightly different person: 15% either way on size. */
function bodyOf(
  name: LifterName,
  { size = 1, ...facts }: NonNullable<Sketch['body']>,
  seed: number,
) {
  const person = streamFor(seed, `${name}/size`);
  const scale = size * (0.85 + 0.3 * person());
  const strength = Object.fromEntries(
    Object.entries(ONE_UNIT_STRENGTH).map(([id, lbs]) => [id, inScale(lbs * scale, scaleFor(id))]),
  );
  const body: BodyFacts = {
    strength,
    otherStrength: 50 * scale,
    gainPerSession: 0.008,
    gainHalfLife: 30,
    stalled: [],
    reportNoise: 0.7,
    ...facts,
  };
  return new HiddenBody(body, streamFor(seed, `${name}/body`));
}

const lifter = ({ name, known = {}, attendance = {}, body = {} }: Sketch): Lifter => ({
  name,
  known: { ...INTERMEDIATE, ...known },
  attendance: { ...STEADY, ...attendance },
  newBody: (seed) => bodyOf(name, body, seed),
});

export const LIFTERS: readonly Lifter[] = [
  lifter({
    name: 'beginner',
    known: { tier: 'beginner', tierConfidence: 'provisional', tierSource: 'default' },
    body: { size: 0.6, gainPerSession: 0.02, reportNoise: 2 },
  }),
  lifter({ name: 'intermediate-four-days', known: { daysReliable: 4 } }),
  lifter({ name: 'misses-one-day-in-four', attendance: { missRate: 0.25 } }),
  lifter({ name: 'stalls-on-one-lift', body: { stalled: ['cable-chest-press'] } }),
  lifter({
    name: 'returns-after-six-weeks',
    attendance: { breaks: [{ fromWeek: 6, weeks: 6 }] },
  }),
  lifter({
    name: 'one-unit',
    known: { gear: { units: 1, bar: false, freeWeights: [] } },
  }),
  lifter({ name: 'avoids-overhead-pressing', known: { avoid: ['press_overhead'] } }),
  lifter({
    name: 'shared-bar',
    known: { tier: 'advanced', gear: { units: 2, bar: true, freeWeights: [] } },
    body: { size: 1.2, gainPerSession: 0.004 },
  }),
];

export function lifterNamed(name: LifterName): Lifter {
  const found = LIFTERS.find((one) => one.name === name);
  if (found === undefined) throw new Error(`no lifter named ${name}`);
  return found;
}
