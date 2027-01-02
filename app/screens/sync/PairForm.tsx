import { Input } from '@titan-design/react-ui';
import { useRef, useState, type ReactElement } from 'react';
import { Act } from '../../../src/ui/planner/parts/Act';
import { Panel } from '../../../src/ui/planner/parts/Panel';
import { Words } from '../../../src/ui/planner/parts/Words';
import { useSync } from './use-sync';

/** What the last pairing or unpairing came to. */
export interface Said {
  text: string;
  isTrouble: boolean;
}

/** `onSaid` gets what went wrong. When nothing did, the page shows that by itself. */
export function PairForm({ onSaid }: { onSaid: (said: Said | null) => void }): ReactElement {
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const { isPairing, pair } = usePair(onSaid);
  const isReady = address.trim() !== '' && code.trim() !== '' && !isPairing;
  const submit = (): void => {
    if (isReady) void pair(address, code.trim());
  };
  const typed = {
    autoCorrect: false,
    spellCheck: false,
    isDisabled: isPairing,
    inputClassName: 'font-body',
  } as const;
  return (
    <Panel gap={14}>
      <Words>Keeps your workouts the same on all your devices, through your own server.</Words>
      <Words isDim>Workouts logged for others are sent too.</Words>
      <Input
        {...typed}
        label="Server address"
        placeholder="https://sync.example.ts.net"
        value={address}
        onChangeText={setAddress}
        autoCapitalize="none"
        keyboardType="url"
      />
      <Input
        {...typed}
        label="One-time code"
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        autoComplete="off"
        onSubmitEditing={submit}
      />
      <Act tone="main" isWide isDisabled={!isReady} onPress={submit}>
        {isPairing ? 'Pairing…' : 'Pair'}
      </Act>
    </Panel>
  );
}

function usePair(onSaid: (said: Said | null) => void) {
  const { source } = useSync();
  const [isPairing, setIsPairing] = useState(false);
  // A second tap may come before the button is drawn as disabled. The code works only once.
  const isOnItsWay = useRef(false);
  const pair = async (address: string, code: string): Promise<void> => {
    if (isOnItsWay.current) return;
    isOnItsWay.current = true;
    setIsPairing(true);
    onSaid(null);
    try {
      const { outcome, text } = await source.pair(address, code);
      if (outcome !== 'paired') onSaid({ text, isTrouble: true });
    } finally {
      isOnItsWay.current = false;
      setIsPairing(false);
    }
  };
  return { isPairing, pair };
}
