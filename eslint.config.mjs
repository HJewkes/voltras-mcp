// ESLint 9 flat config for voltras-mcp.
//
// Notable rules:
// - `no-console`: only `warn`/`error` permitted; bare `log` is blocked so stdio
//   stays reserved for the MCP transport.
// - `no-restricted-syntax` (NF-07): tool handler functions (any function whose
//   identifier ends with `Handler`) must not reference `Buffer.*` directly.
//   Tool handler returns are JSON-typed; raw bytes never cross the MCP boundary.
// - `voltras/no-protocol-detail` (VW-213): the source-level confidentiality
//   guard. Bans device values and private-tree provenance from source,
//   comments and strings. Threshold is zero; the only exemptions are three
//   inline directives in `uint8ArrayToHex`, pinned by a test.
// - `no-restricted-syntax` (VW-532): a test file opens its store through
//   `src/store/__tests__/open-test-store.ts`, never `SqliteSessionStore.open`, so the
//   suite depends on the port rather than on one engine. The allow-list lives in
//   `eslint-rules/store-constructor-allow-list.mjs`.
// - VW-64: derived view-model metrics must come from
//   `@voltras/workout-analytics/view`, not the package root (a `no-restricted-syntax`
//   selector on named import specifiers) or a `dist/**` deep import
//   (`no-restricted-imports`). Root-only exports (types, rep/phase/set primitives,
//   non-view-model analytics functions) are unaffected.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

import voltras from './eslint-rules/no-protocol-detail.mjs';
import { STORE_CONSTRUCTOR_ALLOW_LIST } from './eslint-rules/store-constructor-allow-list.mjs';

// NF-07: ban Buffer.* references inside any function whose identifier ends with `Handler`.
// Handler returns must be JSON-typed.
const NO_BUFFER_IN_HANDLERS = {
  selector:
    ':matches(FunctionDeclaration[id.name=/Handler$/], VariableDeclarator[id.name=/Handler$/]) MemberExpression[object.name="Buffer"]',
  message:
    'Tool handler functions must not reference Buffer directly (NF-07). Return JSON-typed values via textResult().',
};

// VW-64: restrict only the named view-model exports the root re-exports during the WA 2.x
// deprecation window. A selector (not `no-restricted-imports` `importNames`) so a bare
// `import * as analytics from '@voltras/workout-analytics'` (several test files, none of which
// touch these names) is not flagged — `importNames` cannot statically tell what a namespace
// import accesses and would flag every one of them regardless of use.
const VIEW_MODEL_FROM_PACKAGE_ROOT = {
  selector:
    'ImportDeclaration[source.value="@voltras/workout-analytics"] > ImportSpecifier[imported.name=/^(estimateSetRpe|velocityLossVerdict|getSetRepPeakVelocities|getSetRepMeanVelocities|getSetTempoSeconds|bestE1RMAcrossSets|isNewE1RM|weightDeviationRatio|classifyWeeklyVolume|E1RMSetInput|VolumeLandmarks|VolumeStatusName|VelocityLossVerdict)$/]',
  message:
    'Import view-model metrics from "@voltras/workout-analytics/view", not the package root (VW-64).',
};

// VW-532: a test opens its store through the helper, so the suite depends on the port rather
// than on one engine's constructor. The allow-list is the helper and the migration chain's
// own tests.
const STORE_CONSTRUCTOR_IN_TESTS = {
  selector: 'MemberExpression[object.name="SqliteSessionStore"][property.name="open"]',
  message:
    'Open the store with openTestStore() from src/store/__tests__/open-test-store.ts, not SqliteSessionStore.open (VW-532).',
};

export default tseslint.config(
  {
    // `tools/**` holds standalone packages with their own dependencies and
    // toolchains (see tools/truecoach-submit). They are never part of this
    // package's lint, typecheck, test or build. The exceptions are
    // tools/truecoach-retro and tools/sync-server, which import src modules by relative path.
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'tools/*',
      '!tools/truecoach-retro',
      '!tools/sync-server',
      'site/.vitepress/dist/**',
      'site/.vitepress/cache/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // An exemption that is never re-examined becomes a hole. A directive left
    // behind after the line it covered changed is an error, not a warning.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['src/**/*.{ts,tsx,cjs}', 'tools/{truecoach-retro,sync-server}/**/*.ts'],
    plugins: { voltras },
    rules: { 'voltras/no-protocol-detail': 'error' },
  },
  {
    // The 15 test files under `src/**/__tests__/` hold protocol fixtures that
    // predate this rule; converting them to synthetic values is w5-13.
    files: ['src/**/__tests__/**', 'src/**/*.test.ts', 'src/**/*.spec.ts'],
    rules: { 'voltras/no-protocol-detail': 'off' },
  },
  {
    files: ['src/**/*.ts', 'tools/{truecoach-retro,sync-server}/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        projectService: false,
      },
    },
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-restricted-syntax': ['error', NO_BUFFER_IN_HANDLERS, VIEW_MODEL_FROM_PACKAGE_ROOT],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@voltras/workout-analytics/dist/*', '@voltras/workout-analytics/dist/**'],
              message:
                'Do not deep-import into @voltras/workout-analytics/dist; use "@voltras/workout-analytics/view" instead (VW-64).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.test.ts', 'src/**/*.spec.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    // The guard (VW-532). A later block replaces `no-restricted-syntax` outright rather than
    // merging into it, so the two selectors above are repeated here on purpose.
    files: ['src/**/__tests__/**/*.ts', 'src/**/*.test.ts', 'src/**/*.spec.ts'],
    ignores: STORE_CONSTRUCTOR_ALLOW_LIST,
    rules: {
      'no-restricted-syntax': [
        'error',
        NO_BUFFER_IN_HANDLERS,
        VIEW_MODEL_FROM_PACKAGE_ROOT,
        STORE_CONSTRUCTOR_IN_TESTS,
      ],
    },
  },
  {
    // CommonJS build-config files (dashboard SPA Tailwind/PostCSS). These run in
    // a Node CJS context (require/module/__dirname) and are not part of any
    // tsconfig — allow the CJS idioms the flat/TS recommended configs forbid.
    files: ['src/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { require: 'readonly', module: 'writable', __dirname: 'readonly' },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      'no-undef': 'off',
    },
  },
  {
    // Phase 0 dashboard SPA (VMCP-01.44): browser-targeted React (.tsx) plus its
    // Vite/node build config. These files are excluded from the main tsconfig
    // (they use jsx + DOM libs) and typechecked separately via
    // `npm run typecheck:spa`. `no-undef` is off here — the correct setting for
    // TypeScript sources, where the compiler (not ESLint) resolves symbols; the
    // SPA's own tsconfig provides the DOM/browser lib so undefined-symbol errors
    // still surface at typecheck.
    files: ['src/dashboard/spa/**/*.{ts,tsx}', 'src/ui/**/*.tsx'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    rules: {
      'no-undef': 'off',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
);
