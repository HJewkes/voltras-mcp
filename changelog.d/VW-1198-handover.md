---
section: Fixed
---

- A forced `system.lease_acquire`, `system.lease_release` and a client that goes away finish handing the device over even when a Bluetooth write to a unit hangs. That side is reported as possibly loaded, and it stays refused with `RELEASE_PENDING` to whoever holds the lease (VW-1198).
- A `set.start` that hangs no longer blocks every takeover: after 3 seconds it is called off, and `acceptLoadedDevice: true` then moves the lease. If the start still lands later, it opens no set, and the unit is released again (VW-1198).
- A `set.start` that was cut off by a lost link no longer leaves its slot refusing new sets after the reconnect (VW-1198).
- A `device.unload`, a spoken stop, a `device.disconnect` or a handover that comes while a set or a guided load is still starting now stops the start, which answers `START_CALLED_OFF`. Before, the motor could load the cable right after the confirmed release (VW-1198).
