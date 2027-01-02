// The one path a tap takes to the units, apart from "Release load" (VW-1143).
//
// Claim the id, run on a loan, complete. No store transaction spans the run: a handler here
// waits on Bluetooth, and an open transaction would make every other store call throw.
//
// An id runs at most once. Its result is kept in memory, never in the row, because a result
// may name a load. So after a restart the row still blocks a second run, and the answer is
// `unknown`.
//
// Two commands run with no loan: connecting the units (VW-1280), and continuing a workout
// (VW-1282), see `runCounted`.

import { z } from 'zod';

import { hashInput, type AuditedWrite } from '../actions/execute.js';
import { sha256Hex } from '../host/hash.js';
import type { DashboardControlLevel } from '../config.js';
import { mapSdkError } from '../errors.js';
import { log } from '../logger.js';
import { onLoan } from '../state/loan-scope.js';
import type { ServerState } from '../state/server-state.js';
import { publishCommandEvent } from '../state/ui-action-event.js';
import type { LoanRefusal, WriteLease } from '../state/write-lease.js';
import { bindUnits } from './capture-device-handlers.js';
import { FreshnessSchema, readFreshness, staleReason, type StaleReason } from './freshness.js';
import { controlIncludes } from './control-level.js';
import type { WorkoutDeps } from './workout-sessions.js';

/** What a command did. `refused` promises that nothing was sent to a unit; `failed` does not. */
export type CommandResult =
  | { outcome: 'ok'; result: unknown }
  | { outcome: 'failed'; error: string; message: string; result?: unknown }
  | { outcome: 'refused'; error: string; message: string; result?: unknown };

/** What a screen is told. `unknown` means it may have run, so the screen must not say it did. */
export type CommandReport = { actionId: string } & (
  | (CommandResult & { command: string })
  | { outcome: 'running'; command: string }
  | { outcome: 'unknown' }
);

/** One thing a tap may do. Build it with {@link controlCommand}. */
export interface ControlCommand {
  /** The audit name, and the name the paired-device policy lists. */
  readonly name: `control.${string}`;
  readonly path: `/api/control/${string}`;
  /** The lowest `VMCP_DASHBOARD_CONTROL` level that switches it on. */
  readonly level: Exclude<DashboardControlLevel, 'off' | 'release'>;
  /** Runs as a counted device command and not on a loan. See {@link runCounted}. */
  readonly withoutLoan?: true;
  readonly body: z.ZodType<CommandBody>;
  /** `units` belong to this run's own loan, and are its only way to them. */
  readonly run: (input: Record<string, unknown>, units: WorkoutDeps) => Promise<CommandResult>;
}

type CommandBody = z.infer<z.ZodObject<typeof ENVELOPE>> & Record<string, unknown>;

const ACTION_ID = /^[A-Za-z0-9-]{1,64}$/;
const ENVELOPE = { actionId: z.string().regex(ACTION_ID), freshness: FreshnessSchema };

/**
 * Define a command. `input` holds the fields its body takes beside the id and the freshness;
 * any other field is refused. `run` is called at most once per id, on a loan unless
 * `withoutLoan` is set.
 */
export function controlCommand<S extends z.ZodRawShape>(
  spec: Pick<ControlCommand, 'name' | 'path' | 'level' | 'withoutLoan'> & {
    input: S;
    run: (input: z.infer<z.ZodObject<S>>, units: WorkoutDeps) => Promise<CommandResult>;
  },
): ControlCommand {
  const body = z.strictObject({ ...spec.input, ...ENVELOPE });
  return { ...spec, body, run: spec.run } as unknown as ControlCommand;
}

/** Who sent it: from the pairing on the remote listener, never from the body. */
export type CommandSource = Pick<AuditedWrite, 'surface' | 'deviceId'>;

export type Submission =
  | { kind: 'invalid'; message: string }
  /** The id belongs to another request. That request's result is not given away. */
  | { kind: 'id_reused' }
  | { kind: 'report'; report: CommandReport; replayed: boolean };

interface Run {
  readonly deviceId: string | undefined;
  readonly requestHash: string;
  readonly command: string;
  readonly finished: Promise<CommandReport>;
  /** Set once `finished` has resolved. */
  report?: CommandReport;
}

/** An id older than this many reads `unknown`. Its row still stops it running again. */
const MAX_KEPT_RUNS = 200;

/** Stored on every row in place of a hash of the body, which could be guessed back to a load. */
const COMMAND_INPUT_HASH = sha256Hex('control-command');

export class CommandRunner {
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly state: ServerState,
    private readonly bootId: string,
    private readonly level: DashboardControlLevel,
    private readonly commands: readonly ControlCommand[] = [],
  ) {}

  commandAt(pathname: string): ControlCommand | null {
    return this.commands.find(({ path }) => path === pathname) ?? null;
  }

  /** Run a command, or wait for the run its id already has. A caller who leaves cancels nothing. */
  async submit(
    command: ControlCommand,
    rawBody: unknown,
    source: CommandSource,
  ): Promise<Submission> {
    const parsed = command.body.safeParse(rawBody);
    if (!parsed.success) return { kind: 'invalid', message: parsed.error.message };
    const { actionId } = parsed.data;
    // An app sends its commands here with no web route, which refuses this by itself (VW-1301).
    if (!controlIncludes(this.level, command.level)) {
      const report = { actionId, command: command.name, ...refused('control_off') };
      return { kind: 'report', report, replayed: false };
    }
    const requestHash = hashInput({ command: command.name, body: rawBody });
    const earlier = this.runs.get(actionId);
    if (earlier === undefined) {
      const run = this.start(command, parsed.data, source, requestHash);
      return { kind: 'report', report: await run.finished, replayed: false };
    }
    if (earlier.deviceId !== source.deviceId || earlier.requestHash !== requestHash) {
      return { kind: 'id_reused' };
    }
    return { kind: 'report', report: await earlier.finished, replayed: true };
  }

  /** One command's result, for the caller that sent it. Anyone else reads `unknown`. */
  lookup(actionId: string, { deviceId }: Pick<CommandSource, 'deviceId'>): CommandReport {
    const run = this.runs.get(actionId);
    if (run === undefined || run.deviceId !== deviceId) return { actionId, outcome: 'unknown' };
    return run.report ?? { actionId, command: run.command, outcome: 'running' };
  }

  /** Remember the id before the first wait, so a second request can only find this run. */
  private start(
    command: ControlCommand,
    body: CommandBody,
    source: CommandSource,
    requestHash: string,
  ): Run {
    const finished = this.claimRunComplete(command, body, source);
    const run: Run = { deviceId: source.deviceId, requestHash, command: command.name, finished };
    this.runs.set(body.actionId, run);
    void finished.then((report) => {
      run.report = report;
      this.tellCoach(command, body, source, report);
    });
    const [oldest] = this.runs.keys();
    if (this.runs.size > MAX_KEPT_RUNS && oldest !== undefined) this.runs.delete(oldest);
    return run;
  }

  private async claimRunComplete(
    command: ControlCommand,
    body: CommandBody,
    source: CommandSource,
  ): Promise<CommandReport> {
    const { actionId } = body;
    const claim = await this.claim(command.name, actionId, source);
    // An earlier boot, or another action, has this id. Never run it: it may have run already.
    if (claim === 'taken') return { actionId, outcome: 'unknown' };
    const result =
      claim === 'failed' ? refused('not_recorded') : await this.runIfFresh(command, body);
    if (claim === 'claimed') await this.complete(actionId, result);
    return { actionId, command: command.name, ...result };
  }

  /** Called once per run, so a repeat adds no event. A refusal sent nothing, so it has none. */
  private tellCoach(
    { name }: ControlCommand,
    { freshness }: CommandBody,
    { surface }: CommandSource,
    { outcome }: CommandReport,
  ): void {
    if (outcome !== 'ok' && outcome !== 'failed') return;
    publishCommandEvent(this.state.channels, () => ({
      action: name,
      surface,
      // The session open now, or the one this command ended.
      sessionId: this.readFreshness().sessionId ?? freshness.sessionId ?? undefined,
      confirmed: outcome === 'ok',
    }));
  }

  private async claim(
    actionName: string,
    actionId: string,
    source: CommandSource,
  ): Promise<'claimed' | 'taken' | 'failed'> {
    try {
      const { sessionId } = this.readFreshness();
      const claim = await this.state.store.claimUiAction({
        actionId,
        actionName,
        actor: 'user',
        surface: source.surface,
        ...(source.deviceId === undefined ? {} : { deviceId: source.deviceId }),
        ...(sessionId === null ? {} : { sessionId }),
        inputHash: COMMAND_INPUT_HASH,
        createdAt: new Date().toISOString(),
      });
      return claim.kind;
    } catch (err) {
      log.warn(`control: ${actionName} was not run, because it could not be recorded`, err);
      return 'failed';
    }
  }

  /** The command has finished whatever happens here, so a failure is only logged. */
  private async complete(actionId: string, outcome: CommandResult): Promise<void> {
    try {
      await this.state.store.completeUiAction({
        actionId,
        ...(outcome.outcome === 'ok'
          ? { resultStatus: 'ok' }
          : { resultStatus: 'error', resultCode: outcome.error }),
        result: null,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      log.warn('control: a command ran, but completing its record failed', err);
    }
  }

  /** Nothing waits between the freshness check and the start, so the state cannot move between. */
  private async runIfFresh(
    command: ControlCommand,
    { actionId: _id, freshness, ...input }: CommandBody,
  ): Promise<CommandResult> {
    const stale = staleReason(freshness, this.readFreshness());
    if (stale !== null) return refused(stale);
    return command.withoutLoan === true
      ? runCounted(this.state, command.name, bodyOf(command, input))
      : runLent(this.state, command.name, bodyOf(command, input));
  }

  private readFreshness() {
    return readFreshness(this.state.slots.values(), this.bootId, Date.now());
  }
}

type Body = (units: WorkoutDeps) => Promise<CommandResult>;

/** Out here, where there is no state to see except the units it is handed. */
const bodyOf =
  (command: ControlCommand, input: Record<string, unknown>): Body =>
  (units) =>
    command.run(input, units);

/**
 * Run `body` on a loan of the units. A spoken change takes this path too (VW-1263). The units it is
 * handed are its only way to them, so `body` must not close over `state`.
 */
export async function runLent(
  state: ServerState,
  name: string,
  body: Body,
): Promise<CommandResult> {
  const { lease, slots } = state;
  const loan = await lease
    .borrow((own) => runSafely(onLoan(state, own), body))
    .catch((err: unknown) => {
      log.warn(`control: ${name} did not finish, so its loan was ended`, err);
      return { ok: true as const, value: failedBy(err) };
    });
  if (loan.ok) return loan.value;
  if (loan.reason === 'command_in_flight') return refused(busyWith(lease));
  const isSetOpen = [...slots.values()].some(({ live }) => live.set !== undefined);
  return refused(loan.reason === 'engaged' && isSetOpen ? 'set_open' : loan.reason);
}

/** The command a refusal names, because it can take minutes. */
export const CONNECT_COMMAND = 'control.connect';

const busyWith = (lease: WriteLease): RefusalCode =>
  lease.commands.isRunning(CONNECT_COMMAND) ? 'connecting' : 'command_in_flight';

/**
 * Run `body` as a device command, the way a coach's own is counted (VW-1280). A loan ends after
 * 20 seconds and needs every unit to read unloaded; a connect waits longer than that for the
 * lifter, and a unit that has just connected has not reported. While it runs, every loan is
 * refused. A release takes none, so it still works.
 *
 * It asks for all that a loan does, except that the cables are slack: neither command sends a
 * load, and a workout is continued while the load from before the restart is still on.
 */
async function runCounted(state: ServerState, name: string, body: Body): Promise<CommandResult> {
  const { lease, slots } = state;
  if (lease.isTransferring()) return refused('transferring');
  if (lease.isAppLeft()) return refused('app_left');
  if (lease.isLent()) return refused('already_lent');
  if (lease.commands.isBusy()) return refused(busyWith(lease));
  // A set on a unit that has dropped its link must not keep that unit from coming back.
  const isSetOpen = [...slots.values()].some(
    ({ client, live }) => client.isConnected && live.set !== undefined,
  );
  if (isSetOpen) return refused('set_open');
  return lease.commands.run(() => runSafely(state, body), name);
}

/** A throw may come after a write, so it is `failed`, and keeps its code (`LEASE_LOST`). */
async function runSafely(state: ServerState, body: Body): Promise<CommandResult> {
  try {
    const result = await body(bindUnits(state));
    if (result.outcome !== 'ok' || !state.lease.isLoanOver()) return result;
    const message = 'Another client took the units, so this is not confirmed.';
    return { outcome: 'failed', error: 'LEASE_LOST', message, result: result.result };
  } catch (err) {
    return failedBy(err);
  }
}

function failedBy(err: unknown): CommandResult {
  const { code, message } = mapSdkError(err);
  return { outcome: 'failed', error: code, message };
}

type RefusalCode =
  | StaleReason
  | LoanRefusal
  | 'control_off'
  | 'not_recorded'
  | 'set_open'
  | 'connecting';

const REFUSALS: Readonly<Record<RefusalCode, string>> = {
  server_restarted: 'the server restarted since this screen was drawn; read the snapshot again',
  session_changed: 'the session changed since this screen was drawn; read the snapshot again',
  exercise_changed: 'the exercise changed since this screen was drawn; read the snapshot again',
  set_changed: 'a set closed since this screen was drawn; read the snapshot again',
  screen_too_old: 'this screen is too old to act on; read the snapshot again',
  set_open: 'Finish the set first.',
  control_off: 'this command is switched off',
  engaged: 'a cable may be loaded',
  transferring: 'the units are being handed to another coach session',
  command_in_flight: 'the coach is changing something',
  already_lent: 'another change is still running',
  app_left: 'The app was left. Check the units, then try again.',
  connecting: 'The units are still connecting. Wait for that to finish, then try again.',
  not_recorded: 'the command could not be recorded, so it was not run',
};

function refused(error: RefusalCode): Extract<CommandResult, { outcome: 'refused' }> {
  return { outcome: 'refused', error, message: REFUSALS[error] };
}
