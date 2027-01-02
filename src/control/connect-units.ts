// "Connect" from a dashboard screen (VW-1280): find the units that are on, and connect each saved
// one on its own side through the coach's own `device.connect`.
//
// One tap is one try. Nothing here runs without a tap, and nothing is tried again.
//
// It sends no load command. A unit that has just connected may still hold a load from before, so
// every side reads "may be loaded" until its unit reports a release.
//
// A side comes from what was saved, never from the order units were found in. For a unit with no
// saved side the lifter turns on only that one and says which it is (`onlySide`).

import { z } from 'zod';

import { quietTimer } from '../host/timers.js';
import { log } from '../logger.js';
import { readSlotLoadState } from '../state/load-state.js';
import type { ServerState } from '../state/server-state.js';
import { isPhysicalSide, type PhysicalSide } from '../state/slot-bindings.js';
import type { ControlHandlers } from './capture-device-handlers.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';

const SIDES = ['left', 'right'] as const;

const SCAN_LIMIT_MS = 20_000;
/**
 * How long one unit may take. It gives the lifter 30 seconds to accept, and the steps around that
 * take about 10. The link itself has no limit of its own, so without this one a unit that goes
 * quiet would refuse every other tap for good.
 */
export const UNIT_LIMIT_MS = 60_000;

export type SideResult =
  | 'connected'
  | 'already_connected'
  /** The side has a saved unit, and it was not found. */
  | 'not_found'
  /** The unit refused, or nobody accepted on it in time. */
  | 'not_accepted'
  /** A unit is on, and nothing saved says it is this side's. */
  | 'side_unknown'
  /** The only unit that is on is saved as the other side. */
  | 'other_side'
  /** Another server has the units. */
  | 'units_in_use'
  /** The computer's Bluetooth is off, or not allowed yet. Nothing was looked for. */
  | 'bluetooth_not_ready'
  | 'failed';

export interface SideReport {
  side: PhysicalSide;
  result: SideResult;
  /** False only when this side's unit is connected and has reported its release. */
  mayBeLoaded: boolean;
  /** What to do next, in plain words. Null when there is nothing to do. */
  message: string | null;
}

/** The `result` of a connect, on `ok` and on `failed`. */
export interface ConnectResult {
  sides: SideReport[];
  /** Units that are on and have no saved side. None of them was touched. */
  unknownUnits: number;
}

/** With no loan, these are the only handlers that run. */
interface ConnectDeps {
  state: ServerState;
  handlers: Pick<ControlHandlers, 'device.scan' | 'device.connect'>;
}

type Outcome = Pick<SideReport, 'side' | 'result' | 'message'>;

export function connectCommand(): ControlCommand {
  /** Units whose earlier try was given up and has not ended. */
  const unfinished = new Set<string>();
  return controlCommand({
    name: 'control.connect',
    path: '/api/control/connect',
    level: 'workout',
    withoutLoan: true,
    input: { onlySide: z.enum(SIDES).optional() },
    run: ({ onlySide }, units) => new ConnectTry(units, unfinished, onlySide).run(),
  });
}

/** One tap. */
class ConnectTry {
  private wasHandedOver = false;
  private unknownUnits = 0;

  constructor(
    private readonly deps: ConnectDeps,
    private readonly unfinished: Set<string>,
    private readonly onlySide: PhysicalSide | undefined,
  ) {}

  async run(): Promise<CommandResult> {
    const { lease } = this.deps.state;
    const unwatch = lease.onChange(() => {
      this.wasHandedOver ||= lease.isTransferring();
    });
    this.deps.state.connecting = { side: null };
    try {
      return this.report(await this.connect());
    } finally {
      delete this.deps.state.connecting;
      unwatch();
    }
  }

  private async connect(): Promise<Outcome[]> {
    const wanted = this.onlySide === undefined ? SIDES : [this.onlySide];
    const open = wanted.filter((side) => !this.isConnected(side));
    const done = wanted.filter((side) => !open.includes(side)).map(alreadyConnected);
    if (open.length === 0) return done;

    const scan = await within(SCAN_LIMIT_MS, this.deps.handlers['device.scan']({}));
    if (scan?.outcome !== 'ok') return [...done, ...open.map((side) => scanFailed(side, scan))];
    const { devices } = scan.result as { devices: { id: string }[] };
    const found = devices.map(({ id }) => id).filter((id) => !this.isUnitConnected(id));
    this.unknownUnits = found.filter((id) => this.savedSide(id) === undefined).length;
    const tried =
      this.onlySide === undefined
        ? await this.connectSaved(open, found)
        : [await this.connectOnly(this.onlySide, found)];
    return [...done, ...tried];
  }

  /** Each saved unit in turn: a unit asks the lifter to accept, and one question is enough. */
  private async connectSaved(open: PhysicalSide[], found: string[]): Promise<Outcome[]> {
    const outcomes: Outcome[] = [];
    const isAnySaved = this.deps.state.slotBindings.list().length > 0;
    for (const side of open) {
      const units = found.filter((id) => this.savedSide(id) === side);
      if (units.length === 1) outcomes.push(await this.connectUnit(side, units[0]!));
      else if (units.length > 1)
        outcomes.push(sideUnknown(side, `Two units are saved as ${side}.`));
      else if (this.hasSavedUnit(side)) outcomes.push(notFound(side));
      else if (this.unknownUnits > 0) {
        outcomes.push(sideUnknown(side, 'A unit is on that has no saved side.'));
      } else if (!isAnySaved) outcomes.push(notFound(side));
      // Otherwise this lifter has one unit, and nothing is missing.
    }
    return outcomes;
  }

  /** The lifter says that the one unit which is on is `side`. That is saved, and then used. */
  private async connectOnly(side: PhysicalSide, found: string[]): Promise<Outcome> {
    const [unit, ...more] = found;
    if (unit === undefined) return notFound(side);
    if (more.length > 0) return sideUnknown(side, 'More than one unit is on.');
    const saved = this.savedSide(unit);
    if (saved === side) return this.connectUnit(side, unit);
    if (saved !== undefined) return otherSide(side, saved);
    const { slotBindings } = this.deps.state;
    try {
      slotBindings.reassign([{ deviceId: unit, physicalSide: side }]);
    } catch (err) {
      log.warn(`control: the ${side} unit could not be saved, so it was not connected`, err);
      return failed(side, 'Its side could not be saved, so nothing was connected. Try again.');
    }
    const outcome = await this.connectUnit(side, unit);
    // Only a unit the lifter could use proves that it is theirs.
    if (outcome.result !== 'connected') slotBindings.remove(unit);
    return outcome;
  }

  private async connectUnit(side: PhysicalSide, deviceId: string): Promise<Outcome> {
    if (this.wasHandedOver) return handedOver(side);
    if (this.unfinished.has(deviceId)) return stillTrying(side);
    this.deps.state.connecting = { side };
    const attempt = this.deps.handlers['device.connect']({ deviceId, slot: 'auto' });
    this.unfinished.add(deviceId);
    void attempt.finally(() => this.unfinished.delete(deviceId));
    const answer = await within(UNIT_LIMIT_MS, attempt);
    if (answer === undefined) return stillTrying(side);
    if (answer.outcome === 'ok') return { side, result: 'connected', message: null };
    log.warn(`control: the ${side} unit did not connect: ${answer.error}. ${answer.message}`);
    return this.notConnected(side, answer);
  }

  private notConnected(side: PhysicalSide, { error }: Refused): Outcome {
    switch (error) {
      case 'CONNECTION_REFUSED': {
        const button = this.onlySide === undefined ? 'Connect' : nameOf(side);
        const text = `Accept on the ${side} unit, then tap ${button} again.`;
        return { side, result: 'not_accepted', message: text };
      }
      case 'ALREADY_CONNECTED':
        return alreadyConnected(side);
      case 'UNITS_IN_USE':
        return unitsInUse(side);
      case 'LEASE_LOST':
        return handedOver(side);
      case 'SLOT_LIMIT_EXCEEDED':
        return failed(side, 'Two units are already connected.');
      default:
        return failed(side, 'Check that it is on and nearby, then try again.');
    }
  }

  private savedSide(deviceId: string): PhysicalSide | undefined {
    return this.deps.state.slotBindings.get(deviceId)?.physicalSide;
  }

  private hasSavedUnit(side: PhysicalSide): boolean {
    return this.deps.state.slotBindings.list().some(({ physicalSide }) => physicalSide === side);
  }

  private isUnitConnected(deviceId: string): boolean {
    return this.connectedSlots().some(({ client }) => client.connectedDeviceId === deviceId);
  }

  private isConnected(side: PhysicalSide): boolean {
    return this.slotOf(side) !== undefined;
  }

  /** The coach may have connected a side's saved unit on a slot with another name. */
  private slotOf(side: PhysicalSide) {
    return this.connectedSlots().find(
      ({ slotId, client: { connectedDeviceId: id } }) =>
        slotId === side || (!isPhysicalSide(slotId) && id !== null && this.savedSide(id) === side),
    );
  }

  private connectedSlots() {
    return [...this.deps.state.slots.values()].filter(({ client }) => client.isConnected);
  }

  /** The loads are read last, so a unit that has reported by now counts. */
  private report(outcomes: Outcome[]): CommandResult {
    const sides = SIDES.flatMap((side) => outcomes.filter((one) => one.side === side)).map(
      ({ side, result, message }): SideReport => {
        const slot = this.slotOf(side);
        const mayBeLoaded = slot === undefined || readSlotLoadState(slot) !== 'unloaded';
        return { side, result, mayBeLoaded, message };
      },
    );
    const result: ConnectResult = { sides, unknownUnits: this.unknownUnits };
    const messages = sides.flatMap(({ message }) => (message === null ? [] : [message]));
    if (messages.length === 0) return { outcome: 'ok', result };
    const blocked = sides.find(({ result: one }) => WHOLE_TAP.includes(one))?.result;
    const error = blocked ?? 'connect_incomplete';
    return { outcome: 'failed', error, message: [...new Set(messages)].join(' '), result };
  }
}

type Refused = Exclude<CommandResult, { outcome: 'ok' }>;

/** These stop the whole tap, not one side of it. */
const WHOLE_TAP: readonly SideResult[] = ['units_in_use', 'bluetooth_not_ready'];

const nameOf = (side: PhysicalSide): string => (side === 'left' ? 'Left' : 'Right');

const alreadyConnected = (side: PhysicalSide): Outcome => ({
  side,
  result: 'already_connected',
  message: null,
});

const notFound = (side: PhysicalSide): Outcome => ({
  side,
  result: 'not_found',
  message: `The ${side} unit was not found. Turn it on, then try again.`,
});

const sideUnknown = (side: PhysicalSide, why: string): Outcome => ({
  side,
  result: 'side_unknown',
  message: `${why} Turn on only the ${side} unit, then tap ${nameOf(side)}.`,
});

const otherSide = (side: PhysicalSide, saved: PhysicalSide): Outcome => ({
  side,
  result: 'other_side',
  message: `The unit that is on is saved as ${saved}. Turn on only the ${side} unit, then tap ${nameOf(side)}.`,
});

const failed = (side: PhysicalSide, why: string): Outcome => ({
  side,
  result: 'failed',
  message: `The ${side} unit did not connect. ${why}`,
});

const handedOver = (side: PhysicalSide): Outcome =>
  failed(side, 'Another coach session took the units.');

const unitsInUse = (side: PhysicalSide): Outcome => ({
  side,
  result: 'units_in_use',
  message: 'Another Voltras server on this computer has the units. Stop that one, then try again.',
});

const bluetoothNotReady = (side: PhysicalSide): Outcome => ({
  side,
  result: 'bluetooth_not_ready',
  message:
    'Bluetooth is not ready on the computer. Turn it on, click Allow if the computer asks, then try again.',
});

const stillTrying = (side: PhysicalSide): Outcome =>
  failed(side, 'It has not answered. Turn the unit off and on, then try again.');

/** `scan` is undefined when it did not end in time. */
function scanFailed(side: PhysicalSide, scan: Refused | undefined): Outcome {
  if (scan?.error === 'UNITS_IN_USE') return unitsInUse(side);
  if (scan?.error === 'LEASE_LOST') return handedOver(side);
  log.warn(`control: the scan for units failed: ${scan?.error ?? 'no answer in time'}`);
  if (scan?.error.startsWith('BLUETOOTH_') === true) return bluetoothNotReady(side);
  return failed(side, 'The search for units failed. Try again.');
}

/** Undefined when `work` takes longer. It cannot be stopped, so it goes on. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    quietTimer(timer);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
