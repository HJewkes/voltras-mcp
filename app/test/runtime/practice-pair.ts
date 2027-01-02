// Two practice units that stay at rest until the test lifts with them. They are the units the app
// itself has, with a second one beside the first.

import type { TrainingMode } from '@voltras/node-sdk';
import { MockBLEAdapter } from '@voltras/node-sdk/testing';

import type { ServerState } from '../../../src/state/server-state';
import { delay } from '../../host/timers';

export type Side = 'left' | 'right';
export const SIDES = ['left', 'right'] as const;
export const unitId = (side: Side): string => `practice-${side}`;

const QUICK_REP = {
  conSeconds: 0.4,
  holdSeconds: 0,
  eccSeconds: 0.4,
  idleSeconds: 0.1,
  romMm: 500,
};
const REP_MS = 900;
/** What one sample adds to a rep, whatever the clock says, so that a slow browser loses none. */
const SAMPLE_MS = 91;
/** For the samples that end the last rep. */
const SETTLE_SAMPLES = 4;

const radios = new Map<string, MockBLEAdapter>();
const turnedOn = new Set<Side>();
/** How many samples each unit has sent since it was last told to lift. */
const sent = new Map<object, number>();

interface Radio {
  repPlanStartTime: number;
  _generateRepPlanSample: () => void;
}

/** Call once, before the runtime starts. */
export function installPracticePair(): void {
  const { connect } = MockBLEAdapter.prototype;
  MockBLEAdapter.prototype.scan = () =>
    Promise.resolve([...turnedOn].map((side) => ({ id: unitId(side), name: side, rssi: -50 })));
  MockBLEAdapter.prototype.connect = function connectAtRest(id, options) {
    this.setRepPlan([]);
    radios.set(id, this);
    return connect.call(this, id, options);
  };
  const radio = MockBLEAdapter.prototype as unknown as Radio;
  const { _generateRepPlanSample: sendSample } = radio;
  radio._generateRepPlanSample = function sendNextSample(this: Radio) {
    const samples = sent.get(this) ?? 0;
    sent.set(this, samples + 1);
    this.repPlanStartTime = Date.now() - samples * SAMPLE_MS;
    sendSample.call(this);
  };
}

/** The units that are on, as a scan finds them. */
export function turnOn(...sides: Side[]): void {
  turnedOn.clear();
  for (const side of sides) turnedOn.add(side);
}

/** How many links are up now. */
export const liveLinks = (): number =>
  [...radios.values()].filter((radio) => radio.isLinkAlive()).length;

/** The link breaks, as when a unit loses power. */
export function breakLink(side: Side): void {
  radios.get(unitId(side))!.simulateUnexpectedDisconnect();
}

/** Pull this many reps on one unit, and stop. Nothing tells the engine that a set began. */
export async function lift(side: Side, reps: number): Promise<void> {
  const radio = radios.get(unitId(side))!;
  sent.set(radio, 0);
  radio.setRepPlan(Array(reps).fill(QUICK_REP));
  const samples = (reps * REP_MS) / SAMPLE_MS + SETTLE_SAMPLES;
  while (sent.get(radio)! < samples && radio.isLinkAlive()) await delay(SAMPLE_MS);
}

type Report = Partial<
  Record<'trainingMode' | 'chains' | 'inverseChains' | 'eccentric', TrainingMode | number>
>;

/** The parts of the SDK's client that a unit's reports arrive in. */
interface Client {
  setMode: (mode: TrainingMode) => Promise<void>;
  setEccentric: (lbs: number) => Promise<void>;
  recordConfirmedSetting: (name: string, value: unknown) => void;
  settingsUpdateListeners: Set<(report: Report) => void>;
  setSummaryListeners: Set<(event: object) => void>;
}

const clientOf = (state: ServerState, side: Side): Client =>
  state.slots.get(side)!.client as unknown as Client;

/**
 * From now on the unit reports the settings that the SDK's practice unit leaves out, as a real one
 * does. Without them every planned load is refused.
 */
export function reportAllSettings(state: ServerState, side: Side): void {
  const client = clientOf(state, side);
  const report = (settings: Report): void => {
    for (const listener of client.settingsUpdateListeners) listener(settings);
  };
  const reportExtras = (eccentric: number): void => {
    const extras = { chains: 0, inverseChains: 0, eccentric };
    for (const [name, lbs] of Object.entries(extras)) client.recordConfirmedSetting(name, lbs);
    report(extras);
  };
  const { setMode, setEccentric } = client;
  client.setMode = async (mode) => {
    await setMode.call(client, mode);
    setTimeout(() => report({ trainingMode: mode }), 0);
  };
  client.setEccentric = async (lbs) => {
    await setEccentric.call(client, lbs);
    setTimeout(() => reportExtras(lbs), 0);
  };
  reportExtras(0);
}

/** What a real unit sends when its set is over. The SDK's practice unit never does. */
export function endSetOnUnit(state: ServerState, side: Side, repCount: number): void {
  const summary = { schemaVersion: 1, repCount, totalPullMovingTimeMs: 400 * repCount };
  const rest = {
    targetWeightTenths: 0,
    peakForceTenths: 0,
    peakPowerRaw: 0,
    raw: new Uint8Array(),
  };
  for (const listener of clientOf(state, side).setSummaryListeners) {
    listener({ ...summary, ...rest });
  }
}
