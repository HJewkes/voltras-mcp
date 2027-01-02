// The server's log: one JSON line an event, on stderr (VW-1304). An event holds ids, counts, sizes
// and fixed words. Never put a body, label, code, key, login or host name in one.

import { type VersionLogEvent } from './versions/version-store.js';

export type CopyKind = 'nightly' | 'nas';

export type ServerLogEvent =
  | VersionLogEvent
  | { readonly event: 'listening'; readonly port: number }
  | { readonly event: 'stopped' }
  | {
      readonly event: 'request';
      readonly route: string;
      readonly status: number;
      readonly deviceId: string | null;
      readonly receivedBytes: number;
      readonly sentBytes: number;
    }
  /** The proxy in front is set up wrongly, or something else reached the port. */
  | { readonly event: 'proxy_refused'; readonly check: string }
  | {
      readonly event: 'copy_made';
      readonly copy: CopyKind;
      readonly versions: number;
      readonly bytes: number;
    }
  | { readonly event: 'first_copy_expired'; readonly count: number }
  | { readonly event: 'old_copies_removed'; readonly count: number }
  | { readonly event: 'copy_failed'; readonly copy: CopyKind; readonly error: string }
  | { readonly event: 'device_paired'; readonly deviceId: string }
  /** `error` is the kind of error and its code, not its message, which could quote anything. */
  | { readonly event: 'request_failed'; readonly route: string; readonly error: string };

export type ServerLog = (event: ServerLogEvent) => void;

export function writeLogLine(event: ServerLogEvent): void {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

/** Names an error without its message. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  const parts = [error.name, code, errcode];
  return parts.filter((part) => typeof part === 'string' || typeof part === 'number').join(' ');
}
