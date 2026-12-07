// Start the session journal for this process (VW-1059) and connect its tees:
// the live-signal hub for the frame tap, the base channel publisher for pushes,
// and `state.journal` for the tool-call wrap. Closes on process exit, which
// flushes the last second of lines on a clean shutdown.
//
// A journal that cannot start is logged and skipped. The server runs the same
// without it.

import { log } from '../logger.js';
import type { McpChannelPublisher } from './channel-publisher.js';
import { openJournalFile, pruneJournals } from './journal-files.js';
import type { ServerState } from './server-state.js';
import { SessionJournal, type JournalSink } from './session-journal.js';

function openSink(dir: string, now: Date): JournalSink | undefined {
  try {
    const { path, sink } = openJournalFile(dir, now, process.pid);
    log.info(`session journal: ${path}`);
    return sink;
  } catch (err) {
    log.warn('session journal not started', err);
    return undefined;
  }
}

function prune(dir: string, retentionDays: number, now: Date): void {
  try {
    const removed = pruneJournals(dir, retentionDays, now);
    if (removed.length > 0) log.info(`session journal: removed ${removed.length} old file(s)`);
  } catch (err) {
    log.warn('session journal: pruning failed', err);
  }
}

export function startSessionJournal(
  state: ServerState,
  channels: McpChannelPublisher,
): SessionJournal | undefined {
  const config = state.config.journal;
  if (!config.enabled) return undefined;
  const now = new Date();
  const sink = openSink(config.dir, now);
  if (sink === undefined) return undefined;
  prune(config.dir, config.retentionDays, now);
  const journal = new SessionJournal({
    sink,
    header: { adapter: state.config.adapter, retentionDays: config.retentionDays },
  });
  state.journal = journal;
  state.liveSignals?.subscribe((event) => journal.signal(event));
  channels.setTap((event) => journal.push(event));
  process.once('exit', () => journal.close());
  return journal;
}
