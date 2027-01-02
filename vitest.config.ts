import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  reactNativeBodyHighlighterEsm,
  reactNativeSvgWebResolver,
  svgWebAliases,
  webResolveExtensions,
} from './src/dashboard/spa/vite-rn-svg-plugins';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Every test runs in UTC unless its file pins another zone (VW-477). Goal weeks and history
// buckets are LOCAL weeks, so a fixture written as UTC instants would read differently on a
// laptop west of UTC than in CI. Files that test local-time behaviour set `process.env.TZ`
// themselves, before any Date is built (`block-calendar-local-time.test.ts`).
process.env.TZ = 'UTC';

// Spawns a real child process and waits on a boot-readiness line; under full-suite
// parallel load the boot can miss that wait (VW-210, two flakes on 2026-09-08).
// Its own sequence group (below) keeps it off the CPU while the rest of the suite runs.
const LAUNCHER_TEST_FILE = 'src/__tests__/launcher.test.ts';
// Boots the compiled server twice in parallel and waits on pinned rep bursts (VW-597).
const TRANSCRIPT_EXPORT_TEST_FILE = 'src/__tests__/integration/agent-transcript-export.test.ts';
// Kills the compiled server in the middle of a set and starts it again (VW-1282).
const CONTINUE_TEST_FILE = 'src/__tests__/continue-after-kill.test.ts';
// These files pin `process.env.TZ` to a local zone before any Date is built (VW-477).
// A worker THREAD cannot change its zone after start (Node reads TZ once per
// process), so they run on the forks pool; everything else runs on threads.
const LOCAL_TIME_TEST_FILES = [
  'src/accountability/__tests__/commitment-week-local-time.test.ts',
  'src/analytics/__tests__/daily-weight.test.ts',
  'src/dashboard/__tests__/banner-clears-via-skip.test.ts',
  'src/docs/__tests__/personas-night-owl-tz.test.ts',
  'src/dashboard/__tests__/muscle-local-day-denver.test.ts',
  'src/dashboard/__tests__/muscle-local-day-tokyo.test.ts',
  'src/dashboard/__tests__/muscle-set-scope-local-time.test.ts',
  'src/dashboard/__tests__/session-free-weights.test.ts',
  'src/plan/__tests__/block-calendar-local-time.test.ts',
  'src/plan/__tests__/calendar-dates-local-time.test.ts',
  'src/store/portable/__tests__/anonymize.test.ts',
  'src/tools/__tests__/goal-targets-on-blocks.test.ts',
  'src/tools/__tests__/metrics-tools-weekly-local-week.test.ts',
  'src/tools/__tests__/plan-progression-re-entry-local-time.test.ts',
  'src/tools/__tests__/set-log-tools.test.ts',
  'src/tools/__tests__/weekly-checkin-anchor.test.ts',
];
// tools/truecoach-retro and tools/sync-server import src modules by relative path, so they ride
// this package's gates.
// Every store and migration file opens a store per test and walks the whole migration ladder,
// and a loaded 2-core runner stretched single tests past 5 s (VW-461). One budget for all of
// them, scoped by glob so no other file's timeout moves.
const STORE_SUITE_TEST_FILES = [
  'src/store/__tests__/**/*.test.ts',
  'src/dashboard/__tests__/preview-seeds.test.ts',
  'src/dashboard/__tests__/plateau-on-ramp.test.ts',
  'src/docs/__tests__/personas-core.test.ts',
  'src/docs/__tests__/personas-catalog.test.ts',
];
const STORE_SUITE_TIMEOUT_MS = 15_000;
const ALL_TESTS_GLOB = [
  'src/**/*.{test,spec}.ts',
  'tools/{truecoach-retro,sync-server}/**/*.test.ts',
];

const alias = [
  { find: '@', replacement: resolve(__dirname, 'src') },
  // The SPA is react-native-web; the same aliases `src/dashboard/spa/vite.config.ts`
  // sets, so a test can render an SPA component with `renderToStaticMarkup`.
  ...svgWebAliases,
  { find: /^react-native$/, replacement: 'react-native-web' },
];

// `@titan-design/react-ui/bodymap` (GoalMuscleCard) reaches react-native-svg and
// react-native-body-highlighter, neither of which parses or resolves on web
// unaided — see the plugin docs. Repeated per project: a project is its own Vite
// config and inherits neither plugins nor resolution from the root.
const plugins = [reactNativeSvgWebResolver(), reactNativeBodyHighlighterEsm()];
const resolution = { alias, extensions: webResolveExtensions };

// Vitest's project `extends` merges arrays (via Vite's mergeConfig) rather than
// replacing them, so an `extends: true` project's `include` would concatenate with
// the root's instead of narrowing it. Each project is defined standalone instead.
const server = {
  deps: {
    // titan ships untransformed react-native syntax; inline it so the render
    // tests can mount its components under the node environment.
    // WA 1.0.0 ships a pure-ESM build whose namespace is sealed by Node's ESM
    // loader; inlining lets vitest transform it into a CJS-style module so tests
    // can `vi.spyOn(analytics, 'foo')` instead of rewriting every call to a
    // `vi.mock(...)` factory.
    // react-native-svg is inlined for the same reason the plugins exist: an
    // externalised copy would load its native Flow sources under Node.
    inline: [
      '@voltras/workout-analytics',
      '@titan-design/react-ui',
      'react-native-svg',
      'react-native-body-highlighter',
    ],
  },
};

export default defineConfig({
  plugins,
  resolve: resolution,
  test: {
    environment: 'node',
    globals: false,
    include: ALL_TESTS_GLOB,
    // Threads, not forks: forks spawn one node process per core (13 on a 14-core Mac),
    // each with its own copy of the inlined titan and WA builds, and they outlive a
    // dead parent. Threads share the process and die with it. Same fix as brain #97.
    // Vitest 4 caps every pool with maxWorkers; `pool` is set per project because a
    // project inherits nothing from the root.
    // CI runners have two cores; four threads there contend and pushed one 5 s test
    // budget over (goal-band-in-frame, 5073 ms on the first run of this change).
    maxWorkers: process.env.CI ? 2 : 4,
    minWorkers: 1,
    teardownTimeout: 30_000,
    projects: [
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'unit',
          pool: 'threads',
          environment: 'node',
          globals: false,
          server,
          include: ALL_TESTS_GLOB,
          exclude: [
            LAUNCHER_TEST_FILE,
            TRANSCRIPT_EXPORT_TEST_FILE,
            CONTINUE_TEST_FILE,
            ...LOCAL_TIME_TEST_FILES,
            ...STORE_SUITE_TEST_FILES,
          ],
        },
      },
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'unit-store',
          pool: 'threads',
          environment: 'node',
          globals: false,
          server,
          testTimeout: STORE_SUITE_TIMEOUT_MS,
          include: STORE_SUITE_TEST_FILES,
          exclude: LOCAL_TIME_TEST_FILES,
        },
      },
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'local-time',
          environment: 'node',
          globals: false,
          server,
          pool: 'forks',
          include: LOCAL_TIME_TEST_FILES,
        },
      },
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'launcher',
          pool: 'threads',
          environment: 'node',
          globals: false,
          server,
          include: [LAUNCHER_TEST_FILE],
          // Runs after the 'unit' group (default groupOrder 0) finishes, never alongside it.
          sequence: { groupOrder: 1 },
        },
      },
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'transcript-export',
          pool: 'threads',
          environment: 'node',
          globals: false,
          server,
          include: [TRANSCRIPT_EXPORT_TEST_FILE],
          // After the launcher group, so its two server boots never share the CPU with it.
          sequence: { groupOrder: 2 },
        },
      },
      {
        plugins,
        resolve: resolution,
        test: {
          name: 'continue-after-kill',
          pool: 'threads',
          environment: 'node',
          globals: false,
          server,
          include: [CONTINUE_TEST_FILE],
          // Last, and alone: it waits on real reps.
          sequence: { groupOrder: 3 },
        },
      },
    ],
    server,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.{test,spec}.ts', 'src/bin.ts', 'src/types/**'],
      // NF-03 thresholds: 80% branch for tools/resources/state/store/errors,
      // 70% branch for the event-bridge.
      thresholds: {
        'src/tools/**/*.ts': {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
        'src/resources/**/*.ts': {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
        'src/state/**/*.ts': {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
        'src/state/event-bridge.ts': {
          branches: 70,
          functions: 70,
          lines: 70,
          statements: 70,
        },
        'src/store/**/*.ts': {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
        'src/errors.ts': {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
      },
    },
  },
});
