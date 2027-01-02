---
diataxis: tutorial
audience: [lifter, coach]
status: available
sources:
  - src/dashboard/spa/planner/SessionSummaryPage.tsx
  - src/dashboard/spa/planner/summary/
  - src/dashboard/spa/planner/session-summary-model.ts
  - src/dashboard/spa/planner/session-card-model.ts
  - src/dashboard/spa/panels/DashboardChrome.tsx
  - src/dashboard/spa/routing.ts
  - src/dashboard/read-models/session-summary.ts
  - src/dashboard/read-models/session-previous.ts
  - src/dashboard/read-models/session-free-weights.ts
  - src/dashboard/read-models/session-totals.ts
  - src/dashboard/read-models/session-summary-view.ts
  - src/tools/plan-tools.ts
  - src/coaching/progression.ts
  - src/docs/capture-shots.ts
  - scripts/dashboard-plan-drive.mjs
lastVerified: 2026-12-30
sourced: 2026-12-30
---

# Review a session on the dashboard

This tutorial walks you through the session summary page after a workout. You open it, read
each exercise's card from the sets down to the verdict, and find the load for next time at the
bottom. It assumes the dashboard is already open; if it is not, start with
[Set it up and open it](/guides/dashboard-setup).

The capture below comes from a scripted run on the mock adapter. The summary shows the last
exercise of that run: two sets of Cable Chest Fly, five reps each at 140 lb, against a plan
that asks for 12 to 15 reps (`src/docs/capture-shots.ts`<!-- anchor: name: 'session-summary' -->,
`scripts/dashboard-plan-drive.mjs`).

## 1. Open the summary

Click **review** in the nav rail. It opens `#/summary`
(`src/dashboard/spa/panels/DashboardChrome.tsx`).

With no session named, the page shows the session that ended most recently, looking among the
20 that started most recently. If none of those has ended, it shows the one that started most
recently, the title reads "Session in progress" instead of "Session complete", and a "Session
still open" tag replaces the duration (`src/dashboard/read-models/session-summary.ts`<!-- anchor: const LATEST_SCAN_LIMIT = 20; -->,
`src/dashboard/spa/planner/summary/SummaryHeader.tsx`).

The page loads once and does not poll, because a finished session's numbers do not change
(`src/dashboard/spa/planner/SessionSummaryPage.tsx`<!-- anchor: does not poll -->). If you opened it on a session in
progress, reload the page after [`session.end`](/reference/session) to see the final numbers. Reload
it too after you log a free-weight set.

<CaptureCallouts
  shot="session-summary"
  :callouts='[
    {"quote": "Session complete", "text": "The session has ended. A session still running reads Session in progress."},
    {"quote": "1 lift 2 sets 10 reps 1,400 lb lifted", "text": "Totals for the whole session, across every exercise, then how long it took."},
    {"quote": "Cable Chest Fly Reps Plan 2×12–15", "text": "The exercise and what the plan asks for. Press Reps to open every rep."},
    {"quote": "Set Reps Load Slowed 1 5 140 lb 12% 2 5 140 lb 12%", "text": "One row per set: reps, load and how much the bar slowed. The strip under each row has one piece per rep."},
    {"quote": "Good Set 2 slowed 12% · range and tempo held Est. max 163→163 · 0%", "text": "The verdict for this exercise, the set it read, and the estimated max from first set to last."},
    {"quote": "Next time 135 lb Back off 5 lb Moved well · missed reps", "text": "The load for next time and the step that lands on it."}
  ]'
/>

## 2. Read the totals

The header counts the whole session: lifts, sets, reps, the weight lifted and the time. A set
two units did together counts once, with both cables' work in the weight
(`src/dashboard/read-models/session-totals.ts`<!-- anchor: export async function readExerciseTotals( -->). The weight
leaves out sets with no load, such as band or damper sets, and sets where the other unit's row, load
or reps are missing. It says how many it left out
(`src/dashboard/spa/planner/session-summary-model.ts`, `headerTotals`). Below it, the page
draws one card per exercise the session touched, so a session that moved between lifts shows
each one (`src/dashboard/spa/planner/SessionSummaryPage.tsx`<!-- anchor: One card per exercise the session TOUCHED -->).

A phone lists the cards in workout order. An iPad held upright has two columns and a wider screen
three. There each card goes to the shortest column so far, so past the first row the cards can sit
out of workout order (`src/dashboard/spa/planner/session-card-model.ts`<!-- anchor: export function columnOfEach( -->):

![The session summary on an iPad held upright, with the cards in two columns.](/captures/session-summary-tablet.png)

The **lbs / kg** buttons in the header switch every load on the page. In kg, a step such as
"Back off 3 kg" is the difference between the two loads shown, so it always adds up.

## 3. Check the sets

A card opens with the plan, such as "Plan 3×10–12", then one row per set. Working sets are numbered
within the exercise. Any other set is greyed and named for what it was: "Warm-up", "Technique", or
"Not scored" for a working set the recommendation left out. The two sides of one set share its
number, as "2 L" and "2 R" (`src/dashboard/spa/planner/session-card-model.ts`<!-- anchor: export function cardRows( -->).

Each row gives the reps, the load and how much the bar slowed from the best rep to the last. A wide
card adds the best rep's speed and the estimated one-rep max. An arrow up beside the reps means the
set reached the top of the planned range; an arrow down means it fell short.

The strip or bars on a row show one piece per rep, turning from green to red as the bar slows. Press
the exercise's name, or **Reps**, to open taller bars with the best and last speeds in figures. A
rep with no speed reading has no bar. If that was the last rep, the row shows "—" for how much the
bar slowed.

On a bar two units share, the load reads "80 lb total", or "40 + 45 lb" when the units were set
differently, and the reps are the bar's one count. A line above the plan gives each unit's load and
says that the bar's own weight is not measured. When the other unit's row or load is missing, the
row reads "40 lb, one unit" (`src/dashboard/spa/planner/session-summary-model.ts`<!-- anchor: export function setLoadText( -->).

Free-weight sets you logged with [`set.log`](/reference/set) come after the lifts the device
recorded. A set goes with the last workout that had begun when you logged it, or with the day's first
workout if you logged it before them all
(`src/dashboard/read-models/session-free-weights.ts`<!-- anchor: export async function freeWeightsWith( -->).
Their sets, reps and weight count in the header; the time is still the device session's. A dumbbell
pair reads "35 lb each", and the weight lifted counts both hands. Nothing measured these sets, so the
card shows no rep bars, "—" for how much they slowed, and "No bar-speed data" instead of a verdict. On
a day with no other workout, the free-weight lifts have the page to themselves.

## 4. Read the verdict

Under the sets comes the fatigue verdict: the same word the live page shows mid-set, then what it
read, such as "Set 3 slowed 23% · range and tempo held"
(`src/dashboard/spa/planner/summary/VerdictLine.tsx`). The coloured bar beside it only repeats the
word. The verdict reads the exercise's worst working set, measured by velocity loss
(`src/dashboard/read-models/session-summary-view.ts`<!-- anchor: Worst within-set velocity loss -->). On a tie it reads the later set
(`src/dashboard/read-models/session-summary.ts`<!-- anchor: Ties go to the LATER set -->). What the verdict words mean is
explained in [Fatigue and pacing](/concepts/fatigue-and-pacing). The next line gives the estimated
one-rep max of the first working set and the last.

With no verdict, the card says why instead: no working sets to score, or no bar-speed data.
Hover the label for the reason.

**There is no effort number yet.** "RIR · Calibrating" in the header marks it: the page shows
no RPE and no reps in reserve until the lifter has a fitted effort profile the dashboard can
trust. Hover it for the reason. That work is VW-485; see
[Effort readout](/coming-soon/effort-readout).

## 5. Read the recommendation

The bottom of the card gives next time's load, and the step that lands on it: "Add 5 lb", "Hold" or
"Back off 5 lb". The load is the heaviest working load of this session plus the step
(`src/dashboard/spa/planner/session-summary-model.ts`<!-- anchor: export function nextLoad( -->). On a bar two units
share, the load reads "84 lb total" with "42 lb each" under it, and the step counts both units. The step
is never coloured as an alarm. Hover it for the rule's own reasoning; in kg that text keeps its lb
numbers and says so.

If you have trained the exercise before, a "Last:" line gives the working sets of the session
before this one, such as "Last: 3×15 @ 100 lb"
(`src/dashboard/read-models/session-previous.ts`). Reps that differ are listed, or given as a
range past five sets. A lighter set shows only if it was started as a working set by name;
otherwise it is taken for a warm-up and left out. On a bar two units share, the load is both
units added and says "total". Test sessions and sessions you have not marked as training never count, and an older session's
page keeps comparing with the one before it.

The next load comes from the same rules that [`plan.suggest_progression`](/reference/plan) runs
(`src/tools/plan-tools.ts`<!-- anchor: export async function suggestNextLoad( -->, `src/dashboard/read-models/session-summary.ts`<!-- anchor: await suggestNextLoad(store, { -->).
After a break, or for a lift you left out for weeks, that is a lighter load, and both give the
same one. After more than six months away neither gives a load, and the card reads "No
recommendation": ask Claude for a starting load. The page assumes an intermediate tier, while the tool reads your own, so only the
advice about adding a set can differ
(`src/coaching/progression.ts`<!-- anchor: tier: 'intermediate' -->).

If you have trained the exercise on a later day, an older session's page leaves "Next time" out:
the later session sets it. Only the "Last:" line stays (`src/dashboard/read-models/session-summary.ts`<!-- anchor: await wasTrainedLater(store, -->).

When the verdict and the step point opposite ways, a short label says so, for example "Moved
well · missed reps" (`src/dashboard/spa/planner/session-summary-model.ts`<!-- anchor: export function disagreement -->). It also
shows your usual rep range at this load, once your history has enough sets for one, and flags a
load whose effort has drifted from the plan. Hover any of these for the detail.

The recommendation needs a plan. The card reads "No recommendation" when the sets named no
exercise, when there is no active training program, when the current program does not
prescribe the exercise, or when the session was more than six months ago; hover it for which
(`src/dashboard/read-models/session-summary.ts`<!-- anchor: No active training program -->). To get one, build the workout first:
see [Build a plan on the dashboard](/guides/dashboard-plan-builder).

## 6. Open an older session

`#/summary/<sessionId>` opens the summary for one session by its id
(`src/dashboard/spa/routing.ts`). Ask Claude to call [`session.list`](/reference/session)
for the ids of recent sessions, then type the address: for example `/app#/summary/` followed
by the id.
