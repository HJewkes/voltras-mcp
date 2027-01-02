// How a document's list of store columns is written (VW-1304). Each kind has one list; its row types,
// its checks and its change triggers all come from it.

/**
 * What sync does with a column.
 *
 * - `synced`: the document carries it.
 * - `derived`: worked out on each device from what was synced. Never sent, never overwritten.
 * - `implied`: the document's own structure says it, such as the set a rep belongs to. A writer
 *   fills it in from there.
 * - `local`: means something on one device only.
 */
export type ColumnUse = 'synced' | 'derived' | 'implied' | 'local';

/**
 * How a value is carried. `json_text` is a string holding JSON, carried as its exact stored text:
 * never parse it and write it back, because that can change the text and so the hash.
 */
export type ColumnType = 'text' | 'json_text' | 'integer' | 'real';

export interface SyncedColumn {
  readonly use: 'synced';
  readonly type: ColumnType;
  /** True when the column may hold NULL, which the document writes as `null`. */
  readonly nullable: boolean;
  /** Set when the value is not in the row object but in this field of the document. */
  readonly carriedIn?: string;
}

export interface UnsyncedColumn {
  readonly use: Exclude<ColumnUse, 'synced'>;
}

export type ColumnRule = SyncedColumn | UnsyncedColumn;

export const derived = { use: 'derived' } as const;
export const implied = { use: 'implied' } as const;
export const local = { use: 'local' } as const;

export const text = { use: 'synced', type: 'text', nullable: false } as const;
export const integer = { use: 'synced', type: 'integer', nullable: false } as const;
export const jsonText = { use: 'synced', type: 'json_text', nullable: false } as const;
export const textOrNull = { use: 'synced', type: 'text', nullable: true } as const;
export const integerOrNull = { use: 'synced', type: 'integer', nullable: true } as const;
export const realOrNull = { use: 'synced', type: 'real', nullable: true } as const;
export const jsonTextOrNull = { use: 'synced', type: 'json_text', nullable: true } as const;

/** Every column of some tables. */
export type TableColumns = Readonly<Record<string, Readonly<Record<string, ColumnRule>>>>;

type CarriedValue<Rule> = Rule extends SyncedColumn
  ? (Rule['type'] extends 'text' | 'json_text' ? string : number) | NullIfNullable<Rule>
  : never;
type NullIfNullable<Rule extends SyncedColumn> = Rule['nullable'] extends true ? null : never;

type RowColumn<Columns> = {
  [Name in keyof Columns]: Columns[Name] extends { readonly carriedIn: string }
    ? never
    : Columns[Name] extends SyncedColumn
      ? Name
      : never;
}[keyof Columns];

/**
 * One row as a document carries it: column names as in the store, every one present, NULL as
 * `null`. A column that is missing is a fault, never a NULL.
 */
export type CarriedRow<Columns> = {
  readonly [Name in RowColumn<Columns>]: CarriedValue<Columns[Name]>;
};

/** Every synced column, wherever the document carries it. */
export function syncedColumnNames(columns: Readonly<Record<string, ColumnRule>>): string[] {
  return Object.entries(columns)
    .filter(([, rule]) => rule.use === 'synced')
    .map(([name]) => name);
}

/** The columns in `CarriedRow`: the synced ones, less those carried in another field. */
export function carriedColumns(
  columns: Readonly<Record<string, ColumnRule>>,
): (SyncedColumn & { readonly name: string })[] {
  return Object.entries(columns).flatMap(([name, rule]) =>
    rule.use === 'synced' && rule.carriedIn === undefined ? [{ name, ...rule }] : [],
  );
}
