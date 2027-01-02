// The body behind a made-up lifter: true strength per lift, a gain rate that fades, and fatigue.
//
// Every hidden value is an ECMAScript private field. Nothing outside this class can read one, a
// cast included, and the class is nominal, so it fits no rule's input type. `hidden-values.ts`
// proves the second part at compile time. A rule learns about the body only from finished sets.

import { type Random, wobble } from './random.js';

export interface BodyFacts {
  /** True one-rep strength in the lift's own scale, by exercise id. */
  readonly strength: Readonly<Record<string, number>>;
  /** Strength for a lift not listed. */
  readonly otherStrength: number;
  /** Share of strength gained from a first, fresh session. */
  readonly gainPerSession: number;
  /** Sessions of a lift after which its gain has halved. */
  readonly gainHalfLife: number;
  /** Lifts that no longer gain. */
  readonly stalled: readonly string[];
  /** How far a reported reps-in-reserve strays from the truth. */
  readonly reportNoise: number;
}

export interface AskedSet {
  readonly exerciseId: string;
  readonly loadLbs: number;
  readonly reps: number;
}

/** What a lifter can see and say about a set. */
export interface ObservedSet extends AskedSet {
  readonly repsDone: number;
  readonly reportedRir: number;
}

export type Recovery = 'recovered_early' | 'recovered_on_time' | 'still_sore';

/** Past this many spare reps nobody can count them, so a light test set says only "plenty". */
const MOST_RIR_FELT = 10;
const SORE_FROM_FATIGUE = 0.06;
const FRESH_BELOW_FATIGUE = 0.02;
const FATIGUE_PER_SET = 0.004;
const MOST_FATIGUE = 0.15;
const FATIGUE_KEPT_PER_DAY = 0.8;
const STRENGTH_KEPT_PER_IDLE_DAY = 0.997;
const IDLE_DAYS_BEFORE_LOSS = 14;

export class HiddenBody {
  readonly #facts: BodyFacts;
  readonly #random: Random;
  readonly #strength = new Map<string, number>();
  readonly #sessions = new Map<string, number>();
  #fatigue = 0;
  #idleDays = 0;

  constructor(facts: BodyFacts, random: Random) {
    this.#facts = facts;
    this.#random = random;
  }

  /** One night. Fatigue clears; strength slips only once a real break has begun. */
  rest(): void {
    this.#fatigue *= FATIGUE_KEPT_PER_DAY;
    this.#idleDays += 1;
    if (this.#idleDays <= IDLE_DAYS_BEFORE_LOSS) return;
    for (const [id, lbs] of this.#strength) {
      this.#strength.set(id, lbs * STRENGTH_KEPT_PER_IDLE_DAY);
    }
  }

  perform(set: AskedSet): ObservedSet {
    const possible = this.#repsPossible(set);
    const repsDone = Math.min(set.reps, possible);
    this.#fatigue = Math.min(MOST_FATIGUE, this.#fatigue + FATIGUE_PER_SET);
    this.#idleDays = 0;
    const felt = possible - repsDone + wobble(this.#random, this.#facts.reportNoise);
    return { ...set, repsDone, reportedRir: clampRir(felt) };
  }

  /** Called once per lift per session: the gain it earned, smaller each time. */
  adapt(exerciseId: string): void {
    const sessions = this.#sessions.get(exerciseId) ?? 0;
    this.#sessions.set(exerciseId, sessions + 1);
    if (this.#facts.stalled.includes(exerciseId)) return;
    const fade = 0.5 ** (sessions / this.#facts.gainHalfLife);
    const gain = this.#facts.gainPerSession * fade;
    this.#strength.set(exerciseId, this.#strengthOf(exerciseId) * (1 + gain));
  }

  /** What the lifter says about recovery. Noise moves the answer, as it does for reps left. */
  sayRecovery(): Recovery {
    const felt = this.#fatigue * (1 + wobble(this.#random, this.#facts.reportNoise / 4));
    if (felt >= SORE_FROM_FATIGUE) return 'still_sore';
    return felt < FRESH_BELOW_FATIGUE ? 'recovered_early' : 'recovered_on_time';
  }

  #strengthOf(exerciseId: string): number {
    const known = this.#strength.get(exerciseId);
    if (known !== undefined) return known;
    const start = this.#facts.strength[exerciseId] ?? this.#facts.otherStrength;
    this.#strength.set(exerciseId, start);
    return start;
  }

  /** Epley turned round: the reps this load allows today. */
  #repsPossible({ exerciseId, loadLbs }: AskedSet): number {
    const today = this.#strengthOf(exerciseId) * (1 - this.#fatigue);
    return Math.max(0, Math.floor(30 * (today / loadLbs - 1)));
  }
}

const clampRir = (felt: number): number => Math.min(MOST_RIR_FELT, Math.max(0, Math.round(felt)));
