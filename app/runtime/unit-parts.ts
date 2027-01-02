// Gives `Units` and `Leaving` their parts from the engine's state.

import { randomUUID } from '../host/ids';
import { readTextFile, replaceTextFile } from '../host/text-file';
import { readFreshness } from '../../src/control/freshness';
import { log } from '../../src/logger';
import { recordLoads } from '../../src/state/load-record';
import type { ServerState } from '../../src/state/server-state';
import { setAsideUnit } from '../../src/state/set-aside';
import { swapSlots } from '../../src/state/slot-manager';
import { finalizeSet, type IncompleteReason } from '../../src/tools/set-tools';
import { Leaving, type AppSignal } from './leaving';
import { UNIT_TEXTS } from './real-units';
import { Units, type ConnectAnswer, type Side } from './units';

const CONNECT = '/api/control/connect';

/** Stores the sets that are open when the lifter stops using a unit, or the app. */
export class OpenSets {
  private readonly running = new Set<Promise<unknown>>();

  constructor(private readonly state: ServerState) {}

  /** Sends the unit nothing. Rejects when the set could not be stored. */
  keep = (slotId: string, partialReason: IncompleteReason): Promise<unknown> => {
    const how = { cause: 'tool', disengageMotor: false, partialReason } as const;
    const saving = finalizeSet(this.state, slotId, how);
    const ended = saving.catch(() => undefined).finally(() => void this.running.delete(ended));
    this.running.add(ended);
    return saving;
  };

  /** Ends with the saves that are running now. The database must stay open until then. */
  settled = (): Promise<unknown> => Promise.all(this.running);
}

/** `haveOn` is told the side of the one unit that the lifter has on, for as long as a try lasts. */
export function makeUnits(
  state: ServerState,
  sets: OpenSets,
  haveOn?: (onlySide: Side | undefined) => void,
): Units {
  return new Units({
    slots: () => state.slots.values(),
    sides: state.slotBindings,
    loadRecords: () => state.loadMemory?.records.values() ?? [],
    connect: (onlySide) => {
      haveOn?.(onlySide);
      return tapConnect(state, onlySide).finally(() => haveOn?.(undefined));
    },
    lease: state.lease,
    swapSlots: () => swapSlots(state),
    keepSet: (slotId) => sets.keep(slotId, 'unit_set_aside'),
    setAside: {
      ids: () => state.setAsideUnits ?? [],
      add: (deviceId) => setAsideUnit(state, deviceId),
    },
    saved: {
      read: () => readTextFile(UNIT_TEXTS.setAside),
      write: (text) => replaceTextFile(UNIT_TEXTS.setAside, text),
    },
    onProblem: log.warn,
  });
}

export function makeLeaving(
  state: ServerState,
  app: AppSignal,
  units: Units,
  sets: OpenSets,
): Leaving {
  return new Leaving({
    app,
    lease: state.lease,
    units: () => state.slots.values(),
    keepSet: (slotId) => sets.keep(slotId, 'app_left'),
    recordLoads: () => recordLoads(state, true),
    runningConnect: units.runningConnect,
    onProblem: log.warn,
  });
}

/** One try of the connect command, from a screen that shows what is true now. */
async function tapConnect(state: ServerState, onlySide?: Side): Promise<ConnectAnswer> {
  const { commands, bootId } = state.control!;
  const freshness = readFreshness(state.slots.values(), bootId, Date.now());
  const side = onlySide === undefined ? {} : { onlySide };
  const body = { actionId: randomUUID(), freshness, ...side };
  const sent = await commands.submit(commands.commandAt(CONNECT)!, body, { surface: 'phone' });
  return sent.kind === 'report' ? sent.report : { outcome: 'failed', error: sent.kind };
}
