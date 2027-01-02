// The plain data of a question, made ready for the page (VW-1304). Pure.

import type { PlacedBlock } from '../../plan/block-placement.js';
import type { CalendarQuestion, PlanChoice, PlanOffer } from '../../sync/plan/question.js';
import { changeGroups, type LiftLookup } from './changes.js';
import type {
  Arrival,
  DatedProgram,
  DatesQuestion,
  PlanVersion,
  SentFrom,
  VersionsQuestion,
} from './types.js';

/** What only the device knows. */
export interface ViewFacts {
  readonly liftOf: LiftLookup;
  readonly fromOf: (deviceId: string) => SentFrom;
  /** An ISO instant as the lifter's own day and time. */
  readonly localTime: (instant: string) => Pick<Arrival, 'day' | 'time'>;
}

const arrivalOf = ({ deviceId, receivedAt }: PlanOffer, facts: ViewFacts): Arrival => ({
  from: facts.fromOf(deviceId),
  ...facts.localTime(receivedAt),
});

export function versionsQuestion(choice: PlanChoice, facts: ViewFacts): VersionsQuestion {
  const { docId: id, offers, chosen } = choice;
  const bodyOf = (versionId: string) => offers.find((one) => one.versionId === versionId)!.body;
  const versions = offers.map(
    (offer): PlanVersion => ({ versionId: offer.versionId, ...arrivalOf(offer, facts) }),
  );
  const comparisons = choice.comparisons.map(({ first, second, differences }) => ({
    first,
    second,
    groups: changeGroups(bodyOf(first), bodyOf(second), differences, facts.liftOf),
  }));
  // The names may differ too. The latest to arrive heads the page, and the change is listed.
  const program = offers.at(-1)!.body.program.name;
  return { kind: 'versions', id, program, versions, comparisons, chosen };
}

export function datesQuestion(
  { docId: id, offer, shared }: CalendarQuestion,
  facts: ViewFacts,
): DatesQuestion {
  const programs = [...new Set(shared.map(({ other }) => other.programId))];
  const here = programs.map((programId): DatedProgram => {
    const clashes = shared.filter(({ other }) => other.programId === programId);
    return {
      program: clashes[0]!.otherProgram,
      blocks: blocksOf(clashes.map(({ other }) => other)),
    };
  });
  const waiting = {
    program: offer.body.program.name,
    blocks: blocksOf(shared.map(({ block }) => block)),
    ...arrivalOf(offer, facts),
  };
  return { kind: 'dates', id, here, waiting };
}

/** A block that shares dates with two others is still one block. */
function blocksOf(placed: readonly PlacedBlock[]): DatedProgram['blocks'] {
  const byId = new Map(placed.map((block) => [block.blockId, block]));
  return [...byId.values()]
    .sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1))
    .map(({ name, startsOn, endsOn }) => ({ name, startsOn, endsOn }));
}
