// What a screen hears while it is open, in order: a snapshot at once, every live signal as it
// comes, and a fresh snapshot after each change of structure. How it is carried is the
// caller's: the web server writes each event to an SSE response.

import type { LiveSignalHub } from '../state/live-signal.js';
import { buildSnapshotWithRev, type SnapshotState } from './snapshot-builder.js';

export interface LiveFeedState extends SnapshotState {
  /** Without a hub the feed is the first snapshot and nothing after it. */
  liveSignals?: LiveSignalHub;
}

export type SendFeedEvent = (event: string, data: unknown) => void;

/** Start one screen's feed. Returns what ends it. */
export function openLiveFeed(state: LiveFeedState, send: SendFeedEvent): () => void {
  // VW-70: replay the current authoritative snapshot immediately on connect so a
  // late-joining or reconnecting client catches up on the active set AND the
  // session's completed sets without waiting for the next `set` boundary — the
  // feed has no event backlog, so without this a client that connects between
  // sets sees no structure until the next set starts.
  pushSnapshot(state, send);
  const unsubscribe = state.liveSignals?.subscribe((event) => {
    // Verbatim forwarder. The originating slot (VW-48) is already a field ON
    // the payload — stamped by `LiveSignalEmitter` — so there is nothing to
    // merge here, and no way for a future signal field to go missing because
    // someone forgot to add it to a per-event-type merge. Additive for existing
    // single-Voltra clients (`live-stream.ts`), which JSON.parse the body and
    // simply ignore the extra `slot` key; a dual-aware client demuxes on it.
    send(event.type, event.data);
    // A set lifecycle boundary is a structural transition: push the fresh
    // snapshot so the client updates structure without waiting for the poll.
    if (event.type === 'set' || event.type === 'rest' || event.type === 'stopping') {
      pushSnapshot(state, send);
    }
  });
  return () => unsubscribe?.();
}

/**
 * Fire-and-forget a `snapshot` event. `buildSnapshotWithRev` is async (the
 * VW-275 setup-card lookup), but the feed itself is not — opening it returns
 * immediately and this event goes out whenever the snapshot resolves, same as
 * any other out-of-band push.
 */
function pushSnapshot(state: LiveFeedState, send: SendFeedEvent): void {
  void buildSnapshotWithRev(state).then((snapshot) => send('snapshot', snapshot));
}
