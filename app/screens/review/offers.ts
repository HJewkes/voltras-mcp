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

export const takenOffers = ({ headlines }: NextBlockView): TakenOffer[] =>
  headlines.flatMap(({ taken }) => taken ?? []);
