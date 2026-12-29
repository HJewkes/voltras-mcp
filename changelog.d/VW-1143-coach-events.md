---
section: Added
---

- The coach now hears a control tap on a dashboard screen: starting or ending a workout, or releasing the load, sends one `ui_action` event once it has finished. When the result is not confirmed the event says so and tells the coach to read the current state first. It never carries a load, and a refused or repeated tap sends nothing (VW-1143).
