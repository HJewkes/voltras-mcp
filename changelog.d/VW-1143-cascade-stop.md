---
section: Changed
---

- `bilateral.cascade` stops writing to every unit when a release starts on one of them, or on the other side of their bar, or when a slot takes another unit partway. The answer is `ok: false`, and `stopped` lists what each unit got (VW-1143).
