// What an open screen hears, and in what order (VW-1301), with no web server.
//
// MUTATION CONTROL: `live-feed.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { LiveSignalHub, type LiveSignalEvent } from '../../state/live-signal.js';
import { openLiveFeed } from '../live-feed.js';

const signal = (type: LiveSignalEvent['type'], data: object = {}) =>
  ({ type, data: { slot: 'left', ...data } }) as LiveSignalEvent;

/** Every wait in a snapshot of an empty state ends within one turn of the event loop. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function openFeed(liveSignals?: LiveSignalHub) {
  const heard: { event: string; data: unknown }[] = [];
  const state = { slots: new Map(), store: {}, ...(liveSignals && { liveSignals }) };
  const close = openLiveFeed(state, (event, data) => heard.push({ event, data }));
  return { heard, close, names: () => heard.map(({ event }) => event) };
}

describe('openLiveFeed', () => {
  it('sends a snapshot at once, with or without a hub', async () => {
    const feeds = [openFeed(), openFeed(new LiveSignalHub())];
    await settle();
    for (const { names } of feeds) expect(names()).toEqual(['snapshot']);
  });

  it('passes each signal on unchanged', async () => {
    const hub = new LiveSignalHub();
    const { heard } = openFeed(hub);
    await settle();
    const phase = signal('phase', { t: 1000, phase: 'con' });
    hub.emit(phase);
    expect(heard.at(-1)).toEqual({ event: 'phase', data: phase.data });
  });

  it.each(['set', 'rest', 'stopping'] as const)('follows a %s with a snapshot', async (type) => {
    const hub = new LiveSignalHub();
    const { names } = openFeed(hub);
    await settle();
    hub.emit(signal(type));
    await settle();
    expect(names()).toEqual(['snapshot', type, 'snapshot']);
  });

  it('follows no other signal with a snapshot', async () => {
    const hub = new LiveSignalHub();
    const { names } = openFeed(hub);
    await settle();
    hub.emit(signal('phase'));
    hub.emit(signal('rep'));
    await settle();
    expect(names()).toEqual(['snapshot', 'phase', 'rep']);
  });

  it('numbers its snapshots in the order it sends them', async () => {
    const hub = new LiveSignalHub();
    const { heard } = openFeed(hub);
    hub.emit(signal('set'));
    hub.emit(signal('rest'));
    await settle();
    const revs = heard
      .filter(({ event }) => event === 'snapshot')
      .map(({ data }) => (data as { rev: number }).rev);
    expect(revs).toHaveLength(3);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
  });

  it('hears nothing more once closed', async () => {
    const hub = new LiveSignalHub();
    const { names, close } = openFeed(hub);
    await settle();
    close();
    hub.emit(signal('set'));
    await settle();
    expect(names()).toEqual(['snapshot']);
    expect(hub.subscriberCount).toBe(0);
  });
});
