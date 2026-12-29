// The `ui_action` event on its own (VW-1129): one line per dashboard write, and what the
// event may carry. Every value is synthetic.
//
// MUTATION CONTROL: `ui-action-event.test.mutations.json`.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ACTION_ALLOWLIST } from '../../actions/allowlist.js';
import { RELEASE_LOAD_ACTION } from '../../dashboard/control-routes.js';
import { REST_ACTION_NAMES } from '../../dashboard/rest-routes.js';
import { PLAN_ROUTE_ACTION_NAMES } from '../../dashboard/server.js';
import { buildUiActionPayload, UI_ACTION_SUMMARIES } from '../ui-action-event.js';

const DASHBOARD_WRITES = [
  ...Object.keys(ACTION_ALLOWLIST),
  ...Object.values(PLAN_ROUTE_ACTION_NAMES),
  ...REST_ACTION_NAMES,
];

/** Read from the source, so a new command cannot be left out here. Each spells its name once. */
function controlCommandNames(): string[] {
  const dir = new URL('../../control/', import.meta.url);
  const files = readdirSync(dir).filter((file) => file.endsWith('.ts'));
  const sources = files.map((file) => readFileSync(new URL(file, dir), 'utf8'));
  return sources.flatMap((source) =>
    [...source.matchAll(/name: '(control\.\w+)'/g)].map((match) => match[1]!),
  );
}

function summaryOf(event: { content: string }): string {
  return (JSON.parse(event.content) as { summary: string }).summary;
}

describe('the ui_action event', () => {
  it('has a summary line for every dashboard write and control command, and no other', () => {
    const commands = controlCommandNames();
    expect(commands).toContain('control.start_workout');
    const names = [...DASHBOARD_WRITES, RELEASE_LOAD_ACTION, ...commands];
    expect(Object.keys(UI_ACTION_SUMMARIES).sort()).toEqual(names.sort());
  });

  it('names the tap and never says it worked when a command was not confirmed', () => {
    const action = 'control.start_workout';
    const event = buildUiActionPayload({ action, surface: 'phone', confirmed: false });

    expect(event.meta).toMatchObject({ action, confirmed: 'false' });
    expect(summaryOf(event)).toBe(
      'Not confirmed: "start workout" was tapped from the phone, and it may have changed ' +
        'something. Read the current state before you do anything.',
    );
  });

  it('carries the name, the surface, the session and the rest seconds, and no slot', () => {
    const event = buildUiActionPayload({
      action: 'rest.extend',
      surface: 'phone',
      sessionId: 'sess-1',
      restRemainingS: 110,
    });

    expect(event.meta).toEqual({
      source: 'voltras',
      event_type: 'ui_action',
      action: 'rest.extend',
      surface: 'phone',
      session_id: 'sess-1',
      rest_remaining_s: '110',
    });
    expect(summaryOf(event)).toBe('Rest extended by 30 s from the phone; 110 s of rest left');
  });

  it('says only "the dashboard" for wall, which an iPad and a Mac browser also record', () => {
    const event = buildUiActionPayload({ action: 'plan.week.skip', surface: 'wall' });

    expect(summaryOf(event)).toBe('Plan week skipped from the dashboard');
    expect(event.meta).not.toHaveProperty('session_id');
  });

  it('refuses a name with no summary line', () => {
    expect(() => buildUiActionPayload({ action: 'made.up', surface: 'wall' })).toThrow('made.up');
  });
});
