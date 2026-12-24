---
title: The session journal
description: The private file each server process writes about a workout, what is in it and what is left out, how long it is kept, and how to turn it off or delete it.
diataxis: explanation
audience: [lifter, developer]
status: available
sources:
  - src/state/session-journal.ts
  - src/state/journal-redact.ts
  - src/state/journal-files.ts
  - src/state/journal-config.ts
  - src/state/journal-install.ts
  - src/tools/tool-call-journal.ts
  - src/state/channel-publisher.ts
  - src/state/live-signal.ts
lastVerified: 2026-12-07
sourced: 2026-12-07
---

# The session journal

While the server runs, it keeps a journal: a plain-text record of the workout in the order things
happened, each line with its time. It exists so a session can later be replayed and timed. Nothing
reads it during a workout, and nothing sends it anywhere.

## Where the files are

Each server process writes one file in `~/.voltras/journal`, named
`vmcp-journal-<UTC start time>-<process id>.jsonl` (`src/state/journal-files.ts`). Set
`VMCP_JOURNAL_DIR` to put them somewhere else ([environment variables](/reference/environment-variables)).

The folder and every file are readable by your user only. The server will not write a journal into
a folder that sits inside a git working tree, so a workout record cannot end up committed by
accident; it logs a warning and runs without one (`src/state/journal-files.ts`,
`src/state/journal-install.ts`).

## What a file holds

One JSON object per line, each with a time `t` in milliseconds since 1970 and a `kind`
(`src/state/session-journal.ts`):

- **`journal`**: an `opened` line first and a `closed` line on a clean shutdown.
- **`signal`**: the live cable signal, about eleven readings a second while a device is connected,
  with phase changes, finished reps and set starts and ends. It is in fitness units: position along
  the cable, speed in m/s and force in pounds (`src/state/live-signal.ts`). No raw device data is
  written.
- **`push`**: every update the server sent to Claude, as sent (`src/state/channel-publisher.ts`).
- **`tool`**: every tool call, with its name, the kept part of its input, whether it worked, its
  error code if it did not, and how long it took (`src/tools/tool-call-journal.ts`).

Expect about 7 MB per hour of connected device time, almost all of it the live signal.

## What is left out

Tool inputs can hold free text, so the journal keeps only part of them (`src/state/journal-redact.ts`):

- **Kept:** numbers, true/false values, and short single-token strings such as ids, slot names,
  modes and dates.
- **Replaced by `[omitted]`:** any other string, such as a sentence, a note or a search. Strings under
  keys that hold free text are replaced even when they are one word: `notes`, `note`, `reason`,
  `label`, `name`, `description`, `content`, `text`, `query`, `goal`, `focus`, `wording`, `ifThen`,
  `lifter`, `exerciseName`, `deviceName`, `comment`, `message`, `transcript` and `utterance`.
- **Not kept at all:** the input to `device.send_raw`, and the input of the few tools that check their
  input themselves rather than through the shared helper (`system.speak`, `system.listen_start`,
  `system.listen_stop`, and the `mock.*` tools). Those lines still record the name, outcome and time.
- **Tool results** are never kept, only whether the call worked.
- **What you said.** Updates that carry your spoken words (what the microphone heard, a matched stop
  phrase, a voice command) are kept as their type, device and time only. The words are not written.
  Recording them will be a separate setting that is off unless turned on, and every file's `opened`
  line says `voiceText: false` until then.

The journal is not part of the store, so `npm run store` exports never include it
([Privacy and local data](/concepts/privacy-and-local-data#backing-up)).

## How long it is kept

When the server starts, it deletes journal files that were last written more than 90 days ago. It
only deletes files in its own folder whose names it would have made; anything else there is left
alone (`src/state/journal-files.ts`). Set `VMCP_JOURNAL_RETENTION_DAYS` to keep them for a
different number of days.

## Turning it off and deleting it

- Set `VMCP_JOURNAL=off` before the server starts, and no file is written (`src/state/journal-config.ts`).
- Under the mock adapter the journal is off unless `VMCP_JOURNAL_DIR` names a folder, so tests and
  demo runs never write to your real journal.
- To delete the journal, stop the server and remove the folder: `rm -r ~/.voltras/journal`. Your
  training record in the database is not affected.

A write that fails, such as on a full disk, is logged once and dropped. It never interrupts the
device or fails a tool call (`src/state/session-journal.ts`).
