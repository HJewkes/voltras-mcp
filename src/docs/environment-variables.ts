// The environment variables the server reads, as the published reference lists
// them (VMCP-07.08). The code is the source of truth: `src/config.ts` for most,
// and the module named in `source` for the few read elsewhere. A docs test
// scans `src/` for every `VMCP_*` / `VOLTRA*` read and fails when this list and
// the code disagree in either direction.
//
// Types and defaults only for anything that touches the device session: the
// capture variables name a path, never what a capture holds.

export type OnInvalid =
  | 'stops startup'
  | 'uses the default'
  | 'turns the feature off'
  | 'not checked';

export interface EnvironmentVariable {
  readonly name: string;
  readonly section: string;
  readonly defaultValue: string;
  readonly accepts: string;
  readonly onInvalid: OnInvalid;
  readonly purpose: string;
  /** The file that reads the variable. */
  readonly source: string;
}

const CONFIG = 'src/config.ts';
const JOURNAL_CONFIG = 'src/state/journal-config.ts';
const ON_OFF = '`off` \\| `on`';

export const ENVIRONMENT_VARIABLES: readonly EnvironmentVariable[] = [
  {
    name: 'VOLTRA_ADAPTER',
    section: 'Core',
    defaultValue: '`node`',
    accepts: '`node` \\| `mock`',
    onInvalid: 'stops startup',
    purpose:
      'Which device adapter to use. `mock` runs an in-process simulated device and adds the `mock.*` tools.',
    source: CONFIG,
  },
  {
    name: 'VMCP_MOCK_REPORTS_LOAD',
    section: 'Core',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'With `VOLTRA_ADAPTER=mock` only: the simulated device reports whether its cable is loaded, as a real unit does. Without it a simulated device never reads unloaded, so a dashboard tap that needs slack cables is refused. A real unit ignores it.',
    source: CONFIG,
  },
  {
    name: 'VMCP_DB_PATH',
    section: 'Core',
    defaultValue: '`~/.voltras/vmcp.sqlite`',
    accepts: 'file path',
    onInvalid: 'not checked',
    purpose:
      'The SQLite store for sessions, sets and plans. Give each server that runs at the same time its own path.',
    source: CONFIG,
  },
  {
    name: 'VMCP_SLOT_BINDINGS_PATH',
    section: 'Core',
    defaultValue: '`~/.voltras/slot-bindings.json`',
    accepts: 'file path',
    onInvalid: 'not checked',
    purpose: 'Where the saved left and right device bindings of the `slot.*` tools live.',
    source: CONFIG,
  },
  {
    name: 'VMCP_LOG_LEVEL',
    section: 'Core',
    defaultValue: '`info`',
    accepts: '`debug` \\| `info` \\| `warn` \\| `error`',
    onInvalid: 'not checked',
    purpose: 'Log verbosity. Logs go to stderr, because stdout carries the MCP transport.',
    source: CONFIG,
  },
  {
    name: 'VMCP_MOUNT_RATING_LBS',
    section: 'Core',
    defaultValue: '_unset_',
    accepts: 'positive number',
    onInvalid: 'stops startup',
    purpose:
      'The load rating of the anchor mount, in pounds. Isometric and eccentric-overload peaks above it are refused; unset means unknown, not unlimited, and those tools warn.',
    source: CONFIG,
  },
  {
    name: 'VMCP_LOAD_LIMIT_LBS',
    section: 'Core',
    defaultValue: '_unset_',
    accepts: 'positive number',
    onInvalid: 'stops startup',
    purpose:
      'The most load, in pounds, the server will set on one unit; unset means no limit. Per unit, so two units on one bar can total twice it. Weight, chains and eccentric overload are checked as one combined peak; band and isokinetic weights on their own. A change that raises a setting past it is refused, never clamped; one that only lowers settings always goes through, and guided load is refused whenever it would end over. It does not limit isometric or isokinetic effort, which follows how hard the lifter pulls (up to 400 lb per unit in isometric). Only the environment sets it; `server.health` shows it.',
    source: CONFIG,
  },
  {
    name: 'VMCP_DASHBOARD_PORT',
    section: 'Dashboard and voice',
    defaultValue: '`7723`',
    accepts: 'port number \\| `off` \\| `0`',
    onInvalid: 'uses the default',
    purpose:
      'Port of the local dashboard. `off` or `0` turns it off. A busy port falls back to one the OS picks, so read the URL from `server.health`.',
    source: 'src/server.ts',
  },
  {
    name: 'VMCP_REMOTE_HOST',
    section: 'Dashboard and voice',
    defaultValue: '_unset_',
    accepts: 'host name',
    onInvalid: 'turns the feature off',
    purpose:
      'The full Tailscale name of this computer. Setting it opens a second local port for `tailscale serve`, which answers only paired devices. Unset, there is no remote access. `server.health` reports whether it is listening.',
    source: CONFIG,
  },
  {
    name: 'VMCP_REMOTE_PORT',
    section: 'Dashboard and voice',
    defaultValue: '`7724`',
    accepts: 'port number',
    onInvalid: 'turns the feature off',
    purpose:
      'The local port `tailscale serve` forwards to. Never the dashboard port. If it is busy, remote access stays off; it does not move to another port.',
    source: CONFIG,
  },
  {
    name: 'VMCP_DASHBOARD_CONTROL',
    section: 'Dashboard and voice',
    defaultValue: '`off`',
    accepts: '`off` \\| `release` \\| `workout` \\| `load`',
    onInvalid: 'stops startup',
    purpose:
      "What a dashboard screen may do to the units, on this computer and on a paired device. Each level includes the ones before it. `release` allows [Release load](/reference/dashboard-api#release-load); `workout` allows [Connect](/reference/dashboard-api#connect), which finds the units that are on and connects each saved one, [Start workout](/reference/dashboard-api#start-workout), which opens a session on each connected unit and links it to the plan, [Next exercise](/reference/dashboard-api#next-exercise), which moves each open session to the next planned lift and leaves the load as it is, and [End workout](/reference/dashboard-api#end-workout), which marks the planned workout done and ends every open session; `load` shows the [load the server offers](/reference/dashboard-api#the-offered-load) and allows a tap to [set it](/reference/dashboard-api#apply-planned-load) on each unit or to [step the load](/reference/dashboard-api#step-the-load) by 5 lb, between sets and without switching the load on. Read once at startup, and `server.health` shows it. The unit's own controls are the stop.",
    source: CONFIG,
  },
  {
    name: 'VMCP_CUES',
    section: 'Dashboard and voice',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Spoken coaching cues at set boundaries, macOS only. A startup default: `system.set_cues` changes it at runtime.',
    source: CONFIG,
  },
  {
    name: 'VMCP_CUES_MIDSET',
    section: 'Dashboard and voice',
    defaultValue: '`off`',
    accepts: '`off` \\| `on` \\| `risk`',
    onInvalid: 'stops startup',
    purpose:
      'Lets the cues that fire while the lifter is under load speak too. `risk` allows them only through the cue-delivery layer (`VMCP_CUE_DELIVERY=on`), and only on a set whose set-risk reading is green; amber and red sets, and sets with no reading, stay silent mid-set. A set whose earlier set of the same exercise was recorded by an older server version reads its fatigue as unknown, so under `risk` it stays silent mid-set too. A startup default: `system.set_cues` changes it at runtime.',
    source: CONFIG,
  },
  {
    name: 'VMCP_CUE_DELIVERY',
    section: 'Dashboard and voice',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Speaks the automatic cues through the cue-delivery layer instead: a per-set budget by training tier, one repeated technique focus, and a firmer tone as the set nears failure. Replaces the default cues rather than adding to them, and the two cue switches still gate it.',
    source: CONFIG,
  },
  {
    name: 'VOLTRAS_EFFORT_CUE',
    section: 'Dashboard and voice',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Lets the effort rule choose the one mid-set ending cue and store a cue record with the set. Off until it is validated on a device.',
    source: CONFIG,
  },
  {
    name: 'VOLTRAS_VAD_MODEL',
    section: 'Dashboard and voice',
    defaultValue: 'the bundled model',
    accepts: 'file path',
    onInvalid: 'uses the default',
    purpose:
      'Replaces the voice-activity model that `system.listen_start` uses. A path that does not exist is ignored.',
    source: 'src/voice/vad.ts',
  },
  {
    name: 'VMCP_AUTO_ARM',
    section: 'Recording',
    defaultValue: '`on`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Reps during an open session with no open set open a set and count into it. `off` reports those reps as idle reps only.',
    source: CONFIG,
  },
  {
    name: 'VMCP_JOURNAL',
    section: 'Recording',
    defaultValue: '`on`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Writes the [session journal](/concepts/session-journal): one private file per server process recording the live signal, every push and every tool call. Under the mock adapter it runs only when `VMCP_JOURNAL_DIR` is set.',
    source: JOURNAL_CONFIG,
  },
  {
    name: 'VMCP_JOURNAL_DIR',
    section: 'Recording',
    defaultValue: '`~/.voltras/journal`',
    accepts: 'directory path',
    onInvalid: 'not checked',
    purpose:
      'Where journal files go. Created for your user only; a directory inside a git working tree is refused and the journal does not start.',
    source: JOURNAL_CONFIG,
  },
  {
    name: 'VMCP_JOURNAL_RETENTION_DAYS',
    section: 'Recording',
    defaultValue: '`90`',
    accepts: 'whole number, 1 or more',
    onInvalid: 'stops startup',
    purpose: 'Journal files last written longer ago than this are removed when the server starts.',
    source: JOURNAL_CONFIG,
  },
  {
    name: 'VMCP_PUSH_DETAIL',
    section: 'Recording',
    defaultValue: '`compact`',
    accepts: '`compact` \\| `full`',
    onInvalid: 'stops startup',
    purpose:
      'How much of `rep_finalized` and `set_ended` the client receives. `compact` sends the rep summary line and peak force, and one table row per rep at set close; `full` sends every per-rep field. `set.get` returns full rep detail either way.',
    source: CONFIG,
  },
  {
    name: 'VMCP_REST_TIMER',
    section: 'Recording',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Starts the rest-status push cycle when a set closes on its own. Never started when `session.end` closes the set.',
    source: CONFIG,
  },
  {
    name: 'VMCP_REP_SOURCE',
    section: 'Recording',
    defaultValue: '`analytics`',
    accepts: '`analytics` \\| `firmware`',
    onInvalid: 'stops startup',
    purpose:
      'Which rep pipeline reads draw from. `firmware` is not yet validated on a device; see the [roadmap](/roadmap).',
    source: CONFIG,
  },
  {
    name: 'VMCP_REP_UNRACK_DROP',
    section: 'Recording',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Drops the un-rack artifact rep when a set closes. Off until validated across movement types, because it changes the stored rep count.',
    source: CONFIG,
  },
  {
    name: 'VMCP_REP_ECC_TRUNCATE',
    section: 'Recording',
    defaultValue: '`on`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      "Trims the idle tail off the last rep's lowering phase when a set closes. It deletes no rep.",
    source: CONFIG,
  },
  {
    name: 'VMCP_REP_CORRECTIONS',
    section: 'Recording',
    defaultValue: '_unset_',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'Legacy switch that sets the two variables above together. Either one set on its own wins over it.',
    source: CONFIG,
  },
  {
    name: 'VMCP_DEBUG_TOOLS',
    section: 'Diagnostics',
    defaultValue: '`off`',
    accepts: '`on`',
    onInvalid: 'uses the default',
    purpose:
      'Registers `device.send_raw` and `debug.recent_frames`. Without it neither tool is in `tools/list`. `device.send_raw` writes unchecked commands and can move the motor, and `debug.recent_frames` puts raw telemetry into the transcript, so turn it on for hardware debugging only. Any value other than `on` leaves both off.',
    source: CONFIG,
  },
  {
    name: 'VMCP_DEBUG_BUFFER_SIZE',
    section: 'Diagnostics',
    defaultValue: '`256`',
    accepts: 'positive integer',
    onInvalid: 'uses the default',
    purpose:
      'Capacity of the in-memory buffer behind `debug.recent_frames` and `debug.recent_events`.',
    source: 'src/state/debug-buffer.ts',
  },
  {
    name: 'VMCP_RECORD_SESSION',
    section: 'Diagnostics',
    defaultValue: '_unset_',
    accepts: '`1` \\| `true`',
    onInvalid: 'not checked',
    purpose:
      'Turns on a local capture of the device session for offline replay. `debug.recording_status` reports it.',
    source: 'src/state/session-recorder.ts',
  },
  {
    name: 'VMCP_CAPTURE_DIR',
    section: 'Diagnostics',
    defaultValue: '`~/.voltras/captures`',
    accepts: 'directory path',
    onInvalid: 'not checked',
    purpose: 'Where the session capture is written. Keep it outside any repository.',
    source: 'src/state/session-recorder.ts',
  },
  {
    name: 'VMCP_REPLAY_AT',
    section: 'Diagnostics',
    defaultValue: '_unset_',
    accepts: 'ISO 8601 instant with `Z` or an offset',
    onInvalid: 'stops startup',
    purpose:
      'Starts the server on what the store had recorded by that moment: the session, the finished sets, and the reps so far of an open set. What the store cannot answer is left out, and `/api/snapshot` names it under `replay`. It works on a temporary copy of the store and slot bindings, with the journal, the frame recorder, TrueCoach and remote access off, and it refuses to start unless `VOLTRA_ADAPTER=mock`.',
    source: 'src/state/replay-boot.ts',
  },
  {
    name: 'VMCP_SYNC_SERVER',
    section: 'Sync',
    defaultValue: '_unset_',
    accepts: 'https address',
    onInvalid: 'turns the feature off',
    purpose:
      'The sync server that finished workouts and rigs are sent to and fetched from. Sync is off unless this is set and there is a key file, and it is always off with practice units.',
    source: CONFIG,
  },
  {
    name: 'VMCP_SYNC_KEY_PATH',
    section: 'Sync',
    defaultValue: '`~/.voltras/sync-key.json`',
    accepts: 'file path',
    onInvalid: 'turns the feature off',
    purpose:
      "This computer's key for the sync server, saved by `voltras-mcp sync pair`. Only you may be able to read the file.",
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_USERNAME',
    section: 'TrueCoach',
    defaultValue: '_unset_',
    accepts: 'email',
    onInvalid: 'not checked',
    purpose: 'TrueCoach account email for `truecoach.import_week`.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_PASSWORD',
    section: 'TrueCoach',
    defaultValue: '_unset_',
    accepts: 'string',
    onInvalid: 'not checked',
    purpose: 'TrueCoach password, in plaintext. Prefer `VMCP_TRUECOACH_PASSWORD_CMD`.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_PASSWORD_CMD',
    section: 'TrueCoach',
    defaultValue: '_unset_',
    accepts: 'shell command',
    onInvalid: 'not checked',
    purpose:
      'A command that prints the password, so the secret can stay in the macOS keychain. Wins over `VMCP_TRUECOACH_PASSWORD`.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_CLIENT_ID',
    section: 'TrueCoach',
    defaultValue: 'the id from the sign-in response',
    accepts: 'string',
    onInvalid: 'not checked',
    purpose: 'Overrides the TrueCoach client id the pull reads.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_TOKEN_PATH',
    section: 'TrueCoach',
    defaultValue: '`~/.voltras/truecoach-token.json`',
    accepts: 'file path',
    onInvalid: 'not checked',
    purpose: 'Cached access token, readable by the owner only.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_CACHE_DIR',
    section: 'TrueCoach',
    defaultValue: '`~/.voltras/truecoach-cache`',
    accepts: 'directory path',
    onInvalid: 'not checked',
    purpose: 'Cache of raw TrueCoach responses.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_OUTBOX',
    section: 'TrueCoach',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      "`session.end` writes the session's coach results to a local outbox file. Nothing is uploaded.",
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_OUTBOX_DIR',
    section: 'TrueCoach',
    defaultValue: '`~/.voltras/truecoach-outbox`',
    accepts: 'directory path',
    onInvalid: 'not checked',
    purpose: 'Root directory of the outbox.',
    source: CONFIG,
  },
  {
    name: 'VMCP_TRUECOACH_SUBMIT_ON_END',
    section: 'TrueCoach',
    defaultValue: '`off`',
    accepts: ON_OFF,
    onInvalid: 'stops startup',
    purpose:
      'With the outbox on, each written entry also starts one unattended submit to TrueCoach. Read the [TrueCoach write-back guide](/guides/truecoach#write-back-unattended-gated) first.',
    source: CONFIG,
  },
];
