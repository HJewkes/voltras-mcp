#!/usr/bin/env node
// dashboard-mock-drive: REAL-pipeline no-hardware run→feed→observe loop.
//
// Unlike `dashboard-sim.mjs` (which mutates a fake `DashboardServerState` object
// and bypasses the SDK, event-bridge, and LiveState), this driver boots the
// ACTUAL MCP server (`dist/bin.js`) with `VOLTRA_ADAPTER=mock` and drives a
// workout through the REAL voltras MCP tools over stdio JSON-RPC:
//
//   device.scan → device.connect → session.start → (set.start → set.end)×N → session.end
//
// In mock mode `VoltraManager.forMock()` gives an in-process MockBLEAdapter that
// streams real telemetry frames (~11 Hz) the moment `device.connect` runs. Those
// frames flow through the SAME path a real device uses — event-bridge →
// LiveState.processSample (canonical rep detection) → dashboard `/api/snapshot`
// poll + `/api/stream` SSE. `set.start`/`set.end` partition the continuous rep
// stream into MCP sets and each boundary emits the `{type:'set'}` live-signal,
// which the server turns into an SSE `snapshot` push (rev-guarded). This is the
// real reconciliation pipeline VMCP-03.04 shipped — validated here without
// hardware.
//
// The mock never emits a device-originated set-summary frame, so a set NEVER
// auto-closes: `set.end` MUST be called explicitly (it is, below). Reps accrue
// continuously into whatever MCP set is open, at the mock's default cadence
// (~5 reps/cycle, 100 lb, WeightTraining) — the adapter config is not reachable
// through any MCP tool (`mock.configure` is NOT_IMPLEMENTED), so cadence is fixed
// unless the run injects the dual-slot preload (see below).
//
// ── RECORDED LOAD AND MODE (VW-384) ────────────────────────────────────────
// Every run now issues `device.set_mode` + `device.set_weight` before the first
// set, and boots the server with `--import scripts/mock-settings-echo-preload.mjs`
// so those writes echo back as device settings the way hardware answers them.
// Without that echo a mock-driven set stores no `weightLbs` and no
// `trainingMode` at all, and every read that needs a load — `goal.propose_targets`,
// `history.trend`, the goals page — sees a set that was apparently performed
// against nothing. `--load` sets the figure (default 100 lb).
//
// ── PR-STAR LOOP (VW-384) ──────────────────────────────────────────────────
// `--goal=<exerciseId>` runs the goal-coach loop instead of the plain N-set
// drive, end to end through the real tools:
//
//   seed one working set in the PREVIOUS week → goal.declare_priorities (lift)
//   → goal.propose_targets → goal.accept_target → session.start
//   → set at the current top load → set at a heavier load → session.end
//
// Then open `http://127.0.0.1:<port>/app#/goals`: the accepted target's card
// carries the PR star, because the heavier set is the first reading in the
// window to pass every earlier one (`markPersonalRecords`,
// src/analytics/goal-history.ts).
//
// WHY THE PREVIOUS WEEK IS SEEDED RATHER THAN DRIVEN. `history.trend` buckets
// its series by ISO week and keeps the heaviest load in each bucket, so both
// sets of a single run land on ONE point no matter how they are driven, and one
// point can never be a record — there is nothing earlier to beat. The seed is
// one prior reading written through the store's own `putSession` / `putSet`
// before the server starts; the set that actually earns the star is driven
// through the full pipeline like every other set here.
//
//   --goal=<exerciseId>     run the loop for this catalog exercise
//   --goal-load=<lbs>       the seeded prior week's load, and the first set's
//                           (default 100)
//   --goal-pr-load=<lbs>    the heavier set's load (default `--goal-load` + 10)
//   --goal-companions=<id:lbs,...>  more lifts declared at `maintain` beside the lead,
//                           each with its own seeded prior week at that load and an
//                           accepted target, so the page shows its Per-lift section
//                           (the lead is never listed there, VW-467)
//   --goal-whole-body       also a fat-loss phase with five weeks of weigh-ins,
//                           seeded like the prior week, and a bodyweight goal and
//                           a 28-day session commitment taken on through the goal
//                           tools, so the page shows its Whole body cards (VW-455)
//
// ── DUAL-SLOT MODE (VMCP-04.02) ────────────────────────────────────────────
// `--dual` drives TWO slots (`left` + `right`) concurrently through the same
// real tool pipeline, so dual-Voltra UI can be verified with no hardware. Stock
// `VOLTRA_ADAPTER=mock` only advertises one device, so dual mode boots the server
// with `--import scripts/mock-two-slot-preload.mjs`, which makes the mock scan
// return two devices and gives each dialled slot its OWN MockBLEAdapter (the SDK's
// LegacyAdapterHost already allocates a fresh adapter per dial). Rep isolation is
// therefore genuine: `devices[]` in `/api/snapshot` carries independent per-slot
// `sets.active`. Nothing under `src/` is patched.
//
// Asymmetry is the point — a symmetric dual run proves nothing about index-lock
// or lagging sides, so sets end on OBSERVED per-slot rep counts (polled from
// `/api/snapshot`), not on a shared wall-clock dwell:
//   --reps=left:6,right:4   per-slot target reps per set (default 5 each)
//   --lag=right:2500        that slot starts each set N ms late (aligned-empty columns)
//   --stall=right@2         freeze that slot's telemetry mid-set on set 2
//   --stall-ms=6000         stall duration; <=0 stalls for the REST OF THE RUN
//   --max-set-ms=45000      per-set poll ceiling; set.end always fires on timeout
//   --pinned                each set is EXACTLY its `--reps` target, from a
//                           device parked before and after, so every derived
//                           number repeats run to run. Off by default — this is
//                           for `npm run docs:captures`, not for a demo. See
//                           scripts/lib/mock-burst.mjs.
//   --slot-load=left:90     per-slot load in lb (default `--load` each), for an
//                           asymmetric bilateral pair
//   --keep-open             skip `session.end`, so the Live page holds at rest
//                           with every closed pair still on it
//
// Usage:
//   npm run build && npm run build:dashboard
//   node scripts/dashboard-mock-drive.mjs                 # 1 slot, 3 sets on :7724, holds open
//   SETS=4 DWELL_MS=9000 node scripts/dashboard-mock-drive.mjs
//   HOLD=0 node scripts/dashboard-mock-drive.mjs          # exit after the workout (CI-style)
//
//   # two slots, asymmetric reps, right lagging 2.5 s, right stalls 6 s in set 2:
//   node scripts/dashboard-mock-drive.mjs --dual --sets=3 \
//     --reps=left:6,right:4 --lag=right:2500 --stall=right@2 --stall-ms=6000
//   # right side dies for good partway through set 2:
//   node scripts/dashboard-mock-drive.mjs --dual --stall=right@2 --stall-ms=0
//
//   # the PR-star loop, then open http://127.0.0.1:7724/app#/goals:
//   node scripts/dashboard-mock-drive.mjs --goal=cable-chest-press
//
// Then open http://127.0.0.1:7724/app in a browser BEFORE/DURING the run — while the
// session is open the snapshot carries its finished sets, so a late-joining page
// rebuilds its set log; once the driver ends the session there is nothing left to show.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import * as os from 'node:os';

import { TrainingMode, TrainingModeNames } from '@voltras/node-sdk';
import { createRep } from '@voltras/workout-analytics';

import {
  armBursts,
  burstDurationMs,
  control as controlPost,
  pinnedConnectProfile,
  releaseBurst,
} from './lib/mock-burst.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const binPath = path.resolve(__dirname, '../dist/bin.js');
const preloadPath = path.resolve(__dirname, 'mock-two-slot-preload.mjs');
const settingsEchoPath = path.resolve(__dirname, 'mock-settings-echo-preload.mjs');

// ── CLI flags (`--k=v` / `--k`), each falling back to its long-standing env var ──
const flags = new Map(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, '').split('=');
    return [key, rest.length > 0 ? rest.join('=') : 'true'];
  }),
);
const flag = (name, fallback) => flags.get(name) ?? fallback;

const DUAL = flags.has('dual');
const PORT = Number(flag('port', process.env.VMCP_DASHBOARD_PORT ?? 7724));
const SETS = Number(flag('sets', process.env.SETS ?? 3));
const DWELL_MS = Number(flag('dwell-ms', process.env.DWELL_MS ?? 8000)); // single-slot: reps accrue
const REST_MS = Number(flag('rest-ms', process.env.REST_MS ?? 3000));
const MAX_SET_MS = Number(flag('max-set-ms', 45000));
const STALL_MS = Number(flag('stall-ms', 6000));
const CONTROL_PORT = Number(flag('control-port', 7735));
const POLL_MS = 400;
/**
 * Opt-in determinism (`--pinned`, dual only). Each slot's set runs exactly its
 * `--reps` target from a device parked before and after, instead of whatever a
 * poll happens to catch mid-cycle — see scripts/lib/mock-burst.mjs. Off by
 * default: free-running telemetry is the point of this driver as a demo.
 */
const PINNED = flags.has('pinned');
/** How long a pinned set stays open, parked, after its burst — the window a screenshot lands in. */
const SETTLE_MS = Number(flag('settle-ms', 8000));
// Default to a seeded-catalog exerciseId (not a free-text name) so the active
// session resolves to muscle groups and lights the dashboard BodyMap heatmap.
// `session.start` enforces exerciseId XOR exerciseName, so we send exactly one:
// an id when EXERCISE_ID is set (the default), else a free-text EXERCISE name.
const EXERCISE_ID = process.env.EXERCISE_ID ?? 'cable-chest-press';
const EXERCISE = process.env.EXERCISE; // free-text fallback; only used if EXERCISE_ID=''
// Keep server + dashboard alive after the workout (`--hold=0` / `HOLD=0` to exit).
const HOLD = flag('hold', process.env.HOLD ?? '1') !== '0';
// The load every driven set is performed at, written with `device.set_weight`
// and echoed back by the settings preload so the stored set carries it.
const LOAD_LBS = Number(flag('load', 100));
const TRAINING_MODE = 'WeightTraining';
// `--goal=<exerciseId>` swaps the plain N-set drive for the PR-star loop.
const GOAL_EXERCISE_ID = flags.has('goal') ? flag('goal') : null;
const GOAL_LOAD_LBS = Number(flag('goal-load', LOAD_LBS));
const GOAL_PR_LOAD_LBS = Number(flag('goal-pr-load', GOAL_LOAD_LBS + 10));
const GOAL_COMPANIONS = flags.has('goal-companions')
  ? flag('goal-companions')
      .split(',')
      .map((entry) => {
        const [id, lbs] = entry.split(':');
        return { id, loadLbs: Number(lbs ?? GOAL_LOAD_LBS) };
      })
  : [];
const GOAL_WHOLE_BODY = flags.has('goal-whole-body');
/** Reps on the seeded prior-week set — enough to anchor a matched-reps read. */
const GOAL_SEED_REPS = 8;
// Parallel-safe DB path so this never collides with a live session's sqlite.
const DB_PATH =
  process.env.VMCP_DB_PATH ?? path.join(os.tmpdir(), `vmcp-mock-drive-${PORT}.sqlite`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);

// ── dual-slot plan ─────────────────────────────────────────────────────────
// One entry per slot. `deviceId` must match the preload's advertised devices.
const SLOTS = ['left', 'right'];
const DEVICE_ID = { left: 'mock-voltra-left', right: 'mock-voltra-right' };

/** Parse `left:6,right:4` into `{ left: 6, right: 4 }`, keeping `fallback` for absent slots. */
function parsePerSlot(spec, fallback) {
  const out = Object.fromEntries(SLOTS.map((s) => [s, fallback]));
  if (!spec || spec === 'true') return out;
  for (const pair of spec.split(',')) {
    const [slot, value] = pair.split(':');
    if (!SLOTS.includes(slot)) throw new Error(`unknown slot "${slot}" in "${spec}"`);
    out[slot] = Number(value);
  }
  return out;
}

/** Parse `right@2` into `{ left: null, right: 2 }` — the set number that slot stalls in. */
function parseStall(spec) {
  const out = Object.fromEntries(SLOTS.map((s) => [s, null]));
  if (!spec || spec === 'true') return out;
  for (const entry of spec.split(',')) {
    const [slot, setNumber] = entry.split('@');
    if (!SLOTS.includes(slot)) throw new Error(`unknown slot "${slot}" in "${spec}"`);
    out[slot] = Number(setNumber ?? 1);
  }
  return out;
}

const PLAN = {
  reps: parsePerSlot(flag('reps'), 5),
  lagMs: parsePerSlot(flag('lag'), 0),
  stallAtSet: parseStall(flag('stall')),
  loadLbs: parsePerSlot(flag('slot-load'), LOAD_LBS),
  keepOpen: flags.has('keep-open'),
};

/**
 * Write one ended working set into the PREVIOUS ISO week, through the store's
 * own `putSession` / `putSet`, BEFORE the server opens the same file — two
 * processes must never hold one `VMCP_DB_PATH` (see the repo's CLAUDE.md).
 *
 * This is the reading the driven PR set has to pass. It cannot itself be
 * driven: `history.trend` buckets by ISO week and keeps each bucket's heaviest
 * load, so every set of one run collapses onto a single point, and a single
 * point has nothing earlier to beat.
 */
async function seedPriorWeek(dbPath, exerciseId, weightLbs) {
  const { SqliteSessionStore } = await import('../dist/store/sqlite-store.js');
  const at = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const sessionId = `mock-drive-seed-${exerciseId}`;
  const setId = `${sessionId}-set`;
  const store = SqliteSessionStore.open(dbPath);
  try {
    // VW-489: the lifter's own training, so the goal tools read it as history. An
    // unmarked session is not, and `goal.propose_targets` then finds no start value.
    await store.putSession({
      id: sessionId,
      startedAt: at,
      endedAt: at,
      exerciseId,
      kind: 'training',
    });
    await store.putSet({
      id: setId,
      sessionId,
      userId: 'local',
      startedAt: at,
      endedAt: at,
      partial: false,
      exerciseId,
      slot: 'primary',
      setPurpose: 'working',
      weightLbs,
      trainingMode: TrainingModeNames[TrainingMode[TRAINING_MODE]],
      reps: Array.from({ length: GOAL_SEED_REPS }, (_, i) => ({
        ...createRep(i + 1),
        id: `${setId}-rep-${i}`,
        setId,
        index: i,
      })),
    });
  } finally {
    await store.close();
  }
  log(`seeded last week: ${weightLbs} lb x ${GOAL_SEED_REPS} on ${exerciseId} (${at})`);
}

/**
 * The weigh-ins a bodyweight goal starts from, written before the server opens
 * the file for the same reason as the prior week: the goal tools derive from
 * history, and five weeks of scale readings cannot be driven in a capture run.
 */
async function seedCut(dbPath) {
  const { SqliteSessionStore } = await import('../dist/store/sqlite-store.js');
  const { seedPreviewCut } = await import('../dist/docs/preview-seeds.js');
  const store = SqliteSessionStore.open(dbPath);
  try {
    await seedPreviewCut(store, new Date());
  } finally {
    await store.close();
  }
  log('seeded a fat-loss phase with five weeks of weigh-ins');
}

if (GOAL_EXERCISE_ID !== null) {
  await seedPriorWeek(DB_PATH, GOAL_EXERCISE_ID, GOAL_LOAD_LBS);
  for (const companion of GOAL_COMPANIONS) {
    await seedPriorWeek(DB_PATH, companion.id, companion.loadLbs);
  }
  if (GOAL_WHOLE_BODY) await seedCut(DB_PATH);
}

const child = spawn(
  process.execPath,
  ['--import', settingsEchoPath, ...(DUAL ? ['--import', preloadPath] : []), binPath],
  {
    env: {
      ...process.env,
      VOLTRA_ADAPTER: 'mock',
      // Synthetic loads go past the default load limit (VW-1052).
      VMCP_LOAD_LIMIT_LBS: '200',
      VOLTRA_LOG_LEVEL: 'warn',
      VMCP_DASHBOARD_PORT: String(PORT),
      VMCP_DB_PATH: DB_PATH,
      VMCP_REST_TIMER: 'on',
      VMCP_MOCK_CONTROL_PORT: String(CONTROL_PORT),
      // Pinned runs need each slot parked from the first moment it connects, and
      // the preload only applies what this env var declares.
      ...(PINNED
        ? {
            VMCP_MOCK_DEVICES: JSON.stringify(
              SLOTS.map((slot) => ({
                deviceId: DEVICE_ID[slot],
                deviceName: `VTR-Mock${slot === 'left' ? 'L' : 'R'}`,
                weight: 100,
                ...pinnedConnectProfile(),
              })),
            ),
          }
        : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  },
);

// ── stdio JSON-RPC plumbing (same shape as scripts/smoke-test.mjs) ──────────
let stdoutBuffer = '';
const responses = new Map();
let nextId = 1;

function sendRequest(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timeout: ${method}`)), 15000);
    responses.set(id, { resolve, reject, timeout });
  });
}

child.stdout.on('data', (chunk) => {
  stdoutBuffer += chunk.toString();
  const lines = stdoutBuffer.split('\n');
  stdoutBuffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.id != null && responses.has(msg.id)) {
        const { resolve, timeout } = responses.get(msg.id);
        clearTimeout(timeout);
        responses.delete(msg.id);
        resolve(msg);
      }
    } catch {
      // non-JSON-RPC line (log noise) — ignore
    }
  }
});

let stderrBuffer = '';
child.stderr.on('data', (chunk) => {
  stderrBuffer += chunk.toString();
});
child.on('exit', (code) => {
  if (code !== 0 && code !== null) {
    console.error(`[drive] mcp exited code ${code}`);
    if (stderrBuffer) console.error('stderr:', stderrBuffer.slice(-2000));
    process.exit(1);
  }
});

// Unwrap a tools/call response into its structured payload; throw on tool error.
async function callTool(name, args = {}) {
  const resp = await sendRequest('tools/call', { name, arguments: args });
  if (resp.error) throw new Error(`${name} JSON-RPC error: ${JSON.stringify(resp.error)}`);
  const result = resp.result;
  if (result?.isError) {
    const text = result.content?.map((c) => c.text).join(' ') ?? '';
    throw new Error(`${name} tool error: ${text}`);
  }
  // Prefer structuredContent; fall back to the first text block parsed as JSON.
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  try {
    return text ? JSON.parse(text) : result;
  } catch {
    return text ?? result;
  }
}

// Poll the dashboard's reconciliation endpoint (the ~2 s poll the SPA runs).
async function snapshot() {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/snapshot`);
  if (!res.ok) throw new Error(`/api/snapshot ${res.status}`);
  return res.json();
}

function summarize(snap, label) {
  const set = snap.sets?.active;
  const session = snap.session;
  log(
    `${label} | rev=${snap.rev} session=${session ? (session.exerciseName ?? session.exerciseId ?? 'active') : 'none'} ` +
      `activeSet=${set ? `#${set.setNumber ?? '?'} reps=${set.reps?.length ?? set.repCount ?? 0}` : 'none'}`,
  );
}

/** Per-slot rep count as the DASHBOARD sees it: `devices[].sets.active` (VW-71). */
function slotReps(snap, slot) {
  const entry = snap.devices?.find((d) => d.slotId === slot);
  const active = entry?.sets?.active;
  if (!active) return null; // no open set on this slot right now
  return active.reps?.length ?? active.repCount ?? 0;
}

function summarizeSlots(snap, label) {
  const perSlot = SLOTS.map((s) => {
    const reps = slotReps(snap, s);
    return `${s}=${reps === null ? '—' : reps}`;
  }).join(' ');
  log(`${label} | rev=${snap.rev} reps ${perSlot}`);
}

/** Drive the preload's control plane (adapter-level stall/resume/configure). */
const control = (route, body) => controlPost(CONTROL_PORT, route, body);

/**
 * Poll `/api/snapshot` until `slot` reaches `target` reps (or the deadline).
 * Returns the last observed rep count — the caller ends the set either way,
 * because the mock never closes a set on its own.
 */
async function waitForReps(slot, target, deadline) {
  let observed = 0;
  // Always sample at least once: a slot that spent its whole window stalled
  // still has reps on the wire, and reporting 0 there would be a lie.
  do {
    const reps = slotReps(await snapshot(), slot);
    if (reps !== null) observed = reps;
    if (observed >= target) return observed;
    await sleep(POLL_MS);
  } while (Date.now() < deadline);
  log(`  ${slot}: deadline hit at ${observed}/${target} reps (--max-set-ms=${MAX_SET_MS})`);
  return observed;
}

/**
 * One pinned slot-set: release exactly `target` reps from the parked device,
 * hold the set open while it stays parked, then close. The count cannot
 * overrun — if it does the park failed, and a screenshot of a run that is no
 * longer deterministic is worse than a failed run.
 */
async function runPinnedSlotSet(slot, setNumber, target) {
  await releaseBurst(CONTROL_PORT, DEVICE_ID[slot], target);
  const deadline = Date.now() + burstDurationMs(target) + 30000;
  let reps = 0;
  while (reps !== target) {
    if (Date.now() >= deadline) {
      throw new Error(`set ${setNumber} ${slot}: burst stuck at ${reps}/${target} reps`);
    }
    reps = slotReps(await snapshot(), slot) ?? 0;
    if (reps > target)
      throw new Error(`set ${setNumber} ${slot}: burst overran ${reps} > ${target}`);
    if (reps !== target) await sleep(250);
  }
  await sleep(SETTLE_MS);
  await callTool('set.end', { slot });
  log(`set ${setNumber} ${slot}: ended at ${reps} reps (pinned)`);
  return reps;
}

/**
 * One slot's set: optional lag before `set.start`, poll to the slot's own rep
 * target, optionally freeze telemetry partway, then ALWAYS `set.end`.
 */
async function runSlotSet(slot, setNumber) {
  const target = PLAN.reps[slot];
  if (PLAN.lagMs[slot] > 0) await sleep(PLAN.lagMs[slot]);
  await callTool('set.start', { slot });
  log(`set ${setNumber} ${slot}: started (target ${target} reps)`);
  if (PINNED) return runPinnedSlotSet(slot, setNumber, target);
  const deadline = Date.now() + MAX_SET_MS;

  if (PLAN.stallAtSet[slot] === setNumber) {
    const before = await waitForReps(slot, Math.max(1, Math.floor(target / 2)), deadline);
    await control('/stall', { deviceId: DEVICE_ID[slot] });
    log(`set ${setNumber} ${slot}: STALLED at ${before} reps (telemetry frozen)`);
    await sleep(STALL_MS > 0 ? STALL_MS : Math.max(0, deadline - Date.now()));
    if (STALL_MS > 0) await control('/resume', { deviceId: DEVICE_ID[slot] });
    else log(`set ${setNumber} ${slot}: staying stalled for the rest of the run`);
  }

  const reps = await waitForReps(slot, target, deadline);
  await callTool('set.end', { slot });
  log(`set ${setNumber} ${slot}: ended at ${reps} reps`);
  return reps;
}

/** Bind both slots, run the asymmetric session, close both. */
async function runDual() {
  const scan = await callTool('device.scan', {});
  const ids = (scan.devices ?? []).map((d) => d.id);
  for (const slot of SLOTS) {
    if (!ids.includes(DEVICE_ID[slot])) {
      throw new Error(`scan lacks ${DEVICE_ID[slot]} — is the preload loaded? saw [${ids}]`);
    }
    await callTool('device.connect', { deviceId: DEVICE_ID[slot], slot });
    log(`slot ${slot} ← ${DEVICE_ID[slot]} (mock telemetry streaming)`);
  }
  await sleep(500);
  for (const slot of SLOTS) await applyLoad(PLAN.loadLbs[slot], slot);
  if (PINNED) {
    // Wait out the one rep each adapter always streams on connect (only its own
    // set boundary can stop it), then arm each slot's burst size. Both happen
    // before `session.start`, so those reps land outside every recorded set.
    await sleep(burstDurationMs(1) + 1500);
    for (const slot of SLOTS) await armBursts(CONTROL_PORT, DEVICE_ID[slot], PLAN.reps[slot]);
    log(`pinned: both slots parked, armed for ${SLOTS.map((s) => PLAN.reps[s]).join('/')} reps`);
  }

  const sessionArgs = EXERCISE_ID
    ? { exerciseId: EXERCISE_ID }
    : { exerciseName: EXERCISE ?? 'Bench Press' };
  for (const slot of SLOTS) await callTool('session.start', { ...sessionArgs, slot });
  summarizeSlots(await snapshot(), 'sessions started');

  for (let s = 1; s <= SETS; s++) {
    const reps = await Promise.all(SLOTS.map((slot) => runSlotSet(slot, s)));
    summarizeSlots(await snapshot(), `set ${s} done   `);
    log(`set ${s}: ${SLOTS.map((slot, i) => `${slot}=${reps[i]}`).join(' ')}`);
    if (s < SETS) await sleep(REST_MS);
  }

  if (PLAN.keepOpen) {
    log('--keep-open: sessions left open at rest');
    return;
  }
  for (const slot of SLOTS) await callTool('session.end', { slot });
  summarizeSlots(await snapshot(), 'sessions ended ');
  log(`dual workout complete: ${SETS} sets × ${SLOTS.length} slots through the real pipeline`);
}

async function handshake() {
  const init = await sendRequest('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'dashboard-mock-drive', version: '0.1.0' },
  });
  if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  log('MCP initialized; waiting for handlers + dashboard bind…');
  await sleep(2000); // bootstrap swaps placeholders for real handlers + binds dashboard

  // Sanity: confirm the real device.scan handler is present (not a placeholder)
  const tools = (await sendRequest('tools/list', {})).result.tools.map((t) => t.name);
  for (const need of ['device.scan', 'device.connect', 'session.start', 'set.start', 'set.end']) {
    if (!tools.includes(need)) throw new Error(`missing tool ${need}`);
  }
  log(`dashboard at http://127.0.0.1:${PORT}/app  (open it now)`);
}

/**
 * State the load and mode the coming sets are performed at. The settings-echo
 * preload replays both back as the device's own settings, which is what puts
 * `weightLbs` / `trainingMode` on every set this run stores (VW-384).
 */
async function applyLoad(lbs, slot) {
  const slotArg = slot === undefined ? {} : { slot };
  await callTool('device.set_mode', { mode: TRAINING_MODE, ...slotArg });
  await callTool('device.set_weight', { lbs, ...slotArg });
  log(`load set: ${lbs} lb, ${TRAINING_MODE}${slot === undefined ? '' : ` (${slot})`}`);
}

/** Scan, connect the first advertised mock device, and let telemetry settle. */
async function connectSingle() {
  const scan = await callTool('device.scan', {});
  const devId = scan.devices?.[0]?.id;
  if (!devId) throw new Error('scan returned no device');
  log(`scanned: ${devId} (${scan.devices[0].name})`);
  await callTool('device.connect', { deviceId: devId });
  log('connected — mock telemetry streaming');
  await sleep(500);
}

/** One set: open, dwell while reps accrue off the mock's stream, close. */
async function runOneSet(label, dwellMs) {
  await callTool('set.start', {});
  await sleep(300);
  summarize(await snapshot(), `${label} start  `); // rev should bump vs prior (SSE snapshot push)
  await sleep(dwellMs);
  summarize(await snapshot(), `${label} mid    `); // reps accrued from mock frames
  await callTool('set.end', {});
  summarize(await snapshot(), `${label} end    `); // set finalized; rev bumps again
}

async function runSingle() {
  // 1-2. scan → connect
  await connectSingle();

  // 3. state the load, so each stored set carries one
  await applyLoad(LOAD_LBS);

  // 4. session — send exerciseId (catalog-resolved → lights BodyMap) or a name.
  const sessionArgs = EXERCISE_ID
    ? { exerciseId: EXERCISE_ID }
    : { exerciseName: EXERCISE ?? 'Bench Press' };
  await callTool('session.start', sessionArgs);
  summarize(await snapshot(), 'session.start');

  // 5. set.start → dwell (reps accrue) → set.end, repeated
  for (let s = 1; s <= SETS; s++) {
    await runOneSet(`set ${s}`, DWELL_MS);
    if (s < SETS) await sleep(REST_MS);
  }

  // 6. close session
  await callTool('session.end', {});
  summarize(await snapshot(), 'session.end');
  log(`workout complete: ${SETS} sets driven through the real pipeline`);
}

/**
 * The PR-star loop (VW-384): declare the lift as a priority, let the coach
 * derive and fix a band off the seeded prior week, then drive the current top
 * load and a heavier set into this week.
 */
async function runGoal() {
  await connectSingle();

  // One call per lift, companions first in reverse: the page lists priorities
  // newest-declared first, so the lead (declared last) leads and the companions
  // follow in the order `--goal-companions` names them.
  const lifts = [
    ...[...GOAL_COMPANIONS]
      .reverse()
      .map((companion) => ({ ref: companion.id, level: 'maintain' })),
    { ref: GOAL_EXERCISE_ID, level: 'specialize' },
  ];
  for (const { ref, level } of lifts) {
    const declared = await callTool('goal.declare_priorities', {
      items: [{ kind: 'lift', ref, level }],
    });
    const priorityId = (declared.priorities ?? []).find((p) => p.ref === ref)?.id;
    if (!priorityId) throw new Error(`declare_priorities returned no priority for ${ref}`);
    log(`priority declared: ${priorityId} (lift ${ref}, ${level})`);
    await acceptProposedLiftTarget(priorityId);
  }
  if (GOAL_WHOLE_BODY) await acceptWholeBodyGoals();

  const { sessionId } = await callTool('session.start', { exerciseId: GOAL_EXERCISE_ID });
  summarize(await snapshot(), 'session.start');

  await applyLoad(GOAL_LOAD_LBS);
  await runOneSet('working set', DWELL_MS);
  await sleep(REST_MS);

  await applyLoad(GOAL_PR_LOAD_LBS);
  await runOneSet('PR set     ', DWELL_MS);

  await callTool('session.end', {});
  // VW-489: a mock-adapter session is stored as a test, which every goal read skips, so
  // the page would never see the PR set. This scratch store's lifter marks it training,
  // through the same review tool a lifter uses.
  await callTool('session.mark_kind', { sessionId, kind: 'training' });
  summarize(await snapshot(), 'session.end');
  log(
    `goal loop complete: ${GOAL_PR_LOAD_LBS} lb passes last week's ${GOAL_LOAD_LBS} lb — ` +
      `the star is on http://127.0.0.1:${PORT}/app#/goals`,
  );
}

/** Propose a priority's targets and accept its top-load one: the band is then fixed. */
async function acceptProposedLiftTarget(priorityId) {
  const proposed = await callTool('goal.propose_targets', { priorityId });
  const lift = (proposed.targets ?? []).find((t) => t.metric === 'top_load_at_reps');
  if (!lift) {
    const why = (proposed.skipped ?? []).map((s) => `${s.metric}: ${s.reason}`).join('; ');
    throw new Error(`no top-load target proposed — ${why || 'nothing skipped either'}`);
  }
  log(
    `target proposed: ${lift.targetId} from ${lift.startValue} lb x ${lift.anchorReps}, ` +
      `committed ${lift.committedValue} / stretch ${lift.stretchValue}`,
  );
  await callTool('goal.accept_target', { targetId: lift.targetId });
  log('target accepted — the band is now fixed');
}

/** Declare bodyweight and sessions as priorities and accept the coach's target for each. */
async function acceptWholeBodyGoals() {
  for (const ref of ['bodyweight', 'sessions']) {
    const declared = await callTool('goal.declare_priorities', {
      items: [{ kind: 'muscle', ref, level: 'maintain' }],
    });
    const priorityId = (declared.priorities ?? []).find((p) => p.ref === ref)?.id;
    if (!priorityId) throw new Error(`declare_priorities returned no priority for ${ref}`);
    const proposed = await callTool('goal.propose_targets', { priorityId });
    const [target] = proposed.targets ?? [];
    if (!target) throw new Error(`no ${ref} target proposed: ${JSON.stringify(proposed.skipped)}`);
    await callTool('goal.accept_target', { targetId: target.targetId });
    log(
      `${ref} goal accepted: committed ${target.committedValue} / stretch ${target.stretchValue}`,
    );
  }
}

function runChosen() {
  if (GOAL_EXERCISE_ID !== null) return runGoal();
  return DUAL ? runDual() : runSingle();
}

async function main() {
  await handshake();
  await runChosen();

  if (HOLD) {
    log('HOLD=1 — server + dashboard staying up. Ctrl-C to exit.');
  } else {
    child.kill();
    process.exit(0);
  }
}

process.on('SIGINT', () => {
  child.kill();
  process.exit(0);
});

main().catch((err) => {
  console.error('[drive] FAIL:', err.message);
  if (stderrBuffer) console.error('stderr:', stderrBuffer.slice(-2000));
  child.kill();
  process.exit(1);
});
