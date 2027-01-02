// Another program can leave a `.git` in the shared temp directory (VW-1257). Code that refuses to
// write inside a git work tree then refuses every directory a test makes there.

import type * as Fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';

/**
 * `node:fs` for a test's `vi.mock`, blind to a `.git` in the temp directory or above it. One that a
 * test puts in a directory of its own is still found. Takes the real module, because importing it
 * here would ask for the mock.
 */
export function hideGitAboveTmp(fs: typeof Fs): typeof Fs {
  const tmp = [resolve(tmpdir()), fs.realpathSync(tmpdir())];
  const isHidden = (path: string): boolean =>
    basename(path) === '.git' && tmp.some((dir) => holds(dirname(resolve(path)), dir));
  return { ...fs, existsSync: (path) => !isHidden(String(path)) && fs.existsSync(path) };
}

/** Whether `dir` is `parent` or somewhere inside it. */
function holds(parent: string, dir: string): boolean {
  return !relative(parent, dir).startsWith('..');
}
