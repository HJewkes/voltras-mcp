---
title: Privacy and local data
description: Where your training record lives, who can reach the dashboard, what leaves your machine and when, how to back the record up, and the promise about device protocol detail.
diataxis: explanation
audience: [lifter, coach]
status: available
sources:
  - src/config.ts
  - src/store/sqlite-store.ts
  - src/dashboard/server.ts
  - src/dashboard/write-guard.ts
  - src/logger.ts
  - src/state/session-recorder.ts
  - src/state/session-journal.ts
  - src/state/journal-config.ts
  - src/state/debug-buffer.ts
  - src/tools/device-tools.ts
  - src/tools/voice-tools.ts
  - src/tools/tts-tools.ts
  - src/integrations/truecoach/client.ts
  - src/docs/protocol-guard.ts
  - site/coaches/consent-and-data-loop.md
  - README.md
  - CLAUDE.md
  - src/store/types.ts
  - src/actions/execute.ts
  - src/sync-command.ts
  - src/sync/host/node/sync-setup.ts
  - src/sync/host/node/sync-key.ts
  - src/sync/host/node/sync-runner.ts
  - src/sync/host/node/open-workout.ts
  - src/sync/store/workout-reader.ts
  - src/sync/workout/columns.ts
  - src/sync/rig/columns.ts
  - tools/sync-server/src/versions/database.ts
lastVerified: 2027-01-02
sourced: 2026-09-30
---

# Privacy and local data

This page explains where your training data lives, who can reach it, and what leaves your
machine. The short answer: it all stays on your machine unless you turn something on.

## Your record is one file on your machine

Every session, set and rep goes into one database file: `~/.voltras/vmcp.sqlite` unless you set
`VMCP_DB_PATH` to move it (`src/config.ts`<!-- anchor: //   - VMCP_DB_PATH               (R8) — sqlite path, default ~/.voltras/vmcp.sqlite. -->). The database is SQLite, run by Node's own built-in
module, so there is no database server and no account (`src/store/node-driver.ts`<!-- anchor: import { DatabaseSync, type StatementSync } from 'node:sqlite'; -->).

The same folder can hold a few other files. The device slot assignments sit there
(`src/config.ts`<!-- anchor: //   - VMCP_SLOT_BINDINGS_PATH         — slot-bindings JSON, default ~/.voltras/slot-bindings.json. -->). A TrueCoach login token, cache and outbox appear there only if you use those
features (`src/config.ts`<!-- anchor: //   - VMCP_TRUECOACH_OUTBOX_DIR        — outbox root, default ~/.voltras/truecoach-outbox. -->, `src/config.ts`<!-- anchor: truecoach-cache -->). An opt-in debugging recorder,
`VMCP_RECORD_SESSION=1`, writes device captures under `~/.voltras/captures`
(`src/state/session-recorder.ts`<!-- anchor: VMCP_RECORD_SESSION=1 -->).

The server also keeps a [session journal](/concepts/session-journal) under `~/.voltras/journal`: one
file per server process with the live cable signal in fitness units, the updates sent to Claude, and
each tool call, so a workout can be replayed later. It is on by default, readable by your user only,
and files older than 90 days are deleted when the server starts. It keeps no tool results, replaces
free text in tool inputs with `[omitted]`, and does not write what you said aloud. Turn it off with
`VMCP_JOURNAL=off`, or delete the folder to remove it (`src/state/journal-config.ts`).

The database also keeps a command trail: one row for each write, whether Claude made it
through a tool or you made it with a tap on the dashboard. A row records the tool, when, in
which session, whether it worked, and a short summary in fitness units such as a load or a rep
count. It never records the arguments of a tool call. For a dashboard tap it also keeps the
result, so a retried tap returns the first answer instead of writing twice
(`src/store/types.ts`, `src/actions/execute.ts`). The dashboard reads the trail back at
`/api/activity` ([Dashboard API](/reference/dashboard-api#command-trail-api-activity)).

Keep one server process per database file. Two processes on the same file can both open it, and
their writes then fail.

## The dashboard only answers your own machine

The server runs a small web dashboard next to itself. It listens on `127.0.0.1`, the address that
only your own computer can reach, so a phone or another computer on your network cannot open it
(`src/dashboard/server.ts`<!-- anchor: deliberate security posture -->, `src/dashboard/server.ts`<!-- anchor: loopback only -->). It sends no headers that
would let another website read its data (`src/dashboard/server.ts`<!-- anchor: CORS headers are intentionally absent -->).

One setting changes that. `VMCP_REMOTE_HOST` opens a second local port that `tailscale serve`
can forward to, for phones and tablets you have paired. It is off unless you set it
(`src/dashboard/remote/listener.ts`).

Most of its routes only read: the live readings, your history, your plan, and your goals
(`src/dashboard/server.ts`<!-- anchor: GET /api/snapshot -->). A small set of routes can change things: six routes that edit
your training plan, two that extend or skip the running rest, and an action route that runs only
tools on a fixed list
(`src/dashboard/server.ts`<!-- anchor: All six carry the SAME guards -->, `src/dashboard/server.ts`<!-- anchor: * name is looked up in the allowlist, its tool's own schema validates `input`, -->).

Every change request passes a guard before anything else happens
(`src/dashboard/server.ts`<!-- anchor: const rejection = checkWriteAccess(writeGuardHeaders(req), access); -->). The guard requires all of these
(`src/dashboard/write-guard.ts`<!-- anchor: Origin must be the sidecar's own origin -->):

- the request is addressed to your own machine by name;
- it comes from the dashboard's own page, not another website;
- it is sent as JSON, which a plain web form cannot do;
- it carries a secret made fresh each time the server starts.

The guard protects you from other web pages. It does not protect you from another program
running under your own account, which could read the database file directly anyway
(`src/dashboard/write-guard.ts`<!-- anchor: another process running as -->).

## What leaves your machine

By default, the server sends nothing to anyone
([Consent and the data loop](/coaches/consent-and-data-loop#local-by-default)).

- **Logs** go to your terminal's error stream only (`src/logger.ts`<!-- anchor: stdio stays reserved -->).
- **Voice.** Listening runs on your machine: speech detection and transcription run inside the
  server process (`src/tools/voice-tools.ts`<!-- anchor: // The listener runs an in-process Silero VAD (onnxruntime-node) gating -->). Speaking uses the voice built into macOS
  (`src/tools/tts-tools.ts`<!-- anchor: // we shell out to macOS's built-in `say` binary — it ships with every macOS -->).
- **Claude.** Tool results do go into your conversation with Claude, because that is how Claude
  reads them. That conversation belongs to your own Claude Code session, which this server does
  not control ([Consent and the data loop](/coaches/consent-and-data-loop#local-by-default)).

Two TrueCoach features can send or fetch data, and both are opt-in:

- **The TrueCoach import** reads your own assigned workouts, and only when a tool call asks it
  to. Apart from logging in, it only reads, and nothing runs on a timer
  (`src/integrations/truecoach/client.ts`<!-- anchor: Nothing runs on a timer -->).
- **The TrueCoach write-back** is a separate tool that posts results into TrueCoach. It is off by
  default and not installed with the server (`src/config.ts`<!-- anchor: //   - VMCP_TRUECOACH_OUTBOX            — 'on' | 'off', default 'off'. -->,
  [Consent and the data loop](/coaches/consent-and-data-loop#truecoach-write-back-experimental-and-gated)).

[Consent and the data loop](/coaches/consent-and-data-loop) covers both features, TrueCoach's
terms of service, and how to switch each one off.

### Sync between your own devices

Sync copies finished workouts to a sync server that you run yourself. **It is off until you turn it
on.** That takes two steps: pair this computer with `voltras-mcp sync pair`, and set
`VMCP_SYNC_SERVER` (`src/sync/host/node/sync-setup.ts`<!-- anchor: if (syncServer === undefined) return 'no_address'; -->).
With either one missing, no request is made.

- **What is sent.** Each finished workout: its times, exercises, loads, sets and reps with the
  recorded movement, your notes, and your answers about effort, food and how you feel. Workouts you
  recorded for someone else go too, with the name you gave them
  (`src/sync/workout/columns.ts`<!-- anchor: export const WORKOUT_COLUMNS = { -->). So does each bar you named, with its weight
  (`src/sync/rig/columns.ts`<!-- anchor: export const RIG_COLUMNS = { -->). The first sync sends your whole history.
- **When.** Soon after Voltras starts, soon after a session ends, and every 5 minutes, but never
  while a workout is open (`src/sync/host/node/sync-runner.ts`<!-- anchor: export const SYNC_TIMING: SyncTiming = -->,
  `src/sync/host/node/open-workout.ts`).
- **Where.** Only to the server you paired with, over https. This computer also fetches what your
  other paired devices sent there. The server keeps every version it received, also of a workout you
  delete later (`tools/sync-server/src/versions/database.ts`).
- **What is not sent.** Your plans and goals, the session journal, log lines, a workout still
  open, and a workout done only on practice units
  (`src/sync/store/workout-reader.ts`<!-- anchor: export const IS_SENDABLE -->). A server started with practice
  units does not sync at all.

The key for your server is in a file of its own that only you can read, not in the database. It is
sent to that server only, and is never printed or logged (`src/sync/host/node/sync-key.ts`).

`voltras-mcp sync status` shows whether sync is on and how much is waiting. `voltras-mcp sync unpair`
deletes the key and stops it. What was sent stays on your server.

## Backing up

`npm run store` exports the whole database to plain text files, rebuilds a database from them,
and checks that the two match. It is your backup and your way out. Stop every
server process before you copy the live file, so the copy is not taken mid-write.

An export holds your whole training record in plain text. Keep it somewhere as private as the
database itself, and delete a practice copy when you are done.

## The promise about device internals

The device maker shared details of how the Voltra communicates to help the community SDK, and
asked that they stay private (`CLAUDE.md`, "Confidentiality / Privacy"). This project keeps that
request.

No raw device messages, byte values or device command codes appear in a log line, a
documentation page or a commit. The everyday tools pass Claude only plain values such as
weights, speeds and counts.
The exceptions are diagnostic tools for hardware debugging: `device.send_raw` takes and returns
raw bytes, and `debug.recent_events` can return them (`src/tools/device-tools.ts`<!-- anchor: wrapHandler(DeviceSendRawInput, async (input) => { -->,
`src/state/debug-buffer.ts`<!-- anchor: * carries the hex-encoded bytes written (`bytesHex`), the byte count -->). `device.send_raw` and `debug.recent_frames` are not
registered at all unless the server runs with `VMCP_DEBUG_TOOLS=on`
([environment variables](/reference/environment-variables)), so a default session cannot call them. A lint rule checks the source
code, and a separate guard checks the generated documentation pages for anything shaped like
device detail (`CLAUDE.md`, "Confidentiality / Privacy"; `src/docs/protocol-guard.ts`<!-- anchor: Shape-based detector -->).
