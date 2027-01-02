// What the plan question page reads, and what it sends (VW-1304). Two things are asked: which version
// of one plan counts, when it was changed on two devices, and which of two programs with the same
// dates to train.

export type SentFrom =
  | { readonly kind: 'this_device' }
  | { readonly kind: 'named'; readonly name: string }
  /** The server knows it, and nobody here has a name for it. */
  | { readonly kind: 'other_device' };

/** When the server got something, in the lifter's own time. */
export interface Arrival {
  readonly from: SentFrom;
  /** `2027-01-11`. */
  readonly day: string;
  /** `14:05`. */
  readonly time: string;
}

export interface PlanVersion extends Arrival {
  readonly versionId: string;
}

/** One difference, in words. `null`: it differs in a setting that no screen shows. */
export interface ChangeLine {
  readonly what: string;
  readonly sides: readonly [first: string, second: string] | null;
}

/** The differences in one place, such as `Base · Weeks 1–3`. `null`: in the plan as a whole. */
export interface ChangeGroup {
  readonly where: string | null;
  readonly lines: readonly ChangeLine[];
}

export interface VersionsQuestion {
  readonly kind: 'versions';
  readonly id: string;
  readonly program: string;
  /** Two or more. */
  readonly versions: readonly PlanVersion[];
  /** Each further version beside the first. */
  readonly comparisons: readonly {
    readonly first: string;
    readonly second: string;
    readonly groups: readonly ChangeGroup[];
  }[];
  /** The version chosen here, while the other devices do not know yet. */
  readonly chosen: string | null;
}

export interface DatedProgram {
  readonly program: string;
  /** Only the blocks that share dates with the other side. */
  readonly blocks: readonly {
    readonly name: string;
    readonly startsOn: string;
    readonly endsOn: string;
  }[];
}

export interface DatesQuestion {
  readonly kind: 'dates';
  readonly id: string;
  /** In use on this device. More than one when several are in the way. */
  readonly here: readonly DatedProgram[];
  /** Came from elsewhere, and waits. */
  readonly waiting: DatedProgram & Arrival;
}

export type PlanQuestion = VersionsQuestion | DatesQuestion;

export type PlanChoiceAnswer =
  | {
      readonly kind: 'version';
      readonly id: string;
      readonly versionId: string;
      /** Keep every other version as an archived program. */
      readonly keepOthers: boolean;
    }
  /** The other side is archived. */
  | { readonly kind: 'program'; readonly id: string; readonly use: 'here' | 'waiting' };

/** `changed`: the question is not the one that was shown any more. Nothing was saved. */
export type PlanChoiceResult = 'saved' | 'changed' | 'failed';

export interface PlanChoiceSource {
  /** Every open question, the oldest first. */
  read(): Promise<readonly PlanQuestion[]>;
  /** Calls back after the questions may have changed. Returns the way to stop. */
  subscribe(onChange: () => void): () => void;
  /** Never rejects. */
  answer(answer: PlanChoiceAnswer): Promise<PlanChoiceResult>;
}
