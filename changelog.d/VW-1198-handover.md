---
section: Fixed
---

- A forced `system.lease_acquire`, `system.lease_release` and a client that goes away finish handing the device over even when a Bluetooth write to a unit hangs. That side is reported as possibly loaded, and it stays refused with `RELEASE_PENDING` to whoever holds the lease (VW-1198).
- A `set.start` that hangs no longer blocks every takeover: after 3 seconds it is called off, and `acceptLoadedDevice: true` then moves the lease. If the start still lands later, it opens no set and the queued release follows it (VW-1198).
- A `set.start` that was cut off by a lost link no longer leaves its slot refusing new sets after the reconnect (VW-1198).
