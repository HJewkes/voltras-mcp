// What the process was started with, a host file (see `ids.ts`). A phone has no environment, so
// there `environment` is empty and every setting keeps its default.

import { homedir } from 'node:os';

/** Settings by name. Not `NodeJS.ProcessEnv`, to which an app's tools add names of their own. */
export type Environment = Record<string, string | undefined>;

export function environment(): Environment {
  return process.env;
}

/** The folder that files go under when no setting names another. */
export function homeFolder(): string {
  return homedir();
}
