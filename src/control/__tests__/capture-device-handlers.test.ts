// What a captured handler calls a success (VW-1172), on two synthetic units.
//
// MUTATION CONTROL: `capture-device-handlers.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrainingMode } from '@voltras/node-sdk';

import { captureTools } from '../../actions/capture-handlers.js';
import { loadConfig } from '../../config.js';
import type { SlotResult } from '../../state/bilateral-cascade.js';
import type { SettingsReport } from '../../state/cascade-read-back.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { onLoan } from '../../state/loan-scope.js';
import { registerDeviceTools } from '../../tools/device-tools.js';
import { textResult } from '../../tools/helpers.js';
import { registerPlanTools } from '../../tools/plan-tools.js';
import { registerSessionTools } from '../../tools/session-tools.js';
import { bindUnits } from '../capture-device-handlers.js';
import type { CommandResult } from '../run-command.js';
import { addUnit } from './fixtures/release-units.js';

vi.mock('../../actions/capture-handlers.js', { spy: true });

const ASKED = { mode: 'WeightTraining', weightLbs: 40, eccentricOverloadLbs: 0, chainsLbs: 0 };

let state: ServerState;

interface Setter {
  /** Replaces what the unit reports after the write. */
  reports?: SettingsReport;
  write?: () => Promise<void>;
}
type Setters = Partial<Record<'setMode' | 'setWeight' | 'setEccentric' | 'setChains', Setter>>;

/** A connected, unloaded unit that reports each setting it is sent, except as `setters` says. */
function connect(slotId: string, setters: Setters = {}): void {
  addUnit(state, slotId, [], { motorState: 'unloaded' });
  const slot = state.slots.get(slotId)!;
  let listener: (report: SettingsReport) => void = () => undefined;
  const setter = (name: keyof Setters, field: keyof SettingsReport) => async (value: number) => {
    await setters[name]?.write?.();
    listener(setters[name]?.reports ?? { [field]: value });
  };
  Object.assign(slot.client, {
    setMode: setter('setMode', 'trainingMode'),
    setWeight: setter('setWeight', 'baseWeight'),
    setEccentric: setter('setEccentric', 'eccentric'),
    setChains: setter('setChains', 'chains'),
    onSettingsUpdate: (added: typeof listener) => {
      listener = added;
      return () => undefined;
    },
  });
  // The mode is already live, so the cascade has no echo to wait for.
  vi.spyOn(slot.modeRevertGuard, 'echoedMode').mockReturnValue(TrainingMode.WeightTraining);
}

/** Run the cascade the way a command does: on a loan. */
async function cascade(): Promise<CommandResult> {
  const loan = await state.lease.borrow((own) =>
    bindUnits(onLoan(state, own)).handlers['bilateral.cascade'](ASKED),
  );
  if (!loan.ok) throw new Error(`no loan: ${loan.reason}`);
  return loan.value;
}

const sides = (result: CommandResult): SlotResult[] =>
  (result as { result: { results: SlotResult[] } }).result.results;

beforeEach(async () => {
  state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await state.store.close();
});

describe('a captured cascade', () => {
  it('is ok when both units report what was asked', async () => {
    connect('left');
    connect('right');
    const result = await cascade();
    expect(result.outcome).toBe('ok');
    expect(sides(result).map(({ slot }) => slot)).toEqual(['left', 'right']);
  });

  it('is ok when a unit already in the mode does not report it again', async () => {
    connect('left', { setMode: { reports: {} } });
    expect((await cascade()).outcome).toBe('ok');
  });

  it('fails when one side fails, and keeps what each side did', async () => {
    connect('left');
    connect('right', { setWeight: { write: () => Promise.reject(new Error('no answer')) } });
    const result = await cascade();
    expect(result).toMatchObject({ outcome: 'failed', error: 'CASCADE_FAILED' });
    expect((result as { message: string }).message).toBe('Not every setting was written on right.');
    expect(sides(result).map(({ applied }) => applied.weightLbs?.ok)).toEqual([true, false]);
  });

  it.each<[string, Setters]>([
    ['another weight', { setWeight: { reports: { baseWeight: 35 } } }],
    ['no weight', { setWeight: { reports: {} } }],
    ['another mode', { setMode: { reports: { trainingMode: TrainingMode.Damper } } }],
    ['an eccentric load', { setEccentric: { reports: { eccentric: 20 } } }],
    ['no eccentric', { setEccentric: { reports: {} } }],
    ['no chains', { setChains: { reports: {} } }],
    ['chains', { setChains: { reports: { chains: 10 } } }],
    ['a load nobody asked about', { setMode: { reports: { inverseChains: 10 } } }],
  ])('fails when one side reports %s', async (_what, setters) => {
    connect('left');
    connect('right', setters);
    const result = await cascade();
    expect(result).toMatchObject({ outcome: 'failed', error: 'READ_BACK_MISMATCH' });
    expect((result as { message: string }).message).toBe(
      'Not every setting was confirmed on right.',
    );
    expect(sides(result)).toHaveLength(2);
  });

  it('fails when the lease is lost between two writes', async () => {
    connect('left');
    connect('right', { setMode: { write: async () => void state.lease.steal('other') } });
    expect(await cascade()).toMatchObject({ outcome: 'failed', error: 'LEASE_LOST' });
  });

  it('fails when the lease is lost after the last write', async () => {
    connect('left', { setChains: { write: async () => void state.lease.steal('other') } });
    const result = await cascade();
    expect(result).toMatchObject({ outcome: 'failed', error: 'LEASE_LOST' });
    expect(sides(result)).toHaveLength(1);
  });
});

describe('any other captured handler', () => {
  it('fails when its answer says it is not ok', async () => {
    const tools = captureTools(state, [
      registerDeviceTools,
      registerSessionTools,
      registerPlanTools,
    ]);
    const handler = () => textResult({ ok: false, detail: 'kept' });
    const answered = new Map([...tools, ['session.end', { paramsShape: {}, handler }]]);
    vi.mocked(captureTools).mockReturnValueOnce(answered);
    const { handlers } = bindUnits(onLoan(state, { revoked: false }));
    expect(await handlers['session.end']({})).toMatchObject({
      outcome: 'failed',
      error: 'TOOL_ERROR',
      result: { detail: 'kept' },
    });
  });
});
