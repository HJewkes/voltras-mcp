// A phone's list row for what else the next block could be. It opens a sheet with one row for each.

import { useState } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Row } from '../../../src/ui/planner/parts/Row';
import { Sheet } from '../../../src/ui/planner/parts/Sheet';
import { Words } from '../../../src/ui/planner/parts/Words';
import { shortReason } from '../../../src/ui/planner/reason-words';
import type { MuscleArea, NextBlockOffer, TakenOffer } from '../../../src/ui/planner/types';
import {
  areaName,
  CHANGE_FIRST,
  heldWords,
  offersSummary,
  plainTaken,
  plainTitle,
  type PriorityOffer,
} from './offers';
import type { Decision } from './use-decision';

const TITLE = 'You could also';

interface OffersRowProps {
  offers: readonly NextBlockOffer[];
  decision: Decision;
}
export function OffersRow({ offers, decision }: OffersRowProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [muscle, setMuscle] = useState<PriorityOffer | null>(null);
  const close = (): void => {
    setIsOpen(false);
    setMuscle(null);
  };
  const take = (offer: TakenOffer): void => {
    close();
    decision.give({ kind: 'take_offer', offer });
  };
  // While an answer is on its way the row is only read, as nothing else can be decided.
  const press = decision.isOpen ? {} : { onPress: () => setIsOpen(true) };
  return (
    <Panel>
      <Row label={TITLE} isLast {...press}>
        <Words isTitle size={17}>
          {TITLE}
        </Words>
        <Words isDim>{offersSummary(offers)}</Words>
      </Row>
      <Sheet
        title={muscle === null ? TITLE : `What comes first, not ${muscle.name}?`}
        isOpen={isOpen}
        onClose={close}
      >
        {muscle === null ? (
          <OfferList offers={offers} onTake={take} onPriority={setMuscle} />
        ) : (
          <MusclePick offer={muscle} onTake={take} onCancel={() => setMuscle(null)} />
        )}
      </Sheet>
    </Panel>
  );
}

interface OfferListProps {
  offers: readonly NextBlockOffer[];
  onTake: (offer: TakenOffer) => void;
  onPriority: (offer: PriorityOffer) => void;
}
function OfferList({ offers, onTake, onPriority }: OfferListProps) {
  return offers.map((offer, i) => {
    const isPriority = offer.kind === 'change_priority';
    const title = isPriority ? CHANGE_FIRST : plainTitle(offer);
    return (
      <Row
        key={isPriority ? offer.ref : offer.kind}
        label={title}
        isLast={i === offers.length - 1}
        onPress={() => (isPriority ? onPriority(offer) : onTake(plainTaken(offer)))}
      >
        <Words isBold size={17}>
          {title}
        </Words>
        <Words isDim>{isPriority ? heldWords(offer) : shortReason(offer.reason)}</Words>
      </Row>
    );
  });
}

interface MusclePickProps {
  offer: PriorityOffer;
  onTake: (offer: TakenOffer) => void;
  onCancel: () => void;
}
function MusclePick({ offer: { ref, choices }, onTake, onCancel }: MusclePickProps) {
  const pick = (to: MuscleArea): void => onTake({ kind: 'change_priority', ref, to });
  return (
    <>
      <Choice
        isOneRow
        label="Priorities"
        options={choices.map((area) => ({ value: area, label: areaName(area) }))}
        value={null}
        onPick={pick}
      />
      <Act tone="quiet" onPress={onCancel}>
        Cancel
      </Act>
    </>
  );
}
