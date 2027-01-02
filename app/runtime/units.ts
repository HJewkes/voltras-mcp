// The units as a screen needs them: which one is on which side, what is known of each, and the
// taps that change that.
//
// Only `connect` connects, and only a tap calls it. Nothing here runs it: not a start, not a lost
// link and not a return to the app.
//
// A unit that is not connected is never called unloaded. It can be loaded by its own controls, and
// it holds its load with no link, so until it reports again it may be loaded.

import { readSlotLoadState, type LoadState } from '../../src/state/load-state';

import { isLoadOnItsWay, weightOn, type LastSeen, type LeavingUnit } from './leaving';

/** Between two readings of a connected unit, so that "last seen" is at most this old. */
const READ_MS = 1_000;

export type Side = 'left' | 'right';

/** What the engine's connect command answers. Its `ConnectResult` fits `result`. */
export interface ConnectAnswer {
  readonly outcome: string;
  readonly error?: string;
  readonly result?: unknown;
}

interface ConnectSides {
  sides?: readonly { side: Side; result: string }[];
  unknownUnits?: number;
}

type Loan<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface UnitsParts {
  /** Every slot as it is now, connected or not. */
  slots(): Iterable<LeavingUnit>;
  /** The saved sides, kept on this device. */
  sides: { list(): readonly { deviceId: string; physicalSide: Side }[] };
  /** The stored loads, for a unit that has not been connected since the app started. */
  loadRecords(): Iterable<{ deviceId: string; weightLbs: number | null; at: string }>;
  /** One try of the engine's connect command. With `onlySide`, the one unit that is on is that side's. */
  connect(onlySide?: Side): Promise<ConnectAnswer>;
  lease: { borrow<T>(body: () => Promise<T>): Promise<Loan<T>> };
  /** Exchange the two connected units and save their sides, or throw and change nothing. */
  swapSlots(): void;
  /** Close the slot's open set as incomplete and store it. Must send nothing to the unit. */
  keepSet(slotId: string): Promise<unknown>;
  /** The units the engine goes on without. `add` is false for a unit that is connected. */
  setAside: { ids(): Iterable<string>; add(deviceId: string): boolean };
  /** One text on this device, which outlives the app. `read` gives undefined when there is none. */
  saved: { read(): string | undefined; write(text: string): void };
  now?: () => number;
  /** Told of a part that failed. The rest goes on. */
  onProblem?: (message: string, error: unknown) => void;
}

export interface UnitState {
  readonly deviceId: string;
  /** Null when nobody has said which side it is. */
  readonly side: Side | null;
  readonly slotId: string | null;
  /** `lost`: it was connected since the app started. `off`: it was not. */
  readonly link: 'connected' | 'lost' | 'off';
  /** `unknown` means it may be loaded. Always so without a link. */
  readonly load: LoadState;
  /** For a unit with no link. Null when nothing is known, or when it is connected. */
  readonly lastSeen: LastSeen | null;
  /** The lifter goes on without it. It may still be loaded. */
  readonly isSetAside: boolean;
}

export interface UnitsState {
  /** Left first, then right, then units without a side. */
  readonly units: readonly UnitState[];
  readonly isConnecting: boolean;
  /** Of the last try. Null before the first one. */
  readonly answer: ConnectAnswer | null;
  /**
   * A unit is on that has no saved side. The lifter turns on only one unit and says which of these
   * sides it is: `connect(side)`.
   */
  readonly question: { readonly sides: readonly Side[]; readonly unknownUnits: number } | null;
  /** Exercises with one bar on both units are refused. */
  readonly isOnOneUnit: boolean;
}

export type Refused = { readonly outcome: 'refused'; readonly error: string };
export type SwapAnswer = Refused | { readonly outcome: 'ok' | 'failed'; readonly error?: string };
/** What became of a set that was open on the unit. */
export type OpenSet = 'none' | 'saved' | 'failed';
export type GoOnAnswer = Refused | { readonly outcome: 'ok'; readonly openSet: OpenSet };

interface Followed {
  readonly slotId: string;
  readonly lastSeen: LastSeen | null;
}

/** Create one, and call {@link start} before the first connect. */
export class Units {
  private state: UnitsState;
  private connecting: Promise<ConnectAnswer> | undefined;
  private answer: ConnectAnswer | null = null;
  /** The units connected since the start, by id. */
  private readonly followed = new Map<string, Followed>();
  private readonly links = new Map<LeavingUnit['client'], () => void>();
  private isStopped = false;
  private savedText = '';
  private unsavedText: string | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;

  constructor(private readonly parts: UnitsParts) {
    this.now = parts.now ?? Date.now;
    this.state = this.build();
  }

  /** Reads the units from now on. It connects nothing. */
  start(): () => void {
    this.attempt('the units that were left out could not be read', () => this.restore());
    this.refresh();
    const timer = setInterval(() => this.refresh(), READ_MS);
    return () => {
      this.isStopped = true;
      clearInterval(timer);
      for (const unfollow of this.links.values()) unfollow();
      this.links.clear();
    };
  }

  /** The same object until something changes. */
  current = (): UnitsState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** For `Leaving`. */
  runningConnect = (): Promise<unknown> | undefined => this.connecting;

  /** Call it only for a tap. One tap is one try. */
  connect = async (onlySide?: Side): Promise<ConnectAnswer> => {
    if (this.connecting !== undefined) return refused('connecting');
    this.connecting = this.tryConnect(onlySide);
    this.refresh();
    try {
      this.answer = await this.connecting;
      return this.answer;
    } finally {
      this.connecting = undefined;
      this.refresh();
    }
  };

  /** The lifter says that left and right are the wrong way round. */
  swapSides = async (): Promise<SwapAnswer> => {
    if (this.connecting !== undefined) return refused('connecting');
    try {
      // The loan keeps every other command away, and is refused once the app is left.
      const loan = await this.parts.lease.borrow(async () => this.swapNow());
      return loan.ok ? loan.value : refused(loan.reason);
    } catch (error) {
      this.parts.onProblem?.('the sides could not be swapped', error);
      return { outcome: 'failed', error: 'swap_failed' };
    } finally {
      this.refresh();
    }
  };

  /**
   * The lifter goes on without a unit that cannot be connected. Commands for the other one run
   * again. It ends when this unit is connected.
   */
  goOnWithout = async (deviceId: string): Promise<GoOnAnswer> => {
    this.refresh();
    if (!this.state.units.some((unit) => unit.deviceId === deviceId)) {
      return refused('unknown_unit');
    }
    if (!this.parts.setAside.add(deviceId)) return refused('still_connected');
    this.refresh();
    const openSet = await this.keepSetOf(deviceId);
    this.refresh();
    return { outcome: 'ok', openSet };
  };

  private async tryConnect(onlySide?: Side): Promise<ConnectAnswer> {
    try {
      return await this.parts.connect(onlySide);
    } catch (error) {
      this.parts.onProblem?.('the units could not be connected', error);
      return { outcome: 'failed', error: 'connect_failed' };
    }
  }

  /** No wait between the checks and the swap, so no unit can change in between. */
  private swapNow(): SwapAnswer {
    const connected = [...this.parts.slots()].filter(({ client }) => client.isConnected);
    if (connected.length !== 2) return refused('unit_missing');
    if (!connected.every(({ slotId }) => isSide(slotId))) return refused('side_unknown');
    if (connected.some(({ live }) => live.snapshotSet() !== undefined)) return refused('set_open');
    if (connected.some(mayBeLoaded)) return refused('may_be_loaded');
    this.parts.swapSlots();
    return { outcome: 'ok' };
  }

  /** A lost link leaves its set open, and an open set holds up the other unit as well. */
  private async keepSetOf(deviceId: string): Promise<OpenSet> {
    const slot = [...this.parts.slots()].find(
      ({ client, live }) => !client.isConnected && live.snapshotDevice().deviceId === deviceId,
    );
    if (slot?.live.snapshotSet() === undefined) return 'none';
    try {
      await this.parts.keepSet(slot.slotId);
      return 'saved';
    } catch (error) {
      this.parts.onProblem?.('an open set could not be stored', error);
      return 'failed';
    }
  }

  private restore(): void {
    const text = this.parts.saved.read();
    if (text === undefined) return;
    for (const id of JSON.parse(text) as unknown[]) {
      if (typeof id === 'string') this.parts.setAside.add(id);
    }
    this.savedText = text;
  }

  /** Read at each refresh, because the engine ends it when the unit is connected. */
  private save(): void {
    const text = JSON.stringify([...this.parts.setAside.ids()].sort());
    if (text === (this.savedText || '[]')) return;
    try {
      this.parts.saved.write(text);
      this.savedText = text;
    } catch (error) {
      // Tried again at the next reading, and told once.
      if (this.unsavedText !== text) {
        this.parts.onProblem?.('the unit that was left out could not be saved', error);
      }
      this.unsavedText = text;
    }
  }

  private refresh(): void {
    // One that was on its way when the app part stopped, after which the store may be closed.
    if (this.isStopped) return;
    for (const slot of this.parts.slots()) {
      this.attempt('a unit could not be read', () => this.read(slot));
    }
    this.save();
    const next = this.build();
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    for (const listener of [...this.listeners]) this.attempt('a listener failed', listener);
  }

  private read(slot: LeavingUnit): void {
    const { client, slotId } = slot;
    const id = client.connectedDeviceId;
    if (!client.isConnected || id === null) return;
    this.followLink(client);
    const load = readSlotLoadState(slot);
    const isKnown = load !== 'unknown' && !isLoadOnItsWay(slot);
    const lastSeen = isKnown
      ? { load, weightLbs: weightOn(slot), atMs: this.now() }
      : (this.followed.get(id)?.lastSeen ?? null);
    this.followed.set(id, { slotId, lastSeen });
  }

  /** So that a lost link, or a release, shows at once and not at the next reading. */
  private followLink(client: LeavingUnit['client']): void {
    if (this.links.has(client)) return;
    // The client takes a report in only after its listeners have run.
    const soon = (): void => void Promise.resolve().then(() => this.refresh());
    const stops = [
      client.onSettingsUpdate(soon),
      client.onConnectionStateChange((state) => {
        if (state === 'disconnected') this.unfollow(client);
        soon();
      }),
    ];
    this.links.set(client, () => stops.forEach((stop) => stop()));
  }

  private unfollow(client: LeavingUnit['client']): void {
    this.links.get(client)?.();
    this.links.delete(client);
  }

  private build(): UnitsState {
    const connected = [...this.parts.slots()].filter(({ client }) => client.isConnected);
    const sides = new Map(this.parts.sides.list().map((one) => [one.deviceId, one.physicalSide]));
    const aside = new Set(this.parts.setAside.ids());
    const onSlots = connected.map(({ client }) => client.connectedDeviceId).filter(isText);
    const ids = new Set([...onSlots, ...this.followed.keys(), ...sides.keys(), ...aside]);
    const units = [...ids].map((deviceId): UnitState => {
      const slot = connected.find(({ client }) => client.connectedDeviceId === deviceId);
      const side = sides.get(deviceId) ?? null;
      if (slot === undefined) {
        return { ...this.withoutLink(deviceId), side, isSetAside: aside.has(deviceId) };
      }
      const { slotId } = slot;
      const load = isLoadOnItsWay(slot) ? 'unknown' : readSlotLoadState(slot);
      return { deviceId, side, slotId, link: 'connected', load, lastSeen: null, isSetAside: false };
    });
    return {
      units: units.sort((a, b) => rank(a) - rank(b) || a.deviceId.localeCompare(b.deviceId)),
      isConnecting: this.connecting !== undefined,
      answer: this.answer,
      question: questionIn(this.answer),
      isOnOneUnit: aside.size > 0 && connected.length < 2,
    };
  }

  private withoutLink(deviceId: string): Omit<UnitState, 'side' | 'isSetAside'> {
    const followed = this.followed.get(deviceId);
    const lastSeen = followed?.lastSeen ?? this.recordOf(deviceId);
    const link = followed === undefined ? 'off' : 'lost';
    return { deviceId, slotId: followed?.slotId ?? null, link, load: 'unknown', lastSeen };
  }

  /** A record is kept only while the unit was seen loaded. */
  private recordOf(deviceId: string): LastSeen | null {
    const record = [...this.parts.loadRecords()].find((one) => one.deviceId === deviceId);
    if (record === undefined) return null;
    const atMs = Date.parse(record.at);
    return Number.isNaN(atMs) ? null : { load: 'loaded', weightLbs: record.weightLbs, atMs };
  }

  private attempt(message: string, work: () => void): void {
    try {
      work();
    } catch (error) {
      this.parts.onProblem?.(message, error);
    }
  }
}

const refused = (error: string): Refused => ({ outcome: 'refused', error });
const isSide = (slotId: string): boolean => slotId === 'left' || slotId === 'right';
const isText = (id: string | null): id is string => id !== null;
const rank = ({ side }: UnitState): number => (side === 'left' ? 0 : side === 'right' ? 1 : 2);
const mayBeLoaded = (slot: LeavingUnit): boolean =>
  isLoadOnItsWay(slot) || readSlotLoadState(slot) !== 'unloaded';

function questionIn(answer: ConnectAnswer | null): UnitsState['question'] {
  const { sides = [], unknownUnits = 0 } = (answer?.result ?? {}) as ConnectSides;
  const open = sides.filter(({ result }) => result === 'side_unknown').map(({ side }) => side);
  return open.length === 0 ? null : { sides: open, unknownUnits };
}
