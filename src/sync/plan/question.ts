// What a screen needs to ask the lifter about plans (VW-1304): values and places only. The screen
// supplies the words, and turns instants into days and device ids into names.

import { hashBody, openVersion, type Sha256 } from '../document/version.js';
import { type ParkedDocument } from '../engine/ports.js';
import { type VersionHeader } from '../protocol.js';
import { calendarClashes, type CalendarClash, type Calendars } from './calendars.js';
import { planDifferences, type PlanDifference, type PlanPlace } from './differences.js';
import { PLAN_DOCUMENT, PLAN_KIND, type PlanBody } from './schema.js';

/** A plan from the server, and where it came from. */
export interface PlanOffer {
  readonly versionId: string;
  /** The device that sent it. */
  readonly deviceId: string;
  /** When the server got it, an ISO instant. A device that was offline may have made it earlier. */
  readonly receivedAt: string;
  readonly body: PlanBody;
}

/** `week` is `null` for a difference in the block as a whole, such as its dates. */
export type PlanWeekPlace = Pick<PlanPlace, 'block' | 'week'>;

/** Two offers, by their version ids. */
export interface PlanComparison {
  readonly first: string;
  readonly second: string;
  readonly differences: readonly PlanDifference[];
  /** The weeks that hold a difference, each once, in plan order. */
  readonly weeks: readonly PlanWeekPlace[];
}

/** One plan, changed apart on several devices. Answer it with `answerQuestion` or `keepBoth`. */
export interface PlanChoice {
  readonly docId: string;
  /** Two or more. The one that reached the server last comes last. */
  readonly offers: readonly PlanOffer[];
  /** What sets each further offer apart from the first. */
  readonly comparisons: readonly PlanComparison[];
  /** The version already chosen here and not sent yet, or `null`. */
  readonly chosen: string | null;
}

export interface SharedDates extends CalendarClash {
  /** The name of the program that `other` is in. */
  readonly otherProgram: string;
  /** The dates both blocks claim: whole weeks, the last day included. */
  readonly from: string;
  readonly to: string;
}

/** Two programs with the same dates. Answer it with `settleOverlap`, or by moving a block. */
export interface CalendarQuestion {
  readonly docId: string;
  /** The program that waits. The others are in use here. */
  readonly offer: PlanOffer;
  readonly shared: readonly SharedDates[];
}

/** `null` when the document does not wait for a choice, or a version of it cannot be read. */
export async function planChoice(
  parked: ParkedDocument,
  sha256: Sha256,
): Promise<PlanChoice | null> {
  if (parked.reason !== 'needs_choice') return null;
  const offers = await openOffers(parked, sha256);
  if (offers === null) return null;
  const { docId, question } = parked;
  return { docId, offers, comparisons: compareOffers(offers), chosen: question!.chosen };
}

/** Each further offer beside the first. */
export function compareOffers([first, ...others]: readonly PlanOffer[]): PlanComparison[] {
  return others.map((offer) => {
    const differences = planDifferences(first!.body, offer.body);
    const ids = { first: first!.versionId, second: offer.versionId };
    return { ...ids, differences, weeks: weeksOf(differences) };
  });
}

/** `null` when no program here is in the way any more: the next run brings the plan in. */
export async function calendarQuestion(
  parked: ParkedDocument,
  here: Calendars,
  sha256: Sha256,
): Promise<CalendarQuestion | null> {
  if (parked.reason !== 'overlaps') return null;
  const offer = (await openOffers(parked, sha256))?.[0];
  if (offer === undefined) return null;
  const { docId } = parked;
  const shared = calendarClashes(docId, offer.body, here).map((clash): SharedDates => {
    const { block, other } = clash;
    return {
      ...clash,
      otherProgram: here.get(other.programId)!.program.name,
      from: block.startsOn > other.startsOn ? block.startsOn : other.startsOn,
      to: block.endsOn < other.endsOn ? block.endsOn : other.endsOn,
    };
  });
  return shared.length === 0 ? null : { docId, offer, shared };
}

async function openOffers(
  { kind, heads, question }: ParkedDocument,
  sha256: Sha256,
): Promise<PlanOffer[] | null> {
  if (kind !== PLAN_KIND || question === null) return null;
  const offers = await Promise.all(
    question.versions.map(async (version, i) => {
      const opened = await openVersion(PLAN_DOCUMENT, version, sha256);
      return opened.ok ? { ...sentBy(heads[i]!), body: opened.body } : null;
    }),
  );
  return offers.every((offer) => offer !== null) ? offers : null;
}

const sentBy = ({ versionId, deviceId, receivedAt }: VersionHeader): Omit<PlanOffer, 'body'> => ({
  versionId,
  deviceId,
  receivedAt,
});

function weeksOf(differences: readonly PlanDifference[]): PlanWeekPlace[] {
  const places = differences
    .filter(({ place }) => place.block !== null)
    .map(({ place: { block, week } }) => [JSON.stringify([block, week]), { block, week }] as const);
  return [...new Map(places).values()];
}

/** How this build would seal an offer, so that it is known again when it comes back. */
export const offerHash = ({ body }: PlanOffer, sha256: Sha256): Promise<string> =>
  hashBody(PLAN_DOCUMENT.arrange(body), sha256);
