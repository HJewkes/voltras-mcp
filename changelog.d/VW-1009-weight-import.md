---
section: Added
---

- `npm run store -- import-readings` brings a scale's bodyweight history into the training store from a CSV, as a dry run unless given `--apply`. The dry run prints counts, refused lines and the unit it read, never a weight. An apply backs the store up and writes in one transaction, and a second run of the same file writes nothing. `list-imports` lists each batch and `undo-readings` removes one, keeping any reading edited since. See [Import bodyweight from a scale export](/guides/import-weight) (VW-1009).
