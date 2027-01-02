// What happens when the app is left and when it comes back.
//
// iOS may stop the app at any moment once it is left, so a unit's state is unseen from then on.
// Leaving therefore ends the running command and sends nothing: a load stays on, and only the
// lifter takes it off. On return each unit is asked what it holds before any command may run.
//
// Every value a screen needs is plain data in `LeavingReport`. Nothing here connects to a unit.

import { TrainingMode, TrainingModeNames, type VoltraClient } from '@voltras/node-sdk';

import {
  clientMayHoldLoad,
  isGuidedLoadPreEngaged,
  isGuidedLoadTriggerInFlight,
  readSlotLoadState,
  type LoadState,
  type LoadStateSlot,
  type LoadUncertainty,
} from '../../src/state/load-state';

/** How long the units have to say what they hold. */
export const ANSWER_LIMIT_MS = 6_000;
/** Between two questions to a unit that has not answered. */
export const ASK_AGAIN_MS = 1_000;

/** What the app's own signal must say. Only the background counts as left, not iOS's "inactive". */
export interface AppSignal {
  isInFront(): boolean;
  /** Called on every change, and never with a value that `isInFront` does not give. */
  onChange(listener: (isInFront: boolean) => void): () => void;
}

/** The part of a slot this reads. A `SlotState` of the engine fits. */
export interface LeavingUnit extends LoadStateSlot {
  readonly slotId: string;
  readonly setStartInFlight?: boolean;
  readonly live: {
    snapshotDevice(): {
      /** The unit on the slot, or the last one. */
      deviceId?: string | undefined;
      weightLbs?: number | undefined;
      trainingMode?: string | undefined;
      isStale?: boolean | undefined;
    };
    snapshotSet(): unknown;
  };
  client: LoadStateSlot['client'] &
    Pick<
      VoltraClient,
      | 'connectedDeviceId'
      | 'isRecording'
      | 'onConnectionStateChange'
      | 'onSettingsUpdate'
      | 'refreshDeviceState'
    >;
}

export interface LeavingParts {
  app: AppSignal;
  lease: { appLeft(): void; appReturned(): void };
  /** Every slot as it is now, connected or not. */
  units(): Iterable<LeavingUnit>;
  /** Close the slot's open set as incomplete and store it. Must send nothing to the unit. */
  keepSet(slotId: string): Promise<unknown>;
  /** Write down the load each connected unit reads now, in case the app is ended. */
  recordLoads(): void;
  /** The connect attempt that is running, if one is. */
  runningConnect(): Promise<unknown> | undefined;
  now?: () => number;
  /** Told of a part that failed. The rest goes on. */
  onProblem?: (message: string, error: unknown) => void;
}

export interface LastSeen {
  readonly load: LoadState;
  /** Null when it is not known, or when the unit's mode does not load by weight. */
  readonly weightLbs: number | null;
  readonly atMs: number;
}

/** `silent`: connected, but it gave no answer in time. A late answer makes it `answered`. */
export type UnitAnswer = 'unseen' | 'asking' | 'answered' | 'silent' | 'lost';

export interface UnitReport {
  readonly slotId: string;
  readonly deviceId: string;
  readonly answer: UnitAnswer;
  /** `unknown` unless the unit has answered since the return. */
  readonly load: LoadState;
  /** From when the app was left. Null for a unit that was not connected then. */
  readonly lastSeen: LastSeen | null;
}

export interface KeptSet {
  readonly slotId: string;
  readonly isIncomplete: true;
  readonly status: 'saving' | 'saved' | 'failed';
}

export interface LeavingReport {
  readonly leftAtMs: number;
  /** Null while the app is away. */
  readonly returnedAtMs: number | null;
  readonly units: readonly UnitReport[];
  readonly sets: readonly KeptSet[];
  /**
   * A connect that was running when the app was left. Once it has `ended`, a unit it connected is
   * in `units`; one that is not there is not connected.
   */
  readonly connect: 'none' | 'running' | 'ended';
  /** True until the questions are over. The engine may still refuse a command after that. */
  readonly areCommandsHeld: boolean;
}

/** One unit from the moment it goes unseen until it has answered or is lost. */
class UnseenUnit {
  readonly deviceId: string;
  readonly lastSeen: LastSeen | null;
  answer: UnitAnswer = 'unseen';
  load: LoadState = 'unknown';
  private readonly mark: LoadUncertainty | undefined;
  private mayHoldLoad: boolean;
  /** Only a report that follows a whole question counts: one from before the return may be queued. */
  private hasAsked = false;
  /** Counts the times this went unseen, so that a question from before one is not taken up after it. */
  private round = 0;
  private readonly stops: (() => void)[] = [];
  private wake: () => void = () => undefined;

  constructor(
    private readonly unit: LeavingUnit,
    wasSeen: boolean,
    now: number,
    private readonly onChange: () => void,
  ) {
    this.deviceId = unit.client.connectedDeviceId ?? '';
    const load = isLoadOnItsWay(unit) ? 'unknown' : readSlotLoadState(unit);
    this.lastSeen = wasSeen ? { load, weightLbs: weightOn(unit), atMs: now } : null;
    this.mayHoldLoad = load !== 'unloaded' || clientMayHoldLoad(unit.client);
    this.mark = markUnseen(unit, now);
    this.listen();
  }

  get isOver(): boolean {
    return this.answer === 'answered' || this.answer === 'lost';
  }

  /** The app was left again, so the questions so far count for nothing. */
  goUnseen(): void {
    if (this.isOver) return;
    this.round += 1;
    this.answer = 'unseen';
    this.hasAsked = false;
    this.wake();
  }

  /** Ask until the unit answers, is lost, or `limit` has passed. */
  async ask(limit: Promise<unknown>): Promise<void> {
    const { round } = this;
    this.answer = 'asking';
    this.loseIfGone();
    const settled = new Promise<void>((resolve) => (this.wake = resolve));
    const end = Promise.race([limit, settled]);
    if (!this.isOver) await Promise.race([end, this.keepAsking(end)]);
    if (this.isAsking(round)) this.become('silent');
  }

  report(): UnitReport {
    const { deviceId, answer, load, lastSeen } = this;
    return { slotId: this.unit.slotId, deviceId, answer, load, lastSeen };
  }

  stop(): void {
    for (const stop of this.stops.splice(0)) stop();
    this.wake();
  }

  private isAsking(round: number): boolean {
    return this.round === round && this.answer === 'asking';
  }

  /** One question at a time, because a release waits behind it. */
  private async keepAsking(end: Promise<unknown>): Promise<void> {
    const { round } = this;
    while (this.isAsking(round)) {
      let isAsked = false;
      try {
        await this.unit.client.refreshDeviceState();
        isAsked = true;
      } catch {
        // No answer is what this reports. A lost link is told by the connection state.
      }
      if (!this.isAsking(round)) return;
      const isFirst = isAsked && !this.hasAsked;
      this.hasAsked ||= isAsked;
      if (!isFirst) await pause(ASK_AGAIN_MS, end);
    }
  }

  private listen(): void {
    const { client } = this.unit;
    let isReplay = true;
    this.stops.push(
      client.onSettingsUpdate(({ motorState }) => {
        if (isReplay || motorState === undefined) return;
        if (motorState !== 'released') this.mayHoldLoad = true;
        // The client takes the report in only after its listeners have run.
        const { round } = this;
        if (this.hasAsked) void Promise.resolve().then(() => this.takeAnswer(round));
      }),
      client.onConnectionStateChange((state) => {
        if (state === 'disconnected' && this.answer !== 'unseen') this.loseIfGone();
      }),
    );
    isReplay = false;
  }

  private takeAnswer(round: number): void {
    if (this.round !== round) return;
    if (this.answer !== 'asking' && this.answer !== 'silent') return;
    this.loseIfGone();
    if (this.isOver) return;
    this.dropMark();
    this.load = readSlotLoadState(this.unit);
    this.become('answered');
  }

  private loseIfGone(): void {
    const { client } = this.unit;
    if (client.isConnected && client.connectedDeviceId === this.deviceId) return;
    // As the engine has it: a unit that held nothing when last seen does not hold up the other one.
    if (!this.mayHoldLoad) this.dropMark();
    this.become('lost');
  }

  private become(answer: 'answered' | 'silent' | 'lost'): void {
    this.answer = answer;
    if (this.isOver) this.stop();
    this.onChange();
  }

  private dropMark(): void {
    const { loadUncertainty } = this.unit;
    if (this.mark === undefined || loadUncertainty !== this.mark) return;
    if (this.mark.flowMayRun !== true) delete this.unit.loadUncertainty;
  }
}

/** Follows the app's signal. Create one, and call {@link start} once the units are in place. */
export class Leaving {
  private report: LeavingReport | null = null;
  private readonly unseen = new Map<string, UnseenUnit>();
  private sets: KeptSet[] = [];
  private connect: LeavingReport['connect'] = 'none';
  private isAway = false;
  private isStopped = false;
  /** Counts each leaving and each return, so that work from an earlier one can tell it is late. */
  private visit = 0;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;

  constructor(private readonly parts: LeavingParts) {
    this.now = parts.now ?? Date.now;
  }

  start(): () => void {
    const stop = this.parts.app.onChange((isInFront) =>
      isInFront ? void this.comeBack() : this.leave(),
    );
    if (!this.parts.app.isInFront()) this.leave();
    return () => {
      stop();
      this.isStopped = true;
      this.visit += 1;
      for (const unit of this.unseen.values()) unit.stop();
    };
  }

  /** The same object until something changes. Null before the first leaving and after `clear`. */
  current = (): LeavingReport | null => this.report;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The lifter has seen the report. What the units still owe goes on. */
  clear = (): void => {
    this.report = null;
    this.sets = this.sets.filter(({ status }) => status === 'saving');
    this.forget((unit) => unit.isOver);
    this.tell();
  };

  private leave(): void {
    if (this.isAway) return;
    this.isAway = true;
    this.visit += 1;
    this.parts.lease.appLeft();
    this.attempt('the loads could not be recorded', () => this.parts.recordLoads());
    for (const unit of this.unseen.values()) unit.goUnseen();
    // A lost unit stays until the lifter has seen it, or it is connected again.
    this.forget(({ answer }) => answer === 'answered');
    this.trackUnits(true);
    this.followConnect();
    this.keepOpenSets();
    // Again, so that what the app remembers also says the load is not known.
    this.attempt('the loads could not be recorded', () => this.parts.recordLoads());
    this.report = this.build({ leftAtMs: this.now(), returnedAtMs: null, areCommandsHeld: true });
    this.tell();
  }

  private async comeBack(): Promise<void> {
    if (!this.isAway) return;
    this.isAway = false;
    const visit = (this.visit += 1);
    // A command cut short by leaving may have opened a set after it.
    this.keepOpenSets();
    this.trackUnits(false);
    this.update({ returnedAtMs: this.now() });
    try {
      await this.askUnits([...this.unseen.values()].filter((unit) => !unit.isOver));
    } finally {
      if (this.visit === visit) this.letCommandsRun();
    }
  }

  private letCommandsRun(): void {
    // Left, but not told so yet. Going through `leave` makes sure a return follows.
    if (!this.parts.app.isInFront()) return this.leave();
    this.parts.lease.appReturned();
    this.update({ areCommandsHeld: false });
  }

  private async askUnits(units: readonly UnseenUnit[]): Promise<void> {
    const limit = startLimit(ANSWER_LIMIT_MS);
    const questions = units.map((unit) => unit.ask(limit.passed));
    this.update({});
    await Promise.allSettled(questions);
    limit.cancel();
  }

  /** Follow every connected unit that is not followed yet, and return those. */
  private trackUnits(isSeen: boolean): UnseenUnit[] {
    const added: UnseenUnit[] = [];
    for (const unit of this.parts.units()) {
      const id = unit.client.connectedDeviceId;
      if (!unit.client.isConnected || id === null) continue;
      if ((this.unseen.get(id)?.answer ?? 'lost') !== 'lost') continue;
      this.attempt('a unit could not be followed', () => {
        const unseen = new UnseenUnit(unit, isSeen, this.now(), () => this.update({}));
        this.unseen.set(id, unseen);
        added.push(unseen);
      });
    }
    return added;
  }

  private forget(isDone: (unit: UnseenUnit) => boolean): void {
    for (const [id, unit] of this.unseen) {
      if (isDone(unit)) this.unseen.delete(id);
    }
  }

  private followConnect(): void {
    const running = this.parts.runningConnect();
    if (running === undefined) {
      if (this.connect === 'ended') this.connect = 'none';
      return;
    }
    if (this.connect === 'running') return;
    this.connect = 'running';
    const settle = (): void => void this.endConnect();
    running.then(settle, settle);
  }

  /** While the app is away the return asks the units; after it, nobody else would. */
  private async endConnect(): Promise<void> {
    this.connect = 'ended';
    if (this.isStopped) return;
    if (!this.isAway) await this.askUnits(this.trackUnits(false));
    else this.update({});
  }

  private keepOpenSets(): void {
    for (const { slotId, live } of this.parts.units()) {
      if (live.snapshotSet() !== undefined) void this.keepSet(slotId);
    }
  }

  private async keepSet(slotId: string): Promise<void> {
    const kept: KeptSet = { slotId, isIncomplete: true, status: 'saving' };
    this.sets = [...this.sets, kept];
    let status: KeptSet['status'] = 'saved';
    try {
      await this.parts.keepSet(slotId);
    } catch (error) {
      status = 'failed';
      this.parts.onProblem?.('an open set could not be stored', error);
    }
    this.sets = this.sets.map((one) => (one === kept ? { ...kept, status } : one));
    this.update({});
  }

  private attempt(message: string, work: () => void): void {
    try {
      work();
    } catch (error) {
      this.parts.onProblem?.(message, error);
    }
  }

  private build(
    times: Pick<LeavingReport, 'leftAtMs' | 'returnedAtMs' | 'areCommandsHeld'>,
  ): LeavingReport {
    const units = [...this.unseen.values()].map((unit) => unit.report());
    return { ...times, units, sets: this.sets, connect: this.connect };
  }

  private update(change: Partial<Pick<LeavingReport, 'returnedAtMs' | 'areCommandsHeld'>>): void {
    if (this.report === null) return;
    this.report = this.build({ ...this.report, ...change });
    this.tell();
  }

  private tell(): void {
    for (const listener of [...this.listeners]) {
      this.attempt('a listener failed', listener);
    }
  }
}

/** The engine reads the load as unknown while this stands. One already there says more. */
function markUnseen(unit: LeavingUnit, now: number): LoadUncertainty | undefined {
  if (unit.loadUncertainty !== undefined) return undefined;
  const motorStateAtTimeout = unit.client.motorState;
  unit.loadUncertainty = { reason: 'disconnect', since: now, motorStateAtTimeout };
  return unit.loadUncertainty;
}

/** A unit still reads released between a start and its report. */
export function isLoadOnItsWay({ client, setStartInFlight }: LeavingUnit): boolean {
  return (
    setStartInFlight === true ||
    isGuidedLoadTriggerInFlight(client) ||
    isGuidedLoadPreEngaged(client.guidedLoadState.phase)
  );
}

/** The weight the unit has reported, where a weight is what loads the cable. */
export function weightOn({ live }: LeavingUnit): number | null {
  const { weightLbs, trainingMode, isStale } = live.snapshotDevice();
  const byWeight = TrainingModeNames[TrainingMode.WeightTraining];
  if (isStale === true || (trainingMode !== undefined && trainingMode !== byWeight)) return null;
  return weightLbs ?? null;
}

function startLimit(ms: number): { passed: Promise<void>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  return { passed, cancel: () => clearTimeout(timer) };
}

async function pause(ms: number, end: Promise<unknown>): Promise<void> {
  const limit = startLimit(ms);
  await Promise.race([limit.passed, end]);
  limit.cancel();
}
