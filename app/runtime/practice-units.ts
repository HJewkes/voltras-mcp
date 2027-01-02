// Two made-up units, so that a whole workout can be done with no real one.
//
// They do what the SDK's practice unit leaves out: they stay at rest until told to lift, report
// every setting, and say when a set is over. Only a practice build holds this file: with real units
// on, `bundler/real-units.js` puts one in its place that throws.

import {
  createFrame,
  decodeNotification,
  encodeTelemetryFrame,
  MovementPhase,
  VoltraManager,
  type VoltraClient,
} from '@voltras/node-sdk';

import { ReportingMockAdapter } from '../../src/adapter/reporting-mock';
import { delay } from '../host/timers';
import { REAL_UNITS_LEVEL } from './real-units';
import type { Side } from './units';

/** The unit's own rate. */
const SAMPLE_MS = 91;
const FULL_PULL_MM = 900;
/** For the samples at rest that end the last rep. */
const SETTLE_SAMPLES = 4;
const TENTHS = 10;
/** A lifter's peak is a little over the load. */
const PEAK_OVER_LOAD = 1.017;

/** How one rep goes, in seconds. */
export interface Pace {
  readonly pull: number;
  readonly lower: number;
  readonly rest: number;
}
const PACE: Pace = { pull: 0.9, lower: 1.1, rest: 0.3 };

const repSeconds = ({ pull, lower, rest }: Pace): number => pull + lower + rest;

/** Where the handle is this many seconds into a rep: from rest to a full pull and back. */
function handleAt(seconds: number, { pull, lower }: Pace) {
  const isPull = seconds < pull;
  const length = isPull ? pull : lower;
  const done = (isPull ? seconds : seconds - pull) / length;
  if (done >= 1) return { phase: MovementPhase.IDLE, position: 0, velocity: 0 };
  const along = (FULL_PULL_MM * (1 - Math.cos(Math.PI * done))) / 2;
  const speed = (FULL_PULL_MM * Math.PI * Math.sin(Math.PI * done)) / (2 * length);
  return isPull
    ? { phase: MovementPhase.CONCENTRIC, position: along, velocity: speed }
    : { phase: MovementPhase.ECCENTRIC, position: FULL_PULL_MM - along, velocity: -speed };
}

interface Lift {
  readonly reps: number;
  readonly pace: Pace;
  samples: number;
}

/** The link to one made-up unit. The SDK's own ticks carry the reps. */
class PracticeAdapter extends ReportingMockAdapter {
  private lifting: Lift | undefined;

  constructor(private readonly pair: PracticePair) {
    super();
    this.setRepPlan([]);
  }

  override async scan(timeout: number): ReturnType<ReportingMockAdapter['scan']> {
    await super.scan(timeout);
    return this.pair.found().map(({ id, name }) => ({ id, name, rssi: -50 }));
  }

  override async connect(...args: Parameters<ReportingMockAdapter['connect']>): Promise<void> {
    const unit = this.pair.unit(args[0]);
    if (!unit.isOn) throw new Error(`${unit.name} is off.`);
    await super.connect(...args);
    unit.link = this;
  }

  get holds(): { isLoaded: boolean; weightLbs: number } {
    return this.cable;
  }

  setCable(isLoaded: boolean): void {
    this.reportCable(isLoaded);
  }

  /** Gives how many reps were done: fewer when the link, or the load they began with, was lost. */
  async lift(reps: number, pace: Pace): Promise<number> {
    const { isLoaded } = this.holds;
    const lift: Lift = { reps, pace, samples: 0 };
    this.lifting = lift;
    const repSamples = (repSeconds(pace) * 1_000) / SAMPLE_MS;
    const all = reps * repSamples + SETTLE_SAMPLES;
    while (lift.samples < all && this.isLinkAlive() && this.holds.isLoaded === isLoaded) {
      await delay(SAMPLE_MS);
    }
    this.lifting = undefined;
    return Math.min(reps, Math.floor(lift.samples / repSamples));
  }

  /** In place of the SDK's sample at rest. One step each, so a slow phone loses no part of a rep. */
  protected override emitNotification(data: Uint8Array): void {
    const sent = this.lifting === undefined ? null : decodeNotification(data);
    super.emitNotification(
      sent?.type === 'frame' ? this.nextSample(this.lifting!, sent.frame.sequence) : data,
    );
  }

  private nextSample(lift: Lift, sequence: number): Uint8Array {
    const seconds = (lift.samples * SAMPLE_MS) / 1_000;
    lift.samples += 1;
    const length = repSeconds(lift.pace);
    const isOver = seconds >= lift.reps * length;
    const at = handleAt(isOver ? length : seconds % length, lift.pace);
    const isMoving = at.phase !== MovementPhase.IDLE;
    const force = isMoving ? peakForceTenths(this.holds.weightLbs) : 0;
    return encodeTelemetryFrame(createFrame(sequence, at.phase, at.position, force, at.velocity));
  }
}

const peakForceTenths = (lbs: number): number => Math.round(lbs * TENTHS * PEAK_OVER_LOAD);

type Settings = Parameters<Parameters<VoltraClient['onSettingsUpdate']>[0]>[0];
type SetSummary = Parameters<Parameters<VoltraClient['onSetSummary']>[0]>[0];

/** Where the SDK's client takes a unit's reports in. It has no public way to make these two. */
interface ReportsIn {
  settingsUpdateListeners: Set<(settings: Settings) => void>;
  setSummaryListeners: Set<(summary: SetSummary) => void>;
  syncSettingsFromDevice(settings: Settings): void;
}

export interface DoneOnUnit {
  readonly reps: number;
  readonly weightLbs: number;
}

/** One made-up unit, and what a lifter does on it by hand. */
export class PracticeUnit {
  isOn = true;
  /** How much later than the other unit this one begins a set. */
  lateMs = 0;
  /** Every set it did, whatever the engine made of it. */
  readonly did: DoneOnUnit[] = [];
  /** How the reps of this unit go. */
  pace = PACE;
  link: PracticeAdapter | undefined;
  private client: VoltraClient | undefined;

  constructor(
    readonly side: Side,
    readonly id: string,
    readonly name: string,
  ) {}

  get isConnected(): boolean {
    return this.link?.isLinkAlive() ?? false;
  }

  /** With the unit's own button, as the app has none for it. */
  load(): void {
    this.connected().setCable(true);
  }

  unload(): void {
    this.connected().setCable(false);
  }

  /** The link breaks, and no search finds the unit until it is on again. */
  turnOff(): void {
    this.isOn = false;
    if (this.isConnected) this.link!.simulateUnexpectedDisconnect();
  }

  turnOn(): void {
    this.isOn = true;
  }

  /** Nothing tells the engine that a set began: it sees the reps. Gives how many were done. */
  lift(reps: number): Promise<number> {
    return this.connected().lift(reps, this.pace);
  }

  /** What a unit sends once a set is over. */
  endSet(repCount: number): void {
    const weight = this.connected().holds.weightLbs;
    const summary: SetSummary = {
      schemaVersion: 1,
      targetWeightTenths: weight * TENTHS,
      repCount,
      totalPullMovingTimeMs: Math.round(this.pace.pull * 1_000 * repCount),
      peakForceTenths: peakForceTenths(weight),
      peakPowerRaw: 0,
      raw: new Uint8Array(),
    };
    for (const listener of [...this.reportsIn().setSummaryListeners]) listener(summary);
  }

  /** Loads the cable, lifts, unloads and ends the set. A set cut short ends with the reps it had. */
  async doSet(reps: number): Promise<number> {
    this.load();
    const { weightLbs } = this.connected().holds;
    const done = await this.lift(reps);
    this.did.push({ reps: done, weightLbs });
    if (!this.isConnected) return done;
    this.unload();
    this.endSet(done);
    return done;
  }

  /** From now on the unit reports the settings that the SDK's practice unit keeps to itself. */
  meet(client: VoltraClient): void {
    this.client = client;
    const extras: Settings = { chains: 0, inverseChains: 0, eccentric: 0 };
    const { onSettingsUpdate, setMode, setEccentric, setInverseChains } = client;
    client.onSettingsUpdate = (listener) => {
      const stop = onSettingsUpdate.call(client, listener);
      listener({ ...extras });
      return stop;
    };
    client.setMode = async (mode) => {
      await setMode.call(client, mode);
      this.reportSoon({ trainingMode: mode });
    };
    client.setEccentric = async (lbs) => {
      await setEccentric.call(client, lbs);
      this.reportSoon(Object.assign(extras, { eccentric: lbs }));
    };
    client.setInverseChains = async (lbs) => {
      await setInverseChains.call(client, lbs);
      this.reportSoon(Object.assign(extras, { inverseChains: lbs }));
    };
    this.report(extras);
  }

  /** A unit answers after the write has ended. */
  private reportSoon(settings: Settings): void {
    setTimeout(() => this.isConnected && this.report(settings), 0);
  }

  private report(settings: Settings): void {
    const reportsIn = this.reportsIn();
    for (const listener of [...reportsIn.settingsUpdateListeners]) listener({ ...settings });
    reportsIn.syncSettingsFromDevice(settings);
  }

  private reportsIn(): ReportsIn {
    return this.client as unknown as ReportsIn;
  }

  private connected(): PracticeAdapter {
    if (!this.isConnected) throw new Error(`${this.name} is not connected.`);
    return this.link!;
  }
}

/** The made-up pair of this run. Only `openUnitManager` has it built, and only for practice. */
export class PracticePair {
  readonly left = new PracticeUnit('left', 'practice-left', 'Practice unit 1');
  readonly right = new PracticeUnit('right', 'practice-right', 'Practice unit 2');
  readonly units = [this.left, this.right] as const;
  readonly manager: VoltraManager;
  private onlySide: Side | undefined;

  constructor() {
    if (REAL_UNITS_LEVEL !== 'off')
      throw new Error('Practice units are for a practice build only.');
    this.manager = new VoltraManager({
      platform: 'mock',
      adapterFactory: () => new PracticeAdapter(this),
    });
    // For `check:workout`, which compares what was done with what the app says was done.
    Object.assign(globalThis, { practicePair: this });
    const connect = this.manager.connect.bind(this.manager);
    this.manager.connect = async (device) => {
      const client = await connect(device);
      this.unit(device.id).meet(client);
      return client;
    };
  }

  /** The lifter is asked to have only this unit on, for one try to connect. Without it, both. */
  haveOn(onlySide: Side | undefined): void {
    this.onlySide = onlySide;
  }

  /** What a search finds. A unit that is connected does not answer one. */
  found(): PracticeUnit[] {
    return this.units.filter(
      (unit) => unit.isOn && !unit.isConnected && [undefined, unit.side].includes(this.onlySide),
    );
  }

  unit(id: string): PracticeUnit {
    const unit = this.units.find((one) => one.id === id);
    if (unit === undefined) throw new Error('There is no such practice unit.');
    return unit;
  }

  /** One set on every connected unit at once. Ends when all of them are done. */
  async doSet(reps: number): Promise<void> {
    const connected = this.units.filter((unit) => unit.isConnected);
    await Promise.all(
      connected.map(async (unit) => {
        if (unit.lateMs > 0) await delay(unit.lateMs);
        await unit.doSet(reps);
      }),
    );
  }
}
