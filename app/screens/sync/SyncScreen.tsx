import { useState, type ReactElement } from 'react';
import { View } from 'react-native';
import type { SyncView } from '../../../src/sync/host/sync-view';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { Screen } from '../../src/frame/Screen';
import { PairForm, type Said } from './PairForm';
import { useSync } from './use-sync';

/** A form as wide as an iPad is hard to read. */
const WIDEST = 600;

export function SyncScreen(): ReactElement {
  const { view } = useSync();
  const [said, setSaid] = useState<Said | null>(null);
  return (
    <Screen title="Sync">
      <View style={{ width: '100%', maxWidth: WIDEST, gap: 14 }}>
        {view?.trouble != null && <Notice isTrouble>{view.trouble}</Notice>}
        {said !== null && <Notice isTrouble={said.isTrouble}>{said.text}</Notice>}
        {view !== null && <Pairing view={view} onSaid={setSaid} />}
      </View>
    </Screen>
  );
}

interface PairingProps {
  view: SyncView;
  onSaid: (said: Said | null) => void;
}

/** On practice units nothing syncs, and a device that is paired can still give up its key. */
function Pairing({ view, onSaid }: PairingProps): ReactElement {
  if (view.practiceNote !== null) {
    return (
      <>
        <Words>{view.practiceNote}</Words>
        {view.pairing === 'paired' && <Unpair onSaid={onSaid} />}
      </>
    );
  }
  if (view.pairing === 'paired') return <Paired view={view} onSaid={onSaid} />;
  return view.pairing === 'unknown' ? <NoKey onSaid={onSaid} /> : <PairForm onSaid={onSaid} />;
}

function Notice(props: { isTrouble: boolean; children: string }): ReactElement {
  return (
    <Panel {...(props.isTrouble && { tone: 'warning' })}>
      <Words>{props.children}</Words>
    </Panel>
  );
}

interface PairedProps {
  view: SyncView;
  onSaid: (said: Said) => void;
}

function Paired({ view, onSaid }: PairedProps): ReactElement {
  const { source } = useSync();
  const { server, lastSync, waiting, isSyncing } = view;
  return (
    <>
      <Panel gap={16}>
        <View style={{ gap: 10 }}>
          {server !== null && <Fact name="Server" value={server.replace('https://', '')} />}
          <Fact name="Last sync" value={lastSync} />
          {waiting !== null && <Fact name="Waiting to be sent" value={waiting} />}
        </View>
        <Act isWide isDisabled={isSyncing} onPress={() => source.syncNow()}>
          {isSyncing ? 'Syncing…' : 'Sync now'}
        </Act>
      </Panel>
      <Unpair onSaid={onSaid} />
    </>
  );
}

/** The key may be readable a moment later. If not, a new one takes its place. */
function NoKey({ onSaid }: { onSaid: (said: Said | null) => void }): ReactElement {
  const { source } = useSync();
  const [step, setStep] = useState<'idle' | 'trying' | 'pairing'>('idle');
  if (step === 'pairing') return <PairForm isReplacing onSaid={onSaid} />;
  const isTrying = step === 'trying';
  const tryAgain = async (): Promise<void> => {
    setStep('trying');
    await source.tryAgain();
    setStep('idle');
  };
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Act isDisabled={isTrying} onPress={() => void tryAgain()}>
        {isTrying ? 'Trying…' : 'Try again'}
      </Act>
      <Act tone="quiet" isDisabled={isTrying} onPress={() => setStep('pairing')}>
        Pair again
      </Act>
    </View>
  );
}

function Fact({ name, value }: { name: string; value: string }): ReactElement {
  return (
    <View
      accessible
      accessibilityLabel={`${name}: ${value}`}
      style={{
        ...{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
        ...{ columnGap: 12, rowGap: 2 },
      }}
    >
      <Words isDim>{name}</Words>
      <Words>{value}</Words>
    </View>
  );
}

function Unpair({ onSaid }: Pick<PairedProps, 'onSaid'>): ReactElement {
  const { source } = useSync();
  const [step, setStep] = useState<'idle' | 'asking' | 'working'>('idle');
  const unpair = async (): Promise<void> => {
    setStep('working');
    const { isOk, text } = await source.unpair();
    onSaid({ text, isTrouble: !isOk });
    setStep('idle');
  };
  if (step === 'idle') {
    return (
      <View style={{ alignItems: 'flex-start' }}>
        <Act tone="quiet" onPress={() => setStep('asking')}>
          Unpair
        </Act>
      </View>
    );
  }
  const isWorking = step === 'working';
  return (
    <Panel title="Unpair this device?">
      <Words isDim>Your workouts stay here and on the server.</Words>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Act isDisabled={isWorking} onPress={() => void unpair()}>
          Unpair
        </Act>
        <Act tone="quiet" isDisabled={isWorking} onPress={() => setStep('idle')}>
          Keep it paired
        </Act>
      </View>
    </Panel>
  );
}
