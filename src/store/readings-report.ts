// The text the store CLI prints for a readings import and its undo (VW-1009 D3).
//
// Counts, dates and line numbers only: no weight is ever printed, so the output is safe to
// paste into a chat or an issue.

import type { BatchSummary, ImportPlan, ImportResult, UndoReport } from './readings-import.js';

export function renderImportPlan(plan: ImportPlan): string[] {
  const lines = [
    `  file          sha256 ${plan.fileSha256.slice(0, 12)}`,
    `  source        ${plan.source}`,
    `  unit          ${plan.unit}, from ${plan.unitFrom}`,
    `  rows read     ${plan.rowsRead}`,
    `  new readings  ${plan.toAdd.length}`,
    `  duplicates    ${plan.duplicates} already stored with the same weight`,
    `  changed       ${plan.changed} already stored with another weight; the stored one is kept`,
    `  refused       ${plan.refused.length}`,
    ...plan.refused.map((row) => `    line ${row.line}: ${row.reason}`),
    `  other sources ${plan.otherSource} rows left for another source's run`,
    `  month only    ${plan.monthOnly} of the new readings have a date known only to its month`,
    `  body fat      ${plan.withBodyFat} of the new readings carry a body-fat reading`,
    `  machine       ${plan.withMachine} of the new readings name a machine or place`,
    `  date range    ${plan.firstDay === null ? 'none' : `${plan.firstDay} to ${plan.lastDay}`}`,
    `  hand entries  ${plan.handEntryDays} of those days also have a hand-logged reading`,
  ];
  if (plan.earlierBatches.length > 0) {
    lines.push(
      `  note          this file was imported before as ${plan.earlierBatches.join(', ')}`,
    );
  }
  return lines;
}

export function renderDryRun(plan: ImportPlan): string[] {
  return [
    'import-readings: dry run, nothing written',
    ...renderImportPlan(plan),
    'import-readings: run again with --apply to write',
  ];
}

export function renderApplied(result: ImportResult): string[] {
  if (result.batchId === null) {
    return [
      'import-readings: nothing to add; the store is untouched and no backup was taken',
      ...renderImportPlan(result.plan),
    ];
  }
  return [
    `import-readings: added ${result.plan.toAdd.length} readings as batch ${result.batchId}`,
    ...renderImportPlan(result.plan),
    `  backup        ${result.backupPath}`,
  ];
}

export function renderBatches(batches: readonly BatchSummary[]): string[] {
  if (batches.length === 0) return ['list-imports: no import batches'];
  return batches.map(
    (batch) =>
      `${batch.id}  ${batch.source}  ${batch.createdAt}  added ${batch.added}, ` +
      `${batch.linkedRows} still linked${batch.undoneAt === null ? '' : `, undone ${batch.undoneAt}`}`,
  );
}

export function renderUndo(report: UndoReport, applied: boolean): string[] {
  if (report.alreadyUndone) return [`undo-readings: batch ${report.batchId} was already undone`];
  const verb = applied ? 'removed' : 'would remove';
  const lines = [
    `undo-readings: ${applied ? '' : 'dry run, nothing written; '}batch ${report.batchId}`,
    `  ${verb.padEnd(12)}  ${report.removable} readings`,
    `  kept          ${report.keptEditedDays.length} edited since the import`,
    ...report.keptEditedDays.map((day) => `    ${day}`),
    `  kept          ${report.detached} corrected since the import and no longer linked to it`,
  ];
  if (report.backupPath !== null) lines.push(`  backup        ${report.backupPath}`);
  if (!applied) lines.push('undo-readings: run again with --apply to remove them');
  return lines;
}
