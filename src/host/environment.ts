// What the process was started with, a host file (see `ids.ts`). A phone has no environment, so
// there `environment` is empty and every setting keeps its default.

import { homedir } from 'node:os';

export function environment(): Record<string, string | undefined> {
  return process.env;
}

/** The folder that files go under when no setting names another. */
export function homeFolder(): string {
  return homedir();
}
