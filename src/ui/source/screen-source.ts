// The one way a screen reaches the units, the plan and the history (VW-1301).
//
// A screen does not know what is behind it: the web dashboard puts HTTP there, and the phone app
// will put the engine itself there. So nothing in this folder may name a browser global.

import type { ActionResponse } from '../../dashboard/spa/api-client.js';
import type {
  LiveCoachLineSignal,
  LiveIsometricResultSignal,
  LiveIsometricSignal,
  LivePhaseFlip,
  LivePhaseSignal,
  LiveRepSignal,
  LiveSetSignal,
} from '../../state/live-signal.js';

/** What a tap came to. `unknown` means it may have run, so it is never shown as done. */
export type CommandAnswer =
  | { outcome: 'ok'; result: unknown }
  | { outcome: 'refused' | 'failed'; error: string; result?: unknown }
  | { outcome: 'unknown' };

/** Something a tap does to the units or the workout. */
export interface ControlCommand {
  kind: 'control';
  name: string;
  /** What the command takes, with the freshness of the screen it was tapped on. */
  fields: Record<string, unknown>;
  /** One id for each tap. A lost answer is asked for by it. */
  actionId: string;
  /** How long to ask for a lost answer, for a command that takes longer than the others. */
  askForMs?: number;
}

/** A tap on the running rest. Its answer cannot be asked for later, so a lost one is `unknown`. */
export interface RestCommand {
  kind: 'rest';
  name: 'extend' | 'skip';
  fields: { restId: string; skipped: boolean };
  actionId: string;
}

export type ScreenCommand = ControlCommand | RestCommand;

/** What a screen hears as it happens. Each is called with the event's own data. */
export interface LiveHandlers<Snapshot> {
  phase(signal: LivePhaseSignal): void;
  phaseflip(signal: LivePhaseFlip): void;
  rep(signal: LiveRepSignal): void;
  set(signal: LiveSetSignal): void;
  isometric(signal: LiveIsometricSignal): void;
  isometric_result(signal: LiveIsometricResultSignal): void;
  coach_line(signal: LiveCoachLineSignal): void;
  snapshot(snapshot: Snapshot): void;
  /** Nothing happened, and the source is still there. */
  hb(): void;
  /** The source stopped. It comes back on its own. */
  lost(): void;
}

/** `actionId` is for a caller that tries the same answer again. */
export type SaveAction = <T = unknown>(
  name: string,
  input: unknown,
  meta?: { actionId?: string; flowId?: string; flowStep?: string },
) => Promise<ActionResponse<T>>;

export interface ScreenSource<Snapshot> {
  /** The state of everything now. Rejects when it cannot be read. */
  snapshot(signal?: AbortSignal): Promise<Snapshot>;
  /** Returns what stops it, or null where there are no live events and a screen has to poll. */
  listen(handlers: LiveHandlers<Snapshot>): (() => void) | null;
  /** Send a command once. A lost answer is `unknown`, and is never a second send. Never rejects. */
  send(command: ScreenCommand): Promise<CommandAnswer>;
  /** What became of a control command sent earlier, by its id. Sends nothing. Never rejects. */
  lookUp(actionId: string, askForMs?: number): Promise<CommandAnswer>;
  /**
   * Take the load off every unit. It goes out at once: it never waits for a command, a lookup or a
   * snapshot. Resolves to the answer as it came, and rejects when that is lost or is a refusal.
   */
  release(signal: AbortSignal): Promise<unknown>;
  /** Read one of the dashboard's `/api/` paths. Rejects when it cannot be read. */
  read<T>(path: string, signal?: AbortSignal): Promise<T>;
  /** The same for a path that may hold nothing, which is null and not a failure. */
  find<T>(path: string): Promise<T | null>;
  /** Save one answer about the plan or the history. Throws `ActionRefusedError` when refused. */
  act: SaveAction;
}
