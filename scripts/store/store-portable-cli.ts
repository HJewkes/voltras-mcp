// The training store's backup and exit (VW-534).
//
//   npm run store -- export <store-file> <out-dir>
//   npm run store -- import <in-dir> <new-store-file>
//   npm run store -- verify <store-file> <dir-or-second-store>
//   npm run store -- anonymize <export-dir> [out-dir] [--seed N] [--scale]
//   npm run store -- import-readings <csv> <store-file> --source <source> [--unit lb|kg] [--apply]
//   npm run store -- list-imports <store-file>
//   npm run store -- undo-readings <batch-id> <store-file> [--apply]
//   npm run store -- step-back-to-55 <store-file> [--apply]
//
// Engine-neutral on purpose: it reads and writes SQLite today, and the files it
// writes are the half of any later move to another engine that has to be proven
// first. It prints counts and hashes and never a stored value.
//
// The source of an `export` is opened READ-ONLY. `import` refuses to write over
// an existing file. Rehearse on a COPY; see site/guides/troubleshooting.md.
// `anonymize` writes a private fixture, by default under ~/.voltras/fixtures/,
// and refuses any directory inside a git work tree (VW-941).
// `import-readings`, `undo-readings` and `step-back-to-55` are dry runs unless given --apply;
// an apply copies the store file beside itself before it writes (VW-1009).

import { anonymizeExport, defaultFixtureDir } from '../../src/store/portable/anonymize.js';
import { exportStore } from '../../src/store/portable/export.js';
import { importStore } from '../../src/store/portable/import.js';
import { verifyStore } from '../../src/store/portable/verify.js';
import { WEIGHT_UNITS, type WeightUnit } from '../../src/store/readings-csv.js';
import {
  applyReadingsImport,
  dryRunReadingsImport,
  listImportBatches,
  undoReadingsImport,
  type ImportedSource,
} from '../../src/store/readings-import.js';
import {
  renderApplied,
  renderBatches,
  renderDryRun,
  renderUndo,
} from '../../src/store/readings-report.js';
import { stepBackToV55 } from '../../src/store/step-back-v56.js';
import { IMPORTED_BODY_METRIC_SOURCES } from '../../src/store/body-metric-source.js';

const USAGE = [
  'usage:',
  '  npm run store -- export <store-file> <out-dir>',
  '  npm run store -- import <in-dir> <new-store-file>',
  '  npm run store -- verify <store-file> <dir-or-second-store>',
  '  npm run store -- anonymize <export-dir> [out-dir] [--seed N] [--scale]',
  `  npm run store -- import-readings <csv> <store-file> --source ${IMPORTED_BODY_METRIC_SOURCES.join('|')} [--unit lb|kg] [--apply]`,
  '  npm run store -- list-imports <store-file>',
  '  npm run store -- undo-readings <batch-id> <store-file> [--apply]',
  '  npm run store -- step-back-to-55 <store-file> [--apply]',
].join('\n');

async function main(argv: readonly string[]): Promise<number> {
  const [command, first, second] = argv;
  if (command === 'anonymize') return runAnonymize(argv.slice(1));
  if (command === 'import-readings') return runImportReadings(argv.slice(1));
  if (command === 'list-imports') return runListImports(argv.slice(1));
  if (command === 'undo-readings') return runUndoReadings(argv.slice(1));
  if (command === 'step-back-to-55') return runStepBack(argv.slice(1));
  if (command === undefined || first === undefined || second === undefined) {
    console.error(USAGE);
    return 2;
  }
  if (command === 'export') return runExport(first, second);
  if (command === 'import') return runImport(first, second);
  if (command === 'verify') return runVerify(first, second);
  console.error(USAGE);
  return 2;
}

function runExport(storePath: string, outDir: string): number {
  const manifest = exportStore(storePath, outDir);
  console.error(
    `export: schema ${manifest.schemaVersion}, ${manifest.totals.tables} tables, ${manifest.totals.rows} rows -> ${outDir}`,
  );
  return 0;
}

async function runImport(inDir: string, storePath: string): Promise<number> {
  const manifest = await importStore(inDir, storePath);
  console.error(
    `import: schema ${manifest.schemaVersion}, ${manifest.totals.tables} tables, ${manifest.totals.rows} rows -> ${storePath}`,
  );
  return 0;
}

function runAnonymize(args: readonly string[]): number {
  const seedAt = args.indexOf('--seed');
  const seed = seedAt === -1 ? undefined : args[seedAt + 1];
  const positional = args.filter(
    (a, i) => !a.startsWith('--') && (seedAt === -1 || i !== seedAt + 1),
  );
  const [inDir, outArg] = positional;
  const unknownFlag = args.some((a) => a.startsWith('--') && a !== '--seed' && a !== '--scale');
  const badSeed = seedAt !== -1 && (seed === undefined || seed.startsWith('--'));
  if (inDir === undefined || positional.length > 2 || unknownFlag || badSeed) {
    console.error(USAGE);
    return 2;
  }
  const outDir = outArg ?? defaultFixtureDir(inDir);
  const scale = args.includes('--scale');
  const manifest = anonymizeExport(inDir, outDir, seed === undefined ? { scale } : { seed, scale });
  console.error(
    `anonymize: schema ${manifest.schemaVersion}, ${manifest.totals.tables} tables, ${manifest.totals.rows} rows -> ${outDir}`,
  );
  console.error('anonymize: the output is personal training data; never commit or share it');
  return 0;
}

function runVerify(storePath: string, target: string): number {
  const report = verifyStore(storePath, target);
  if (report.equal) {
    console.error('verify: equal');
    return 0;
  }
  for (const line of report.differences) console.error(`verify: ${line}`);
  return 1;
}

/** Positional arguments and the values of the named flags; an unknown flag fails the parse. */
function parseFlags(
  args: readonly string[],
  valued: readonly string[],
  bare: readonly string[],
): { positional: string[]; flags: Map<string, string> } | null {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg.startsWith('--')) positional.push(arg);
    else if (bare.includes(arg)) flags.set(arg, '');
    else if (valued.includes(arg) && args[i + 1] !== undefined) flags.set(arg, args[++i] as string);
    else return null;
  }
  return { positional, flags };
}

function print(lines: readonly string[]): void {
  for (const line of lines) console.error(line);
}

function runImportReadings(args: readonly string[]): number {
  const parsed = parseFlags(args, ['--source', '--unit'], ['--apply']);
  const source = parsed?.flags.get('--source');
  const unit = parsed?.flags.get('--unit');
  const [csvPath, storePath] = parsed?.positional ?? [];
  const sourceOk = (IMPORTED_BODY_METRIC_SOURCES as readonly string[]).includes(source ?? '');
  const unitOk = unit === undefined || (WEIGHT_UNITS as readonly string[]).includes(unit);
  if (parsed?.positional.length !== 2 || !sourceOk || !unitOk) {
    console.error(USAGE);
    return 2;
  }
  const options = {
    source: source as ImportedSource,
    ...(unit === undefined ? {} : { unit: unit as WeightUnit }),
  };
  if (!parsed.flags.has('--apply')) {
    print(renderDryRun(dryRunReadingsImport(storePath as string, csvPath as string, options)));
    return 0;
  }
  print(renderApplied(applyReadingsImport(storePath as string, csvPath as string, options)));
  return 0;
}

function runListImports(args: readonly string[]): number {
  const [storePath] = args;
  if (args.length !== 1 || storePath === undefined || storePath.startsWith('--')) {
    console.error(USAGE);
    return 2;
  }
  print(renderBatches(listImportBatches(storePath)));
  return 0;
}

function runUndoReadings(args: readonly string[]): number {
  const parsed = parseFlags(args, [], ['--apply']);
  const [batchId, storePath] = parsed?.positional ?? [];
  if (parsed?.positional.length !== 2 || batchId === undefined || storePath === undefined) {
    console.error(USAGE);
    return 2;
  }
  const apply = parsed.flags.has('--apply');
  print(renderUndo(undoReadingsImport(storePath, batchId, { apply }), apply));
  return 0;
}

function runStepBack(args: readonly string[]): number {
  const parsed = parseFlags(args, [], ['--apply']);
  const [storePath] = parsed?.positional ?? [];
  if (parsed?.positional.length !== 1 || storePath === undefined) {
    console.error(USAGE);
    return 2;
  }
  const apply = parsed.flags.has('--apply');
  const { emptied, backupPath } = stepBackToV55(storePath, { apply });
  const verb = apply ? 'emptied' : 'would empty';
  console.error(`step-back-to-55: ${verb} ${emptied} planned bar weights`);
  if (backupPath !== null) console.error(`step-back-to-55: the store was copied to ${backupPath}`);
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(`error: ${(err as Error).message}`);
    process.exitCode = 1;
  });
