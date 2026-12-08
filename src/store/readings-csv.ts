// Reading a bodyweight CSV into checked rows (VW-1009 D3). Pure: no file, no store.
//
// The file needs a `date` (YYYY-MM-DD) or `measured_at` (an ISO time with a zone) column and
// one weight column. The unit comes from the weight column's name (`weight_lb`, `weight_kg`) or,
// for a bare `weight` column, from the caller. A row that fails a check is refused with its line
// number and a reason that never repeats the value, so the report is safe to paste; the rest of
// the file still reads.
//
// Four columns are optional (VW-1101). `source` lets one file hold readings from several
// sources: a run reads the rows of its own source and leaves the others for another run.
// `date_precision` is `day` or `month`; a month-only row keeps the date the file gives. Body
// fat is read only on a `lab` row that names its method in `body_fat_source`; on any other row
// `body_fat_pct` is ignored, as before. `measurement_protocol` is read on a `lab` row only: the
// machine or place of the test, which the page reads to tell whether two tests share a machine.
// Every other column is ignored.

import { isBodyFatSource, type BodyFatSource } from '../analytics/body-fat-sources.js';
import { localDate } from '../analytics/training-days.js';
import { noonInstant } from '../dashboard/read-models/history-rows.js';
import {
  isBodyMetricDatePrecision,
  isBodyMetricSource,
  type BodyMetricDatePrecision,
  type BodyMetricSource,
} from './body-metric-source.js';

export const WEIGHT_UNITS = ['lb', 'kg'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

/** Wide on purpose and the same for everyone: the import refuses, it never repairs. */
export const MIN_IMPORT_WEIGHT_LBS = 50;
export const MAX_IMPORT_WEIGHT_LBS = 1000;

/** A body-fat percentage outside this is refused, never clamped. */
const MAX_IMPORT_BODY_FAT_PCT = 75;

/** A machine or place longer than this is refused: it is a label, not a note. */
const MAX_PROTOCOL_CHARS = 120;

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
  readonly datePrecision: BodyMetricDatePrecision;
  readonly bodyweightLbs: number;
  /** Only on a `lab` row that names its method. */
  readonly bodyFat?: { readonly pct: number; readonly source: BodyFatSource };
  /** Only on a `lab` row: the test's machine or place, as written. */
  readonly measurementProtocol?: string;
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
  /** Rows the `source` column gives to another source: left for that source's run. */
  readonly otherSource: number;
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
  readonly source: number;
  readonly datePrecision: number;
  readonly bodyFatPct: number;
  readonly bodyFatSource: number;
  readonly measurementProtocol: number;
}

interface RowContext {
  readonly columns: Columns;
  readonly clock: Clock;
  /** The source this run imports. */
  readonly source: BodyMetricSource;
}

type RowResult = Omit<CsvReading, 'line'> | { readonly refused: string } | 'other_source';

/** Throws when the file as a whole cannot be read: no header, no date column, no weight. */
export function parseReadingsCsv(
  text: string,
  options: { unit?: WeightUnit; now: Date; source: BodyMetricSource },
): ParsedReadings {
  const clock = { today: localDate(options.now.toISOString()), nowMs: options.now.getTime() };
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? '');
  const ctx: RowContext = { columns: findColumns(header, options.unit), clock, ...options };
  const readings: CsvReading[] = [];
  const refused: RefusedRow[] = [];
  const firstLineOf = new Map<string, number>();
  let rowsRead = 0;
  let otherSource = 0;
  lines.slice(1).forEach((raw, index) => {
    if (raw.trim() === '') return;
    rowsRead += 1;
    const line = index + 2;
    const result = readRow(splitCsvLine(raw), ctx);
    if (result === 'other_source') otherSource += 1;
    else if ('refused' in result) refused.push({ line, reason: result.refused });
    else {
      const seen = firstLineOf.get(result.recordedAt);
      if (seen === undefined) {
        firstLineOf.set(result.recordedAt, line);
        readings.push({ line, ...result });
      } else refused.push({ line, reason: `repeats the reading on line ${seen}` });
    }
  });
  const { unit, unitFrom } = ctx.columns;
  return { unit, unitFrom, rowsRead, readings, refused, otherSource };
}

function findColumns(header: readonly string[], unitFlag: WeightUnit | undefined): Columns {
  const names = header.map((name) => name.toLowerCase().replace(/[^a-z]/g, ''));
  const date = names.indexOf('date');
  const measuredAt = names.indexOf('measuredat');
  if (date === -1 && measuredAt === -1) {
    throw new Error('the file has no date or measured_at column');
  }
  return {
    date,
    measuredAt,
    ...findWeightColumn(header, names, unitFlag),
    source: names.indexOf('source'),
    datePrecision: names.indexOf('dateprecision'),
    bodyFatPct: names.indexOf('bodyfatpct'),
    bodyFatSource: names.indexOf('bodyfatsource'),
    measurementProtocol: names.indexOf('measurementprotocol'),
  };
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

function field(fields: readonly string[], index: number): string {
  return (fields[index] ?? '').trim();
}

function readRow(fields: readonly string[], ctx: RowContext): RowResult {
  const { columns, clock } = ctx;
  const source = readSource(field(fields, columns.source), ctx.source);
  if (source !== null) return source;
  const precision = field(fields, columns.datePrecision).toLowerCase() || 'day';
  if (!isBodyMetricDatePrecision(precision))
    return { refused: 'date_precision is not day or month' };
  const when = readWhen(fields, columns, clock);
  if (typeof when === 'string') return { refused: when };
  if (precision === 'month' && !when.dayOnly) {
    return { refused: 'a month-only reading takes a date, not a time' };
  }
  const weight = readWeightLbs(fields[columns.weight], columns.unit);
  if (typeof weight === 'string') return { refused: weight };
  const bodyFat = ctx.source === 'lab' ? readBodyFat(fields, columns) : undefined;
  const protocol = ctx.source === 'lab' ? field(fields, columns.measurementProtocol) : '';
  if (protocol.length > MAX_PROTOCOL_CHARS) {
    return { refused: `measurement_protocol is longer than ${MAX_PROTOCOL_CHARS} characters` };
  }
  if (typeof bodyFat === 'string') return { refused: bodyFat };
  return {
    ...when,
    datePrecision: precision,
    bodyweightLbs: weight,
    ...(bodyFat === undefined ? {} : { bodyFat }),
    ...(protocol === '' ? {} : { measurementProtocol: protocol }),
  };
}

/** `null` when the row belongs to this run; otherwise why it is left or refused. */
function readSource(stated: string, runSource: BodyMetricSource): RowResult | null {
  if (stated === '' || stated === runSource) return null;
  if (!isBodyMetricSource(stated) || stated === 'manual') {
    return { refused: 'the source is not one an import may carry' };
  }
  return 'other_source';
}

/** A lab row's body fat: both columns or neither. */
function readBodyFat(
  fields: readonly string[],
  columns: Columns,
): CsvReading['bodyFat'] | string | undefined {
  const pctText = field(fields, columns.bodyFatPct);
  const method = field(fields, columns.bodyFatSource);
  if (pctText === '' && method === '') return undefined;
  if (pctText === '' || method === '')
    return 'body fat needs both body_fat_pct and body_fat_source';
  if (!isBodyFatSource(method)) return 'body_fat_source is not a known method';
  const pct = Number(pctText);
  if (!Number.isFinite(pct) || pct <= 0 || pct >= MAX_IMPORT_BODY_FAT_PCT) {
    return `body_fat_pct is not a number between 0 and ${MAX_IMPORT_BODY_FAT_PCT}`;
  }
  return { pct, source: method };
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
