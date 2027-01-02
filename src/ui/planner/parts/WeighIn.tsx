import { Input } from '@titan-design/react-ui';
import { useState, type ReactElement, type ReactNode } from 'react';
import { View } from 'react-native';
import { Act } from './Act';
import { Panel } from './Panel';
import { Stepper } from './Stepper';
import { Tag } from './Tag';
import { Words } from './Words';
import type { AnswerResult, BodyweightNow } from '../types';
import { usePlannerSend } from '../use-planner';

const STEP_LBS = 0.5;
const tenth = (lbs: number): number => Math.round(lbs * 10) / 10;

/** Today's bodyweight. It reads as saved only once the source has it. */
export function WeighIn({
  now,
  onSeeTrend,
}: {
  now: BodyweightNow;
  /** Left out where the trend is already on the page. */
  onSeeTrend?: () => void;
}): ReactElement {
  const { today, weekAverageLbs } = now;
  const [isChanging, setIsChanging] = useState(false);
  const isSaved = today !== null && !isChanging;
  return (
    <Panel
      title="Bodyweight"
      side={weekAverageLbs !== null && <Tag>{`${weekAverageLbs} lb this week`}</Tag>}
    >
      {isSaved ? (
        <Buttons>
          <Words size={17}>{`${today.lbs} lb saved.`}</Words>
          <Act tone="quiet" onPress={() => setIsChanging(true)}>
            Change
          </Act>
        </Buttons>
      ) : (
        <WeighForm
          start={(today ?? now.last)?.lbs ?? null}
          onSaved={() => setIsChanging(false)}
          onSeeTrend={onSeeTrend}
        />
      )}
    </Panel>
  );
}

function WeighForm({
  start,
  onSaved,
  onSeeTrend,
}: {
  /** `null`: never weighed, so there is no number to step from. */
  start: number | null;
  onSaved: () => void;
  onSeeTrend: (() => void) | undefined;
}): ReactElement {
  const [lbs, setLbs] = useState(start);
  const [sentLbs, setSentLbs] = useState<number | null>(null);
  const { state, send, retry } = usePlannerSend();
  const isSending = state.kind === 'sending';
  const finish = async (sent: Promise<AnswerResult>): Promise<void> => {
    if ((await sent).outcome === 'done') onSaved();
  };
  const save = (): void => {
    if (lbs === null) return;
    setSentLbs(lbs);
    void finish(send({ kind: 'weigh_in', lbs }));
  };
  // Another number is a new answer: trying again would send the old one.
  const canRetry = state.kind === 'unknown' && lbs === sentLbs;
  return (
    <>
      {start === null ? (
        <FirstWeight onChange={setLbs} />
      ) : (
        <Stepper
          label="This morning"
          value={tenth(lbs ?? start)}
          unit="lb"
          step={STEP_LBS}
          onChange={(next) => setLbs(tenth(next))}
        />
      )}
      {state.kind === 'refused' && <Words size={17}>{state.why.text}</Words>}
      {state.kind === 'unknown' && <Words size={17}>It may not have been saved.</Words>}
      {canRetry ? (
        <Buttons>
          <Act onPress={() => void finish(retry())}>Try again</Act>
        </Buttons>
      ) : (
        <Buttons>
          <Act isDisabled={isSending || lbs === null} onPress={save}>
            Save
          </Act>
          {onSeeTrend !== undefined && (
            <Act tone="quiet" onPress={onSeeTrend}>
              See the trend
            </Act>
          )}
        </Buttons>
      )}
    </>
  );
}

function FirstWeight({ onChange }: { onChange: (lbs: number | null) => void }): ReactElement {
  const [text, setText] = useState('');
  return (
    <Input
      label="This morning, in lb"
      value={text}
      keyboardType="decimal-pad"
      onChangeText={(next) => {
        setText(next);
        const lbs = Number(next.replace(',', '.'));
        onChange(next.trim() !== '' && Number.isFinite(lbs) && lbs > 0 ? tenth(lbs) : null);
      }}
    />
  );
}

function Buttons({ children }: { children: ReactNode }): ReactElement {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {children}
    </View>
  );
}
