// What every source has to do (VW-1301). A new one runs this with its own way to reach the engine.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ControlCommand, LiveHandlers, RestCommand, ScreenSource } from '../screen-source.js';
import { StandInEngine } from './stand-in-engine.js';

export interface SourceUnderTest {
  source: ScreenSource<unknown>;
  /** Have the other side say something. */
  emit(type: keyof LiveHandlers<unknown>, data?: unknown): void;
}

const LOAD: ControlCommand = {
  kind: 'control',
  name: 'step-load',
  fields: { deltaLbs: 5 },
  actionId: 'tap-1',
};
const SKIP: RestCommand = {
  kind: 'rest',
  name: 'skip',
  fields: { restId: 'set-1', skipped: false },
  actionId: 'tap-2',
};
const LONG_ENOUGH_MS = 120_000;
const UNKNOWN = { outcome: 'unknown' };

const noHandlers = (): LiveHandlers<unknown> => ({
  phase: vi.fn(),
  phaseflip: vi.fn(),
  rep: vi.fn(),
  set: vi.fn(),
  isometric: vi.fn(),
  isometric_result: vi.fn(),
  coach_line: vi.fn(),
  snapshot: vi.fn(),
  hb: vi.fn(),
  lost: vi.fn(),
});

export function describeScreenSource(
  name: string,
  connect: (engine: StandInEngine) => SourceUnderTest,
): void {
  describe(`${name}, as a screen source`, () => {
    let engine: StandInEngine;
    let source: ScreenSource<unknown>;
    let emit: SourceUnderTest['emit'];

    beforeEach(() => {
      vi.useFakeTimers();
      engine = new StandInEngine();
      ({ source, emit } = connect(engine));
    });
    afterEach(() => vi.useRealTimers());

    /** The answer once every wait and question is over. */
    const settled = async <T>(answer: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);
      return answer;
    };

    it.each([
      [{ outcome: 'ok', result: { lbs: 20 } }],
      [{ outcome: 'failed', error: 'half_moved', result: { endedAt: 1 } }],
      [{ outcome: 'refused', error: 'set_open' }],
    ] as const)('hands a command over and brings back its answer: %o', async (reply) => {
      engine.reply = reply;
      expect(await settled(source.send(LOAD))).toEqual(reply);
      expect(engine.ran).toEqual(['step-load tap-1']);
      expect(engine.asked).toEqual([]);
    });

    describe.each(['is cut off', 'never comes'] as const)('when the answer %s', (delivery) => {
      beforeEach(() => {
        engine.delivery = delivery;
      });

      it('says unknown when nobody can tell, and never sends the command twice', async () => {
        engine.results = [null];
        expect(await settled(source.send(LOAD))).toEqual(UNKNOWN);
        expect(engine.ran).toEqual(['step-load tap-1']);
        expect(new Set(engine.asked)).toEqual(new Set(['tap-1']));
      });

      it('finds the answer by asking, and never sends the command twice', async () => {
        engine.results = [null, { outcome: 'running' }, { outcome: 'ok', result: 1 }];
        expect(await settled(source.send(LOAD))).toEqual({ outcome: 'ok', result: 1 });
        expect(engine.ran).toEqual(['step-load tap-1']);
        expect(engine.asked).toHaveLength(3);
      });

      it('releases once, and does not say it worked', async () => {
        const gaveUp = new AbortController();
        const released = source.release(gaveUp.signal).then(
          () => 'released',
          () => 'not confirmed',
        );
        setTimeout(() => gaveUp.abort(), 3000);
        expect(await settled(released)).toBe('not confirmed');
        expect(engine.releases).toBe(1);
      });
    });

    it('says unknown for a rest tap that was cut off, without asking or sending again', async () => {
      engine.delivery = 'is cut off';
      expect(await settled(source.send(SKIP))).toEqual(UNKNOWN);
      expect(engine.ran).toEqual(['skip tap-2']);
      expect(engine.asked).toEqual([]);
    });

    it('asks for as long as the command says', async () => {
      engine.delivery = 'is cut off';
      engine.results = [null];
      await settled(source.send({ ...LOAD, askForMs: 60_000 }));
      expect(engine.asked).toHaveLength(60);
    });

    it('looks a command up without sending anything', async () => {
      engine.results = [{ outcome: 'refused', error: 'set_open' }];
      expect(await settled(source.lookUp('tap-0'))).toEqual(engine.results[0]);
      expect(engine.ran).toEqual([]);
    });

    it('releases while a command and a lookup are still out', async () => {
      engine.delivery = 'never comes';
      engine.results = [null];
      void source.send(LOAD);
      void source.lookUp('tap-0');
      await vi.advanceTimersByTimeAsync(0);
      engine.delivery = 'arrives';
      const answer = source.release(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.releases).toBe(1);
      expect(await answer).toEqual({ ok: true, sides: [] });
    });

    it('reads a path and the snapshot', async () => {
      expect(await source.read('/api/todays-workout')).toEqual({ path: '/api/todays-workout' });
      expect(await source.snapshot()).toEqual({ path: '/api/snapshot' });
    });

    it('finds what a path holds, and null where it holds nothing', async () => {
      expect(await source.find('/api/session-summary/s1')).toEqual({
        path: '/api/session-summary/s1',
      });
      expect(await source.find('/api/nothing')).toBeNull();
    });

    it('saves an answer, and says why one was refused', async () => {
      expect(await source.act('set.report_effort', { rir: 2 })).toMatchObject({ result: 1 });
      expect(engine.ran).toEqual(['set.report_effort {"rir":2}']);
      await expect(source.act('refused', {})).rejects.toMatchObject({ code: 'set_gone' });
    });

    it('passes on what happens, until it is stopped', () => {
      const handlers = noHandlers();
      const stop = source.listen(handlers);
      const line = { text: 'Two more', source: 'speak', occurredAt: 1 };
      emit('coach_line', line);
      emit('snapshot', { session: null });
      emit('hb');
      emit('lost');
      stop?.();
      emit('coach_line', line);
      expect(handlers.coach_line).toHaveBeenCalledExactlyOnceWith(line);
      expect(handlers.snapshot).toHaveBeenCalledExactlyOnceWith({ session: null });
      expect(handlers.hb).toHaveBeenCalledOnce();
      expect(handlers.lost).toHaveBeenCalledOnce();
      expect(handlers.rep).not.toHaveBeenCalled();
    });
  });
}
