// node tools/stop-word-sim/run.mjs [--groups a,b] [--build <checkout>]... [--list-missed]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { listen, makeWhisper } from './rig.mjs';
import { GROUPS, trials } from './trials.mjs';

const WORKERS = 2;
const HERE = fileURLToPath(import.meta.url);
const { values: args } = parseArgs({
  options: {
    groups: { type: 'string', default: Object.keys(GROUPS).join(',') },
    build: { type: 'string', multiple: true, default: [resolve(HERE, '../../..')] },
    'list-missed': { type: 'boolean', default: false },
    worker: { type: 'string' },
  },
});
const groups = args.groups.split(',');

/** What the app gives its listener beyond the microphone; builds without the answer list have none. */
async function appDeps(root) {
  const tools = await import(pathToFileURL(join(root, 'dist/tools/voice-tools.js')));
  return { confirmedReleaseLines: tools.SAFETY_ACK_PHRASES ?? [] };
}

async function work(root, shard) {
  const dist = await import(pathToFileURL(join(root, 'dist/voice/voice-listener.js')));
  const deps = await appDeps(root);
  const whisper = makeWhisper(dist);
  const all = trials(groups);
  for (let i = shard; i < all.length; i += WORKERS) {
    const { sound, ...trial } = all[i]();
    const events = await listen(dist, deps, whisper, { pcm: sound(), line: trial.line });
    process.stdout.write(`\u0001${JSON.stringify({ ...trial, events })}\n`);
  }
}

function runShard(root, shard) {
  const argv = [HERE, '--worker', String(shard), '--build', root, '--groups', args.groups];
  const child = spawn(process.execPath, argv, { stdio: ['ignore', 'pipe', 'inherit'] });
  const rows = [];
  createInterface({ input: child.stdout }).on('line', (text) => {
    if (text.startsWith('\u0001')) rows.push(JSON.parse(text.slice(1)));
  });
  return new Promise((done, fail) => {
    child.on('close', (code) => (code === 0 ? done(rows) : fail(new Error(`worker exit ${code}`))));
  });
}

function report(rows) {
  const isStopped = (row) => row.events.some((e) => e.kind === 'stop');
  for (const name of groups) {
    const group = rows.filter((row) => row.group === name);
    const errors = group.filter((row) => row.events.some((e) => e.kind === 'error')).length;
    const { want } = GROUPS[name];
    const good = group.filter((row) => isStopped(row) === (want === 'stop'));
    const meaning = want === 'stop' ? 'stops heard' : 'lines that released nothing';
    console.log(`${name.padEnd(17)} ${good.length}/${group.length} ${meaning}, ${errors} errors`);
    if (!args['list-missed']) continue;
    for (const row of group.filter((r) => !good.includes(r))) console.log(`   ${row.id}`);
  }
}

if (args.worker !== undefined) {
  await work(args.build[0], Number(args.worker));
  process.exit(0);
}
for (const name of groups) if (!GROUPS[name]) throw new Error(`no group "${name}"`);
for (const root of args.build.map((path) => resolve(path))) {
  if (!existsSync(join(root, 'dist'))) throw new Error(`${root} has no dist/: run npm run build`);
  console.log(`\n${root}`);
  report((await Promise.all([...Array(WORKERS).keys()].map((k) => runShard(root, k)))).flat());
}
