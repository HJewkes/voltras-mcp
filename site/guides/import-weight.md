---
title: Import bodyweight from a scale export
description: Bring a smart scale's weight history into the training store from a CSV, with a dry run first, one transaction, a backup, and an undo by batch.
diataxis: how-to
audience: [lifter, developer]
status: available
sources:
  - scripts/store/store-portable-cli.ts
  - src/store/readings-import.ts
  - src/store/readings-csv.ts
  - src/store/readings-report.ts
  - src/analytics/daily-weight.ts
lastVerified: 2026-12-08
sourced: 2026-12-08
---

# Import bodyweight from a scale export

The training store keeps the daily weight record. `npm run store -- import-readings` brings a
scale's history into it from a CSV file. Each imported reading is labelled with its source
and with the import batch that wrote it, so you can undo one import without touching the
rest. See [`scripts/store/store-portable-cli.ts`](https://github.com/HJewkes/voltras-mcp/blob/main/scripts/store/store-portable-cli.ts)
and [`src/store/readings-import.ts`](https://github.com/HJewkes/voltras-mcp/blob/main/src/store/readings-import.ts).

## The file

A plain CSV with a header row:

| column        | what it holds                                                                         |
| ------------- | ------------------------------------------------------------------------------------- |
| `date`        | `YYYY-MM-DD`. The reading is stored at noon UTC and marked as having no time          |
| `measured_at` | an ISO 8601 time that ends in `Z` or a UTC offset. Used instead of `date` when filled |
| `weight_lb`   | the weight in pounds                                                                  |
| `weight_kg`   | the weight in kilograms, converted to pounds on import                                |
| `weight`      | a weight with no unit in its name; pass `--unit lb` or `--unit kg`                    |

Four more columns are optional:

| column                            | what it holds                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source`                          | the row's source. A run reads only the rows of its `--source` (or with this column empty) and counts the rest as left for another run                        |
| `date_precision`                  | `day` (the default) or `month`. A `month` row keeps the date the file gives, and the page shows it as known only to its month. It needs a `date`, not a time |
| `body_fat_pct`, `body_fat_source` | read only on a `lab` row, and only together. `body_fat_source` is the method, such as `bodpod`                                                               |
| `measurement_protocol`            | read only on a `lab` row: the machine or place of the test, up to 120 characters. Two tests that name the same one are read as one machine                   |

On any row that is not `lab`, body fat is ignored, so a scale export with a body-fat column
imports only its weights:

```
date,weight_lb,body_fat_pct
2026-03-01,201.4,24.1
2026-03-02,200.8,24.0
```

The import refuses a row it cannot trust and never repairs one. It refuses a row with no
date or weight, a date that is not a real calendar day, a date in the future, a weight
outside 50 to 1,000 lb, or a second row at the same time. It also refuses a row whose time
already holds a reading from the same source under another key, such as a dated row at noon
against a stored reading timed at noon UTC. Each refusal names its line, and the rest of the
file is still read. Fix doubtful values in the file before you import.

## Sources

| source           | what it is                                                                                      | counts for the day |
| ---------------- | ----------------------------------------------------------------------------------------------- | ------------------ |
| `scale_export`   | a home scale's own export                                                                       | first              |
| `personal_log`   | your own written log of home weigh-ins, such as a spreadsheet                                   | after a hand entry |
| `checkin_report` | a weight reported to a coach                                                                    | last               |
| `clinic_scale`   | a clinic's scale. It reads apart from a home scale, so the page draws it as its own grey series | never              |
| `lab`            | the weight taken at a body-composition test                                                     | never              |

A reading that never counts is kept and shown, but no trend, rate, projection or milestone
reads it.

## 1. Stop the server

Only one process may use the store. Quit every Claude Code session that runs `voltras-mcp`
on the store first. Take a second copy as well, as in
[Back up the training store](/guides/troubleshooting#back-up-the-training-store):

```bash
npm run store -- export ~/.voltras/vmcp.sqlite ~/.voltras/backups/before-weight-import
```

## 2. Dry run

Without `--apply` nothing is written; the store is opened read-only.

```bash
npm run store -- import-readings ~/scale/weights.csv ~/.voltras/vmcp.sqlite --source scale_export
```

It prints counts, dates and line numbers, and never a weight, so it is safe to paste:

- `rows read`: data rows in the file.
- `new readings`: rows that would be added.
- `duplicates`: rows already stored from this source with the same weight.
- `changed`: rows already stored from this source with another weight. The stored one is kept.
- `refused`, then one line per refused row with its line number and reason.
- `other sources`: rows the `source` column gives to another source.
- `month only`, `body fat` and `machine`: how many new readings have a month-only date, a body
  fat, or a machine or place.
- `date range` of the new readings.
- `hand entries`: how many of those days also hold a reading you logged by hand. Both are
  kept, and the scale's reading is the one that counts for that day.
- `unit`, and where it came from: the column name or `--unit`.

Check that the unit is right before going on.

## 3. Import

```bash
npm run store -- import-readings ~/scale/weights.csv ~/.voltras/vmcp.sqlite --source scale_export --apply
```

It copies the store file beside itself (`vmcp.sqlite.backup-<time>`), then writes the batch and
every new reading in one transaction: a failure part way leaves no new rows. It prints the
batch id. Running the same file again writes nothing and takes no backup.

## 4. Check

```bash
npm run store -- list-imports ~/.voltras/vmcp.sqlite
```

Each batch shows its source, when it ran, how many readings it added and how many still
belong to it. Start the server again, and
[`profile.get_body_metrics`](/reference/profile) shows the readings. Called with no
`sinceDays`, it returns the last 90 days.

## 5. Undo

```bash
npm run store -- undo-readings <batch-id> ~/.voltras/vmcp.sqlite            # dry run
npm run store -- undo-readings <batch-id> ~/.voltras/vmcp.sqlite --apply
```

Undo removes only that batch's readings and stamps the batch as undone; the batch record
stays. A reading edited since the import is kept: one with a note or another field filled
in is listed by date, and one rewritten through the store since no longer belongs to the
batch and is counted. Like the import, `--apply` takes a backup first and runs in one transaction. After
an undo the same file can be imported again.
