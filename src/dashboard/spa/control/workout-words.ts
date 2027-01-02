import { WORKOUT_LINES as LINES } from '../../../coach-copy/dashboard.js';
import type { WorkoutNotice } from './workout-taps';

export interface NoticeWords {
  title: string;
  detail: string;
}

/** The server's own refusals speak to a program ("read the snapshot again"), so each has words here. */
const REFUSED: Readonly<Record<string, string>> = {
  server_restarted: LINES.oldScreen.text,
  session_changed: LINES.oldScreen.text,
  exercise_changed: LINES.oldScreen.text,
  set_changed: LINES.oldScreen.text,
  screen_too_old: LINES.oldScreen.text,
  workout_changed: LINES.oldScreen.text,
  next_changed: LINES.oldScreen.text,
  workout_unfinished: LINES.oldScreen.text,
  no_unfinished_workout: LINES.oldScreen.text,
  units_changed: LINES.oldScreen.text,
  unit_missing: LINES.unitMissing.text,
  unit_unclear: LINES.unitUnclear.text,
  workout_too_old: LINES.tooOld.text,
  control_off: LINES.controlOff.text,
  set_open: LINES.setOpen.text,
  engaged: LINES.engaged.text,
  transferring: LINES.busy.text,
  command_in_flight: LINES.busy.text,
  already_lent: LINES.busy.text,
  connecting: LINES.busy.text,
  no_unit: LINES.noUnit.text,
  session_open: LINES.sessionOpen.text,
  no_session: LINES.noSession.text,
  no_cable_lift: LINES.noCableLift.text,
  RETURN_NOT_CLEARED: LINES.returnNotCleared.text,
  guest_session: LINES.guest.text,
  last_exercise: LINES.lastExercise.text,
  units_differ: LINES.askCoach.text,
  not_in_plan: LINES.askCoach.text,
  no_linked_plan: LINES.askCoach.text,
  repeated_exercise: LINES.askCoach.text,
  unknown_exercise: LINES.askCoach.text,
};

const FAILED: Readonly<Record<string, NoticeWords>> = {
  link_failed: { title: LINES.started.text, detail: LINES.linkFailed.text },
  start_failed: { title: LINES.notStarted.text, detail: LINES.tryAgain.text },
  start_not_undone: { title: LINES.notStarted.text, detail: LINES.notUndone.text },
  move_failed: { title: LINES.notMoved.text, detail: LINES.tryAgain.text },
  half_moved: { title: LINES.halfMoved.text, detail: LINES.moveAgain.text },
  complete_failed: { title: LINES.notEnded.text, detail: LINES.endAgain.text },
  end_failed: { title: LINES.halfEnded.text, detail: LINES.endAgain.text },
  may_be_loaded: { title: LINES.ended.text, detail: LINES.mayBeLoaded.text },
  still_done: { title: LINES.endedEmpty.text, detail: LINES.stillDone.text },
};

const NOT_CONFIRMED: NoticeWords = {
  title: LINES.notConfirmed.text,
  detail: LINES.checkFirst.text,
};

export function noticeWords(notice: WorkoutNotice): NoticeWords {
  switch (notice.outcome) {
    case 'refused':
      return { title: LINES.notChanged.text, detail: REFUSED[notice.error] ?? LINES.tryAgain.text };
    case 'failed':
      return FAILED[notice.error] ?? NOT_CONFIRMED;
    case 'unknown':
      return NOT_CONFIRMED;
  }
}
