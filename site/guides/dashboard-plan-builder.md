---
diataxis: how-to
audience: [lifter, coach]
status: available
sources:
  - src/dashboard/spa/planner/PlanBuilderPage.tsx
  - src/dashboard/spa/planner/planner-client.ts
  - src/dashboard/spa/planner/target-fields.ts
  - src/dashboard/read-models/plan-tree.ts
  - src/dashboard/plan-api.ts
  - src/dashboard/spa/panels/DashboardChrome.tsx
  - src/dashboard/spa/api-client.ts
  - src/dashboard/server.ts
  - src/dashboard/write-guard.ts
  - src/docs/capture-shots.ts
  - scripts/dashboard-plan-drive.mjs
lastVerified: 2026-09-30
sourced: 2026-09-30
---

# Build a plan on the dashboard

The plan builder is the dashboard page where you build a workout by hand: pick exercises from
the catalog, set their targets, put them in order, and take them out again. It edits the same
plan data that Claude edits with the [`plan.*`](/reference/plan) tools, and the prescription
the live page shows mid-set comes from that data. This page assumes the dashboard is open; if
it is not, start with [Set it up and open it](/guides/dashboard-setup).

<CaptureCallouts
  shot="plan-builder"
  :callouts='[
    {"quote": "Exercise catalog", "text": "The catalog on the left, here searched for chest, with how many exercises match."},
    {"quote": "Push A Block 1 · Week 1 · 3 exercises completed", "text": "A workout in the Workouts list, with its block, week, exercise count and a completed badge."},
    {"quote": "Push A — planned exercises", "text": "The editor for the selected workout."},
    {"quote": "1. Cable Chest Press 3 × 8-10 · @ 140 lb · 90s rest", "text": "One planned exercise: sets, rep range, load and rest."},
    {"quote": "Save targets", "text": "Saves the sets, reps and load you typed for that exercise."}
  ]'
/>

The capture comes from a scripted run on the mock adapter, with the workout written by the
`plan.*` tools before the shot (`src/docs/capture-shots.ts`<!-- anchor: name: 'plan-builder' -->,
`scripts/dashboard-plan-drive.mjs`<!-- anchor: plan.program.create -->).

## Open the builder

Click **plan** in the nav rail. It opens `#/plan`
(`src/dashboard/spa/panels/DashboardChrome.tsx`).

## Pick or start a program

The Program bar at the top lists your programs. Select one to edit it, or type a name into
**New program name** and click **Create program**
(`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: function ProgramBar -->). A new program comes with its first
block, week and workout (`src/dashboard/server.ts`<!-- anchor: //   POST /api/plan/programs                      — create a program + its first -->).

To add another workout to the program, type a name into **New workout name** in the Workouts
panel and click **Add workout**. Click a workout to open it in the editor. The workout the live
session is attached to carries a "training now" badge. A workout with any session linked to it,
by [`plan.attach_to_session`](/reference/plan) or [`plan.complete_workout`](/reference/plan),
carries "completed", so the workout you are training can carry both
(`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: training now -->,
`src/dashboard/read-models/plan-tree.ts`<!-- anchor: activeTemplateId: string | null -->, `src/dashboard/plan-api.ts`<!-- anchor: if ((await store.getAssignmentsForTemplate(template.id)).length > 0) { -->).

## Browse the catalog

The Exercise catalog panel lists every exercise. Type into **Search exercises** to narrow it
by name, or pick a muscle group from the filter. The caption under the filters counts the
matches (`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: aria-label="Search exercises" -->).

## Build the workout

With a workout selected, click **Add** on a catalog row to append that exercise to the
workout. With no workout selected, the Add buttons are off and the caption says "select a
workout to add" (`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: canAdd={templateId !== null && !busy} -->,
`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: select a workout to add -->).

After a click, the button stays off until the new row is on screen. A double-click therefore
adds the exercise once, not twice (`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: ref-guarded in-flight latch -->,
`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: The RECONCILE runs inside the latch -->).

## Retarget an exercise

Each planned exercise has four boxes: sets, the low and high ends of the rep range, and the
load in pounds. Type into the ones you want to change and click **Save targets**. A blank box
leaves that target as it is. A box that is not a number, a value out of range, or a rep range
whose high end falls below its low end shows an error instead of saving (`src/dashboard/spa/planner/target-fields.ts`<!-- anchor: out-of-range -->, `src/dashboard/spa/planner/target-fields.ts`<!-- anchor: CROSS-field rule -->,
`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: parseTargetFields( -->).

## Reorder the workout

Use the up and down arrows on a planned exercise to move it one place. There is no drag
handle (`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: props.onUp?.() -->).

## Delete an exercise

Click the cross on a planned exercise, then click **Remove?** to confirm, or **Cancel** to
keep it (`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: Remove? -->). The exercises below it move
up to close the gap (`src/dashboard/server.ts`<!-- anchor: DELETE /api/plan/exercises/:id -->).

## Changes Claude makes show up on their own

The builder asks the dashboard for the plan every 2 seconds. When Claude adds an exercise with
[`plan.exercise.create`](/reference/plan), it appears in the builder within about 2 seconds,
with no reload. The workout you have selected stays selected across those refreshes
(`src/dashboard/spa/planner/PlanBuilderPage.tsx`<!-- anchor: * `resolveSelectedTemplateId` keeps the operator's selection pinned across those -->,
`src/dashboard/spa/planner/planner-client.ts`<!-- anchor: Why polling, not SSE -->,
`src/dashboard/spa/planner/planner-client.ts`<!-- anchor: PLANNER_POLL_INTERVAL_MS = 2000 -->).

## Why other pages cannot edit your plan

The plan builder is the one page that writes. Each of its edits needs a same-origin request
that carries a per-boot write token (`src/dashboard/server.ts`<!-- anchor: per-boot write token -->,
`src/dashboard/write-guard.ts`<!-- anchor: checkToken(headers.token, expectedToken) -->). A page from another site, open in a browser on the same
machine, cannot make that request, so it cannot change your plan
(`src/dashboard/write-guard.ts`<!-- anchor: What this defends against -->). The guard does not stop another program running as your
user, which can read the token the way it can read the store itself
(`src/dashboard/write-guard.ts`<!-- anchor: another process running as -->).

If the server restarts while the builder is open, your next edit picks up the new token and
tries once more, so you do not need to reload
(`src/dashboard/spa/api-client.ts`<!-- anchor: retries ONCE -->).
