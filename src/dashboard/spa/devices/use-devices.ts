/** Reads and writes behind the `#/devices` page: the device list, the live code, revoking. */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { DeviceKind } from '../../remote/paired-devices.js';
import type { CodeReply, DevicesReply } from '../../remote/pairing-routes.js';
import { readJsonOrAbsent, writeJson } from '../api-client.js';
import { codeStateOf, type CodeState } from './devices-model.js';

const POLL_INTERVAL_MS = 2000;
const TICK_INTERVAL_MS = 1000;

export interface DevicesPageState {
  /** Undefined until the first answer; null where the server has no such routes. */
  reply: DevicesReply | null | undefined;
  kind: DeviceKind;
  code: (CodeReply & { state: CodeState }) | null;
  now: number;
  error: string | null;
  chooseKind: (kind: DeviceKind) => void;
  newCode: () => void;
  revoke: (id: string) => void;
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The device list, re-read every 2 s. `refresh` also drops any older read still in flight. */
function useReply(): {
  reply: DevicesReply | null | undefined;
  offline: boolean;
  refresh: () => Promise<void>;
} {
  const [reply, setReply] = useState<DevicesReply | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = (latest.current += 1);
    try {
      const next = await readJsonOrAbsent<DevicesReply>('/api/devices');
      if (read !== latest.current) return;
      setReply(next);
      setOffline(false);
    } catch {
      if (read === latest.current) setOffline(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [refresh]);
  return { reply, offline, refresh };
}

export function useDevices(): DevicesPageState {
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const { reply, offline, refresh } = useReply();
  const [kind, setKind] = useState<DeviceKind>('phone');
  const [made, setMade] = useState<(CodeReply & { kind: DeviceKind }) | null>(null);
  const [failed, setFailed] = useState(false);
  const making = useRef(false);

  const makeCode = useCallback(
    async (forKind: DeviceKind) => {
      if (making.current) return;
      making.current = true;
      try {
        const next = await writeJson<CodeReply>('POST', '/api/devices/code', { kind: forKind });
        // The list is read again first, so the new code is never judged by an older answer.
        await refresh();
        setMade({ ...next, kind: forKind });
        setFailed(false);
        setError(null);
      } catch {
        setMade(null);
        setFailed(true);
        setError('Could not make a code.');
      } finally {
        making.current = false;
      }
    },
    [refresh],
  );

  // A code for the other kind is on its way out, so it is not shown.
  const code =
    made?.kind === kind && reply ? { ...made, state: codeStateOf(made, reply, now) } : null;
  const listening = reply?.remoteAccess?.listening === true;
  const due = listening && !failed && (code === null || code.state === 'expired');
  // Only while someone can see it, so a forgotten tab does not keep a code alive all day.
  useEffect(() => {
    if (due && document.visibilityState !== 'hidden') void makeCode(kind);
  }, [due, kind, makeCode, now]);

  const revoke = async (id: string): Promise<void> => {
    try {
      await writeJson('DELETE', `/api/devices/${encodeURIComponent(id)}`);
      setError(null);
    } catch {
      setError('Could not revoke it. Try again.');
    }
    await refresh();
  };

  return {
    reply,
    kind,
    code,
    now,
    error: offline ? 'The server did not answer.' : error,
    chooseKind: setKind,
    newCode: () => void makeCode(kind),
    revoke: (id) => void revoke(id),
  };
}
