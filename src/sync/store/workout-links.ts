// Plan links of a workout, between `sync_links` and the rows the app reads (VW-1304).
//
// A link may name a plan row that is not here yet. It waits in `sync_links` without an
// `assignment_id`, and is joined to the plan once the row arrives.

import { type SqlDriver } from '../../store/driver.js';
import { planLinkKey, type PlanLink, type PlanTarget } from '../workout/schema.js';

const TARGETS: readonly {
  readonly target: PlanTarget;
  readonly column: string;
  readonly table: string;
}[] = [
  { target: 'planned_exercise', column: 'planned_exercise_id', table: 'planned_exercises' },
  { target: 'workout_template', column: 'workout_template_id', table: 'workout_templates' },
];

/** A row that names nothing and stands behind no link has nothing left to say. */
const NAMES_NOTHING = `planned_exercise_id IS NULL AND workout_template_id IS NULL
  AND id NOT IN (SELECT assignment_id FROM sync_links WHERE assignment_id IS NOT NULL)`;

/** Makes the workout's links exactly `links`. */
export function writeLinks(db: SqlDriver, docId: string, links: readonly PlanLink[]): void {
  const wanted = new Set(links.map(planLinkKey));
  const held = db
    .prepare('SELECT target, target_id AS targetId FROM sync_links WHERE session_id = ?')
    .all(docId) as Pick<PlanLink, 'target' | 'targetId'>[];
  for (const link of held) if (!wanted.has(planLinkKey(link))) removeLink(db, docId, link);
  const keep = db.prepare(
    `INSERT INTO sync_links (session_id, target, target_id, assigned_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (session_id, target, target_id) DO UPDATE SET assigned_at = excluded.assigned_at`,
  );
  for (const { target, targetId, assignedAt } of links) {
    keep.run(docId, target, targetId, assignedAt);
  }
}

/** One stored row can hold two links, so only this link's column is blanked. */
function removeLink(
  db: SqlDriver,
  docId: string,
  { target, targetId }: Pick<PlanLink, 'target' | 'targetId'>,
): void {
  const { column } = TARGETS.find((entry) => entry.target === target)!;
  db.prepare(
    `UPDATE program_assignments SET ${column} = NULL WHERE session_id = ? AND ${column} = ?`,
  ).run(docId, targetId);
  db.prepare('DELETE FROM sync_links WHERE session_id = ? AND target = ? AND target_id = ?').run(
    docId,
    target,
    targetId,
  );
  db.prepare(`DELETE FROM program_assignments WHERE session_id = ? AND ${NAMES_NOTHING}`).run(
    docId,
  );
}

/**
 * Deleting a plan row blanks it in `program_assignments`. If the row is back, because the lifter went
 * back to another version of the plan, the links it had wait like any other.
 */
function releaseBlanked(db: SqlDriver, { target, column, table }: (typeof TARGETS)[number]): void {
  const blanked = db
    .prepare(
      `SELECT assignment_id AS id FROM sync_links
        WHERE target = ? AND EXISTS (SELECT 1 FROM ${table} WHERE id = sync_links.target_id)
          AND assignment_id IN (SELECT id FROM program_assignments WHERE ${column} IS NULL)`,
    )
    .all(target) as { id: string }[];
  const release = db.prepare(
    'UPDATE sync_links SET assignment_id = NULL WHERE target = ? AND assignment_id = ?',
  );
  const remove = db.prepare(`DELETE FROM program_assignments WHERE id = ? AND ${NAMES_NOTHING}`);
  for (const { id } of blanked) {
    release.run(target, id);
    remove.run(id);
  }
}

/** Joins every waiting link whose workout and plan row are both here, in any workout. */
export function joinWaitingLinks(db: SqlDriver): void {
  for (const entry of TARGETS) {
    const { target, column, table } = entry;
    releaseBlanked(db, entry);
    const waiting = db
      .prepare(
        `SELECT session_id AS docId, target_id AS targetId, assigned_at AS assignedAt
           FROM sync_links
          WHERE assignment_id IS NULL AND target = ?
            AND EXISTS (SELECT 1 FROM ${table} WHERE id = sync_links.target_id)
            AND EXISTS (SELECT 1 FROM sessions WHERE id = sync_links.session_id)`,
      )
      .all(target) as { docId: string; targetId: string; assignedAt: string }[];
    // The insert trigger joins the waiting row to the new one.
    const join = db.prepare(
      `INSERT INTO program_assignments (id, session_id, ${column}, assigned_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET ${column} = excluded.${column}`,
    );
    for (const { docId, targetId, assignedAt } of waiting) {
      join.run(`sync:${docId}:${target}:${targetId}`, docId, targetId, assignedAt);
    }
  }
}
