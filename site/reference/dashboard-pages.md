---
title: Dashboard pages
description: One row per wall dashboard page, with its status, its route, how to open it and the read-model endpoints it calls.
diataxis: reference
audience: [lifter, coach, developer]
status: available
sources:
  - src/dashboard/spa/routing.ts
  - src/dashboard/spa/panels/DashboardChrome.tsx
  - src/dashboard/spa/main.tsx
  - src/dashboard/spa/live-stream.ts
  - src/dashboard/spa/planner/planner-client.ts
  - src/dashboard/spa/goals/goals-client.ts
  - src/dashboard/spa/body/body-client.ts
  - src/server.ts
  - src/dashboard/read-models/muscle-set-scope.ts
  - src/dashboard/read-models/session-summary.ts
  - src/dashboard/spa/live-page/stage-variant.ts
  - src/dashboard/spa/live-page/RestView.tsx
  - src/dashboard/spa/live-page/ExerciseHeader.tsx
  - src/tool-registry.ts
  - src/tools/truecoach-tools.ts
  - src/dashboard/spa/checkin/CheckinPage.tsx
  - src/dashboard/spa/checkin/CheckinSteps.tsx
  - src/dashboard/spa/goals/review-copy.ts
  - src/actions/allowlist.ts
lastVerified: 2026-10-15
---

# Dashboard pages

The wall dashboard is a local web page that the server starts beside the MCP transport. Ask
`server.health` for `dashboardUrl`: it names the port the dashboard actually bound, which is
`7723` unless that port was busy or `VMCP_DASHBOARD_PORT` says otherwise. Each page below is a
hash route, so you open it by adding the route to that URL, for example
`http://127.0.0.1:7723/app#/plan`. An unknown route opens the live page.

The status words are the ones defined on the [page status](/status) page. A page marked
Coming soon is built, but it is not usable end to end yet; its status word links to the page
that says what does not work.

| Status                                 | Route       | How to open it                                                                          | Read-model endpoints                                                                   |
| -------------------------------------- | ----------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Available                              | `#/`        | The dashboard URL itself, or **live** in the nav rail.                                  | `/api/snapshot` (polled), `/api/stream` (server-sent events), `/api/session-plan`      |
| Available                              | `#/plan`    | **plan** in the nav rail.                                                               | `/api/plan-tree`, `/api/exercises`; edits go to `/api/plan/*`                          |
| Available                              | `#/summary` | **review** in the nav rail, for the latest session; `#/summary/:sessionId` for another. | `/api/session-summary/:sessionId`                                                      |
| [Coming soon](/coming-soon/goals-page) | `#/goals`   | **goals** in the nav rail.                                                              | `/api/goals`, `/api/goal-progress`                                                     |
| Available                              | `#/checkin` | **check-in** in the nav rail.                                                           | none; each step posts to `/api/actions/:name`                                          |
| [Coming soon](/coming-soon/body-map)   | `#/body`    | **body** in the nav rail.                                                               | `/api/muscle-week`, `/api/muscle-strength`, `/api/muscle-plan`, `/api/muscle-recovery` |
| Available                              | `#/devices` | **phones** in the nav rail, on the Mac only.                                            | `/api/devices`                                                                         |
| Available                              | `#/weight`  | The link under the bodyweight card on `#/goals`; not in the rail.                       | `/api/weight`                                                                          |

## What each page shows

**Live (`#/`).** The current set as it happens, with velocity loss and form and tempo lights
against the set's stop threshold. Under the prescription it shows the effort target for a
working set: the plan's RPE as written, else the target for your training tier, marked
"(assumed tier)" when no tier was declared. Hover it for what the target rests on. A session
with no plan shows no target. The page does not show an effort estimate (RPE or reps in
reserve) read off the set yet.

**Plan builder (`#/plan`).** Browse the exercise catalog, then build, change or reorder a
workout. Lifts a coach adds with the `plan.*` tools appear without a reload, because the page
polls. Edits from the page need the dashboard's write token, which the page fetches for itself.

**Session summary (`#/summary`).** A per-exercise fatigue verdict, form lights and the worst
velocity loss for one session. It does not show an effort estimate yet.

**Goals (`#/goals`), coming soon.** Declared priorities with their committed and stretch
bands, the weekly trajectory, and bodyweight and attendance cards. The `goal.*` tools that set
goals are available; the page itself has only been exercised on seeded data so far. When some
past days are not yet marked as training or test, the page says its numbers leave them out.

**Check-in (`#/checkin`).** The weekly check-in as four steps: your bodyweight with an
optional note, three ratings for the week (hunger, diet plan adherence and sleep), the weekly
bodyweight review, where you accept, decline or put off any proposal it makes, and a done
screen. Each step
writes through an allowlisted MCP tool (`profile.log_bodyweight`,
`profile.log_weekly_checkin`, `goal.weekly_review`); nothing on the page calls Claude.

**Body (`#/body`), coming soon.** Weekly sets per muscle against volume landmarks, a strength
trend per muscle, and planned against done for the current week. Pressing a muscle opens a
side sheet whose "Last trained" line says when it was last worked. It has only been shown on
seeded data so far. The landmarks are population defaults, not values fitted to you. Sets
recorded against the mock adapter never count on this page.

**Phones (`#/devices`).** Pairs a phone or iPad, lists the paired ones and revokes them. It shows a
QR code that holds only the dashboard's address, and a code to type into the device. When remote
access is off it says so, and why. A paired device can see the workout, change the rest, and save
effort, bodyweight and check-ins. It can also release the load where
[`VMCP_DASHBOARD_CONTROL`](/reference/environment-variables) allows it, which is off by default. It
can start or end a workout and move to the next exercise at the `workout` level. At the `load`
level it can also change the weight a unit is set to, between sets
(`src/dashboard/spa/control/LoadCard.tsx`). No page has a button that loads a unit.

**Weight (`#/weight`).** One chart of the bodyweight over 3 months, a year or all of it: each
counted reading as a dot and the 7-day trend as a line (the mean of the counted readings, drawn
with 3 or more in the week). The line breaks where more than 14 days pass between trend values,
and nothing is drawn inside the gap. Where there is no trend, weekly weigh-ins get a finely
dashed line of their own: each point is the mean of a weigh-in and the one before, when the two
are at most 16 days apart and from the same kind of scale; a day with a trend never gets one.
With 4 of its points in the span, the 4- and 8-week rates are read from that line and say
"from weekly weigh-ins". Past today a dashed line carries the trend on for 4 weeks
at half the rate of the last 8 weeks, or flat with no 8-week rate, inside a band as wide as 8 in
10 of the same projection's own past misses were, read from every earlier day up to the end of
the last whole week. With fewer than 60 past 4-week windows to learn from there is no projection.
The chart always looks 4 weeks past today, and a line under it says the band's claim. A faint band
of one typical day's spread sits around the trend line, so a run of readings above or below it is
easy to see. For the first 4 weeks of a declared phase the dashed line is held flat, and the
phase's first two weeks are hatched "includes water"; from day 28 the rate is read over 8 weeks or
since the phase began, whichever is shorter. After 5 or more days between weigh-ins in a stretch
that had a trend, the first
readings back often sit well off the trend and mostly settle within weeks, so for 14 days from
the first one back the projection is not drawn, the 4- and 8-week rates say they are held and
until when, and the chart marks those days "settling"; the dots and the trend line are drawn as
always. When this meets a new phase, settling holds the projection for its 14 days, then the
phase's flat line applies. Each milestone is a line. Where the band's far edge meets one inside those 4 weeks the line
carries a span of dates, never one day; a reached milestone carries the day it was reached, and
one the band does not wholly reach in 4 weeks carries no date. An accepted bodyweight goal with a weekly rate adds it as a thin
solid line from the trend when the phase began, compounding each week, and the legend names it
("planned: 0.5% a week down"). It is a plan, not a forecast: no trend, rate, projection or
milestone reads it, it stays while readings settle, and nothing on the page says the trend is
over or under it. A clinic scale's readings are a grey line of their own, joined at most 16 days apart and
never to a home reading, and no trend, rate, projection or milestone reads them; a reading whose
date is known only to its month is drawn hollow, and the legend says both when the range shows
one. Above the chart sit the trend, the distance to the next milestone and the rate over the
last 4 weeks. A held milestone ("every reading under a weight for 28 days") shows its window as one
mark a day: filled for a reading under, outlined for one at or over, and blank for a day without a
weigh-in. Below come two small charts: the change in the trend each week, and the waist under its
4-week mean, broken after more than 21 days without a reading. Then body scans: three titled bands, weight,
fat and lean mass, and waist, on one time axis from the first test. Each test is a point with a
wide pale bar (one test's error) and a narrow solid bar (the smallest change a repeat test can see);
nothing is drawn between tests. When fat and lean sit far apart they get a row each at the same
pounds per pixel. Between each pair of tests the chart prints the weight change beside the fat and
lean change; on a phone, or when two tests sit too close, a small table holds them instead. A change
no larger than a repeat test can see reads "too small to tell". A gain and a loss use the
same colour. After a gap the page leads with the reading, then says a trend needs 3 weigh-ins in a
week. The latest waist reading and body-scan test show their date, and are muted once older than 60
days; a small chart's dates carry the year when its readings reach outside this year. A test
whose date is known only to its month shows the month and year, as "Jan 2025", in the card and
the change table, never a day. Two tests that name the same machine or place are read as one
machine; when either names none the change says "machine not stated". A small
chart with no readings is one short row. On a phone the chart runs the card's full width, looks 6
weeks past today, and marks each milestone by its value at the right edge, with the names and
dates listed under it. The page is not in the rail, and the wall never opens it by itself.

## Capability to screen

Each row names the tools whose calls put something on a screen. The status word is the same
one the table above gives for that route.

| Screen             | Route       | Status                                 | What you see                                                                                                                              | Tools that put it there                                                                                                                                                                                                    |
| ------------------ | ----------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live, during a set | `#/`        | Available                              | The device, the current set, velocity against the set's stop line, the fatigue card, the load, the prescription and its effort target     | `device.connect`, `session.start`, `set.start` (or auto-arm on your own reps), `device.set_weight` for the load, `plan.attach_to_session` for the prescription and its RPE, `profile.set_training_background` for the tier |
| Live, resting      | `#/`        | Available                              | The set you just finished with its effort target, its verdict, the rest ring and the pace footer                                          | `set.end`; the ring counts down the rest the attached plan sets for the lift, else a default                                                                                                                               |
| Live, two devices  | `#/`        | Available                              | Left and right velocity on one chart                                                                                                      | `device.connect` once with `slot` set to `left` and once to `right`; `slot.bind` remembers each device's side                                                                                                              |
| Session summary    | `#/summary` | Available                              | A fatigue verdict per exercise, form lights, the worst velocity loss and a progression recommendation                                     | `session.start`, `set.start` and `set.end` for the sets; `plan.program.create` and `plan.exercise.create` for the recommendation, which needs the exercise prescribed in the current program                               |
| Plan builder       | `#/plan`    | Available                              | The exercise catalog and the workout editor                                                                                               | `plan.program.create`, `plan.template.create`, `plan.exercise.create`, `truecoach.import_week`, and the page's own edits                                                                                                   |
| Check-in           | `#/checkin` | Available                              | Your bodyweight, three ratings for the week and the weekly bodyweight review, one step at a time                                          | The page's own taps, through `profile.log_bodyweight`, `profile.log_weekly_checkin` and `goal.weekly_review`; the review reads a bodyweight goal set with `goal.accept_target`                                             |
| Goals              | `#/goals`   | [Coming soon](/coming-soon/goals-page) | Priorities with committed and stretch bands, the weekly trajectory, and bodyweight and attendance cards                                   | `goal.declare_priorities`, `goal.propose_targets`, `goal.accept_target`, `set.end`, `profile.log_bodyweight`, `profile.set_diet_phase`                                                                                     |
| Body               | `#/body`    | [Coming soon](/coming-soon/body-map)   | Weekly sets per muscle, a strength trend per muscle, planned against done this week, and a per-muscle sheet with when it was last trained | `set.end` on a real device, `session.set_exercise` to name the lift, `plan.exercise.create` for the week's planned sets, `profile.set_diet_phase`                                                                          |
| Phones             | `#/devices` | Available                              | A QR code with the address, a code to type into the device, and the paired phones and iPads                                               | Your own taps on the page; nothing in the chat fills it                                                                                                                                                                    |
| Weight             | `#/weight`  | Available                              | The trend chart with its projection and milestones, the held window, the change each week, waist, and body scans as fat and lean mass     | `profile.log_bodyweight` or the check-in for readings, `profile.set_diet_phase` for the phase, `profile.set_weight_milestones` for the milestones                                                                          |

The `goal.*` tools are available today. The Coming soon label on the Goals row is about the
page, not the tools.

### What never shows on a screen

Some tools answer only in the conversation, and no dashboard page reads what they return:
`report.session_results`, `report.weekly`, `metrics.compute`, `coaching.explain` and
`progression.get_for_exercise`. Ask for them in the chat.

For the endpoint shapes behind each screen, see the [dashboard API](/reference/dashboard-api).
