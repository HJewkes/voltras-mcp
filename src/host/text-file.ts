// Small text files kept between runs, a host file (see `ids.ts`).

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Undefined when there is no such file. Throws on any other failure. */
export function readTextFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (err: unknown) {
    if ((err as { code?: string } | null)?.code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Replaces the whole file or leaves the old one. Creates the folder when it is missing. */
export function replaceTextFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

export interface TextLog {
  readonly path: string;
  append(text: string): void;
}

/** A file that only grows. Creates the folder now, and the file with the first text. */
export function openTextLog(folder: string, name: string): TextLog {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  return { path, append: (text) => appendFileSync(path, text) };
}
