// The block the rules propose next: what changes and why, and its first week.

import { useRef } from 'react';
import { View } from 'react-native';
import type { RolloverOffer } from '../../../src/coaching/types';
import { weekdayName } from '../../../src/ui/planner/dates';
import { loadText } from '../../../src/ui/planner/load-words';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import type { DraftDayView, DraftView, NextBlockView } from '../../../src/ui/planner/types';
import { useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';
import { useFrameSize } from '../../src/frame/sizes';
import { Between, NotSaved, Tiles } from './parts';
import { useSendOnce, type Outcome } from './use-send-once';
import { range, setsWords } from './words';

export function NextBlockPage({ view }: { view: NextBlockView }) {
  const isWide = useFrameSize() === 'wide';
  const { draft, headlines, offers } = view;
  const { startsOn, endsOn, gaps, unknowns } = draft;
  return (
    <Screen
      title={`Next: ${draft.name}`}
      sub={`${range(startsOn, endsOn)}, starts ${weekdayName(startsOn)}`}
      footer={<Decide view={view} />}
    >
      <Tiles columns={isWide ? 2 : 1}>
        <View style={{ gap: 14 }}>
          <Panel title="What changes and why">
            {headlines.length === 0 && <Words isDim>Nothing changes.</Words>}
            {headlines.map(({ title, reason }) => (
              <Why key={title} title={title} text={reason.text} />
            ))}
          </Panel>
          {offers.length > 0 && (
            <Panel title="You could also">
              {offers.map((offer) => (
                <Why key={offer.reason.code} title={offerTitle(offer)} text={offer.reason.text} />
              ))}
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

function offerTitle(offer: RolloverOffer): string {
  switch (offer.kind) {
    case 'light_block':
      return `Take a light block of ${offer.weeks} weeks`;
    case 'change_priority':
      return 'Change what comes first';
    case 'days':
      return `Train ${offer.to} days a week, not ${offer.from}`;
  }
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
        <Between key={row.rowId}>
          <Words>{row.lift.name}</Words>
          <Words isDim>{`${setsWords(row)}, ${loadText(row.load)}`}</Words>
        </Between>
      ))}
    </Panel>
  );
}

type Decision = 'edit_next_block' | 'approve_next_block';
const LEADS_TO = {
  edit_next_block: { screen: 'build', at: 'draft' },
  approve_next_block: { screen: 'program', at: 'year' },
} as const;

function Decide({ view: { draft, isApproved } }: { view: NextBlockView }) {
  const { go } = useNavigation();
  const { state, send, retry } = useSendOnce();
  const last = useRef<Decision>('edit_next_block');
  const follow = (outcome: Outcome): void => {
    if (outcome === 'done') go(LEADS_TO[last.current]);
  };
  const decide = (kind: Decision): void => {
    if (isBusy) return;
    last.current = kind;
    void send({ kind }).then(follow);
  };
  const isBusy = state.kind === 'sending';
  if (isApproved) {
    return (
      <Act isWide onPress={() => go(LEADS_TO.approve_next_block)}>
        See it in your program
      </Act>
    );
  }
  return (
    <>
      {draft.blockedBy !== null && <Words>{draft.blockedBy.text}</Words>}
      <NotSaved state={state} onRetry={() => void retry().then(follow)} />
      <Tiles columns={2} gap={10}>
        <Act isWide isDisabled={isBusy} onPress={() => decide('edit_next_block')}>
          Change it
        </Act>
        <Act
          isWide
          tone="main"
          isDisabled={isBusy || draft.blockedBy !== null}
          onPress={() => decide('approve_next_block')}
        >
          Use this block
        </Act>
      </Tiles>
    </>
  );
}
