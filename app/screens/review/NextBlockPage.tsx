// The block the rules propose next: what changes and why, and its first week.

import { View } from 'react-native';
import type { Reason } from '../../../src/coaching/types';
import { needsLine } from '../../../src/ui/planner/attachment-words';
import { weekdayName } from '../../../src/ui/planner/dates';
import { loadText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { shortReason } from '../../../src/ui/planner/reason-words';
import type {
  DraftDayView,
  DraftLiftView,
  DraftView,
  NextBlockView,
} from '../../../src/ui/planner/types';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { Between, NotSaved, Tiles } from './parts';
import { plainTaken, plainTitle, type PlainOffer } from './offers';
import { OffersRow } from './OffersRow';
import { PriorityPicker } from './PriorityPicker';
import { useDecision, type Decision } from './use-decision';
import { range, setsWords } from './words';

interface NextBlockPageProps {
  view: NextBlockView;
  /** Why the last answer was refused. The block was read again since. */
  refused: Reason | null;
  onRefused: (why: Reason) => void;
}
export function NextBlockPage({ view, refused, onRefused }: NextBlockPageProps) {
  const size = useFrameSize();
  const isWide = size === 'wide';
  const decision = useDecision(view, refused, onRefused);
  const { draft, headlines, offers } = view;
  const { startsOn, endsOn, gaps, unknowns } = draft;
  return (
    <Screen
      title={`Next: ${draft.name}`}
      sub={`${range(startsOn, endsOn)}, starts ${weekdayName(startsOn)}`}
      footer={<Decide view={view} decision={decision} />}
    >
      <Tiles columns={isWide ? 2 : 1}>
        <View style={{ gap: 14 }}>
          <Panel title="What changes and why">
            {headlines.length === 0 && <Words isDim>Nothing changes.</Words>}
            {headlines.map((headline) => (
              <Change key={headline.title} headline={headline} view={view} decision={decision} />
            ))}
          </Panel>
          {offers.length > 0 && size === 'phone' && (
            <OffersRow offers={offers} decision={decision} />
          )}
          {offers.length > 0 && size !== 'phone' && (
            <Panel title="You could also">
              {offers.map((offer) =>
                offer.kind === 'change_priority' ? (
                  <PriorityPicker key={offer.ref} offer={offer} decision={decision} />
                ) : (
                  <Offer key={offer.kind} offer={offer} decision={decision} />
                ),
              )}
            </Panel>
          )}
          {[...gaps, ...unknowns.map(({ text }) => text)].map((text) => (
            <Panel key={text} tone="warning">
              <Words>{text}</Words>
            </Panel>
          ))}
        </View>
        <FirstWeek draft={draft} />
      </Tiles>
    </Screen>
  );
}

interface ChangeProps {
  headline: NextBlockView['headlines'][number];
  view: NextBlockView;
  decision: Decision;
}
/** A change that came from a taken offer can be taken back until the block is approved. */
function Change({ headline, view, decision }: ChangeProps) {
  const { title, reason, taken } = headline;
  const why = <Why title={title} text={shortReason(reason)} />;
  if (taken === null || view.isApproved) return why;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0 }}>{why}</View>
      <Act
        tone="quiet"
        label={`Undo: ${title}`}
        isDisabled={decision.isOpen}
        onPress={() => decision.give({ kind: 'undo_offer', offer: taken })}
      >
        Undo
      </Act>
    </View>
  );
}

/** A tap proposes the block again with the offer in it. Nothing is approved. */
function Offer({ offer, decision }: { offer: PlainOffer; decision: Decision }) {
  return (
    <View style={{ gap: 4 }}>
      <Act
        isDisabled={decision.isOpen}
        onPress={() => decision.give({ kind: 'take_offer', offer: plainTaken(offer) })}
      >
        {plainTitle(offer)}
      </Act>
      <Words isDim>{shortReason(offer.reason)}</Words>
    </View>
  );
}

function Why({ title, text }: { title: string; text: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Words isBold size={17}>
        {title}
      </Words>
      <Words isDim>{text}</Words>
    </View>
  );
}

function FirstWeek({ draft: { weeks } }: { draft: DraftView }) {
  return (
    <View style={{ gap: 14 }}>
      <Words isTitle size={20}>{`Week 1 of ${weeks.length}`}</Words>
      {weeks[0]?.days.map((day) => (
        <DayPanel key={day.on} day={day} />
      ))}
    </View>
  );
}

function DayPanel({ day: { name, weekday, lifts } }: { day: DraftDayView }) {
  return (
    <Panel
      title={name}
      gap={6}
      side={
        <Words isDim size={15}>
          {weekday.slice(0, 3)}
        </Words>
      }
    >
      {lifts.map((row) => (
        <LiftLine key={row.rowId} row={row} />
      ))}
    </Panel>
  );
}

function LiftLine({ row }: { row: DraftLiftView }) {
  const needs = needsLine(row.unconfirmed);
  return (
    <View>
      <Between>
        <Words>{row.lift.name}</Words>
        <Words isDim>{`${setsWords(row)}, ${loadText(row.load)}`}</Words>
      </Between>
      {needs !== null && (
        <Words isDim size={15}>
          {needs}
        </Words>
      )}
    </View>
  );
}

function Decide({ view, decision }: { view: NextBlockView; decision: Decision }) {
  const { blockedBy } = view.draft;
  const { failure, isOpen, give, again, seeProgram } = decision;
  if (view.isApproved) {
    return (
      <Act isWide onPress={seeProgram}>
        See it in your program
      </Act>
    );
  }
  return (
    <>
      {blockedBy !== null && <Words>{blockedBy.text}</Words>}
      <NotSaved state={failure} onRetry={again} />
      <Tiles columns={2} gap={10}>
        <Act isWide isDisabled={isOpen} onPress={() => give({ kind: 'edit_next_block' })}>
          Change it
        </Act>
        <Act
          isWide
          tone="main"
          isDisabled={isOpen || blockedBy !== null}
          onPress={() => give({ kind: 'approve_next_block' })}
        >
          Use this block
        </Act>
      </Tiles>
    </>
  );
}
