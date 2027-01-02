// Every workout done, oldest first (VW-1298). Which sessions make one workout is the same rule the
// Today and Program pages have: see `workouts.ts`.

import type { StoredSession } from '../../../store/types.js';
import type { PastWorkoutSummary } from '../types.js';
import { dayDone, readLinks, type IsEasyAndLinks } from './plan.js';
import type { DatedBlock } from './plan.js';
import type { Reads } from './reads.js';
import { summaryOf, type DoneWorkout } from './workouts.js';

const UNPLANNED = 'Unplanned workout';

export async function readLog(
  reads: Reads,
  blocks: readonly DatedBlock[],
): Promise<{ workouts: DoneWorkout[]; isEasy: IsEasyAndLinks['isEasy'] }> {
  const { links, isEasy } = await readLinks(reads, blocks);
  const byDay = new Map<string, StoredSession[]>();
  for (const session of (await reads.trainingSessions()).values()) {
    // A session with no set in it was opened and closed, and one still open is not done.
    if ((await reads.setsOfSession(session.id)).length === 0) continue;
    const on = await dayDone(reads, session);
    if (on === reads.today && session.endedAt === undefined) continue;
    byDay.set(on, [...(byDay.get(on) ?? []), session]);
  }
  const workouts = [...byDay]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([on, sessions]) => workoutsOn(on, sessions, links));
  return { workouts, isEasy };
}

/** A day's sessions with no plan join the day's planned workout, when there is just one. */
function workoutsOn(
  on: string,
  sessions: readonly StoredSession[],
  links: IsEasyAndLinks['links'],
): DoneWorkout[] {
  const planned = new Map<string, { name: string; sessions: StoredSession[] }>();
  const rest: StoredSession[] = [];
  for (const session of sessions) {
    const link = links.get(session.id);
    if (link === undefined) rest.push(session);
    else {
      const one = planned.get(link.dayId) ?? { name: link.name, sessions: [] };
      planned.set(link.dayId, { ...one, sessions: [...one.sessions, session] });
    }
  }
  const [first, ...others] = [...planned.values()];
  if (first !== undefined && others.length === 0) return [{ on, name: first.name, sessions }];
  const unplanned = rest.length === 0 ? [] : [{ name: UNPLANNED, sessions: rest }];
  return [...planned.values(), ...unplanned]
    .map((one) => ({ on, ...one }))
    .sort((a, b) => a.sessions[0]!.startedAt.localeCompare(b.sessions[0]!.startedAt));
}

export async function summaries(
  reads: Reads,
  workouts: readonly DoneWorkout[],
  isEasy: IsEasyAndLinks['isEasy'],
): Promise<PastWorkoutSummary[]> {
  return Promise.all(workouts.map((one) => summaryOf(reads, one, isEasy)));
}
