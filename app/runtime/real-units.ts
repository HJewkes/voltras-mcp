// The real-unit switch. It is off in every build: the owner turns it on for a bench visit.
//
// Only `app/real-units.json` sets it, as the app is built. No setting, link or environment variable
// does, and CI fails on a committed value other than `off`. At `off` the build has no Bluetooth
// library in it at all (`bundler/real-units.js`), and the units are practice units.

import type { VoltraManager } from '@voltras/node-sdk';

import { log } from '../../src/logger';
import setting from '../real-units.json';

export type RealUnitsLevel = 'off' | 'workout' | 'load';

const wanted: unknown = (setting as { level?: unknown }).level;

/** Fixed for the whole run. */
export const REAL_UNITS_LEVEL: RealUnitsLevel =
  wanted === 'workout' || wanted === 'load' ? wanted : 'off';

const isReal = REAL_UNITS_LEVEL !== 'off';

/**
 * Where the app keeps what it knows of its units. Practice units and real ones never share a text.
 * The practice names are the older ones, from before real units had any.
 */
export const UNIT_TEXTS = Object.freeze(
  isReal
    ? { sides: 'app/real-units/sides.json', setAside: 'app/real-units/set-aside.json' }
    : { sides: 'app/.voltras/slot-bindings.json', setAside: 'app/set-aside-units.json' },
);

const PRACTICE_DATABASE = 'workouts.sqlite';
const REAL_DATABASE = 'real-workouts.sqlite';

/**
 * The database of this build. What was lifted on practice units is never in the one for real units,
 * so none of it can reach a plan that is trained on them. The practice one has the older name.
 */
export const DATABASE_NAME = isReal ? REAL_DATABASE : PRACTICE_DATABASE;

/** Throws for the database of the other kind of units. */
export function refuseOtherDatabase(name: string): void {
  if (name === (isReal ? PRACTICE_DATABASE : REAL_DATABASE)) {
    throw new Error(`${UNIT_CONTROLS.label} are in use, and that database is not theirs.`);
  }
}

/** What the engine is built with, for its `loadConfig`. It refuses every command above the level. */
export const UNIT_SETTINGS = Object.freeze<Record<string, string>>({
  VMCP_SLOT_BINDINGS_PATH: UNIT_TEXTS.sides,
  ...(isReal
    ? { VOLTRA_ADAPTER: 'node', VMCP_DASHBOARD_CONTROL: REAL_UNITS_LEVEL }
    : { VOLTRA_ADAPTER: 'mock', VMCP_MOCK_REPORTS_LOAD: 'on', VMCP_DASHBOARD_CONTROL: 'load' }),
});

/** A group of buttons. `workout` has Connect, Start, Next, Skip and End; `load` has both load taps. */
export type ControlGroup = 'release' | 'workout' | 'load';

export interface UnitControls {
  readonly units: 'practice' | 'real';
  /** The words for it, wherever a screen says which units are in use. */
  readonly label: 'Practice units' | 'Real units';
  /** A group that is not here has no place on a screen, not even a disabled one. */
  readonly groups: readonly ControlGroup[];
}

const hasLoad = REAL_UNITS_LEVEL !== 'workout';

export const UNIT_CONTROLS: UnitControls = Object.freeze({
  units: isReal ? 'real' : 'practice',
  label: isReal ? 'Real units' : 'Practice units',
  groups: Object.freeze<ControlGroup[]>([
    'release',
    'workout',
    ...(hasLoad ? ['load' as const] : []),
  ]),
});

/** The manager for this run. Without real units it is the one `openPractice` gives. */
export function openUnitManager(openPractice: () => VoltraManager): VoltraManager {
  if (wanted !== REAL_UNITS_LEVEL) log.warn('real units: the build names no known level');
  log.info(`${UNIT_CONTROLS.label} in use, real units: ${REAL_UNITS_LEVEL}`);
  return withoutGuidedLoad(isReal ? openRadio() : openPractice());
}

function openRadio(): VoltraManager {
  // Only here, so that nothing of the Bluetooth part runs while real units are off.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const radio = require('../bluetooth/unit-manager') as typeof import('../bluetooth/unit-manager');
  return radio.createUnitManager();
}

/** No command here starts a guided load. This also stops one that is added later by mistake. */
function withoutGuidedLoad(manager: VoltraManager): VoltraManager {
  const connect = manager.connect.bind(manager);
  // The SDK's other ways to connect call this one on the instance.
  manager.connect = async (device) => {
    const client = await connect(device);
    client.startGuidedLoad = () => Promise.reject(new Error('The app has no guided load.'));
    return client;
  };
  return manager;
}
