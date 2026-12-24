#!/usr/bin/env node
// dashboard-preview: browse a real wall dashboard page in a browser, with no
// Voltra, no PT session and no risk to the real store (VW-416).
//
// The wall dashboard is a sidecar of a running MCP server, so until now looking
// at `#/goals` meant owning a device and starting a workout — the pages existed
// only inside a session. This boots one mock-adapter server on a scratch store,
// seeds it, prints the URL and then just holds it open.
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run dashboard:preview -- goals
//   npm run dashboard:preview -- goals --state behind
//   npm run dashboard:preview -- goals --unreviewed 3
//   npm run dashboard:preview -- body
//   npm run dashboard:preview -- plan
//   npm run dashboard:preview -- summary
//   npm run dashboard:preview -- weight --state gap
//   npm run dashboard:preview -- persona steady
//   npm run dashboard:preview -- persona steady --route '#/goals'
//
// ── What it is NOT ─────────────────────────────────────────────────────────
// `npm run dashboard:sim` (scripts/dashboard-sim.mjs) is the neighbouring
// command and could not do this: it mutates a fake `DashboardServerState` with a
// stub store that answers `listSessions: () => []`, so there is no history, no
// plan tree and no goal data behind any of the non-live pages. It renders the
// LIVE page from fabricated reps; every page this command exists for would come
// back empty. So this reuses the capture harness's scenarios and launcher
// instead (`src/docs/capture-shots.ts`, `scripts/lib/dashboard-launch.mjs`),
// which boot the real `dist/bin.js` over a real store.
//
// ── `--state` ──────────────────────────────────────────────────────────────
// `#/goals` takes `--state calibrating|recalibration_offered|
// recalibration_declined|on_track|fast_climb|behind|stalled|ahead|hit_exact|beyond_goal`,
// which seeds the readings that land the goal read model in that
// state. The definitions, and why a driven run can only ever produce
// `calibrating`, are in `src/docs/preview-seeds.ts`; the statuses they reach are
// pinned by `src/dashboard/__tests__/preview-seeds.test.ts`.
//
// `#/weight` takes `--state normal|gap|settling|weekly|new-phase|planned|steady-loss|empty|clinic`
// (default `normal`), seeded by `src/docs/weight-preview-seed.ts`.
//
// `--unreviewed <n>` adds n past days of sessions nobody has marked training or
// test, which is what makes the page say its counts leave them out (VW-514).
//
// `persona <name>` seeds one synthetic lifter from `src/docs/personas/` and
// opens `#/summary`, the latest session, on it (VW-942); `--route <hash>` opens
// another page instead, and the rest are a click away in the rail.
//
// ── Isolation ──────────────────────────────────────────────────────────────
// Each run gets its own scratch directory holding its own `VMCP_DB_PATH`,
// removed on exit. `~/.voltras/vmcp.sqlite` is never opened, and refusing a
// scratch path that looks like it is the last line of defence.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getJson, scenarioDbPath, startScenario } from './lib/dashboard-launch.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_PATH = path.join(REPO_ROOT, 'dist/bin.js');
const SPA_INDEX = path.join(REPO_ROOT, 'dist/spa/index.html');
const SEEDS = path.join(REPO_ROOT, 'dist/docs/preview-seeds.js');
const SHOTS = path.join(REPO_ROOT, 'dist/docs/capture-shots.js');
const SUMMARY_SEED = path.join(REPO_ROOT, 'dist/docs/summary-preview-seed.js');
const WEIGHT_SEED = path.join(REPO_ROOT, 'dist/docs/weight-preview-seed.js');
const PERSONAS = path.join(REPO_ROOT, 'dist/docs/personas/index.js');
const PERSONA_FILE = path.join(REPO_ROOT, 'dist/docs/personas/seed-file.js');
const PERSONA_SOURCE = 'persona';
const PERSONA_ROUTE = '#/summary';

const log = (...args) => console.error('[preview]', ...args);

/**
 * `<page> [--state <name>] [--unreviewed <n>]` or `persona <name> [--route <hash>]`, also
 * accepting the `--flag=value` forms.
 */
function parseArgs(argv, pages) {
  const args = { page: null, persona: null, route: null, state: null, unreviewed: 0 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--state') args.state = argv[++i];
    else if (arg.startsWith('--state=')) args.state = arg.slice('--state='.length);
    else if (arg === '--unreviewed') args.unreviewed = dayCount(argv[++i]);
    else if (arg.startsWith('--unreviewed=')) {
      args.unreviewed = dayCount(arg.slice('--unreviewed='.length));
    } else if (arg === '--route') args.route = hashRoute(argv[++i]);
    else if (arg.startsWith('--route=')) args.route = hashRoute(arg.slice('--route='.length));
    else if (arg.startsWith('--')) throw new Error(`unknown argument: ${arg}`);
    else if (args.page === null) args.page = arg;
    else if (args.page === PERSONA_SOURCE && args.persona === null) args.persona = arg;
    else throw new Error(`unexpected second page: ${arg}`);
  }
  if (args.page === null) {
    throw new Error(`name a page: ${pages.map((page) => page.name).join(', ')}, persona <name>`);
  }
  if (args.page === PERSONA_SOURCE && args.persona === null) {
    throw new Error('name a persona: persona <name>');
  }
  if (args.route !== null && args.page !== PERSONA_SOURCE) {
    throw new Error('--route applies to persona only');
  }
  return args;
}

function hashRoute(value) {
  if (typeof value !== 'string' || !value.startsWith('#/')) {
    throw new Error(`--route takes a dashboard hash such as '#/goals', not ${value}`);
  }
  return value;
}

/** A persona is a page source of its own: its store, opened on `route`. */
async function personaPage(personaId, route) {
  const { personaById } = await import(PERSONAS);
  const persona = personaById(personaId);
  return { name: PERSONA_SOURCE, route: `/app${route}`, persona, summary: persona.summary };
}

async function seedPersonaStore(dbDir, persona) {
  const { seedPersonaFile } = await import(PERSONA_FILE);
  const report = await seedPersonaFile(
    persona.id,
    scenarioDbPath(dbDir, PERSONA_SOURCE),
    new Date(),
  );
  log(
    `seeded persona ${persona.id}: ${report.sessions} sessions, ${report.sets} sets, ` +
      `${report.weighIns} weigh-ins, ${report.checkins} check-ins, ${report.goals} goals`,
  );
  return { name: PERSONA_SOURCE, driver: null, args: [] };
}

function dayCount(value) {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 0) throw new Error('--unreviewed takes a whole number');
  return days;
}

function pageNamed(pages, name) {
  const found = pages.find((page) => page.name === name);
  if (found === undefined) {
    throw new Error(`unknown page ${name}; known: ${pages.map((p) => p.name).join(', ')}`);
  }
  return found;
}

/** A scratch directory of our own, which is never anywhere near the real store. */
function makeScratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-preview-'));
  if (dir.includes('.voltras')) throw new Error('refusing to run against the real store');
  return dir;
}

/**
 * The goals scenario: seed the store, then boot the plain server over it. The
 * seed runs to completion and CLOSES before the server opens the same file —
 * one process per `VMCP_DB_PATH`, always.
 */
async function seedGoals(dbDir, stateName, unreviewedDays) {
  const { SqliteSessionStore } = await import(path.join(REPO_ROOT, 'dist/store/sqlite-store.js'));
  const { goalPreviewState, seedGoalPreview } = await import(SEEDS);
  const state = goalPreviewState(stateName);
  const store = SqliteSessionStore.open(scenarioDbPath(dbDir, 'goals'));
  let priorityId;
  try {
    const report = await seedGoalPreview(store, state, new Date(), {
      companions: true,
      wholeBody: true,
      unreviewedDays,
    });
    log(
      `seeded --state ${state.name}: ${report.sets} sets across ${report.sessions} session(s), ` +
        `top ${report.latestLoadLbs} lb, baseline ${report.baselineState}, ` +
        `whole body: ${report.wholeBody.join(', ') || 'none'}, ` +
        `unreviewed days: ${report.unreviewedDays}`,
    );
    log(`  ${state.summary}`);
    priorityId = report.priorityId;
  } finally {
    store.close();
  }
  return { scenario: { name: 'goals', driver: null, args: [] }, priorityId };
}

/**
 * The summary scenario: one ended four-exercise session, seeded and closed before
 * the server opens the file, as the goals one is. The page's route already names
 * the seeded session's id.
 */
async function seedSummary(dbDir) {
  const { SqliteSessionStore } = await import(path.join(REPO_ROOT, 'dist/store/sqlite-store.js'));
  const { seedSummaryPreview } = await import(SUMMARY_SEED);
  const store = SqliteSessionStore.open(scenarioDbPath(dbDir, 'summary'));
  try {
    const report = await seedSummaryPreview(store, new Date());
    log(
      `seeded session ${report.sessionId}: ${report.sets} sets across ${report.exercises} exercises`,
    );
  } finally {
    store.close();
  }
  return { name: 'summary', driver: null, args: [] };
}

/** The weight scenario: one synthetic lifter in the named state, seeded and closed first. */
async function seedWeight(dbDir, stateName) {
  const { SqliteSessionStore } = await import(path.join(REPO_ROOT, 'dist/store/sqlite-store.js'));
  const { seedWeightPreview, weightPreviewState } = await import(WEIGHT_SEED);
  const state = weightPreviewState(stateName);
  const store = SqliteSessionStore.open(scenarioDbPath(dbDir, 'weight'));
  try {
    const report = await seedWeightPreview(store, state, new Date());
    log(`seeded --state ${state}: ${report.weighIns} weigh-ins`);
  } finally {
    store.close();
  }
  return { name: 'weight', driver: null, args: [] };
}

/** Every other page reuses the capture scenario that already drives it. */
async function captureScenarioFor(page) {
  const { CAPTURE_SCENARIOS } = await import(SHOTS);
  const found = CAPTURE_SCENARIOS.find((scenario) => scenario.name === page.captureScenario);
  if (found === undefined) throw new Error(`no capture scenario named ${page.captureScenario}`);
  return found;
}

/**
 * What the goal read model actually landed on, read back off the running server.
 * The lead is looked up by id: the whole-body goals are declared more recently, so they
 * list first and `priorities[0]` would print their status under every state's name (VW-921).
 */
async function reportGoalStatus(port, priorityId) {
  const { priorities } = await getJson(port, '/api/goals');
  const rollup = priorities.find((entry) => entry.priority.id === priorityId)?.rollup;
  if (rollup === undefined || rollup === null) {
    log('WARNING: the seeded priority has no rollup — the page will read as empty');
    return;
  }
  log(`goal read model: status ${rollup.status}`);
}

async function main() {
  for (const [label, file] of [
    ['npm run build', BIN_PATH],
    ['npm run build', SEEDS],
    ['npm run build:dashboard', SPA_INDEX],
  ]) {
    if (!fs.existsSync(file)) throw new Error(`${file} is missing — run \`${label}\` first`);
  }
  const { PREVIEW_PAGES } = await import(SEEDS);
  const args = parseArgs(process.argv.slice(2), PREVIEW_PAGES);
  const page =
    args.persona === null
      ? pageNamed(PREVIEW_PAGES, args.page)
      : await personaPage(args.persona, args.route ?? PERSONA_ROUTE);

  const dbDir = makeScratchDir();
  const cleanUp = () => fs.rmSync(dbDir, { recursive: true, force: true });
  let scene = null;
  let leadPriorityId = null;
  try {
    let scenario;
    if (page.persona !== undefined) {
      scenario = await seedPersonaStore(dbDir, page.persona);
    } else if (page.name === 'summary') {
      scenario = await seedSummary(dbDir);
    } else if (page.name === 'weight') {
      scenario = await seedWeight(dbDir, args.state ?? 'normal');
    } else if (page.captureScenario === null) {
      ({ scenario, priorityId: leadPriorityId } = await seedGoals(
        dbDir,
        args.state ?? 'on_track',
        args.unreviewed,
      ));
    } else {
      scenario = await captureScenarioFor(page);
    }
    scene = await startScenario(scenario, dbDir, {
      log,
      clientName: 'dashboard-preview',
      echo: scenario.driver !== null,
    });
    if (page.name === 'goals') await reportGoalStatus(scene.port, leadPriorityId);
  } catch (err) {
    scene?.stop();
    cleanUp();
    throw err;
  }

  // The port is probed free at boot, so it is never the same twice: print the
  // URL rather than remembering one.
  console.log(`\n  ${page.summary}\n  http://127.0.0.1:${scene.port}${page.route}\n`);
  log('holding the server open — Ctrl-C to stop and remove the scratch store.');

  const stop = () => {
    scene.stop();
    cleanUp();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // An explicit handle, rather than relying on the child's pipes to hold the
  // loop open: a driver that exits on its own would otherwise take this process
  // — and the server it is holding open — down with it.
  setInterval(() => {}, 60_000);
}

main().catch((err) => {
  console.error('[preview] FAIL:', err.message);
  process.exit(1);
});
