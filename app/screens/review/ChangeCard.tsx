import { View } from 'react-native';
import type { WeekChange } from '../../../src/coaching/types';
import { Choice } from '../../../src/ui/planner/parts/Choice';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Tag } from '../../../src/ui/planner/parts/Tag';
import { Words } from '../../../src/ui/planner/parts/Words';
import { shortChange } from '../../../src/ui/planner/reason-words';
import type { OfferedChange, YesNo } from '../../../src/ui/planner/types';
import { changeWords } from './change-words';
import { NotSaved } from './parts';
import { useSendOnce, type Outcome } from './use-send-once';

/** The last answer given to a change, until it is saved. */
export interface Tap {
  readonly answer: YesNo;
  readonly kind: 'sending' | 'unknown' | 'refused';
}

/** Whether a tap may still land. A lost reply no longer matters once the plan holds the answer. */
export const isInDoubt = (tap: Tap | null, offered: OfferedChange | null): boolean =>
  tap !== null && tap.kind !== 'refused' && offered?.answer !== tap.answer;

const CHOICES: { value: YesNo; label: string }[] = [
  { value: 'accepted', label: 'Yes' },
  { value: 'declined', label: 'No' },
];

interface ChangeCardProps {
  changeKey: string;
  /** `null`: the plan no longer offers it. */
  offered: OfferedChange | null;
  isSettled: boolean;
  tap: Tap | null;
  onTap: (key: string, tap: Tap | null) => void;
}
export function ChangeCard({ changeKey, offered, isSettled, tap, onTap }: ChangeCardProps) {
  const { state, send, retry } = useSendOnce();
  const follow = async (answer: YesNo, sent: Promise<Outcome>): Promise<void> => {
    // Told before the reply, so the card stays even if the plan drops the change meanwhile.
    onTap(changeKey, { answer, kind: 'sending' });
    const outcome = await sent;
    if (outcome !== 'ignored')
      onTap(changeKey, outcome === 'done' ? null : { answer, kind: outcome });
  };
  const again = (): void => {
    if (tap !== null) void follow(tap.answer, retry());
  };
  const isForgotten = state.kind === 'unknown' && !isInDoubt(tap, offered);
  const notSaved = isForgotten ? null : <NotSaved state={state} onRetry={again} />;
  if (offered === null) return notSaved;
  const give = (answer: YesNo): void => {
    if (tap?.kind === 'sending') return;
    const { key, basedOn } = offered.change;
    void follow(answer, send({ kind: 'answer_change', key, basedOn, answer }));
  };
  return (
    <Panel testID={`change-${changeKey}`}>
      <Head offered={offered} isSettled={isSettled} onPick={give} />
      <Why offered={offered} />
      {notSaved}
    </Panel>
  );
}

interface HeadProps {
  offered: OfferedChange;
  isSettled: boolean;
  onPick: (answer: YesNo) => void;
}
function Head({ offered, isSettled, onPick }: HeadProps) {
  const { title, from, to } = changeWords(offered);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Words isTitle size={17}>
          {title}
        </Words>
        <FromTo from={from} to={to} />
      </View>
      {isSettled ? (
        <Settled answer={offered.answer} />
      ) : (
        // Lit only by what the plan holds, never by the tap itself.
        <Choice label={title} options={CHOICES} value={offered.answer} onPick={onPick} />
      )}
    </View>
  );
}

function FromTo({ from, to }: { from: string | null; to: string }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 }}>
      {from !== null && (
        <>
          <Words isDim size={20}>
            {from}
          </Words>
          <Words isDim size={20}>
            to
          </Words>
        </>
      )}
      <Words isTitle size={20}>
        {to}
      </Words>
    </View>
  );
}

/** "135 to 140 lb" already says what "no" leaves. For the other kinds it is not plain. */
const PLAIN_KINDS: readonly WeekChange['kind'][] = ['load', 'reps', 'sets'];

/** Why it is offered, or after a "no" what stays. */
function Why({ offered }: { offered: OfferedChange }) {
  const { change, ifDeclined, answer } = offered;
  if (answer === 'declined') return <Words isDim>{`${ifDeclined}.`}</Words>;
  const needsNo = answer === null && !PLAIN_KINDS.includes(change.kind);
  return (
    <View style={{ gap: 2 }}>
      <Words isDim>{shortChange(offered)}</Words>
      {needsNo && <Words isDim>{`No: ${ifDeclined}.`}</Words>}
    </View>
  );
}

const SETTLED = {
  accepted: { text: 'yes', tone: 'success' },
  declined: { text: 'no', tone: 'neutral' },
} as const;
function Settled({ answer }: { answer: YesNo | null }) {
  const { text, tone } =
    answer === null ? { text: 'not answered', tone: 'neutral' as const } : SETTLED[answer];
  return <Tag tone={tone}>{text}</Tag>;
}
