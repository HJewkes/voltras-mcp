import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { type PushReply } from '../../../../../src/sync/protocol.js';
import { bundleScript } from '../../__tests__/bundle.js';
import { openVersionsDatabase } from '../database.js';
import { createVersionStore } from '../version-store.js';

const WRITER = fileURLToPath(new URL('./writer-process.ts', import.meta.url));
const PUSHES_EACH = 60;
const TIMEOUT_MS = 60_000;

let folder: string;
let children: ChildProcess[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sync-writers-'));
  children = [];
});

afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(folder, { recursive: true, force: true });
});

it(
  'keeps every version when two processes make the file and write to it at once',
  async () => {
    const script = await bundleScript(WRITER, folder);
    const file = join(folder, 'sync.sqlite');
    const writers = ['ipad', 'mac'].map((name) => {
      const args = [script, file, name, String(PUSHES_EACH)];
      const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'inherit'] });
      children.push(child);
      return child;
    });
    await Promise.all(writers.map((child) => once(child.stdout, 'data')));
    const outputs = writers.map((child) => text(child.stdout));
    for (const child of writers) child.stdin.end('go\n');

    const replies = (await Promise.all(outputs)).flatMap((out) => JSON.parse(out) as PushReply[]);

    const db = openVersionsDatabase(file);
    const log = (): void => undefined;
    const server = createVersionStore({ db, sha256, now: () => new Date(), log });
    const { versions, epoch } = await server.changes(0);
    const { documents } = await server.documents();
    db.close();
    const total = 2 * PUSHES_EACH;
    expect(versions.map((v) => v.seq)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(replies).toHaveLength(total);
    for (const reply of replies) {
      expect(reply.epoch).toBe(epoch);
      const { versionId, ...stored } = versions[reply.stamp.seq - 1]!;
      expect(versionId).toBe(reply.versionId);
      expect(stored).toMatchObject(reply.stamp);
    }
    expect(documents.map(({ heads }) => heads.length)).toEqual(Array(PUSHES_EACH).fill(2));
  },
  TIMEOUT_MS,
);
