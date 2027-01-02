// Synthetic units that take a load and report it back (VW-1143). No adapter and no protocol.

import { TrainingMode } from '@voltras/node-sdk';
import { vi } from 'vitest';

import type { SettingsReport } from '../../../state/cascade-read-back.js';
import { swapSlots } from '../../../state/slot-manager.js';
import type { Bench } from './workout-bench.js';

type SetterName = 'setMode' | 'setWeight' | 'setEccentric' | 'setChains';

export interface Settings {
  weight?: number;
  mode?: TrainingMode;
  chains?: number;
  inverseChains?: number;
  eccentric?: number;
}

export interface LoadUnit {
  /** What the unit has reported on this connection. */
  settings: Settings;
  /** The client's own fields, to change its link or its motor. */
  client: { isConnected: boolean; motorState: string };
  /** Runs in place of the unit's report of one write. */
  answers: Partial<Record<SetterName, (report: () => void) => void | Promise<void>>>;
}

const REPORTED: Record<SetterName, [keyof Settings, keyof SettingsReport]> = {
  setMode: ['mode', 'trainingMode'],
  setWeight: ['weight', 'baseWeight'],
  setEccentric: ['eccentric', 'eccentric'],
  setChains: ['chains', 'chains'],
};

/** Give an open unit settings. Every write to it goes in `bench.writes`, as `setWeight:left:45`. */
export function takeLoads(bench: Bench, slotId: string, weight: number): LoadUnit {
  const slot = bench.state.slots.get(slotId)!;
  const zeros = { chains: 0, inverseChains: 0, eccentric: 0 };
  const settings: Settings = { weight, mode: TrainingMode.WeightTraining, ...zeros };
  const unit: LoadUnit = { settings, client: slot.client as never, answers: {} };
  let listener: (report: SettingsReport) => void = () => undefined;
  const setter = (name: SetterName) => async (value: number) => {
    bench.writes.push(`${name}:${slotId}:${String(value)}`);
    const [field, reportedAs] = REPORTED[name];
    const report = (): void => {
      Object.assign(unit.settings, { [field]: value });
      if (name === 'setWeight') slot.live.applySettings({ weightLbs: value });
      listener({ [reportedAs]: value });
    };
    await (unit.answers[name] ?? ((send) => send()))(report);
  };
  const setters = (Object.keys(REPORTED) as SetterName[]).map((name) => [name, setter(name)]);
  Object.assign(slot.client, Object.fromEntries(setters), {
    onSettingsUpdate: (added: typeof listener) => {
      listener = added;
      return () => undefined;
    },
  });
  Object.defineProperty(slot.client, 'confirmedSettings', { get: () => ({ ...unit.settings }) });
  slot.live.applySettings({ weightLbs: weight });
  // The mode is already live, so the cascade has no echo to wait for.
  vi.spyOn(slot.modeRevertGuard, 'echoedMode').mockReturnValue(TrainingMode.WeightTraining);
  return unit;
}

/** The real swap, which listens to each unit again, so the made-up units need the listeners. */
export function swapUnits({ state }: Bench): void {
  const names = ['StateDump', 'SetSummary', 'InProgress', 'PerRep', 'Summary', 'Frame', 'RawFrame'];
  const events = [...names, 'ConnectionStateChange', 'GuidedLoadState'];
  const listeners = Object.fromEntries(events.map((name) => [`on${name}`, () => () => undefined]));
  for (const { client } of state.slots.values()) Object.assign(client, listeners);
  swapSlots(state);
  for (const slot of state.slots.values()) slot.unwireBridge?.();
}
