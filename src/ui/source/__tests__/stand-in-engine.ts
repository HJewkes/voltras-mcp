import { ActionRefusedError, type ActionResponse } from '../../../dashboard/spa/api-client.js';
import type { CommandReply } from '../send-once.js';

/** What becomes of an answer on its way back. The command has run either way. */
export type Delivery = 'arrives' | 'is cut off' | 'never comes';

/** Stands in for whatever runs the commands, and counts what reaches it. */
export class StandInEngine {
  /** Every command and rest tap that reached it, as `name actionId`. */
  readonly ran: string[] = [];
  readonly asked: string[] = [];
  releases = 0;
  delivery: Delivery = 'arrives';
  reply: CommandReply = { outcome: 'ok', result: { lbs: 20 } };
  /** What each question about a result is told, the last one over and over. `null` is no answer. */
  results: (CommandReply | null)[] = [{ outcome: 'unknown' }];

  run(name: string, actionId: string, signal?: AbortSignal): Promise<CommandReply> {
    this.ran.push(`${name} ${actionId}`);
    return this.deliver(this.reply, this.delivery, signal);
  }

  ask(actionId: string, signal?: AbortSignal): Promise<CommandReply> {
    this.asked.push(actionId);
    const result = this.results[Math.min(this.asked.length, this.results.length) - 1] ?? null;
    if (result === null) return Promise.reject(new Error('cut off'));
    return this.deliver(result, 'arrives', signal);
  }

  release(signal?: AbortSignal): Promise<unknown> {
    this.releases += 1;
    return this.deliver({ ok: true, sides: [] }, this.delivery, signal);
  }

  read(path: string): Promise<unknown> {
    return Promise.resolve({ path });
  }

  /** Nothing is at `/api/nothing`. */
  find(path: string): Promise<unknown> {
    return path === '/api/nothing' ? Promise.resolve(null) : this.read(path);
  }

  /** Refuses the action `refused`, with its own code. */
  act(name: string, input: unknown): Promise<ActionResponse<unknown>> {
    this.ran.push(`${name} ${JSON.stringify(input)}`);
    if (name === 'refused') {
      const why = { code: 'set_gone', result: null, status: 400, actionId: 'a' };
      return Promise.reject(new ActionRefusedError(why));
    }
    return Promise.resolve({ ok: true, action: name, actionId: 'a', replayed: false, result: 1 });
  }

  /** Like a real request: a cancelled one ends, whatever the other side does. */
  private deliver<T>(answer: T, delivery: Delivery, signal?: AbortSignal): Promise<T> {
    if (delivery === 'arrives') return Promise.resolve(answer);
    if (delivery === 'is cut off') return Promise.reject(new Error('cut off'));
    return new Promise((_resolve, reject) =>
      signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  }
}
