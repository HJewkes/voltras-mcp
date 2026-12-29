// The coach acts on what a called-off paired guided load reports, so the pt-session notes on two
// units must name every field each side carries (VW-1179). A field added to the result and left
// out of the notes is a warning the coach was never told about.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { SKILL_TOOL_NOTES } from '../../docs/skill-inventory-notes.js';
import type { ServerState, SlotState } from '../../state/server-state.js';

vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: class extends Error {} }));

const { bindUnit } = await import('../../state/device-load-marks.js');
const { callOffPair } = await import('../../tools/pair-call-off.js');

const CASCADE_PAGE = fileURLToPath(
  new URL(
    '../../../plugins/voltras-channel/skills/pt-session/references/02-setter-cascade-and-verification.md',
    import.meta.url,
  ),
);
const HEADING = '### Two units on one bar';

function twoUnitSection(): string {
  const page = readFileSync(CASCADE_PAGE, 'utf8');
  const start = page.indexOf(HEADING);
  return start === -1 ? '' : page.slice(start, page.indexOf('\n## ', start));
}

/** One offline side whose guided-load exit goes out, or fails when `exit` rejects. */
async function calledOffSide(exit: () => Promise<void>) {
  const client = {
    isConnected: false,
    motorState: 'unknown',
    guidedLoadState: { phase: 'timeout' },
    exitGuidedLoad: exit,
  };
  const state = { slots: new Map([['left', { slotId: 'left', client, live: {} }]]) };
  const [side] = await callOffPair(state as unknown as ServerState, [
    bindUnit(state.slots.get('left') as unknown as SlotState),
  ]);
  return side!;
}

describe('the notes on a called-off paired guided load', () => {
  it('name every field a side reports', async () => {
    const { slot: _slot, ...facts } = await calledOffSide(() => Promise.resolve());
    const section = twoUnitSection();

    expect(Object.keys(facts)).toContain('flow_end');
    expect(Object.keys(facts).filter((field) => !section.includes(`\`${field}`))).toEqual([]);
  });

  it('say what each flow_end value means', async () => {
    const sent = await calledOffSide(() => Promise.resolve());
    const failed = await calledOffSide(() => Promise.reject(new Error('write failed')));
    const section = twoUnitSection();

    expect([sent.flow_end, failed.flow_end]).toEqual(['sent', 'failed']);
    for (const { flow_end } of [sent, failed]) {
      expect(section).toContain(`\`flow_end: ${flow_end}\``);
    }
    expect(SKILL_TOOL_NOTES['bilateral.start_guided_load'].rule).toContain('`flow_end: failed`');
  });
});
