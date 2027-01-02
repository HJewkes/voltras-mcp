// The wall dashboard's coaching lines (VW-727), as sourced fragments: the live
// stage captions in `ui/live/live-copy.ts`, the calibrating-goal lines in
// `goals/calibration-copy.ts` and the session-completion page's labels and tips.
// `{{token}}` slots are filled with `fillSlots`.

import type { Fragment } from './fragments.js';

const CALIBRATION_HONESTY =
  'Says what a calibrating goal still waits on, so a starting ramp never reads as a target ' +
  'based on the lifter’s own lifts.';
const NOT_A_READING =
  'Labels the effort figure as a target or an assumption so it never reads as a measured reading.';
const MARKS_DERIVED_REST =
  'Marks a rest derived from the training goal so it never reads as the coach’s number; the ' +
  'rest lengths carry their own citations.';
const PHONE_FATIGUE_LINE =
  'States what the verdict word rests on (speed lost, range held) in one line on a phone, where ' +
  'the wall’s separate lights do not fit.';
const MARKS_LAST_TIME =
  'Marks targets copied from the lifter’s last session of the exercise so they never read as ' +
  'the coach’s prescription; the date shows how old they are.';

// The rule-1 sources of the re-entry rule: fifteen days or more off is a break worth naming.
const BREAK_AGE_SOURCE =
  'Hwang 2017, https://pubmed.ncbi.nlm.nih.gov/28328712/; ' +
  'Ogasawara 2011, https://pubmed.ncbi.nlm.nih.gov/21771261/';

function engineeringDefault(id: string, text: string, reason: string): Fragment {
  return { id, text, sourceKind: 'engineering-default', sourceRef: reason };
}

// The owner accepted the auto-arm source labels as worded in VW-501's plan (question Q3).
function ownerRuling(id: string, text: string): Fragment {
  return { id, text, sourceKind: 'owner-ruling', sourceRef: 'VW-501' };
}

export const LIVE_FRAGMENTS = {
  exertionWarmingUp: engineeringDefault(
    'live.exertion.warming-up',
    'warming up — velocity loss needs a second rep',
    'Velocity loss is a ratio against the first rep, so one rep has nothing to compare yet.',
  ),
  exertionReading: engineeringDefault(
    'live.exertion.reading',
    'VL{{lossPct}}% · stop at VL{{stopPct}}%',
    'Shows the measured loss beside the stop threshold and nothing else, since a reps-left ' +
      'claim read off velocity loss is a conversion the wall does not make.',
  ),
  fatigueSlower: engineeringDefault(
    'live.fatigue-line.slower',
    '{{lossPct}}% slower',
    PHONE_FATIGUE_LINE,
  ),
  fatigueFullRange: engineeringDefault(
    'live.fatigue-line.full-range',
    'Full range on every rep',
    PHONE_FATIGUE_LINE,
  ),
  fatigueFullRangeShort: engineeringDefault(
    'live.fatigue-line.full-range-short',
    'full range',
    'The same reading, shortened where the line also names the tempo so it stays one line.',
  ),
  fatigueShortRepOne: engineeringDefault(
    'live.fatigue-line.short-rep.one',
    '1 short rep',
    PHONE_FATIGUE_LINE,
  ),
  fatigueShortRepMany: engineeringDefault(
    'live.fatigue-line.short-rep.many',
    '{{count}} short reps',
    PHONE_FATIGUE_LINE,
  ),
  fatigueLastRepShort: engineeringDefault(
    'live.fatigue-line.last-rep-short',
    'last rep a bit short',
    'The verdict reacts to a last rep under 90% of the set’s range while a short rep is under ' +
      '75%, so without this the line would claim full range beside a word range had changed.',
  ),
  fatigueTempoOff: engineeringDefault(
    'live.fatigue-line.tempo-off',
    'Tempo off',
    'Tempo alone can change the verdict word, so the line names it whenever it is off.',
  ),
  lastSetDone: engineeringDefault(
    'live.last-set.done',
    'Set {{set}} done: {{reps}}',
    'Says which set the line under it reads.',
  ),
  lastSetDoneAtLoad: engineeringDefault(
    'live.last-set.done-at-load',
    'Set {{set}} done: {{reps}} at {{load}}',
    'Says which set the line under it reads, with the load it was done at.',
  ),
  lastSetRangeChart: engineeringDefault(
    'live.last-set.range-chart',
    'Range of each rep',
    'The range bars look like the speed bars above them, so they carry a label.',
  ),
  lastSetCurveChart: engineeringDefault(
    'live.last-set.curve-chart',
    'Speed through the last rep, earlier reps behind',
    'Says which rep the bright curve is and what the faint ones are.',
  ),
  restDefault: engineeringDefault('live.rest-basis.default', 'Default rest', MARKS_DERIVED_REST),
  restDefaultForIntent: engineeringDefault(
    'live.rest-basis.for-intent',
    'Default rest for {{intent}}',
    MARKS_DERIVED_REST,
  ),
  restExtended: engineeringDefault(
    'live.rest-basis.extended',
    '{{base}} +{{extensionSeconds}} s',
    'Shows the automatic rest extension as its own addition to the derived rest; the step and cap are engineering defaults set in rest-defaults.ts, not a published figure.',
  ),
  effortAccessibleLabel: engineeringDefault(
    'live.effort.accessible-label',
    '{{caption}}. Basis: {{basis}}',
    'Puts the basis in the accessible label, because the tooltip that shows it needs a hover.',
  ),
  effortPlanTarget: engineeringDefault('live.effort.plan-target', 'Target {{text}}', NOT_A_READING),
  effortAssumedTier: engineeringDefault(
    'live.effort.assumed-tier',
    '{{text}} (assumed tier)',
    NOT_A_READING,
  ),
  armSourcePlanIntent: ownerRuling(
    'live.arm-source.plan-intent',
    'Plan · {{intent}} · stop {{stopPct}}%',
  ),
  armSourcePlan: ownerRuling('live.arm-source.plan', 'Plan · stop {{stopPct}}%'),
  armSourceDefault: ownerRuling('live.arm-source.default', 'Default · stop {{stopPct}}% (assumed)'),
  derivedTargets: engineeringDefault(
    'live.derived-targets.caption',
    'Last time · {{date}}',
    MARKS_LAST_TIME,
  ),
  derivedTargetsStale: {
    id: 'live.derived-targets.caption-stale',
    text: 'Last time · {{date}}, before a break',
    sourceKind: 'paper',
    sourceRef: BREAK_AGE_SOURCE,
  },
} as const satisfies Record<string, Fragment>;

const SAYS_REST_LENGTH =
  'States the rest length on the ring and what the lifter’s own taps added to it.';
const TAP_DID_NOT_COUNT =
  'Says why a tap changed nothing, so the lifter never waits on time that was not added.';

const ASKS_THE_LIFTER =
  'Asks for the lifter’s own count and labels the answer as theirs, so it never reads as a ' +
  'measured figure.';

// The rest countdown's words and buttons (VW-1128), and the effort question under it (VW-499).
export const REST_LINES = {
  total: engineeringDefault('live.rest.total', 'Rest {{total}}', SAYS_REST_LENGTH),
  derivedTotal: engineeringDefault(
    'live.rest.derived-total',
    '{{base}} · {{total}}',
    MARKS_DERIVED_REST,
  ),
  adjusted: engineeringDefault(
    'live.rest.adjusted',
    'Rest is now {{total}} (+{{added}} s)',
    SAYS_REST_LENGTH,
  ),
  derivedAdjusted: engineeringDefault(
    'live.rest.derived-adjusted',
    '{{base}} · now {{total}} (+{{added}} s)',
    MARKS_DERIVED_REST,
  ),
  skipped: engineeringDefault('live.rest.skipped', 'Rest skipped', SAYS_REST_LENGTH),
  nextSet: engineeringDefault(
    'live.rest.next-set',
    'Next: {{exercise}}, set {{set}} of {{sets}}',
    'Names the set the rest leads into, from the plan.',
  ),
  nextWeight: engineeringDefault(
    'live.rest.next-weight',
    'Tap Next exercise to set its weight.',
    'The load card is away before a new lift, so this names the button that brings it back.',
  ),
  extendButton: engineeringDefault('live.rest.extend.button', '+30 s', 'Names what one tap adds.'),
  skipButton: engineeringDefault('live.rest.skip.button', 'Skip', 'Names what the tap does.'),
  tapRestOver: engineeringDefault(
    'live.rest.tap.over',
    'That rest is already over.',
    TAP_DID_NOT_COUNT,
  ),
  tapRestChanged: engineeringDefault(
    'live.rest.tap.changed',
    'The rest was skipped just before that tap. Tap again to add time.',
    TAP_DID_NOT_COUNT,
  ),
  tapRestLimit: engineeringDefault(
    'live.rest.tap.limit',
    'This rest is at its limit of added time.',
    TAP_DID_NOT_COUNT,
  ),
  tapFailed: engineeringDefault(
    'live.rest.tap.failed',
    'That tap may not have counted. Check the clock.',
    TAP_DID_NOT_COUNT,
  ),
  effortQuestion: engineeringDefault(
    'live.effort.question',
    'How many more reps could you do?',
    ASKS_THE_LIFTER,
  ),
  effortRep: engineeringDefault('live.effort.answer.one', 'rep in reserve', ASKS_THE_LIFTER),
  effortReps: engineeringDefault('live.effort.answer.many', 'reps in reserve', ASKS_THE_LIFTER),
  effortSaved: engineeringDefault(
    'live.effort.saved',
    'Saved to set {{set}}',
    'Names the set the answer went to.',
  ),
  effortUndoButton: engineeringDefault(
    'live.effort.undo.button',
    'Undo',
    'Names what the tap does.',
  ),
  effortUndoFor: engineeringDefault(
    'live.effort.undo.for',
    'Undo for {{seconds}} s',
    'Says how long the undo stays, so its going away is no surprise.',
  ),
  effortFailed: engineeringDefault(
    'live.effort.failed',
    'Your last answer was not saved.',
    TAP_DID_NOT_COUNT,
  ),
} as const satisfies Record<string, Fragment>;

const NAMES_THE_RELEASE =
  'Says what the button did, or that nobody can tell, and points at the unit’s own controls. The ' +
  'owner settled the wording in VW-1143.';

// "Release load" on every page during a set (VW-848). It is not how a set is stopped.
export const RELEASE_LINES = {
  button: engineeringDefault('live.release.button', 'Release load', NAMES_THE_RELEASE),
  holdHint: engineeringDefault(
    'live.release.hold',
    'Hold 1 second',
    'A phone sits in a pocket during a set, so one touch must do nothing.',
  ),
  sending: engineeringDefault('live.release.sending', 'Releasing…', NAMES_THE_RELEASE),
  released: engineeringDefault('live.release.released', 'Released', NAMES_THE_RELEASE),
  sideReleased: engineeringDefault(
    'live.release.side-released',
    '{{side}} released',
    'While the units are still connecting, a release reaches only those that are there by then.',
  ),
  notConfirmed: engineeringDefault(
    'live.release.not-confirmed',
    "Not confirmed. Use the unit's controls.",
    NAMES_THE_RELEASE,
  ),
  sideNotConfirmed: engineeringDefault(
    'live.release.side-not-confirmed',
    '{{side}} unit not confirmed',
    'With two units, names the one that may still be loaded.',
  ),
  sidesNotConfirmed: engineeringDefault(
    'live.release.sides-not-confirmed',
    '{{sides}} units not confirmed',
    'With two units, names both when either may still be loaded.',
  ),
} as const satisfies Record<string, Fragment>;

const LOAD_BANNER_WORDS =
  'A unit holds its load with no link and no server, so the banner says what was last seen on it and ' +
  'never that it is free. The owner gave these words for VW-1281.';

// The banner for a unit that is away and may hold a load, and for a server that is stopping (VW-1281).
export const LOAD_BANNER_LINES = {
  left: engineeringDefault('chrome.load-banner.left', 'Left', LOAD_BANNER_WORDS),
  right: engineeringDefault('chrome.load-banner.right', 'Right', LOAD_BANNER_WORDS),
  aUnit: engineeringDefault('chrome.load-banner.a-unit', 'A unit', LOAD_BANNER_WORDS),
  one: engineeringDefault(
    'chrome.load-banner.one',
    '{{unit}} may still be loaded',
    LOAD_BANNER_WORDS,
  ),
  oneWith: engineeringDefault(
    'chrome.load-banner.one-with',
    '{{unit}} may still be loaded: {{weight}}',
    LOAD_BANNER_WORDS,
  ),
  units: engineeringDefault(
    'chrome.load-banner.units',
    'The units may still be loaded',
    LOAD_BANNER_WORDS,
  ),
  unitsWith: engineeringDefault(
    'chrome.load-banner.units-with',
    'May still be loaded: {{weight}}',
    LOAD_BANNER_WORDS,
  ),
  each: engineeringDefault('chrome.load-banner.each', '{{weight}} each', LOAD_BANNER_WORDS),
  sides: engineeringDefault(
    'chrome.load-banner.sides',
    '{{left}} left, {{right}} right',
    LOAD_BANNER_WORDS,
  ),
  seen: engineeringDefault('chrome.load-banner.seen', 'Last seen {{ago}}.', LOAD_BANNER_WORDS),
  check: engineeringDefault(
    'chrome.load-banner.check',
    'Check the unit, then reconnect.',
    LOAD_BANNER_WORDS,
  ),
  justNow: engineeringDefault('chrome.load-banner.just-now', 'just now', LOAD_BANNER_WORDS),
  minute: engineeringDefault('chrome.load-banner.minute', '1 minute ago', LOAD_BANNER_WORDS),
  minutes: engineeringDefault(
    'chrome.load-banner.minutes',
    '{{count}} minutes ago',
    LOAD_BANNER_WORDS,
  ),
  hour: engineeringDefault('chrome.load-banner.hour', '1 hour ago', LOAD_BANNER_WORDS),
  hours: engineeringDefault('chrome.load-banner.hours', '{{count}} hours ago', LOAD_BANNER_WORDS),
  day: engineeringDefault('chrome.load-banner.day', '1 day ago', LOAD_BANNER_WORDS),
  days: engineeringDefault('chrome.load-banner.days', '{{count}} days ago', LOAD_BANNER_WORDS),
  stopping: engineeringDefault(
    'chrome.load-banner.stopping',
    'Voltras is stopping. The weight may still be on.',
    LOAD_BANNER_WORDS,
  ),
} as const satisfies Record<string, Fragment>;

const WORKOUT_WORDS =
  'Says what a tap will do, or what it did, in plain words. The owner approved the drawn screens in ' +
  'VW-1143; the lines for refusals and failures follow them.';

// Start workout, Next exercise and End workout on the live page (VW-1143).
export const WORKOUT_LINES = {
  today: engineeringDefault('live.workout.today', "Today's workout", WORKOUT_WORDS),
  following: engineeringDefault('live.workout.following', 'Next workout', WORKOUT_WORDS),
  counts: engineeringDefault('live.workout.counts', '{{exercises}}, {{sets}}', WORKOUT_WORDS),
  start: engineeringDefault('live.workout.start', 'Start workout', WORKOUT_WORDS),
  startNoLoad: engineeringDefault(
    'live.workout.start-no-load',
    'Starting puts no load on the units.',
    WORKOUT_WORDS,
  ),
  askStart: engineeringDefault('live.workout.ask-start', 'Start {{name}}?', WORKOUT_WORDS),
  askStartDetail: engineeringDefault(
    'live.workout.ask-start-detail',
    'This starts recording. It puts no load on the units.',
    WORKOUT_WORDS,
  ),
  continue: engineeringDefault('live.workout.continue', 'Continue', WORKOUT_WORDS),
  continueNoLoad: engineeringDefault(
    'live.workout.continue-no-load',
    'Continuing does not change the load.',
    WORKOUT_WORDS,
  ),
  unfinished: engineeringDefault(
    'live.workout.unfinished',
    '{{name}} is not finished.',
    WORKOUT_WORDS,
  ),
  unfinishedShown: engineeringDefault(
    'live.workout.unfinished-shown',
    'This workout is not finished.',
    WORKOUT_WORDS,
  ),
  unfinishedGuest: engineeringDefault(
    'live.workout.unfinished-guest',
    "A guest's workout is not finished.",
    WORKOUT_WORDS,
  ),
  neverEnded: engineeringDefault(
    'live.workout.never-ended',
    'An earlier workout was never ended.',
    WORKOUT_WORDS,
  ),
  mayHaveLostSet: engineeringDefault(
    'live.workout.may-have-lost-set',
    'If a set was open when Voltras stopped, it was not saved.',
    WORKOUT_WORDS,
  ),
  endEarlier: engineeringDefault('live.workout.end-earlier', 'End earlier one', WORKOUT_WORDS),
  askEndEarlier: engineeringDefault(
    'live.workout.ask-end-earlier',
    'End the earlier workout?',
    WORKOUT_WORDS,
  ),
  unitMissing: engineeringDefault(
    'live.workout.unit-missing',
    'A unit this workout used is not connected.',
    WORKOUT_WORDS,
  ),
  unitUnclear: engineeringDefault(
    'live.workout.unit-unclear',
    'It is not known which unit this workout was on.',
    WORKOUT_WORDS,
  ),
  tooOld: engineeringDefault(
    'live.workout.too-old',
    'This workout stopped hours ago. End it instead.',
    WORKOUT_WORDS,
  ),
  yesStart: engineeringDefault('live.workout.yes-start', 'Start', WORKOUT_WORDS),
  next: engineeringDefault('live.workout.next', 'Next exercise', WORKOUT_WORDS),
  askNext: engineeringDefault('live.workout.ask-next', 'Move to the next exercise?', WORKOUT_WORDS),
  askNextDetail: engineeringDefault(
    'live.workout.ask-next-detail',
    '{{name}}. The load does not change.',
    WORKOUT_WORDS,
  ),
  yesNext: engineeringDefault('live.workout.yes-next', 'Move', WORKOUT_WORDS),
  end: engineeringDefault('live.workout.end', 'End workout', WORKOUT_WORDS),
  askEnd: engineeringDefault('live.workout.ask-end', 'End the workout?', WORKOUT_WORDS),
  askEndDetail: engineeringDefault('live.workout.ask-end-detail', '{{sets}} done.', WORKOUT_WORDS),
  yesEnd: engineeringDefault('live.workout.yes-end', 'End', WORKOUT_WORDS),
  cancel: engineeringDefault('live.workout.cancel', 'Cancel', WORKOUT_WORDS),
  sending: engineeringDefault('live.workout.sending', 'Sending. Wait.', WORKOUT_WORDS),
  unlock: engineeringDefault('live.workout.unlock', 'Unlock', WORKOUT_WORDS),
  unlockHint: engineeringDefault('live.workout.unlock-hint', 'Hold 1 second', WORKOUT_WORDS),
  unlockToChange: engineeringDefault(
    'live.workout.unlock-to-change',
    'Hold 1 second to change the workout',
    WORKOUT_WORDS,
  ),
  unlockForNext: engineeringDefault(
    'live.workout.unlock-for-next',
    'Hold 1 second for Next exercise',
    WORKOUT_WORDS,
  ),
  notChanged: engineeringDefault('live.workout.not-changed', 'Not changed.', WORKOUT_WORDS),
  oldScreen: engineeringDefault(
    'live.workout.old-screen',
    'This screen was out of date. Look again before you tap.',
    WORKOUT_WORDS,
  ),
  controlOff: engineeringDefault(
    'live.workout.control-off',
    'These buttons are switched off on the Mac.',
    WORKOUT_WORDS,
  ),
  setOpen: engineeringDefault('live.workout.set-open', 'Finish the set first.', WORKOUT_WORDS),
  engaged: engineeringDefault('live.workout.engaged', 'A unit may still be loaded.', WORKOUT_WORDS),
  busy: engineeringDefault(
    'live.workout.busy',
    'The coach or another screen is changing something. Try again soon.',
    WORKOUT_WORDS,
  ),
  noUnit: engineeringDefault('live.workout.no-unit', 'No unit is connected.', WORKOUT_WORDS),
  sessionOpen: engineeringDefault(
    'live.workout.session-open',
    'A workout is already open.',
    WORKOUT_WORDS,
  ),
  noSession: engineeringDefault('live.workout.no-session', 'No workout is open.', WORKOUT_WORDS),
  noCableLift: engineeringDefault(
    'live.workout.no-cable-lift',
    'The units cannot record any lift in this workout.',
    WORKOUT_WORDS,
  ),
  returnNotCleared: engineeringDefault(
    'live.workout.return-not-cleared',
    'You are coming back after a break. Ask the coach first.',
    WORKOUT_WORDS,
  ),
  guest: engineeringDefault(
    'live.workout.guest',
    'A guest is lifting. Ask the coach.',
    WORKOUT_WORDS,
  ),
  lastExercise: engineeringDefault(
    'live.workout.last-exercise',
    'This is the last cable exercise.',
    WORKOUT_WORDS,
  ),
  askCoach: engineeringDefault(
    'live.workout.ask-coach',
    'Ask the coach to change the exercise.',
    WORKOUT_WORDS,
  ),
  tryAgain: engineeringDefault(
    'live.workout.try-again',
    'Try again, or ask the coach.',
    WORKOUT_WORDS,
  ),
  started: engineeringDefault('live.workout.started', 'The workout started.', WORKOUT_WORDS),
  linkFailed: engineeringDefault(
    'live.workout.link-failed',
    'Only one unit is linked to the plan. The other links when you end the workout.',
    WORKOUT_WORDS,
  ),
  notStarted: engineeringDefault(
    'live.workout.not-started',
    'The workout did not start.',
    WORKOUT_WORDS,
  ),
  notUndone: engineeringDefault(
    'live.workout.not-undone',
    'A session is still open. Tap End workout.',
    WORKOUT_WORDS,
  ),
  notMoved: engineeringDefault(
    'live.workout.not-moved',
    'The exercise did not change.',
    WORKOUT_WORDS,
  ),
  halfMoved: engineeringDefault('live.workout.half-moved', 'Only one unit moved.', WORKOUT_WORDS),
  moveAgain: engineeringDefault(
    'live.workout.move-again',
    'Tap Next exercise again to finish.',
    WORKOUT_WORDS,
  ),
  notEnded: engineeringDefault(
    'live.workout.not-ended',
    'The workout is still open.',
    WORKOUT_WORDS,
  ),
  halfEnded: engineeringDefault(
    'live.workout.half-ended',
    'A session is still open.',
    WORKOUT_WORDS,
  ),
  endAgain: engineeringDefault('live.workout.end-again', 'Tap End workout again.', WORKOUT_WORDS),
  ended: engineeringDefault('live.workout.ended', 'The workout ended.', WORKOUT_WORDS),
  mayBeLoaded: engineeringDefault(
    'live.workout.may-be-loaded',
    "A unit may still be loaded. Use the unit's controls.",
    WORKOUT_WORDS,
  ),
  endedEmpty: engineeringDefault(
    'live.workout.ended-empty',
    'The workout ended with no set recorded.',
    WORKOUT_WORDS,
  ),
  stillDone: engineeringDefault(
    'live.workout.still-done',
    'The plan still counts it as done. Ask the coach.',
    WORKOUT_WORDS,
  ),
  notConfirmed: engineeringDefault('live.workout.not-confirmed', 'Not confirmed.', WORKOUT_WORDS),
  checkFirst: engineeringDefault(
    'live.workout.check-first',
    'Look at this screen before you try again.',
    WORKOUT_WORDS,
  ),
} as const satisfies Record<string, Fragment>;

const LOAD_WORDS =
  'Says what a tap on the load card will do, or what it did. The owner approved the drawn card in VW-1143; ' +
  'the lines for refusals follow the server.';

const CONNECT_WORDS =
  'Says what Connect is doing, or what to do next, in plain words. It says nothing of a load: the ' +
  'top bar and the load banner do, and only from what a unit reports.';

// Connect on the start screen (VW-1303).
export const CONNECT_LINES = {
  connect: engineeringDefault('live.connect.connect', 'Connect', CONNECT_WORDS),
  connectSide: engineeringDefault('live.connect.connect-side', 'Connect {{side}}', CONNECT_WORDS),
  left: engineeringDefault('live.connect.left', 'Left', CONNECT_WORDS),
  right: engineeringDefault('live.connect.right', 'Right', CONNECT_WORDS),
  turnOn: engineeringDefault(
    'live.connect.turn-on',
    'Turn on your units, then tap Connect.',
    CONNECT_WORDS,
  ),
  unlockHint: engineeringDefault(
    'live.connect.unlock-hint',
    'Hold 1 second to connect',
    CONNECT_WORDS,
  ),
  looking: engineeringDefault('live.connect.looking', 'Looking for your units…', CONNECT_WORDS),
  asking: engineeringDefault('live.connect.asking', 'Connecting the {{side}} unit…', CONNECT_WORDS),
  accept: engineeringDefault(
    'live.connect.accept',
    'If it asks, accept on the unit.',
    CONNECT_WORDS,
  ),
  noneFound: engineeringDefault(
    'live.connect.none-found',
    'No unit was found. Turn on your units, then tap Connect.',
    CONNECT_WORDS,
  ),
  noOther: engineeringDefault(
    'live.connect.no-other',
    'No other unit was found. Turn it on, then try again.',
    CONNECT_WORDS,
  ),
  notAccepted: engineeringDefault(
    'live.connect.not-accepted',
    'Accept on the {{side}} unit, then try again.',
    CONNECT_WORDS,
  ),
  nameEither: engineeringDefault(
    'live.connect.name-either',
    'Which unit is left, and which is right? Turn on only one, then tap its side.',
    CONNECT_WORDS,
  ),
  nameOther: engineeringDefault(
    'live.connect.name-other',
    'If the other unit that is on is your {{side}} one, tap {{name}}.',
    CONNECT_WORDS,
  ),
  nameOtherOfMany: engineeringDefault(
    'live.connect.name-other-of-many',
    'More than one other unit is on. Leave only your {{side}} one on, then tap {{name}}.',
    CONNECT_WORDS,
  ),
  elsewhere: engineeringDefault(
    'live.connect.elsewhere',
    'The units were already being connected. Try again if one is missing.',
    CONNECT_WORDS,
  ),
  coachTook: engineeringDefault(
    'live.connect.coach-took',
    'Another coach session took the units.',
    CONNECT_WORDS,
  ),
  noAnswer: engineeringDefault(
    'live.connect.no-answer',
    'No answer came back. If a unit is still missing, try again.',
    CONNECT_WORDS,
  ),
  failed: engineeringDefault(
    'live.connect.failed',
    'The units did not connect. Try again, or ask the coach.',
    CONNECT_WORDS,
  ),
} as const satisfies Record<string, Fragment>;

const TODAY_WORDS =
  'Says how the planned load compares with the last session of the lift, or how old the plan is. It ' +
  'gives no reason, because the plan stores none.';

// The list of today's exercises on the start screen.
export const TODAY_LINES = {
  up: engineeringDefault('live.today.up', 'up {{load}} from last time', TODAY_WORDS),
  down: engineeringDefault('live.today.down', 'down {{load}} from last time', TODAY_WORDS),
  same: engineeringDefault('live.today.same', 'same as last time', TODAY_WORDS),
  oldPlan: engineeringDefault('live.today.old-plan', 'Plan made {{date}}', TODAY_WORDS),
  muscles: engineeringDefault('live.today.muscles', 'Muscles today', TODAY_WORDS),
  changed: engineeringDefault('live.today.changed', 'What changed', TODAY_WORDS),
  notLogged: engineeringDefault(
    'live.today.not-logged',
    'Nothing to compare with yet: {{names}}',
    TODAY_WORDS,
  ),
  lastTime: engineeringDefault('live.today.last-time', 'This workout last time', TODAY_WORDS),
  noLastTime: engineeringDefault(
    'live.today.no-last-time',
    'Not done before in this plan.',
    TODAY_WORDS,
  ),
  noLiftLastTime: engineeringDefault(
    'live.today.no-lift-last-time',
    'No sets on record.',
    TODAY_WORDS,
  ),
  liftLastTime: engineeringDefault('live.today.lift-last-time', '{{name}}, last time', TODAY_WORDS),
  trends: engineeringDefault('live.today.trends', 'Load over the last 12 weeks', TODAY_WORDS),
  trend: engineeringDefault('live.today.trend', '{{name}}, last 12 weeks', TODAY_WORDS),
  noTrend: engineeringDefault(
    'live.today.no-trend',
    'No sets on record in the last 12 weeks.',
    TODAY_WORDS,
  ),
  trendOne: engineeringDefault(
    'live.today.trend-one',
    'Heaviest working set of each week, one unit',
    TODAY_WORDS,
  ),
  trendBar: engineeringDefault(
    'live.today.trend-bar',
    'Heaviest working set of each week, bar total',
    TODAY_WORDS,
  ),
  trendLine: engineeringDefault('live.today.trend-line', 'Load', TODAY_WORDS),
  trendShort: engineeringDefault(
    'live.today.trend-short',
    '{{weeks}} on record so far. A trend needs three.',
    TODAY_WORDS,
  ),
  week: engineeringDefault('live.today.week', 'These muscles this week', TODAY_WORDS),
  weekRow: engineeringDefault(
    'live.today.week-row',
    '{{done}} done, {{today}} today, {{planned}} planned',
    TODAY_WORDS,
  ),
  leftOut: engineeringDefault(
    'live.today.left-out',
    'The total leaves out {{sets}} with no load on record.',
    TODAY_WORDS,
  ),
} as const satisfies Record<string, Fragment>;

const UNIT_WORDS =
  'Read aloud for a Bluetooth logo in the top bar, where the screen shows only a load, a dash or a ' +
  'question mark. Free is said only when the unit itself reports it.';

// Each unit in the top bar, in words (VW-1273).
export const UNIT_LINES = {
  connected: engineeringDefault('chrome.units.connected', '{{unit}} connected', UNIT_WORDS),
  lost: engineeringDefault('chrome.units.lost', '{{unit}} not connected', UNIT_WORDS),
  none: engineeringDefault('chrome.units.none', 'No unit connected', UNIT_WORDS),
  loaded: engineeringDefault('chrome.units.loaded', '{{load}} loaded', UNIT_WORDS),
  loadedUnknown: engineeringDefault(
    'chrome.units.loaded-unknown',
    'loaded, weight not known',
    UNIT_WORDS,
  ),
  free: engineeringDefault('chrome.units.free', 'not loaded', UNIT_WORDS),
  mayBeLoaded: engineeringDefault('chrome.units.may-be-loaded', 'may be loaded', UNIT_WORDS),
  unit: engineeringDefault('chrome.units.unit', 'Unit', UNIT_WORDS),
  left: engineeringDefault('chrome.units.left', 'Left unit', UNIT_WORDS),
  right: engineeringDefault('chrome.units.right', 'Right unit', UNIT_WORDS),
} as const satisfies Record<string, Fragment>;

// The planned load and the 5 lb steps on the live page (VW-1143).
export const LOAD_LINES = {
  planned: engineeringDefault('live.load.planned', 'Planned', LOAD_WORDS),
  lighterStart: engineeringDefault('live.load.lighter-start', 'Lighter start', LOAD_WORDS),
  nowOne: engineeringDefault('live.load.now-one', 'On the unit now', LOAD_WORDS),
  nowBoth: engineeringDefault('live.load.now-both', 'On the units now', LOAD_WORDS),
  apply: engineeringDefault('live.load.apply', 'Apply', LOAD_WORDS),
  applied: engineeringDefault('live.load.applied', 'Applied', LOAD_WORDS),
  lighter: engineeringDefault('live.load.lighter', '−5', LOAD_WORDS),
  heavier: engineeringDefault('live.load.heavier', '+5', LOAD_WORDS),
  eachUnit: engineeringDefault('live.load.each-unit', 'each unit', LOAD_WORDS),
  barNote: engineeringDefault(
    'live.load.bar-note',
    '5 lb on each unit is 10 lb in total.',
    LOAD_WORDS,
  ),
  one: engineeringDefault('live.load.one', '{{lbs}} lb', LOAD_WORDS),
  each: engineeringDefault('live.load.each', '{{lbs}} lb each', LOAD_WORDS),
  total: engineeringDefault('live.load.total', '{{total}} lb total ({{lbs}} each)', LOAD_WORDS),
  totalShort: engineeringDefault('live.load.total-short', '{{total}} lb', LOAD_WORDS),
  totalAlone: engineeringDefault('live.load.total-alone', '{{total}} lb total', LOAD_WORDS),
  ask: engineeringDefault('live.load.ask', 'Set {{load}}?', LOAD_WORDS),
  askNow: engineeringDefault('live.load.ask-now', 'Now {{load}}.', LOAD_WORDS),
  yes: engineeringDefault('live.load.yes', 'Set {{load}}', LOAD_WORDS),
  sending: engineeringDefault('live.load.sending', 'Setting {{load}}. Wait.', LOAD_WORDS),
  confirmed: engineeringDefault('live.load.confirmed', 'Set and confirmed', LOAD_WORDS),
  notConfirmed: engineeringDefault(
    'live.load.not-confirmed',
    'Not confirmed. Do not lift.',
    LOAD_WORDS,
  ),
  checkUnit: engineeringDefault('live.load.check-unit', "Check the unit's screen.", LOAD_WORDS),
  checkBoth: engineeringDefault('live.load.check-both', "Check both units' screens.", LOAD_WORDS),
  tried: engineeringDefault('live.load.tried', 'Tried to set {{load}}.', LOAD_WORDS),
  again: engineeringDefault('live.load.again', 'Set {{load}} again', LOAD_WORDS),
  // Added only where the page has its "Release load" button.
  orRelease: engineeringDefault('live.load.or-release', 'Or release the load.', LOAD_WORDS),
  noOffer: engineeringDefault('live.load.no-offer', 'No planned load', LOAD_WORDS),
  changed: engineeringDefault(
    'live.load.changed',
    'The load changed since you looked. Check the number and tap again.',
    LOAD_WORDS,
  ),
  releasing: engineeringDefault(
    'live.load.releasing',
    'A unit is still releasing its load.',
    LOAD_WORDS,
  ),
  mayBeLoaded: engineeringDefault('live.load.may-be-loaded', 'A cable may be loaded.', LOAD_WORDS),
  otherMode: engineeringDefault(
    'live.load.other-mode',
    'A unit is not in Weight Training. Ask the coach.',
    LOAD_WORDS,
  ),
  extraLoad: engineeringDefault(
    'live.load.extra-load',
    'A unit has chains or eccentric set. Ask the coach.',
    LOAD_WORDS,
  ),
  unitMissing: engineeringDefault(
    'live.load.unit-missing',
    'A unit this exercise uses is not connected.',
    LOAD_WORDS,
  ),
  settingsUnknown: engineeringDefault(
    'live.load.settings-unknown',
    'A unit has not reported its settings. Ask the coach.',
    LOAD_WORDS,
  ),
  loadsDiffer: engineeringDefault(
    'live.load.loads-differ',
    'The two units are set to different loads. Ask the coach.',
    LOAD_WORDS,
  ),
  outOfRange: engineeringDefault(
    'live.load.out-of-range',
    'A unit cannot be set to that.',
    LOAD_WORDS,
  ),
  tooHeavy: engineeringDefault(
    'live.load.too-heavy',
    'That is too far over the planned load. Ask the coach.',
    LOAD_WORDS,
  ),
  overLimit: engineeringDefault(
    'live.load.over-limit',
    'That is over your load limit.',
    LOAD_WORDS,
  ),
  afterBreak: engineeringDefault(
    'live.load.after-break',
    'That is too heavy after your break.',
    LOAD_WORDS,
  ),
  // No planned weight: how the units are joined, then a first weight (VW-1298).
  first: engineeringDefault('live.load.first', 'First weight', LOAD_WORDS),
  startLight: engineeringDefault(
    'live.load.start-light',
    'Start light, and go up if it feels easy.',
    LOAD_WORDS,
  ),
  joinedAsk: engineeringDefault(
    'live.load.joined-ask',
    'How are the two units joined for this lift?',
    LOAD_WORDS,
  ),
  oneBar: engineeringDefault('live.load.one-bar', 'One bar', LOAD_WORDS),
  oneBarHint: engineeringDefault('live.load.one-bar-hint', 'lb total', LOAD_WORDS),
  eachSide: engineeringDefault('live.load.each-side', 'One each side', LOAD_WORDS),
  eachSideHint: engineeringDefault('live.load.each-side-hint', 'lb each', LOAD_WORDS),
  joinedLater: engineeringDefault(
    'live.load.joined-later',
    'You are asked once. You can change it later on the lift.',
    LOAD_WORDS,
  ),
  joinedNotSaved: engineeringDefault(
    'live.load.joined-not-saved',
    'Your answer was not saved. Tap it again.',
    LOAD_WORDS,
  ),
  answeredAlready: engineeringDefault(
    'live.load.answered-already',
    'That was answered already.',
    LOAD_WORDS,
  ),
} as const satisfies Record<string, Fragment>;

export const CALIBRATION_FRAGMENTS = {
  startingRamp: engineeringDefault(
    'calibration.starting-ramp',
    'Starting ramp, not yet based on your lifts.',
    CALIBRATION_HONESTY,
  ),
  waitSessions: engineeringDefault(
    'calibration.wait.sessions',
    '{{sessions}} to calibrate.',
    CALIBRATION_HONESTY,
  ),
  waitBaseline: engineeringDefault(
    'calibration.wait.baseline',
    'Calibrates after {{baseline}}.',
    CALIBRATION_HONESTY,
  ),
  waitBoth: engineeringDefault(
    'calibration.wait.both',
    'Calibrates after {{sessions}} and {{baseline}}.',
    CALIBRATION_HONESTY,
  ),
  sessionCountOne: engineeringDefault(
    'calibration.session-count.one',
    '{{needed}} more comparable session',
    CALIBRATION_HONESTY,
  ),
  sessionCountMany: engineeringDefault(
    'calibration.session-count.many',
    '{{needed}} more comparable sessions',
    CALIBRATION_HONESTY,
  ),
  baselineCold: engineeringDefault(
    'calibration.baseline.cold',
    'more working sets of this lift',
    'A cold baseline needs enough working sets to read the lift’s rep pattern.',
  ),
  baselineShapeOnly: engineeringDefault(
    'calibration.baseline.shape-only',
    'a set taken near failure',
    'A shape-only baseline needs one set near failure before it can place the lifter’s ceiling.',
  ),
  recalibrationOffered: engineeringDefault(
    'calibration.recalibration-offered',
    'Calibrated. Your goal is still the starting ramp; a target based on your lifts is ready.',
    'Offers the data-based target without swapping it in, so the lifter decides whether to take it.',
  ),
} as const satisfies Record<string, Fragment>;

const SPEED_VERSUS_REPS =
  'The verdict reads bar speed, range and tempo while the recommendation reads reps against ' +
  'the plan, so the page names it when the two point opposite ways.';
const NOT_A_MEASUREMENT =
  'Says why a column is empty, so a missing verdict never reads as a good or a bad one.';

// Session-completion page (VW-937). Titan's design floor keeps explanations out of
// the visible page: a `*Label` key is the short text on the page, and a `*Tip` key
// is the sentence behind it in a tip. Never render a tip as visible text.
export const SUMMARY_FRAGMENTS = {
  nextTimeKickerLabel: engineeringDefault(
    'summary.kicker.next-time.label',
    'Next time',
    'Heads the recommendation on a card, whose rows already set the reps against the plan.',
  ),
  barLoadsLabel: engineeringDefault(
    'summary.bar.loads.label',
    'Cables: {{own}} + {{other}}. Bar weight not measured.',
    'Says what the total on a shared bar adds up, and that the bar itself is not in it.',
  ),
  setSlowedLabel: engineeringDefault(
    'summary.reason.set-slowed.label',
    '{{set}} slowed {{lossPct}}%',
    'Names the one set the verdict read, the working set that slowed most, and by how much.',
  ),
  formHeldLabel: engineeringDefault(
    'summary.reason.form-held.label',
    'range and tempo held',
    'Says in words what the range and tempo lights showed, so no meaning rests on colour.',
  ),
  rangeHeldLabel: engineeringDefault(
    'summary.reason.range-held.label',
    'range held',
    'Says the range of motion stayed full when the tempo did not.',
  ),
  rangeShortLabel: engineeringDefault(
    'summary.reason.range-short.label',
    'range a bit short',
    'Says the range of motion shrank enough to warn about.',
  ),
  rangeCutLabel: engineeringDefault(
    'summary.reason.range-cut.label',
    'range cut short',
    'Says the range of motion shrank enough to count as a form breakdown.',
  ),
  tempoHeldLabel: engineeringDefault(
    'summary.reason.tempo-held.label',
    'tempo held',
    'Says the tempo stayed steady when the range did not.',
  ),
  tempoSlippingLabel: engineeringDefault(
    'summary.reason.tempo-slipping.label',
    'tempo slipping',
    'Says the tempo changed enough to warn about.',
  ),
  tempoLostLabel: engineeringDefault(
    'summary.reason.tempo-lost.label',
    'tempo lost',
    'Says the tempo changed enough to count as a form breakdown.',
  ),
  movedWellMissedRepsLabel: engineeringDefault(
    'summary.disagreement.missed-reps.label',
    'Moved well · missed reps',
    SPEED_VERSUS_REPS,
  ),
  movedWellMissedRepsTip: engineeringDefault(
    'summary.disagreement.missed-reps.tip',
    'Moved well, but missed reps.',
    SPEED_VERSUS_REPS,
  ),
  movedWellPlanBacksOffLabel: engineeringDefault(
    'summary.disagreement.plan-backs-off.label',
    'Moved well · plan backs off',
    SPEED_VERSUS_REPS,
  ),
  movedWellPlanBacksOffTip: engineeringDefault(
    'summary.disagreement.plan-backs-off.tip',
    'Moved well, but the plan backs off for a reason other than missed reps.',
    'Most working sets were not short of the band, so the back-off came from another rule and ' +
      'the page does not blame the reps.',
  ),
  struggledPlanAddsLabel: engineeringDefault(
    'summary.disagreement.plan-adds.label',
    'Struggled · plan adds',
    SPEED_VERSUS_REPS,
  ),
  struggledPlanAddsTip: engineeringDefault(
    'summary.disagreement.plan-adds.tip',
    'Struggled, but hit the reps, so the plan adds load.',
    'A load step is only ever earned by topping out the rep band, so a slow bar beside one ' +
      'still had the reps.',
  ),
  rirCalibratingLabel: engineeringDefault(
    'summary.rir.calibrating.label',
    'RIR · Calibrating',
    'Shows that reps in reserve exist as a reading but are not shown yet.',
  ),
  rirCalibratingTip: engineeringDefault(
    'summary.rir.calibrating.tip',
    'Held back until fitted to your own sets.',
    'Says why no reps-in-reserve figure shows yet, so its absence never reads as a missing ' +
      'measurement.',
  ),
  lastSessionLabel: engineeringDefault(
    'summary.last-session.label',
    'Last: {{sets}}',
    'States the working sets of the session before as recorded, beside next time’s load.',
  ),
  usualRangeLabel: engineeringDefault(
    'summary.usual-range.label',
    'Your usual here · {{low}}–{{high}} reps',
    'Shows a range, never a point, because reps to a velocity-loss stop vary by several reps ' +
      'between sessions at the same load.',
  ),
  usualRangeTip: engineeringDefault(
    'summary.usual-range.tip',
    'Reps your past sets at this load reached before the velocity-loss stop. {{basis}}',
    'Says the range counts reps to a velocity-loss stop, not reps to failure, and passes the ' +
      'server’s own basis through.',
  ),
  unloadedSetsOneLabel: engineeringDefault(
    'summary.totals.unloaded.one.label',
    'excl. {{count}} unloaded set',
    'Says the volume total leaves out sets with no load rather than counting them as zero.',
  ),
  unloadedSetsManyLabel: engineeringDefault(
    'summary.totals.unloaded.many.label',
    'excl. {{count}} unloaded sets',
    'Says the volume total leaves out sets with no load rather than counting them as zero.',
  ),
  oneUnitMissingOneLabel: engineeringDefault(
    'summary.totals.one-unit-missing.one.label',
    'excl. {{count}} set missing one unit',
    'Says the volume total leaves out a two-unit set with only one unit on record.',
  ),
  oneUnitMissingManyLabel: engineeringDefault(
    'summary.totals.one-unit-missing.many.label',
    'excl. {{count}} sets missing one unit',
    'Says the volume total leaves out two-unit sets with only one unit on record.',
  ),
  notScoredLabel: engineeringDefault(
    'summary.absent.not-scored.label',
    'Not scored',
    NOT_A_MEASUREMENT,
  ),
  notScoredTip: engineeringDefault(
    'summary.absent.not-scored.tip',
    'No working sets here. The verdict reads working sets only.',
    NOT_A_MEASUREMENT,
  ),
  noBarSpeedLabel: engineeringDefault(
    'summary.absent.no-bar-speed.label',
    'No bar-speed data',
    NOT_A_MEASUREMENT,
  ),
  noBarSpeedTip: engineeringDefault(
    'summary.absent.no-bar-speed.tip',
    'No working set recorded bar speed, so there is nothing to judge.',
    NOT_A_MEASUREMENT,
  ),
  noVerdictLabel: engineeringDefault(
    'summary.absent.no-verdict.label',
    'No verdict',
    NOT_A_MEASUREMENT,
  ),
  noVerdictTip: engineeringDefault(
    'summary.absent.no-verdict.tip',
    'These sets did not carry enough data for a verdict.',
    NOT_A_MEASUREMENT,
  ),
} as const satisfies Record<string, Fragment>;

export const DASHBOARD_FRAGMENT_LIST: readonly Fragment[] = [
  ...Object.values(LIVE_FRAGMENTS),
  ...Object.values(REST_LINES),
  ...Object.values(RELEASE_LINES),
  ...Object.values(LOAD_BANNER_LINES),
  ...Object.values(WORKOUT_LINES),
  ...Object.values(CONNECT_LINES),
  ...Object.values(TODAY_LINES),
  ...Object.values(UNIT_LINES),
  ...Object.values(LOAD_LINES),
  ...Object.values(CALIBRATION_FRAGMENTS),
  ...Object.values(SUMMARY_FRAGMENTS),
];
