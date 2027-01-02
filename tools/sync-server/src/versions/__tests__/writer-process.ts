// Run by `two-writers.test.ts` as a process of its own: <database file> <name> <how many>.
// Says it is ready, waits for a line, then opens the file and pushes as fast as it can.

import { once } from 'node:events';

import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { sealVersion } from '../../../../../src/sync/document/version.js';
import { type PushReply } from '../../../../../src/sync/protocol.js';
import { openVersionsDatabase } from '../database.js';
import { createVersionStore } from '../version-store.js';

const [file = '', name = '', count = ''] = process.argv.slice(2);
const MADE_UP = {
  kind: 'made-up',
  schema: 1,
  upgrades: [],
  arrange: (body: object) => body,
  problems: () => [],
};

const versions = await Promise.all(
  Array.from({ length: Number(count) }, (_, n) =>
    sealVersion(MADE_UP, { docId: `doc-${n}`, body: { name, n }, parents: [] }, sha256),
  ),
);
process.stdout.write('ready\n');
await once(process.stdin, 'data');

const db = openVersionsDatabase(file);
const server = createVersionStore({ db, sha256, now: () => new Date(), log: () => undefined });
const replies: PushReply[] = [];
for (const version of versions) replies.push(await server.push(name, { version }));
db.close();
process.stdout.write(JSON.stringify(replies));
process.exit(0);
