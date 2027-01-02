// What the next-block page says about the rules' offers, and why one was refused.

import type { Reason } from '../../../src/coaching/types';
import type {
  MuscleArea,
  NextBlockOffer,
  NextBlockRefusal,
  NextBlockView,
  TakenOffer,
} from '../../../src/ui/planner/types';
import { count } from './words';

const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

export type PriorityOffer = Extract<NextBlockOffer, { kind: 'change_priority' }>;
export const CHANGE_FIRST = 'Change what comes first';
export type PlainOffer = Exclude<NextBlockOffer, PriorityOffer>;

export const plainTitle = (offer: PlainOffer): string =>
  offer.kind === 'light_block'
    ? `Take a light block of ${offer.weeks} weeks`
    : `Train ${offer.to} days a week, not ${offer.from}`;

/** On the one row that opens them all: `Light block, other priority, 5 days`. */
export function offersSummary(offers: readonly NextBlockOffer[]): string {
  const words = offers.map((offer) => {
    if (offer.kind === 'light_block') return 'light block';
    return offer.kind === 'days' ? `${offer.to} days` : 'another priority';
  });
  return capital([...new Set(words)].join(', '));
}

export const plainTaken = (offer: PlainOffer): TakenOffer =>
  offer.kind === 'light_block' ? { kind: 'light_block' } : { kind: 'days', to: offer.to };

export const areaName = (area: MuscleArea): string => capital(area);
/** `Back first for 2 blocks.` */
export const heldWords = ({ name, held }: PriorityOffer): string =>
  `${capital(name)} first for ${count(held, 'block')}.`;

export const takenOffers = ({ headlines }: NextBlockView): TakenOffer[] =>
  headlines.flatMap(({ taken }) => taken ?? []);

type Named = { readonly kind: TakenOffer['kind']; readonly ref?: string };
export const isSameOffer = (a: Named, b: Named): boolean => a.kind === b.kind && a.ref === b.ref;

const REFUSED: Readonly<Record<NextBlockRefusal, string>> = {
  NOT_FOUND: 'That block is gone. Here is the one there is now.',
  ADVISORY_ALREADY_ANSWERED: 'You already answered this block.',
  OFFER_NOT_MADE: 'That is not on offer any more.',
  NOT_FIRST: 'That does not come first any more.',
  ALREADY_FIRST: 'That already comes first. Pick another.',
  UNKNOWN_MUSCLE: 'That cannot come first. Pick another.',
  DRAFT_OUT_OF_DATE: 'Your block has changed. Here is the new one.',
};
/** A refusal without a line here keeps its own. */
export const refusedWords = ({ code, text }: Reason): string =>
  Object.hasOwn(REFUSED, code) ? REFUSED[code as NextBlockRefusal] : text;
