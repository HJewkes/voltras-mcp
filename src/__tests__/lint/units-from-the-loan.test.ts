// A command has no way to the units but its own loan's (VW-1301): the rule on made-up commands, and
// proof that it runs on the real ones.

import { join } from 'node:path';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain ESM, no declarations.
import plugin from '../../../eslint-rules/units-from-the-loan.mjs';

const ROOT = join(import.meta.dirname, '../../..');
const RULE = 'loan/units-from-the-loan';

function messagesOf(code: string, file = 'src/control/made-up.ts'): (string | undefined)[] {
  const config = {
    files: ['**/*.ts'],
    plugins: { loan: plugin as never },
    languageOptions: { parser: tseslint.parser as never },
    rules: { [RULE]: 'error' as const },
  };
  const found = new Linter().verify(code, config, { filename: file });
  return found.map(({ messageId, message }) => messageId ?? message);
}

const inRunner = (code: string) => messagesOf(code, 'src/control/run-command.ts');

describe('a command that reaches outside its loan is found', () => {
  it.each([
    [
      'it is made with a state',
      'export const c = (state: State) => controlCommand({ run: () => end(state) });',
    ],
    [
      'it is made with handlers',
      'export function c(handlers: H) { return controlCommand({ run: () => handlers.end() }); }',
    ],
    [
      'the function around its maker has a state',
      'export function all(state: State) { const c = () => controlCommand({ run: () => end(state) }); return c(); }',
    ],
    [
      'it is made in a class',
      'class C { state = s; make() { return controlCommand({ run: () => end(this.state) }); } }',
    ],
  ])('when %s', (_when, code) => {
    expect(messagesOf(code)).toEqual(['builder']);
  });

  it.each([
    [
      'uses the outer state',
      "export const say = (state: S) => runLent(state, 'x', () => end(state));",
    ],
    [
      'uses a part of the outer deps',
      "export const say = (deps: D) => runLent(deps.state, 'x', () => end(deps.handlers));",
    ],
    [
      'takes the outer state as an argument',
      "const body = (s: S) => () => end(s); export const say = (state: S) => runLent(state, 'x', body(state));",
    ],
    [
      'uses the outer state beside its own',
      "export const say = (state: S) => runCounted(state, 'x', (units) => end(units, { state }));",
    ],
    [
      'uses `this`',
      "class R { go() { return runLent(this.state, 'x', () => this.command.run()); } }",
    ],
  ])('when a body %s', (_what, code) => {
    expect(messagesOf(code)).toEqual(['outerState']);
  });

  it.each([
    [
      'made somewhere out of sight',
      "export const say = (state: S) => { const body = () => end(state); return runLent(state, 'x', body); };",
    ],
    [
      'run by the runner under another name',
      "const lend = runLent; export const say = (state: S) => lend(state, 'x', () => end(state));",
    ],
    ['built under another name', 'const make = controlCommand;'],
    ['imported under another name', "import { runLent as lend } from './run-command.js';"],
  ])('when a body is %s', (_how, code) => {
    expect(messagesOf(code)).toEqual(['localBody']);
  });

  it.each(['bindUnits', 'captureDeviceHandlers', 'captureTools', 'onLoan'])(
    'when it makes its own units with %s',
    (name) => {
      expect(messagesOf(`import { ${name} } from './x.js';`)).toEqual(['onlyIn']);
      expect(messagesOf(`import * as x from './x.js'; x.${name}(1);`)).toEqual(['onlyIn']);
    },
  );

  it('when it takes its own loan', () => {
    expect(messagesOf('export const f = (s: S) => s.lease.borrow(() => 1);')).toEqual(['onlyIn']);
  });

  it('when a variable of the module could hold a state', () => {
    expect(messagesOf('let kept: State;')).toEqual(['moduleVariable']);
    expect(messagesOf('export var kept: State;')).toEqual(['moduleVariable']);
  });
});

describe('what a command may do', () => {
  it.each([
    [
      'use the units it is handed',
      'export const c = () => controlCommand({ run: (input, units) => end(units.state, input) });',
    ],
    [
      'be run on a loan with a body from a function of the module',
      "const body = (ask: A) => (units: U) => set(units, ask); export const say = (state: S, ask: A) => runLent(state, 'x', body(ask));",
    ],
    [
      'name a part of its own units `state`',
      "export const say = (deps: D) => runLent(deps.state, 'x', (units) => end(units.state));",
    ],
  ])('%s', (_what, code) => {
    expect(messagesOf(code)).toEqual([]);
  });

  it('lets the runner bind the units, and nothing else', () => {
    expect(inRunner("import { bindUnits, onLoan } from './x.js';")).toEqual([]);
    expect(inRunner("import { captureTools } from './x.js';")).toEqual(['onlyIn']);
  });
});

describe('the rules run on the real files', () => {
  const eslint = new ESLint({ cwd: ROOT });
  const isOn = (setting: unknown): boolean => Array.isArray(setting) && setting[0] === 2;
  const rulesOf = async (file: string) =>
    ((await eslint.calculateConfigForFile(join(ROOT, file))) as { rules: Record<string, unknown> })
      .rules;

  it.each([
    'src/control/end-workout.ts',
    'src/control/new.ts',
    'src/tools/voice-weight-context.ts',
  ])('%s', async (file) => {
    expect(isOn((await rulesOf(file))[RULE])).toBe(true);
  });

  const CALL_SCOPE =
    "import { AsyncLocalStorage } from 'node:async_hooks';\nnew AsyncLocalStorage();\n";
  const SWAPPED = "import { createCallScope } from '../host/call-scope.js';\ncreateCallScope();\n";
  const banned = async (code: string, file: string) => {
    const [{ messages }] = await eslint.lintText(code, { filePath: join(ROOT, file) });
    return messages.filter(({ ruleId }) => ruleId === 'no-restricted-imports').length;
  };

  it.each(['src/state/write-lease.ts', 'src/control/run-command.ts', 'src/tools/device-tools.ts'])(
    'no value follows a call through its waits in %s',
    async (file) => {
      expect([await banned(CALL_SCOPE, file), await banned(SWAPPED, file)]).toEqual([1, 1]);
      const deep = "import '@voltras/workout-analytics/dist/x.js';\n";
      expect(await banned(deep, file)).toBe(1);
    },
    60_000,
  );

  it('the tool-call journal keeps its own', async () => {
    expect(await banned(SWAPPED, 'src/tools/tool-call-scope.ts')).toBe(0);
  }, 60_000);
});
