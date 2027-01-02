# Stop-word simulation

Measures how often the listener hears "stop" while the coach is speaking. It makes speech files
with made-up voices, mixes a stop word over or after a spoken line, and feeds the sound to the
real `VoiceListener` with the real voice detector and the real whisper model.

It plays nothing, opens no microphone, connects to no unit and reads no store.

```sh
npm run build
node tools/stop-word-sim/run.mjs                                  # every group, this checkout
node tools/stop-word-sim/run.mjs --groups after,answer-alone      # some groups
node tools/stop-word-sim/run.mjs --build ../main --build .        # compare two built checkouts
node tools/stop-word-sim/run.mjs --groups during --list-missed    # name each miss
```

Needs `espeak-ng`, `ffmpeg` and the `tiny.en` whisper model (`node scripts/ensure-whisper.mjs`).
It runs two processes at a time and whisper uses several cores in each, so do one run at a time. Made speech and whisper's answers are kept in
`$TMPDIR/stop-word-sim` (or `STOP_SIM_CACHE`), so a second build is much quicker than the first.

| Group             | What happens                                             | Good result      |
| ----------------- | -------------------------------------------------------- | ---------------- |
| `during`          | "Stop!" 0.2 to 2.7 s after a full cue starts             | a stop is heard  |
| `during-one-word` | the same moments, over the one-word cues                 | a stop is heard  |
| `after`           | "Stop!" 150 to 600 ms after a cue ends                   | a stop is heard  |
| `after-same-word` | a stop word just after a line that holds the same word   | a stop is heard  |
| `line-alone`      | a line, and nobody speaks                                | nothing released |
| `answer-alone`    | the app's own "Stopping. Weight off.", and nobody speaks | nothing released |

**What it cannot tell you.** There is no room, speaker, microphone, music or real voice in it. Use
it to compare two builds, not to decide that a stop is safe. That needs a trial on real units,
with the unit's own controls as the stop.

`STOP_SIM_WHISPER` names a module to use in place of `nodejs-whisper`, for a machine where that
package's prebuilt engine does not run. It must export `transcribeDetailed`.
