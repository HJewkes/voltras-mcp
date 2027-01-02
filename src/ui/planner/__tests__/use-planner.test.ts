// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PlannerSource } from '../source.js';
import type { AnswerResult, PlannerAnswer, PlannerQuery } from '../types.js';
import {
  PlannerProvider,
  usePlanner,
  usePlannerSend,
  type PlannerLook,
  type PlannerSend,
} from '../use-planner.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Settle = { give: (view: string) => void; fail: () => void };
const WEIGH_IN: PlannerAnswer = { kind: 'weigh_in', lbs: 180 };

let root: Root;
let reads: Settle[];
let changed: () => void;
let look: PlannerLook<unknown>;
let sender: PlannerSend;
let results: AnswerResult[];
const answer = vi.fn();
let source: PlannerSource;

function Probe({ query }: { query: PlannerQuery }): null {
  look = usePlanner(query);
  sender = usePlannerSend();
  return null;
}
const show = (query: PlannerQuery): Promise<void> =>
  act(async () =>
    root.render(
      createElement(PlannerProvider, { source, children: createElement(Probe, { query }) }),
    ),
  );
const block = (blockId: string): PlannerQuery => ({ page: 'block', blockId });

beforeEach(() => {
  reads = [];
  results = [];
  answer.mockReset().mockImplementation(async () => results.shift() ?? { outcome: 'done' });
  const read = () =>
    new Promise((resolve, reject) => {
      reads.push({
        give: (view) => resolve({ kind: 'found', view }),
        fail: () => reject(new Error()),
      });
    });
  const subscribe = (listener: () => void) => {
    changed = listener;
    return () => undefined;
  };
  source = { read, subscribe, answer } as unknown as PlannerSource;
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(async () => root.unmount()));

it('reads again after a change, and keeps the old view until then', async () => {
  await show(block('a'));
  expect(look).toEqual({ kind: 'loading' });
  await act(async () => reads[0]!.give('one'));
  await act(async () => changed());
  expect(look).toEqual({ kind: 'found', view: 'one' });
  await act(async () => reads[1]!.give('two'));
  expect(look).toEqual({ kind: 'found', view: 'two' });
});

it('never shows a late read under another question', async () => {
  await show(block('a'));
  await show(block('b'));
  await act(async () => reads[0]!.give('a late'));
  expect(look).toEqual({ kind: 'loading' });
  await act(async () => reads[1]!.give('b'));
  expect(look).toEqual({ kind: 'found', view: 'b' });
});

it('can try a failed read again', async () => {
  await show(block('a'));
  await act(async () => reads[0]!.fail());
  await act(async () => look.kind === 'failed' && look.retry());
  await act(async () => reads[1]!.give('one'));
  expect(look).toEqual({ kind: 'found', view: 'one' });
});

it('sends a double tap once', async () => {
  await show(block('a'));
  await act(async () => void (await Promise.all([sender.send(WEIGH_IN), sender.send(WEIGH_IN)])));
  await act(async () => void (await sender.send(WEIGH_IN)));
  expect(answer).toHaveBeenCalledTimes(2);
  expect(answer.mock.calls[0]![1]).not.toBe(answer.mock.calls[1]![1]);
});

it('retries an answer that may have been saved under the same id', async () => {
  await show(block('a'));
  answer.mockRejectedValueOnce(new Error('lost'));
  await act(async () => void (await sender.send(WEIGH_IN)));
  expect(sender.state).toEqual({ kind: 'unknown' });
  await act(async () => void (await sender.retry()));
  expect(sender.state).toEqual({ kind: 'idle' });
  expect(answer.mock.calls[1]).toEqual(answer.mock.calls[0]);
});

it('keeps why an answer was refused', async () => {
  const why = { code: 'no', text: 'No.', numbers: {} } as never;
  results = [{ outcome: 'refused', why }];
  await show(block('a'));
  await act(async () => void (await sender.send(WEIGH_IN)));
  expect(sender.state).toEqual({ kind: 'refused', why });
});
