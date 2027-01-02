---
diataxis: explanation
audience: [lifter, coach]
status: coming-soon
statusNote: 'Body map: weekly sets per muscle against population volume landmarks, per-muscle strength trend and planned-vs-done. Tapping a muscle opens a side sheet with its last-trained line. It is built, but so far it has only been shown on seeded data. Landmarks are population defaults, not yours.'
tracking: VW-918 (internal tracker)
sources:
  - src/dashboard/spa/body/BodyPage.tsx
  - src/dashboard/spa/body/body-client.ts
  - src/dashboard/spa/body/BodyView.tsx
  - src/dashboard/spa/body/body-sheet-model.ts
  - src/dashboard/spa/panels/DashboardChrome.tsx
  - src/dashboard/read-models/muscle-set-scope.ts
  - src/dashboard/read-models/muscle-week.ts
  - src/dashboard/read-models/muscle-recovery.ts
  - src/dashboard/muscle-strength-api.ts
  - src/dashboard/server.ts
  - scripts/dashboard-body-seed.mjs
  - src/docs/capture-shots.ts
  - src/docs/preview-seeds.ts
  - scripts/dashboard-preview.mjs
lastVerified: 2026-10-15
sourced: 2026-09-30
---

# Body map

The body map is the `#/body` page of the wall dashboard. It shows how many working sets each
muscle got this week, which lifts are getting stronger, and what your plan still owes. The
page is in the dashboard's side rail as "body" (`src/dashboard/spa/panels/DashboardChrome.tsx`<!-- anchor: body: { name: 'body' } -->).

## What the page shows <Badge type="warning" text="Coming soon" />

The page asks the dashboard for four things every 2 seconds, all at once, and shows three of
them (`src/dashboard/spa/body/BodyPage.tsx`<!-- anchor: fetchMuscleRecovery() -->). The fourth, recovery, appears only in the muscle side sheet, described
[below](#recovery-the-last-trained-line).

- **This week.** Working sets per muscle, set against volume landmarks, from
  `/api/muscle-week` (`src/dashboard/spa/body/body-client.ts`<!-- anchor: /api/muscle-week -->, `src/dashboard/spa/body/BodyView.tsx`<!-- anchor: function ThisWeekPanel -->).
- **Recent PRs.** Each lift's best estimated one-rep max over 12 weeks and its trend, from
  `/api/muscle-strength` (`src/dashboard/spa/body/body-client.ts`<!-- anchor: /api/muscle-strength -->, `src/dashboard/spa/body/BodyView.tsx`<!-- anchor: function RecentPrsPanel -->). Left and right sides
  get separate trends, never an average (`src/dashboard/muscle-strength-api.ts`<!-- anchor: PER SIDE, NEVER POOLED -->).
- **Next up.** The planned sets your current program week still owes, from `/api/muscle-plan`
  (`src/dashboard/spa/body/BodyView.tsx`<!-- anchor: function NextUpPanel -->).

## Why it is not ready yet <Badge type="warning" text="Coming soon" />

Every picture of this page so far comes from seeded data. The published screenshot below is
made by writing a plausible training week straight into the store, not by lifting
(`scripts/dashboard-body-seed.mjs`<!-- anchor: writes the STORE directly -->, `src/docs/capture-shots.ts`<!-- anchor: name: 'body' -->). Nobody has yet
checked the page after a real session on a real Voltra.

The mock adapter cannot fill this page either. Only your own working sets count: a set is left
out when it has a guest lifter, came from the mock adapter, is not a working set, or has no reps
(`src/dashboard/read-models/muscle-set-scope.ts`<!-- anchor: set.source === 'mock' -->). So with `VOLTRA_ADAPTER=mock` the page
stays empty, on purpose.

Three more things can leave the page empty after real training:

- A set only counts toward a muscle when the set is tied to a known exercise
  (`src/dashboard/read-models/muscle-set-scope.ts`<!-- anchor: export function titanMusclesFor -->). Name the exercise with
  `session.set_exercise` before you lift.
- The page always shows the current week (`src/dashboard/spa/body/body-client.ts`<!-- anchor: json('/api/muscle-week') -->,
  `src/dashboard/server.ts`<!-- anchor: if (raw === null || raw === '') return new Date() -->). If you have not trained this week, the figure is blank.
- Next up is empty unless a program week is active today
  (`src/dashboard/muscle-plan-api.ts`<!-- anchor: const active = await findActiveWeek(state.store); -->, `src/dashboard/spa/body/body-client.ts`<!-- anchor: /** `null` when no training week is active — see this module's header. */ -->).

<CaptureCallouts
  shot="body-week"
  :callouts='[
    {"quote": "SETS 28 MUSCLES 5 PRODUCTIVE 1", "text": "This week at a glance: working sets, muscles trained, and muscles in the productive zone."},
    {"quote": "Chest 15/14", "text": "A muscle past the top of the range that helps most."},
    {"quote": "Biceps 3/10", "text": "A muscle still under the fewest sets that help."},
    {"quote": "Cable Lat Pulldown Pull B 4 sets", "text": "Next up: what the current program week still owes, one row per lift."},
    {"quote": "Cable Chest Press Chest 221.7 lb (+12.7)", "text": "A recent PR: the best estimated one-rep max for the lift, and its change."}
  ]'
/>

_Seeded preview data, not a real session._

## Preview it without a device <Badge type="warning" text="Coming soon" />

You can open this page on your own machine with no Voltra and no workout. Build once, then
start the preview:

```sh
npm run build && npm run build:dashboard
npm run dashboard:preview -- body
```

The command starts a server on a scratch store, seeds it with the same training week as the
screenshot above, and prints the page address. Open that address in a browser. Press Ctrl-C
to stop; that also deletes the scratch store. Your real store at `~/.voltras/vmcp.sqlite` is
never opened (`scripts/dashboard-preview.mjs`<!-- anchor: // only inside a session. This boots one mock-adapter server on a scratch store, -->, `scripts/dashboard-preview.mjs`<!-- anchor: is never opened -->,
`scripts/dashboard-preview.mjs`<!-- anchor: scenarioDbPath(dbDir, 'goals') -->, `scripts/dashboard-preview.mjs`<!-- anchor: scenarioDbPath(dbDir, 'summary') -->, `src/docs/preview-seeds.ts`<!-- anchor: name: 'body' -->).

The preview can fill this page only because it writes recorded sets into the store. Mock sets
never count on this page, so a mock-adapter workout leaves it empty
(`src/dashboard/read-models/muscle-set-scope.ts`<!-- anchor: set.source === 'mock' -->).

## Landmarks are population defaults <Badge type="warning" text="Coming soon" />

The landmarks on this page are weekly set counts: the fewest sets that still help a muscle
grow, the range that helps most, and the most you can recover from. They are the same numbers
for everyone. They are copied reference values, not numbers
learned from your training (`src/dashboard/read-models/muscle-week.ts`<!-- anchor: LANDMARKS ARE POPULATION DEFAULTS -->,
`src/dashboard/read-models/muscle-week.ts`<!-- anchor: export const POPULATION_VOLUME_LANDMARKS: Readonly<Record<TitanMuscleGroup, VolumeLandmarks>> = { -->). The page says so under This week
(`src/dashboard/spa/body/BodyView.tsx`<!-- anchor: landmarkBasis -->). Read a muscle's colour as "how this week compares
to a typical lifter," not as "how this week compares to what you can recover from."

Landmarks fitted to you do not exist yet. That is a known limitation (VW-146), not something
this page is waiting on.

## Recovery: the last-trained line <Badge type="warning" text="Coming soon" />

Tapping a muscle opens a side sheet over the figures
(`src/dashboard/spa/body/BodyView.tsx`<!-- anchor: <MuscleStrip data={muscleStripData(data.week)} onMusclePress={drill?.onMusclePress} /> -->, `src/dashboard/spa/body/BodyView.tsx`<!-- anchor: function MuscleSheet -->).
Recovery shows up there as a "Last trained" line, built from `/api/muscle-recovery`
(`src/dashboard/server.ts`<!-- anchor: if (pathname === '/api/muscle-recovery') { -->, `src/dashboard/spa/body/body-sheet-model.ts`<!-- anchor: const lastTrained = recoveryLine(rowFor(data.recovery?.muscles, slug)); -->). The line
states what happened, when you last trained the muscle and how that session went against the
one before, and never a recovery verdict or a countdown
(`src/dashboard/spa/body/body-sheet-model.ts`<!-- anchor: never a recovery verdict or countdown -->). After a
break of 15 or more days, the line shows the date of that session in place of the number of
days. It does not say how long a muscle needs
before you can train it again, because no per-muscle number for that exists to cite
(`src/dashboard/read-models/muscle-recovery.ts`<!-- anchor: WHAT THIS DELIBERATELY DOES NOT COMPUTE -->). The
[dashboard API reference](/reference/dashboard-api) describes what it returns.

## What is still open <Badge type="warning" text="Coming soon" />

Two gates remain before this page leaves coming soon:

- One check of the page after a real session on a real Voltra.
- VW-918: the per-day grouping and the week label still use UTC days, not your local days.
