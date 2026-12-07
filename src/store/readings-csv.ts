// Reading a bodyweight CSV into checked rows (VW-1009 D3). Pure: no file, no store.
//
// The file needs a `date` (YYYY-MM-DD) or `measured_at` (an ISO time with a zone) column and
// one weight column. The unit comes from the weight column's name (`weight_lb`, `weight_kg`) or,
// for a bare `weight` column, from the caller. Every other column, body fat included, is
// ignored. A row that fails a check is refused with its line number and a reason that never
// repeats the value, so the report is safe to paste; the rest of the file still reads.

import { localDate } from '../analytics/training-days.js';
import { noonInstant } from '../dashboard/read-models/history-rows.js';

export const WEIGHT_UNITS = ['lb', 'kg'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

/** Wide on purpose and the same for everyone: the import refuses, it never repairs. */
export const MIN_IMPORT_WEIGHT_LBS = 50;
export const MAX_IMPORT_WEIGHT_LBS = 1000;

const LBS_PER_KG = 2.2046226218;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ZONED_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

export interface CsvReading {
  /** 1-based line in the file. */
  readonly line: number;
  /** The source's own key: the date for a date-only row, the normalised instant otherwise. */
  readonly sourceRef: string;
  readonly recordedAt: string;
  readonly dayOnly: boolean;
  readonly bodyweightLbs: number;
}

export interface RefusedRow {
  readonly line: number;
  readonly reason: string;
}

export interface ParsedReadings {
  readonly unit: WeightUnit;
  /** Where the unit came from, for the report: a column name or the `--unit` flag. */
  readonly unitFrom: string;
  readonly rowsRead: number;
  readonly readings: readonly CsvReading[];
  readonly refused: readonly RefusedRow[];
}

interface Clock {
  /** The lifter's local calendar day. */
  readonly today: string;
  readonly nowMs: number;
}

interface Columns {
  readonly date: number;
  readonly measuredAt: number;
  readonly weight: number;
  readonly unit: WeightUnit;
  readonly unitFrom: string;
}

/** Throws when the file as a whole cannot be read: no header, no date column, no weight. */
export function parseReadingsCsv(
  text: string,
  options: { unit?: WeightUnit; now: Date },
): ParsedReadings {
  const clock = { today: localDate(options.now.toISOString()), nowMs: options.now.getTime() };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? '');
  const columns = findColumns(header, options.unit);
  const readings: CsvReading[] = [];
  const refused: RefusedRow[] = [];
  const firstLineOf = new Map<string, number>();
  let rowsRead = 0;
  lines.slice(1).forEach((raw, index) => {
    if (raw.trim() === '') return;
    rowsRead += 1;
    const line = index + 2;
    const result = readRow(splitCsvLine(raw), columns, clock);
    if (typeof result === 'string') {
      refused.push({ line, reason: result });
      return;
    }
    const seen = firstLineOf.get(result.sourceRef);
    if (seen !== undefined) {
      refused.push({ line, reason: `repeats the reading on line ${seen}` });
      return;
    }
    firstLineOf.set(result.sourceRef, line);
    readings.push({ line, ...result });
  });
  return { unit: columns.unit, unitFrom: columns.unitFrom, rowsRead, readings, refused };
}

function findColumns(header: readonly string[], unitFlag: WeightUnit | undefined): Columns {
  const names = header.map((name) => name.toLowerCase().replace(/[^a-z]/g, ''));
  const date = names.indexOf('date');
  const measuredAt = names.indexOf('measuredat');
  if (date === -1 && measuredAt === -1) {
    throw new Error('the file has no date or measured_at column');
  }
  return { date, measuredAt, ...findWeightColumn(header, names, unitFlag) };
}

function findWeightColumn(
  header: readonly string[],
  names: readonly string[],
  unitFlag: WeightUnit | undefined,
): Pick<Columns, 'weight' | 'unit' | 'unitFrom'> {
  const named = WEIGHT_UNITS.map((unit) => ({
    unit,
    index: names.findIndex((name) => name === `weight${unit}` || name === `weight${unit}s`),
  })).filter((candidate) => candidate.index !== -1);
  const chosen =
    unitFlag === undefined ? named : named.filter((candidate) => candidate.unit === unitFlag);
  if (chosen.length > 1) {
    throw new Error('the file has a weight column in each unit; pick one with --unit lb|kg');
  }
  const [only] = chosen;
  if (only !== undefined) {
    return { weight: only.index, unit: only.unit, unitFrom: `the ${header[only.index]} column` };
  }
  const bare = names.indexOf('weight');
  if (bare === -1) throw new Error('the file has no weight_lb, weight_kg or weight column');
  if (unitFlag === undefined) {
    throw new Error('the weight column does not name its unit; pass --unit lb|kg');
  }
  return { weight: bare, unit: unitFlag, unitFrom: 'the --unit flag' };
}

function readRow(
  fields: readonly string[],
  columns: Columns,
  clock: Clock,
): Omit<CsvReading, 'line'> | string {
  const when = readWhen(fields, columns, clock);
  if (typeof when === 'string') return when;
  const weight = readWeightLbs(fields[columns.weight], columns.unit);
  if (typeof weight === 'string') return weight;
  return { ...when, bodyweightLbs: weight };
}

function readWhen(
  fields: readonly string[],
  columns: Columns,
  clock: Clock,
): Pick<CsvReading, 'sourceRef' | 'recordedAt' | 'dayOnly'> | string {
  const stamp = (fields[columns.measuredAt] ?? '').trim();
  if (stamp !== '') return readInstant(stamp, clock.nowMs);
  const day = (fields[columns.date] ?? '').trim();
  if (day === '') return 'no date';
  if (!isCalendarDay(day)) return 'the date is not a YYYY-MM-DD calendar day';
  if (day > clock.today) return 'the date is in the future';
  return { sourceRef: day, recordedAt: noonInstant(day), dayOnly: true };
}

function readInstant(
  stamp: string,
  nowMs: number,
): Pick<CsvReading, 'sourceRef' | 'recordedAt' | 'dayOnly'> | string {
  const ms = Date.parse(stamp);
  if (!ZONED_TIME_PATTERN.test(stamp) || Number.isNaN(ms)) {
    return 'measured_at is not an ISO time with a zone';
  }
  if (ms > nowMs) return 'the time is in the future';
  const instant = new Date(ms).toISOString();
  return { sourceRef: instant, recordedAt: instant, dayOnly: false };
}

function readWeightLbs(raw: string | undefined, unit: WeightUnit): number | string {
  const text = (raw ?? '').trim();
  if (text === '') return 'no weight';
  const value = Number(text);
  if (!Number.isFinite(value)) return 'the weight is not a number';
  const lbs = unit === 'kg' ? Math.round(value * LBS_PER_KG * 100) / 100 : value;
  if (lbs < MIN_IMPORT_WEIGHT_LBS || lbs > MAX_IMPORT_WEIGHT_LBS) {
    return `the weight is outside ${MIN_IMPORT_WEIGHT_LBS} to ${MAX_IMPORT_WEIGHT_LBS} lb`;
  }
  return lbs;
}

function isCalendarDay(day: string): boolean {
  if (!DAY_PATTERN.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00.000Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

/** One CSV line into fields; a quoted field may hold commas and doubled quotes. */
export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      field += '"';
      i += 1;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  fields.push(field);
  return fields;
}
