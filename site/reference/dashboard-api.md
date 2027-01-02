---
title: Dashboard API
description: The wall dashboard's HTTP routes for developers, the per-muscle and goal-coach response shapes, the command trail, the day review read, and the plan builder's write routes.
diataxis: reference
audience: [developer]
status: available
sources:
  - src/store/types.ts
  - src/dashboard/README.md
  - src/dashboard/server.ts
  - src/dashboard/activity.ts
  - src/dashboard/session-review-api.ts
  - src/analytics/session-review.ts
  - src/dashboard/write-guard.ts
  - src/dashboard/control-routes.ts
  - src/control/release-load.ts
  - src/control/run-command.ts
  - src/state/write-lease.ts
  - src/control/workout-sessions.ts
  - src/control/connect-units.ts
  - src/control/start-workout.ts
  - src/control/end-workout.ts
  - src/control/next-exercise.ts
  - src/control/skip-exercise.ts
  - src/control/offered-load.ts
  - src/control/apply-load.ts
  - src/control/read-offer.ts
  - src/control/freshness.ts
  - src/store/sqlite-store.ts
  - src/dashboard/muscle-strength-api.ts
  - src/analytics/side-comparison.ts
  - scripts/dashboard-mock-drive.mjs
  - src/actions/allowlist.ts
  - src/actions/execute.ts
  - src/dashboard/read-models/banners.ts
  - src/dashboard/read-models/muscle-set-scope.ts
lastVerified: 2026-10-15
---

# Dashboard API

This page is for developers. It lists the routes the wall dashboard's pages call and the
shapes of the per-muscle and goal-coach reads. To open and use the dashboard, read the
[dashboard overview](/guides/dashboard) and [Set it up and open it](/guides/dashboard-setup).
The [dashboard pages](/reference/dashboard-pages) reference says which route each page calls.

## Read routes

voltras-mcp starts a local HTTP sidecar alongside the MCP transport: `127.0.0.1` only, no
network exposure beyond the machine it runs on (`src/dashboard/server.ts`). Its live-view routes —
`/api/snapshot`, `/api/stream`, `/api/history`, `/api/session-plan`, `/api/exercises`,
`/api/plan-tree`, `/api/muscle-plan`, `/api/muscle-week`, `/api/muscle-strength`,
`/api/muscle-recovery`, `/api/goals`, `/api/goal-progress`, `/api/session-review`,
`/api/session-summary/:sessionId`, `/api/todays-workout` — are all reads. That's the live-view surface (`src/dashboard/server.ts`). `/api/muscle-plan` (VW-331) rolls up the active training week into
planned-vs-done working sets per titan muscle group (VW-328), plus the still-untrained
planned exercises per muscle. `/api/muscle-week` (VW-329) answers the adjacent question —
how much you actually trained each muscle this week, and whether that is a lot or a little.
`/api/muscle-strength` (VW-330) answers the third — which muscles are actually getting
stronger; it has [its own section below](#per-muscle-strength-api-muscle-strength).
`/api/session-summary/:sessionId` lists each set with its reps, load, best rep and velocity loss,
and `repVelocities`, the mean speed of every rep in m/s (`src/dashboard/read-models/session-summary-view.ts`<!-- anchor: repVelocities: number[]; -->).
The list is empty for a set with no bar-speed data. A workout's answer ends with the free-weight
lifts logged with it by hand. Their sets carry `isPerHand` when the load is one dumbbell of a pair
(`src/dashboard/read-models/session-free-weights.ts`).
`/api/muscle-recovery` (VW-332) answers the fourth: when you last trained each muscle, and
how that session went against the one before it. The body-map page (VW-323) reads all four:
the muscle side sheet's "Last trained" line comes from `/api/muscle-recovery`
(`src/dashboard/spa/body/body-client.ts`, `src/dashboard/spa/body/body-sheet-model.ts`). `/api/goals` and
`/api/goal-progress` (VW-352) are the equivalent plumbing for the `#/goals` page: what the
coach is tracking, and how each target is reading this week; see
[their own section below](#goal-coach-api-goals-api-goal-progress).

### `/api/muscle-week` — weekly sets per muscle

```json
{
  "weekStart": "2026-07-06T00:00:00.000Z",
  "muscleMapVersion": "2026-09-13.1",
  "landmarkBasis": "population-default",
  "muscles": [
    {
      "muscle": "chest",
      "sets": 9,
      "status": "maintenance",
      "landmarks": { "mev": 8, "mav": 14, "mrv": 20 },
      "lastTrainedAt": "2026-07-07T11:00:00.000Z"
    }
  ]
}
```

All 15 titan muscle groups are always present, with zeros for the ones you didn't train, so
a figure can paint every muscle rather than guessing at gaps. `?weekStart=` picks a week by
any ISO instant inside it; the default is the current week, which starts at local midnight on
Monday — the same local-week boundary `history.weekly_volume` uses
(`src/dashboard/read-models/muscle-set-scope.ts`).

A set counts toward its exercise's **primary** muscle group only. Secondary groups
contribute nothing, at any weight: a chest press is chest volume, not chest volume plus a
half-share of triceps. Only your own working sets count — a guest's sets, warm-ups, and sets
where nothing was actually lifted are all left out. `lastTrainedAt` looks back further than
the week itself, so a muscle you last trained a fortnight ago still reports the date.

**`landmarkBasis` is always `population-default`, and that word matters.** MEV, MAV and MRV
here are population reference numbers copied from the titan design system, not numbers
discovered from your own training. Your actual landmarks can only come from watching how
your set counts and performance move across mesocycles, which voltras-mcp does not yet do
(VW-146). Until it does, read `status` as "how this week compares to a typical lifter," not
as "how this week compares to what you can recover from." `status` is one of `under`,
`maintenance`, `productive` or `over`, and the route never suggests adding sets or taking a
deload — set count is a fatigue dial, not a progression tool.

### `/api/muscle-recovery` — when you last trained each muscle

```json
{
  "muscleMapVersion": "2026-09-13.1",
  "muscles": [
    {
      "muscle": "chest",
      "lastTrainedAt": "2026-07-08T10:00:00.000Z",
      "daysSince": 2,
      "isBreak": false,
      "lastEntryDepression": { "pct": 6.1, "confidence": 0.5 },
      "lastSessionMatchedPrior": true,
      "reason": null
    }
  ]
}
```

All 15 titan muscle groups are always present. A muscle you haven't trained in the trailing
56 days reports nulls across the board rather than a stale date. `daysSince` is whole days
elapsed, so a muscle trained this morning reads `0`. `isBreak` is `true` when 15 or more
local calendar days have passed since that set, and the side sheet then shows the set's date
in place of the day count.

**This route computes no recovery window, and that is deliberate.** It will not tell you how
long a muscle needs before it is trainable again, because no such per-muscle number exists to
cite: the research behind this route looked, and found only training-frequency bands that
vary by training age and say nothing about you on a given day. A projected return-to-ready
moment would be a number nobody measured, dressed as a measurement. So you get what was
actually observed and the judgement stays yours.

What was observed is two things. `lastEntryDepression` is the entry-depression axis from
that last session — how far its opening working set sat below your own prior output at the
same load, which is the under-recovery read with actual support behind it. `pct` is a
percentage below; a negative value means you opened above your norm. `confidence` is the
axis's own coarse 0-to-1 self-assessment, for ordering rows, not for arithmetic. It is null
when the session had nothing at a matched load to compare its opener against, and it is
never a read on what you ate.

`lastSessionMatchedPrior` is the recovery performance benchmark: did that session's
heaviest set match or beat the previous **comparable** session's load times reps? Comparable
is the server's own like-vs-like test — same movement, same lifter, same intent, same side,
same device settings, same physical setup, same load, and the same training context (a
maintenance phase and a recomposition phase count as one). When no such pair exists the
answer is `null` and `reason` says which piece was missing: `insufficient history` (nothing
prior inside the window), `no matched-load prior` (you trained it, but at a different load —
the common case after moving the pin), or `no comparable prior` (something else changed).
The three are kept apart because they are not the same answer.

### Goal coach (`/api/goals`, `/api/goal-progress`)

`GET /api/goals` lists every declared priority (`goal.declare_priorities`) with its accepted
targets and a rollup verdict — `on_track`, `behind`, `stalled` and the rest, the most
actionable of the priority's own targets — computed the same way `GET /api/goal-progress`
computes one target's own status. A priority with nothing accepted yet reports `rollup:
null` rather than a verdict over zero targets.

`GET /api/goal-progress?priorityId=<id>` returns the full progress view for every non-retired
target under one priority: the weekly trajectory band, the committed and stretch edges you
accepted, this week's status and why, the entry-depression confounder when one is behind, and
— for a lift — the plateau read. An unknown or retired `priorityId` 404s the same
`{ "error": "not_found" }` shape `GET /api/plan-tree` does for a route with nothing to answer.

**The band shown is re-derived, never replayed.** Both routes re-run the same tier, diet-phase
and band arithmetic `goal.propose_targets` runs, off the target's own stored metric and
exercise, so the page can never show a trajectory the MCP tool path would disagree with. Only
the weekly corridor moves with a fresh derivation; the committed and stretch numbers stay the
fixed values you accepted (`src/store/types.ts`'s `StoredGoalTarget` — a target's own numbers
never move once accepted).

### Per-muscle strength (`/api/muscle-strength`)

One read answers "which muscles are getting stronger"; `#/body` renders its PR rows. For
each of the 15 body-map muscle slugs it returns the exercises whose **primary** muscle maps
to that slug, and for each one: the best e1RM in a 12-week window with its error band, the
fitted weekly slope, the plateau verdict, and whether the newest session was a personal
record. Only your own working sets with reps recorded count, never a guest's, never a
warm-up and never a mock-adapter set — the same scoping `/api/muscle-week` and
`/api/muscle-plan` apply, so the three never disagree. The slope is
`metrics.compute history.trend` (metric `e1rm`) run per exercise and per side, not a second
implementation of the same fit (`src/dashboard/muscle-strength-api.ts`).

Two rules shape the answer, and both exist to stop it over-claiming:

- **Left and right are never pooled.** A bilateral exercise returns one row per side. An
  average of two limbs is a display number; the per-side pair is the assessment reference
  (`src/analytics/side-comparison.ts`).
- **One exercise is never enough to say a muscle grew.** Each muscle carries an `agreement`
  flag — `stronger`, `weaker`, `mixed`, or `insufficient` — that names a direction only when
  at least two separate exercises trend the same way. It reports agreement of direction, not
  size: no published threshold says how big a load trend has to be to count, so none is
  applied. An `earlyPhase` flag marks a lifter with under six months of declared training,
  where a rising e1RM is as much skill as tissue; rows are flagged, never dropped.

The full response shape is in
[`src/dashboard/README.md`](https://github.com/HJewkes/voltras-mcp/blob/main/src/dashboard/README.md).

## Command trail (`/api/activity`)

`GET /api/activity` (VW-893) serves the command trail: one row per write, whether an agent
made it through an MCP tool or you made it with a tap on the wall. It is a read, with the
same loopback-only, no-token rule as every route above (`src/dashboard/activity.ts`).

```json
{
  "rows": [
    {
      "id": "…",
      "at": "2026-08-01T10:00:00.000Z",
      "completedAt": "2026-08-01T10:00:00.120Z",
      "actor": "person",
      "surface": "wall",
      "tool": "profile.log_bodyweight",
      "summary": { "bodyweightLbs": 180 },
      "reason": null,
      "outcome": "ok",
      "code": null,
      "sessionId": "…",
      "flowId": null,
      "flowStep": null,
      "deviceId": null
    }
  ],
  "nextCursor": "WyIyMDI2…"
}
```

- **Rows hold only these fourteen keys.** The summary is a short, fixed list of fitness
  fields such as a load, a rep count or a goal id. Most device tools record their name only.
  The trail never serves the call's arguments, their hash or the tool's result.
- **`actor`** is `person` (a tap on the wall or phone), `agent` (an MCP tool call) or `rule`
  (the scheduler).
- **`outcome`** is `ok`, `error` or `pending`. `pending` means the call never finished, so
  whether it took effect is unknown.
- **Filters:** `sessionId`, `flowId`, `actor` (`person`, `agent` or `rule`), `status` (`ok`,
  `error` or `pending`), and `since` and `until` (ISO dates or date-times, both inclusive).
  A bad value answers 400 `invalid_input`.
- **Paging:** newest first. `limit` defaults to 50, and any larger value is cut to 200. Pass
  `nextCursor` back as `cursor` for the next page. It is `null` on the last page.
- A row written before the session opened (for example a connect) has no `sessionId`. To
  show those beside a session's rows, filter by `since` and `until` instead.

## Day review (`/api/session-review`)

`GET /api/session-review` (VW-899) serves the past local days that still need a training or
test mark, newest first. It is a read, with the same loopback-only, no-token rule as every
route above (`src/dashboard/session-review-api.ts`).

```json
{
  "days": [
    {
      "day": "2026-09-03",
      "kind": "mixed",
      "sessionIds": ["…", "…"],
      "exercises": [
        { "name": "Row", "exerciseId": "row", "sets": 4, "workingSets": 3, "topLoadLbs": 120 }
      ],
      "sets": 4,
      "workingSets": 3,
      "spanMinutes": 150,
      "allEnded": true,
      "planned": false
    }
  ],
  "unreviewedDays": 2
}
```

- **Which days.** By default, a day appears when at least one of its sessions has no mark.
  Its `kind` is `unreviewed` when none of them do, and `mixed` when some are marked. A day
  marked only training and test is `mixed` too, but it is not waiting, so it appears only
  with `kind=any`. `kind=any` returns every day, each with its `kind`: `training`, `test`,
  `mixed` or `unreviewed`. Any other `kind` answers 400 `invalid_input`.
- **A day is a whole day.** Each day lists all its sessions, marked ones too, so the page can
  say what a mark would leave alone.
- **The date of a session** is the local date it ended on. A session that ran past midnight
  belongs to the next day. This is the same date `session.mark_kind { day }` takes and the
  training-day count uses.
- **`unreviewedDays`** counts every waiting day, not only those on the page. It is the same
  number `/api/goals` reports as `review.unreviewedDays`.
- **Paging:** `limit` defaults to 60, and any larger value is cut to 200. A `limit` that is not
  a positive whole number answers 400 `invalid_input`.

## Other read routes

- **`GET /api/todays-workout`** answers `{ workout }`: the open workout, or else the next planned
  one, for the screens before a first set (`src/dashboard/read-models/todays-workout.ts`). It has
  each exercise with its sets, reps and planned load, `changeLbs` against the last time, and the
  exercise's own 12 weeks. `changeLbs` is left out when the two loads cannot be compared. `workout`
  is `null` when nothing is planned, when the open session has no plan or belongs to a guest, and in
  a replay.
- **`GET /api/health`** answers `{ ok, version, uptimeMs }`.
- **`GET /api/bootstrap`** answers `{ token, version }`: the write token, for a page that was
  open across a server restart. It is same-origin only, and a cross-origin page cannot read
  the reply because the sidecar sends no CORS headers.
- **`GET /api/banners`** answers `{ banner }`: the one highest-priority banner the wall should
  show, or `null`. Each banner has a `kind`, a `tone`, a `title`, a `subtitle` and a
  `destination` hash route. Only one kind has a producer today: a planned week that has fully
  passed with no training recorded in it. No page shows the banner yet
  (`src/dashboard/read-models/banners.ts`).

- **`GET /api/weight`** answers the [weight page](/reference/dashboard-pages)'s read model:
  `trend` (today's 7-day mean, or `null` with fewer than 3 counted readings in the week),
  `lastReading`, `rates` (4 and 8 weeks, each a change per week in pounds and percent with its
  `basis`, `daily` from the trend or `weekly` from the weekly line, `not_enough_weigh_ins`, or
  `held` with the day it `resumesOn` while readings settle after a break of 5 or more days),
  `weighInsLast28Days`, `phase` (the open declared phase with
  `weeksIn` and the change since it began, or `null`), `milestones` (each with its `state` as
  `profile.get_body_metrics` reports it, a `projected` span of days or `null`, and for a held
  milestone `heldDays`, one mark a day), `toNextMilestoneLbs`, and the chart series: `chart`
  (`readings`, `trendSegments` broken after more than 14 days without a value, `weeklyLine`
  (where there is no trend, runs through weekly weigh-ins at most 16 days apart on one scale
  family), `projection`
  4 weeks out at half the 8-week rate with a band from its own past misses, or `null` with
  fewer than 60 past 4-week windows or while readings settle, and flat in a phase's first 4
  weeks, `dailySpreadLbs`
  (a typical reading's distance from the trend over the last year, or `null`), `waterWeeks`
  (the open phase's first two weeks while it is under 4 weeks old, or `null`), `settling` (the
  14 days from the first reading back after 5 or more days between counted readings in a
  stretch with a trend, while
  today is inside them, or `null`), `plannedRate` from an accepted bodyweight goal with a weekly rate
  (`startOn`, `startLbs`, a signed `pctPerWeek` and `from`: the trend when the open phase began,
  or the goal's own start without one) or `null`, `clinic` (a clinic scale's readings in runs at most 16 days apart, each point with
  `monthOnly`; never counted) and `monthOnly` (home readings with a month-only date; never
  counted)), `weeklyChanges`, `waist`, `waistMean` (its 4-week mean, broken after more than 21 days
  without a reading) and `lab` (air-displacement body scans as fat and lean mass, each with one
  test's error and the smallest change a repeat test can see, and the change from each test to the
  next, judged too small to tell at or under that figure; each change names how much of each
  end's date is known, `fromDatePrecision` and `toDatePrecision`). An empty store
  answers every field empty, never an error (`src/dashboard/read-models/weight-overview.ts`).

## Action route (`POST /api/actions/:name`)

The [check-in page](/reference/dashboard-pages) writes through one route that runs an MCP
tool from a short allowlist (`src/actions/allowlist.ts`). Every allowlisted tool writes only
to the store: logging bodyweight, the weekly check-in and a session check-in, accepting a goal
target, answering the weekly review or a recomposition advisory, skipping a plan week, marking
which days count as training, and setting the diet phase. No device tool is on the list. An
unknown name answers 403 `action_not_allowed`, so a caller cannot probe for names.

The body is `{ actionId, input }`, plus optional `surface` (`wall` or `phone`), `deviceId`,
`flowId` and `flowStep`. `input` is the tool's own input. The action is always recorded as a
person's tap, so a body that claims another actor answers 400. `actionId` makes a retry safe
(`src/actions/execute.ts`):

- A new `actionId` runs the tool and records the result in the command trail.
- The same `actionId` with the same input returns the stored result with `replayed: true` and
  runs nothing.
- The same `actionId` with different input answers 409 `action_id_reused` and runs nothing.

A tool that reports an error has its writes rolled back, and the error is still recorded.

## Rest routes (`POST /api/rest/extend`, `POST /api/rest/skip`)

These change the rest that is running. The server holds the change, so every open screen
shows the same countdown (`src/dashboard/rest-routes.ts`, `src/state/rest-adjustment.ts`).
The live page's +30 s and Skip buttons send them. Neither runs a timer tool or touches a device.

The body is `{ actionId, restId, skipped }`, plus optional `surface` and `deviceId`.
`restId` and `skipped` are the values the screen is showing, from `rest` in `/api/snapshot`.
`skipped` is `false` when left out. An `actionId` makes a retry safe, as on the action route.

- `extend` adds 30 seconds. After the rest has run out it gives 30 seconds from now.
- `skip` ends the rest now. An `extend` sent by a screen that shows the skip starts another
  30 seconds.

A tap that no longer fits answers 409 and changes nothing. The screen should read the
snapshot again:

- `rest_over`: the rest is a different one, a set is open, or no session is open.
- `rest_changed`: another screen skipped the rest and this one had not seen it.
- `rest_limit`: the rest already has 10 added minutes.

In `/api/snapshot`, `rest.seconds` is the length with the changes in it, `rest.elapsedMs` is
the time already rested, and `rest.addedSeconds` is the time added. While a set is open, and
before the first set with reps, no rest is running: `rest.restId`, `rest.elapsedMs` and
`rest.effort` are `null` and `rest.seconds` is the planned length. A change lasts for one
rest, and a server restart drops it. `rest.effort` is `{ reported }`, the reps in reserve
saved for the set before the rest (0 to 10, `"4+"` or `null`), or `null` when that set takes no
answer. The page saves one through the action route as `report_effort`, and removes it as
`clear_effort`, both under `set`. Each accepted tap sends a `rest` event and a fresh
snapshot on `/api/stream`.

## Release load

`POST /api/control/release-load` releases the load on every connected unit at once. It is not a
way to stop a set: it travels over the network and Bluetooth, and either can fail. **The unit's
own controls are the stop.** Every page
shows a "Release load" button beside that line during a set, and between sets while a unit may
still be loaded (`src/ui/control/ReleaseLoad.tsx`). A phone needs it held for 1 second.

It is off unless [`VMCP_DASHBOARD_CONTROL`](/reference/environment-variables) is `release` or
higher. While it is off, both ports answer 403 `control_off`.

- It works while another client holds the device, during a handover, and with a set open
  (`src/control/release-load.ts`).
- Every write goes out before any unit has answered, so one side never waits for the other.
- A unit takes its Bluetooth writes in turn. If an earlier write to a unit hangs, the release to
  that unit waits behind it until that write ends or the link drops, and the answer for that unit
  is `unconfirmed`. The other unit is still released. Use the unit's own controls.
- The body is `{ actionId }`, and may be empty. Any other field answers 400 `invalid_input`. A
  body that is broken, or has not arrived within 0.2 seconds, does not hold the release back
  (`src/dashboard/control-routes.ts`).
- A repeated `actionId` releases again. It never replays an earlier answer.

The answer is 200 with `{ ok, sides }`. Each side is `{ slot, verdict }`, any not confirmed first:

- `confirmed`: the unit reported the release.
- `unconfirmed`: the unit did not report the release in time. It may not have been sent yet.
- `failed`: the release could not be sent.
- `offline`: the unit is not connected, and may still be loaded.

`ok` is `true` only when there is at least one side and every one is `confirmed`. Treat anything
else, no answer included, as still loaded. The page gives up after 3 seconds and does not try
again. The server answers within 2.5 seconds. A unit that has not reported by then reads
`unconfirmed`, and its release carries on.

`control` in `/api/snapshot` is the level the server runs at. A page draws the button only when it
is not `off`. `mayBeLoaded` is `false` only when every unit reads unloaded. A unit whose load is
unknown, or that went offline while it may have been loaded, makes it `true`. Between sets a page
hides the button only on a fresh `false`: when updates stop arriving, the button comes back.

`rememberedLoads` lists the units that are not connected and may hold a load, left first. Each is
`{ side, weightLbs, ageMs }`: the weight last seen on it and how long ago. A field is `null` when
it is not known (`src/state/load-record.ts`<!-- anchor: export interface RememberedLoad -->). While
the list is not empty, `mayBeLoaded` is `true`. An empty list does not mean that a unit is unloaded.
Every page shows a banner while the list is not empty, and during a stop that may leave a load on.
While the
banner shows and no unit is connected, the button is hidden, because a release has nothing to
reach: a call then releases nothing and answers `{ ok: false, sides: [] }`
(`src/ui/control/release-load.ts`<!-- anchor: export function hasNoUnitToRelease -->).

Each entry of `devices` has its own `loadState`, at every level: `loaded`, `unloaded` or `unknown`,
which may be loaded. A unit that is not connected reads `unknown`, unless it reported its release
before the link closed. Before the first set the page says "Set to 40 lbs" only on a fresh `unloaded`,
"Loaded" on `loaded`, and "May be loaded" otherwise
(`src/ui/live/EmptyLiveView.tsx`). A shared bar takes the worse of its two units.
`weightLbs` is only what a unit is set to.

## Stop the server

`POST /api/serve/stop` stops `voltras-mcp serve`
(`src/serve-stop.ts`<!-- anchor: export const STOP_PATH -->). It answers only on this computer, needs
the page's write token, and is a 404 on a server that Claude started. The body is
`{ leaveWeightOn }`, and may be `{}`.

- While a unit may be loaded it answers 409 with `{ error: "may_be_loaded", message, sides }`, and
  the server runs on. A side is `null` when it is not known.
- With `leaveWeightOn: true`, or with every unit unloaded, it answers `{ ok: true, mayBeLoaded }` and
  stops. It never sends an unload.

Before the server ends, by this route or by a signal, `/api/stream` sends a `stopping` event and a
last snapshot with `isStopping: true`. Its `mayLeaveLoadOn` is decided as the stop begins: `false`
only when no unit may be loaded, and an unknown load counts as loaded. Then the page shows no banner.

## Control commands

Every other control route is a command: one `POST` for one thing a tap may do between sets.
**[Connect](#connect), [Start workout](#start-workout), [End workout](#end-workout),
[Next exercise](#next-exercise), [Skip exercise](#skip-exercise),
[Apply planned load](#apply-planned-load) and [Step the load](#step-the-load)**. The live page has buttons for the three workout commands
(`src/ui/control/WorkoutButtons.tsx`), and one for connecting, with or without a
planned workout (`src/ui/control/Connect.tsx`). This is what they share (`src/control/run-command.ts`).

The body is `{ actionId, freshness }`, and any fields of the command's own. An unknown field
answers 400 `invalid_input`. `freshness` is the object of that name in `/api/snapshot`, sent back
untouched. The server compares it with the live state and its own clock, and refuses a screen
over 10 seconds old (`src/control/freshness.ts`).

The answer is `{ actionId, command, outcome, replayed }`. Read `outcome`, not the status:

- `ok`: it ran, and `result` says what it did.
- `failed`: it ran and stopped, perhaps part way. `error` is a code and `message` says why.
- `refused`: it did not run, with an `error` and a `message`. The status is 409.
- `unknown`: this server cannot tell whether it ran.

An `actionId` never runs twice. A repeat gets the first answer, with `replayed: true`. The same
id with a different body, or from another screen, answers 409 `action_id_reused`.

A command does not stop when the screen that sent it goes away. `GET /api/control/:id` returns its
answer, or `outcome: "running"`. Only the screen that sent a command can read it, and every other
caller gets `unknown`. So does everyone after the server restarts, and the command does not run
again.

A command is given up after 20 seconds (`src/state/write-lease.ts`), and answers `failed` with
`LOAN_EXPIRED`. It may have changed something, and its last write may still reach the unit, so read
the snapshot and check the units. A command that loses the units to another client answers
`LEASE_LOST`. [Connect](#connect) has limits of its own.

### Connect

`POST /api/control/connect` looks for the units that are on, then connects each saved one on its
own side, one after the other (`src/control/connect-units.ts`). It needs `VMCP_DASHBOARD_CONTROL` at
`workout` or higher. **It sends no load command**, and it runs only on a tap: never when the server
starts, and never after a link drops. One tap is one try.

It can take over a minute, because a unit gives you 30 seconds to accept on it. The search takes up
to 20 seconds and each unit up to 60. A screen should ask `GET /api/control/:id` for at least 140
seconds. Meanwhile every other command is refused with `connecting`, a second Connect included.
[Release load](#release-load) still works, on the units that are connected by then.

`connecting` in `/api/snapshot` says how far it is, on every screen: `{ side: null }` while it looks
for units, `{ side: "left" }` or `{ side: "right" }` while it waits on that unit, and `null` when none
runs. A unit that was given up on may still connect later, so follow `devices` and not only the
answer.

A side is never worked out from the order units were found in. For a unit with no saved side, turn on
only that unit and send `onlySide`, `"left"` or `"right"`. That side is saved once the unit has
connected.

`result` is `{ sides, unknownUnits }`, on `ok` and on `failed`. `unknownUnits` counts the units that
are on with no saved side. Each entry of `sides` is `{ side, result, mayBeLoaded, message }`:

- `mayBeLoaded` is `true` until that side's unit is connected and has reported a slack cable.
- `message` says what to do next, in words for the lifter. It is `null` when there is nothing to do.
- A side is left out when it has no saved unit, the other side has one, and no unknown unit is on.

| `result`              | Meaning                                                                       |
| --------------------- | ----------------------------------------------------------------------------- |
| `connected`           | This tap connected it                                                         |
| `already_connected`   | It was connected before the tap                                               |
| `not_found`           | It is not on, or not near                                                     |
| `not_accepted`        | The unit refused, or nobody accepted on it in time                            |
| `side_unknown`        | A unit is on that nothing saved ties to one side. Send `onlySide`             |
| `other_side`          | With `onlySide`: the one unit that is on is saved as the other side           |
| `units_in_use`        | Another server on this computer has the units                                 |
| `bluetooth_not_ready` | The computer's Bluetooth is off or not allowed yet, so nothing was looked for |
| `failed`              | Anything else. `message` says what to try                                     |

| `outcome` | `error`               | What is left                                                          |
| --------- | --------------------- | --------------------------------------------------------------------- |
| `refused` | `connecting`          | Nothing changed. An earlier Connect is still running                  |
| `refused` | `set_open`            | Nothing changed. A set is open on a connected unit                    |
| `refused` | `command_in_flight`   | Nothing changed. The coach is changing something                      |
| `refused` | `already_lent`        | Nothing changed. Another tap is still running                         |
| `refused` | `transferring`        | Nothing changed. The units are being handed to another coach session  |
| `failed`  | `connect_incomplete`  | At least one side needs something. `sides` says which                 |
| `failed`  | `units_in_use`        | Another server has the units                                          |
| `failed`  | `bluetooth_not_ready` | Nothing was looked for. Turn Bluetooth on or allow it, then tap again |

### Start workout

`POST /api/control/start-workout` takes `workoutId`, the workout the screen showed. It opens a
session on each connected unit, on the workout's first cable lift, and links each one to the plan
(`src/control/start-workout.ts`). It never switches a motor on: your own reps open each set. It
needs `VMCP_DASHBOARD_CONTROL` at `workout` or higher.

`workoutOffer` in `/api/snapshot` is the workout a tap would open: `{ id, name, exercises, sets }`,
from the same function as the command. `exercises` and `sets` count the whole plan, free-weight lifts
included. It is `null` when the command would answer `no_unit`, `session_open` or `no_cable_lift`,
when nothing is planned today, while there is a workout to [continue](#continue-workout), and below
`VMCP_DASHBOARD_CONTROL=workout`. A return that is not
cleared does not hide it: the tap is refused, and `message` says why.

`result` is the same as for End workout below. Linking marks the workout done in the plan, as
[`plan.attach_to_session`](/reference/plan) does. [End workout](#end-workout) takes that back when no
set was recorded.

| `outcome` | `error`                | What is left                                                       |
| --------- | ---------------------- | ------------------------------------------------------------------ |
| `refused` | `workout_changed`      | Nothing changed. It is not the workout the server offers today     |
| `refused` | `session_open`         | Nothing changed. A repeat after a success gets this                |
| `refused` | `workout_unfinished`   | Nothing changed. A workout can be continued. Do that, or end it    |
| `refused` | `RETURN_NOT_CLEARED`   | Nothing changed. `message` says why                                |
| `refused` | `no_unit`              | Nothing changed. No unit is connected                              |
| `refused` | `no_cable_lift`        | Nothing changed. The units cannot record any lift in it            |
| `refused` | `bar_needs_both_units` | Nothing changed. See [Skip exercise](#skip-exercise)               |
| `refused` | `nothing_left`         | Nothing changed. Every cable lift was skipped                      |
| `failed`  | `start_failed`         | Every session it opened has ended, and it can start again          |
| `failed`  | `start_not_undone`     | A session is still open where `sessionOpen` is `true`. End it      |
| `failed`  | `link_failed`          | Every session is open, but one is not linked. End workout links it |
| `failed`  | `skip_not_saved`       | The workout is open, but the skipped lift is not marked            |

A session nobody ended does not block a start once it has been idle for 6 hours: the start replaces
it. After `start_failed` such a session can still read `sessionOpen: true`.

### Continue workout

A restart of the server closes no workout. `unfinishedWorkout` in `/api/snapshot` is the one that was
open, read from the store (`src/control/continue-workout.ts`). It is `null` while a session is open and
below `VMCP_DASHBOARD_CONTROL=workout`. While it can be continued, `workoutOffer` is `null`: the next
planned workout is never offered in its place.

| Field            | Meaning                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `id`             | What a tap sends back                                                                           |
| `workoutId`      | The planned workout, or `null`                                                                  |
| `name`           | The planned workout's title, else the exercise in hand                                          |
| `startedAt`      | When its first session started                                                                  |
| `setsDone`       | Finished sets. One done on two units counts once                                                |
| `isGuest`        | A guest was lifting. The label stays                                                            |
| `mayHaveLostSet` | A unit was seen loaded after the last stored set, so a set may have been open and is not stored |
| `canContinue`    | `false` once it has been idle for 6 hours. It can then only be ended                            |
| `blocked`        | `{ error, message }` when Continue would be refused now, else `null`                            |

`POST /api/control/continue-workout` takes that `id`. Each unit gets its own session back, with its
finished sets and the exercise it was on. Every unit the workout used must be connected first. **It
sends nothing to a unit**, so it also runs while a load is still on, and a remembered load still
counts as one. A set that was open when the server died was never stored. It is not made up:
`mayHaveLostSet` says that there may have been one, and `false` does not prove that there was none.

The start screen shows Continue from it (`src/ui/control/Unfinished.tsx`). While `blocked`
is set, Continue cannot be tapped and its `message` is on the screen. End workout is always there.

`result` is the same as for End workout below, with `mayHaveLostSet`.

| `outcome` | `error`                 | What is left                                                             |
| --------- | ----------------------- | ------------------------------------------------------------------------ |
| `refused` | `unit_missing`          | Nothing changed. Connect the unit that `message` names                   |
| `refused` | `unit_unclear`          | Nothing changed. No set says which unit a session was on. See `message`  |
| `refused` | `workout_too_old`       | Nothing changed. It has been idle for 6 hours, so end it                 |
| `refused` | `workout_changed`       | Nothing changed. It is not the workout the screen showed                 |
| `refused` | `session_open`          | Nothing changed. A repeat after a success gets this                      |
| `refused` | `no_unfinished_workout` | Nothing changed. There is none                                           |
| `refused` | `units_changed`         | Nothing changed. A unit dropped its link or got a session during the tap |

To end it instead, send its `id` to [End workout](#end-workout) as `unfinishedId`.

### End workout

`POST /api/control/end-workout` marks the workout done, then ends the session on each unit
(`src/control/end-workout.ts`). Its one field, `unfinishedId`, is optional. It needs `VMCP_DASHBOARD_CONTROL`
at `workout` or higher. `result` is `{ workoutId, units: [{ slot, sessionOpen }] }`, on `ok` and on
`failed`. `workoutId` is `null` when no session was linked to a planned workout; the sessions still
end.

**With no set recorded, a workout that Start workout opened is not marked done.** Its links are
removed, the plan offers it again, and `workoutId` is `null`. It is marked done as usual when any unit
recorded a set, when a free-weight set was logged since the start, or when the coach attached or
completed the workout.

| `outcome` | `error`           | What is left                                                          |
| --------- | ----------------- | --------------------------------------------------------------------- |
| `refused` | `set_open`        | Nothing changed. "Finish the set first."                              |
| `refused` | `no_session`      | Nothing changed. A repeat after a success gets this                   |
| `failed`  | `complete_failed` | Every session is still open                                           |
| `failed`  | `end_failed`      | Marked done, with a session still open where `sessionOpen` is `true`  |
| `failed`  | `may_be_loaded`   | Every session ended, but a unit may hold a load. Use its own controls |
| `failed`  | `still_done`      | Every session ended with no set, but the workout still counts as done |

With `unfinishedId` it ends a workout that a restart cut off, at its last rep and with no unit
connected (`src/control/end-unfinished.ts`). `units` is then empty, and `workout_changed` means that
the id is not the one offered now. With no set recorded it answers `still_done`, because after a
restart nobody knows which link the coach made.

A session idle for 6 hours is ended at its last rep, and is not counted as part of this workout.
`result.mayStillBeLoaded` is a warning: `[{ deviceId, slot }]`, the units the lifter went on without.
Each may still hold a load, so show it with the unit's own controls as the way to clear it. It is
left out when there is none. No dashboard screen can go on without a unit yet.
After `complete_failed` or `end_failed`, a new tap with a new `actionId` finishes the job.

### Next exercise

`POST /api/control/next-exercise` takes `exerciseId`, the `nextExercise.id` the screen showed. It
points every open session of the workout at the next planned lift, through the coach's own
[`session.set_exercise`](/reference/session) (`src/control/next-exercise.ts`). It needs
`VMCP_DASHBOARD_CONTROL` at `workout` or higher. The server works out the next lift itself and only
compares the id.

**It never changes the load.** Each unit still holds the last lift's weight, so a screen must say
so. `result` is `{ workoutId, loadChanged: false, units: [{ slot, exerciseId, exerciseName }] }`, on
`ok` and on `failed`.

`nextExercise` in `/api/snapshot` is `{ id, name }`, from the same function. It is `null` when the
command would refuse whatever id it was sent; an open set does not make it `null`.

"Next" is the first cable lift after the current one in the plan's order:

- A free-weight lift is passed over, because the units never record it.
- The two lifts of a superset are two rows, so it moves from the first to the second and then on. It
  never goes back for another round.
- A lift that was passed over, or [skipped](#skip-exercise), is not offered again.
- A lift planned twice in a row counts as one. If it is planned twice with others between, and its
  places lead to different lifts, the command is refused.

| `outcome` | `error`                | What is left                                                          |
| --------- | ---------------------- | --------------------------------------------------------------------- |
| `refused` | `next_changed`         | Nothing changed. The next lift is not the one the screen showed       |
| `refused` | `set_open`             | Nothing changed. "Finish the set first."                              |
| `refused` | `no_session`           | Nothing changed. No session is open                                   |
| `refused` | `no_linked_plan`       | Nothing changed. No session is linked to a planned workout            |
| `refused` | `not_in_plan`          | Nothing changed. The current lift is not in that workout              |
| `refused` | `last_exercise`        | Nothing changed. No cable lift comes after this one                   |
| `refused` | `repeated_exercise`    | Nothing changed. The current lift is planned more than once           |
| `refused` | `unknown_exercise`     | Nothing changed. The next lift is not in the catalog                  |
| `refused` | `guest_session`        | Nothing changed. A guest is lifting on a unit                         |
| `refused` | `units_differ`         | Nothing changed. The coach set the units to different lifts           |
| `refused` | `bar_needs_both_units` | Nothing changed. See [Skip exercise](#skip-exercise)                  |
| `failed`  | `move_failed`          | Every unit is still on the old lift                                   |
| `failed`  | `half_moved`           | One unit moved. `units` says where each is, and a new tap finishes it |

A session idle for 6 hours is not part of the workout, and is left alone.

### Skip exercise

Once the lifter went on without a unit, a lift that needs both units on one bar cannot be done.
[Next exercise](#next-exercise) and [Start workout](#start-workout) answer it with
`bar_needs_both_units`, and `result.exercise` is `{ id, name }`, so a screen can offer "Skip it"
beside "Connect the unit". A lift whose setup cannot be read is treated the same way.

`POST /api/control/skip-exercise` takes that id as `exerciseId` (`src/control/skip-exercise.ts`). It
needs `VMCP_DASHBOARD_CONTROL` at `workout` or higher. It marks the lift as skipped, not done, and
sends nothing to a unit. The session stays on the lift in hand, and Next exercise then leads to the
lift after it, which can be skipped the same way. `result` on `ok` is
`{ workoutId, skipped: { id, name } }`.

A workout that is not open yet has nothing to mark. There, Start workout takes the ids in
`skipExerciseIds` and opens on the first lift that is left. An id of a lift the units can do changes
nothing.

It refuses for the same reasons as Next exercise, and for one more:

| `outcome` | `error`          | What is left                                |
| --------- | ---------------- | ------------------------------------------- |
| `refused` | `not_skippable`  | Nothing changed. The units can do this lift |
| `failed`  | `skip_not_saved` | Nothing is skipped. Tap again               |

### The offered load

`offeredLoad` in `/api/snapshot` is the load the server would put on each unit for the exercise in
hand (`src/control/offered-load.ts`). It is `null` below `VMCP_DASHBOARD_CONTROL=load` and in a
replay. **Reading it sends nothing to a unit.** Only [Apply planned load](#apply-planned-load) does.

An offer is `{ kind: "offer", id, perUnitLbs, totalLbs, basis, slots }`:

- `perUnitLbs` is what each unit in `slots` would be set to. `totalLbs` is both cables together, on
  a shared bar only, without the bar's own weight. Rounding is always down.
- `basis` is `planned`, or `return_load` when a return from a break allows less than the plan. It
  follows the rules of [`plan.suggest_progression`](/reference/plan): one step at most over the last
  session, whatever week it is. A lift left out for weeks starts lighter, then goes up one step a
  session until it reaches its load from before the gap. Today's sets do not count. A
  rating given today can hold today's step but never free it; it counts in full from the next day.
- `id` changes when anything the offer was worked out from does: the plan row, a confirmed setup
  card, the return from a break, the load limit, or a unit's connection, session, exercise or sets.

Anything the server does not know gives `{ kind: "none", reason, message }` instead. `message` is
one line for the lifter. The last working load is never offered in place of a planned one.

A step down needs no planned load, so this answer also carries `slots`, the units one would go to. It
is left out when the server cannot tell which they are, for example with no setup card or with a unit
missing. A step down is refused then too.

| `reason`                                                                                                                | What is not known or not allowed                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no_weight`                                                                                                             | The plan row has no weight                                                                                                                               |
| `scale_unknown`, `scale_not_stored`                                                                                     | The row does not say if its weight is for each unit or for both together. This covers every older row, on one unit too                                   |
| `scale_mismatch`                                                                                                        | The row was written for another setup                                                                                                                    |
| `lift_unreadable`, `not_on_units`                                                                                       | The setup card cannot be read, or the lift is a free-weight one                                                                                          |
| `units_not_stated`                                                                                                      | No setup card says how the lift uses the units. With two units connected, `ask` has the question for the lifter                                          |
| `unit_missing`, `session_missing`                                                                                       | A unit the lift uses is not connected, or has no open session. One idle for 6 hours counts as none. A lift on two units is offered on both or on neither |
| `which_unit_unclear`                                                                                                    | The lift uses one unit, and no card names it                                                                                                             |
| `return_load_unknown`                                                                                                   | A return from a break is on, or this lift has been left out for a long time, and no earlier load says how heavy to go. This covers the first day back    |
| `return_held`                                                                                                           | In the climb back, the last sessions were rated badly, close to failure or unstable, so the next step up is the coach's to judge                         |
| `out_of_range`, `over_load_limit`                                                                                       | One unit cannot be set to it, or it is over `VMCP_LOAD_LIMIT_LBS`, which is a limit for one unit                                                         |
| `no_session`, `guest_session`, `no_linked_plan`, `not_in_plan`, `units_differ`, `repeated_exercise`, `unknown_exercise` | As in [Next exercise](#next-exercise)                                                                                                                    |
| `exercise_changed`                                                                                                      | The exercise changed while the offer was being read                                                                                                      |
| `offer_unreadable`                                                                                                      | The store could not be read                                                                                                                              |

### Apply planned load

`POST /api/control/apply-offered-load` takes `offerId` and `shownLbs`, the `offeredLoad.id` and
`offeredLoad.perUnitLbs` the screen showed (`src/control/apply-load.ts`). It needs
`VMCP_DASHBOARD_CONTROL=load`. The server works the offer out again and only compares the two.

**It sets a number and never switches the load on.** The lifter does that on the unit. It runs the
coach's own [`bilateral.cascade`](/reference/bilateral) once, on every unit in the offer.

- `ok` means every unit reported the setting and still reads `unloaded`.
- `failed` means **not confirmed**, on every side, even if only one unit had the problem. The message is
  "Not confirmed. Do not lift. Check the unit's screen." There is no retry and no undo.
- `result` is `{ perUnitLbs, slots }` on both: what was asked, not what a unit holds.
- On `failed`, `result.endedAt` is when the command was over, in the server's epoch ms. It is left
  out when a write may still be on its way, as after `LEASE_LOST` or `LOAN_EXPIRED`.
- At this level `/api/snapshot` has `loadConfirmedAt` on each entry of `devices`: when
  `bilateral.cascade` last set a load on that unit and read it back with no cable loaded, whoever
  asked for it. A time after `endedAt` means that the failed load has been replaced. The next
  cascade on the unit, or a new connection, takes it away. `device.set_weight` reads nothing back
  and does not count.
- A release that starts on any of these units, or on the other side of their bar, stops the writes
  to every unit (`RELEASE_PENDING`). So does a slot that takes another unit (`UNIT_CHANGED`).
  `result.units` then lists `written`, `failed` and `notWritten` per unit, because the two sides may
  differ. Written is not confirmed: the unit's own screen decides.

Before anything is written, every unit the load goes to must have reported all of this since it last
connected. What it has not reported counts against it:

- Weight Training mode;
- chains, inverse chains and eccentric, each at zero.

No cable on any unit may be loaded, and `unknown` counts as loaded.

### Step the load

`POST /api/control/step-load` takes `deltaLbs`, `5` or `-5` for each unit, and `shownLbs`, the load
each unit holds. It makes the same checks and ends the same way.

- A step up may go 10 lb over `offeredLoad.perUnitLbs` as it is now, for each unit, and no further.
  With no offer there is no step up.
- A step down needs no offer, only a lift whose units are known, and passes that ceiling and
  `VMCP_LOAD_LIMIT_LBS`. It still makes every other check.

### Say how the units are joined

`POST /api/control/set-units-joined` takes the `exerciseId` from `offeredLoad.ask` and `joined`,
`one_bar` or `each_side`. It saves the answer as a setup card of the exercise and changes no unit.
`offeredLoad.ask` is there only while two units are connected and no card says how they are joined. Its
`options` has both answers, the likely one first.

### Set a first load

`POST /api/control/set-first-load` takes the `id` from `offeredLoad.first` as `firstId`, and
`perUnitLbs`, the load for each unit. It makes the same checks as an offered load and ends the same way.

- `offeredLoad.first` is there only when the plan has no weight that can be used. `minLbs` and `maxLbs`
  are for each unit, and `maxLbs` keeps `VMCP_LOAD_LIMIT_LBS` and the load after a break. It is there
  too after a break with no earlier load of the lift to go by, in place of the planned weight.
- `first.isApplied` turns true once a first load was set on this lift in this workout. Until then the
  load the units hold is not what the lifter is to lift.
- Two units that report different loads are not stepped. Apply planned load may still set both.
- Two quick taps on `+5` move the load once, because the second still names the old number.

Either command may be refused with a `reason` of [the offered load](#the-offered-load), or with:

| `error`                           | Why nothing was written                                                    |
| --------------------------------- | -------------------------------------------------------------------------- |
| `offer_changed`                   | The offer is not the one the screen showed                                 |
| `load_changed`                    | The units hold another load than the screen showed                         |
| `loads_differ`                    | The two units hold different loads                                         |
| `over_tap_ceiling`                | More than 10 lb over the offered load, on one unit                         |
| `out_of_range`, `over_load_limit` | A unit cannot be set to it, or it is over the lifter's limit               |
| `set_open`                        | "Finish the set first."                                                    |
| `release_pending`                 | A unit is still releasing its load                                         |
| `may_be_loaded`                   | A cable may be loaded                                                      |
| `other_mode`                      | A unit is not in Weight Training, or fell out of the mode it was asked for |
| `extra_load`                      | A unit has chains, inverse chains or eccentric set                         |
| `settings_unknown`                | A unit has not reported one of these since it connected. Ask the coach     |

`failed` may also carry `CASCADE_FAILED`, `READ_BACK_MISMATCH` or `LEASE_LOST`.

## Plan builder write routes

The plan builder page writes through a small REST
surface of its own — `POST /api/plan/programs`, `POST /api/plan/templates/:id/exercises`,
`PATCH /api/plan/exercises/:id`, and more — implemented as a second thin adapter over the
same `SessionStore` methods the `plan.*` MCP tools call, not a reimplementation
(`src/dashboard/README.md`). That surface also includes `DELETE /api/plan/exercises/:id`,
which unplans one exercise and closes the gap it leaves in the template's order
(`src/dashboard/server.ts`<!-- anchor: DELETE /api/plan/exercises/:id -->, `SessionStore.deletePlannedExercise`,
`src/store/sqlite-store.ts`<!-- anchor: deletePlannedExercise -->, VW-121) — a plain delete of the planned row, not of any
session that was actually trained against it: the assignment linking a past session to that
plan entry falls back to unlinked rather than disappearing. So: the snapshot
and the stream are read-only; the plan, action, rest and release routes are not.

Every request, read or write, must name a loopback `Host` (`127.0.0.1`, `localhost` or
`[::1]`) and carry no `X-Forwarded-*`, `Tailscale-*`, `Forwarded` or `Via` header. Anything
else answers 403 `foreign_host` or `proxied_request` (`src/dashboard/write-guard.ts`). A proxy
that adds no such header and rewrites `Host` to a loopback name is not detected.

Every write route, the action route included, passes the same guard before it runs: a
loopback `Host`, a matching `Origin`, a JSON content type and the per-boot write token
(`src/dashboard/server.ts`, `src/dashboard/write-guard.ts`).

### The remote port

Setting [`VMCP_REMOTE_HOST`](/reference/environment-variables) opens a second port on
`127.0.0.1` for `tailscale serve` to forward to (`src/dashboard/remote/listener.ts`). It serves
the same routes to paired devices only. Until a device is paired, every route answers 401
`not_paired` except the pairing page at `/` and `/app`, `POST /api/pair`, the web manifest and
the app icons (`src/dashboard/remote/gate.ts`). A paired device may extend or skip a rest and
save bodyweight, the weekly check-in and the session check-in. `VMCP_DASHBOARD_CONTROL` decides
the rest: at `release` or higher it may [release the load](#release-load), and at `workout` or
higher it may [connect](#connect) the units, [start](#start-workout) and [end](#end-workout) the workout and move to the
[next exercise](#next-exercise), and at `load` it may [apply the planned load](#apply-planned-load)
and [step it](#step-the-load). Any other write answers 403 `device_not_allowed`
(`src/dashboard/remote/device-writes.ts`).

### Pairing a phone or iPad

These routes answer only on the dashboard's own port, behind the guards above. On the remote port
they answer 401 or 404 (`src/dashboard/remote/pairing-routes.ts`). The `#/devices` page uses them.

- `GET /api/devices` returns `remoteAccess` (`listening`, and the `reason` when it is off), the
  `address` a device opens, `codeExpiresAt` for the live code, and the paired `devices`.
- `POST /api/devices/code` takes `{ kind }`, `phone` or `ipad`, and returns `{ code, expiresAt }`.
  The code works once and lasts 5 minutes. A new one replaces it. It answers 409
  `remote_access_off` when nothing could use a code.
- `DELETE /api/devices/:id` revokes a device. Its next request answers 401, and a stream it has
  open closes within 5 seconds.

## Seeing a PR star on the goals page

`dashboard-mock-drive.mjs --goal=<exerciseId>` drives the whole goal-coach loop with no
device: it puts one working set in the previous week, declares that lift as a priority,
takes the coach's proposed band and accepts it, then drives a set at the current top load
and a heavier one after it. Open `#/goals` when it finishes and the target's card carries
the PR star, because the heavier set is the first reading in the window to pass every
earlier one.

```sh
npm run build && npm run build:dashboard
node scripts/dashboard-mock-drive.mjs --goal=cable-chest-press
# then open http://127.0.0.1:7724/app#/goals
```

The load each set is performed at is written with `device.set_weight` (`--load`, default
100 lb) and recorded on the set, so the same run also gives `goal.propose_targets` and
`history.trend` something to read. Use `--goal-pr-load` to choose how much heavier the
second set is.
