// What the next-block page says about the rules' offers, and which of them are taken.

import type { RolloverOffer } from '../../../src/coaching/types';
import type { NextBlockView, TakenOffer } from '../../../src/ui/planner/types';

export function offerTitle(offer: RolloverOffer): string {
  switch (offer.kind) {
    case 'light_block':
      return `Take a light block of ${offer.weeks} weeks`;
    case 'change_priority':
      return 'Change what comes first';
    case 'days':
      return `Train ${offer.to} days a week, not ${offer.from}`;
  }
}

/** `null`: shown only, as the rules cannot take it as a choice yet. */
export function takenOf(offer: RolloverOffer): TakenOffer | null {
  switch (offer.kind) {
    case 'light_block':
      return { kind: 'light_block' };
    case 'days':
      return { kind: 'days', to: offer.to };
    case 'change_priority':
      return null;
  }
}

/**
 * The offer that a line of "What changes and why" came from, or `null`. A taken offer's line
 * carries the offer's own reason, and the days it asked for are the days of the proposed week.
 */
export function takenIn(
  { reason }: NextBlockView['headlines'][number],
  { weeks }: NextBlockView['draft'],
): TakenOffer | null {
  switch (reason.code) {
    case 'offer_light_block':
      return { kind: 'light_block' };
    case 'offer_more_days':
    case 'offer_fewer_days':
      return weeks[0] === undefined ? null : { kind: 'days', to: weeks[0].days.length };
    default:
      return null;
  }
}

export const takenOffers = ({ headlines, draft }: NextBlockView): TakenOffer[] =>
  headlines.flatMap((headline) => takenIn(headline, draft) ?? []);
