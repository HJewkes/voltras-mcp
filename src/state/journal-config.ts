// Session journal settings (VW-1059), read once at startup by `loadConfig`.
//
//   - VMCP_JOURNAL                — 'on' | 'off', default 'on'.
//   - VMCP_JOURNAL_DIR            — default ~/.voltras/journal.
//   - VMCP_JOURNAL_RETENTION_DAYS — whole days, at least 1, default 90.
//
// Under the mock adapter the journal runs only when VMCP_JOURNAL_DIR names a
// directory, so tests, captures and previews never write the real journal.

import type { Environment } from '../host/environment.js';

export interface JournalConfig {
  readonly enabled: boolean;
  readonly dir: string;
  readonly retentionDays: number;
}

export const DEFAULT_JOURNAL_RETENTION_DAYS = 90;

function parseRetentionDays(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_JOURNAL_RETENTION_DAYS;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(
      `Invalid VMCP_JOURNAL_RETENTION_DAYS="${raw}". Must be a whole number of days, 1 or more.`,
    );
  }
  return days;
}

export function loadJournalConfig(
  env: Environment,
  adapter: 'mock' | 'node',
  home: string,
): JournalConfig {
  const flag = env.VMCP_JOURNAL ?? 'on';
  if (flag !== 'on' && flag !== 'off') {
    throw new Error(`Invalid VMCP_JOURNAL="${flag}". Must be "off" or "on".`);
  }
  const explicitDir = env.VMCP_JOURNAL_DIR;
  const enabled = flag === 'on' && (adapter === 'node' || explicitDir !== undefined);
  return Object.freeze({
    enabled,
    dir: explicitDir ?? `${home}/.voltras/journal`,
    retentionDays: parseRetentionDays(env.VMCP_JOURNAL_RETENTION_DAYS),
  });
}
