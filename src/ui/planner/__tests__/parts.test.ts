// The shared pieces as the web draws them. `app/test/parts/` draws the same ones natively.
// MUTATION CONTROL: `parts.test.mutations.json`.

import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { createMadeUpSource } from '../made-up/source.js';
import { LiftRow } from '../parts/LiftRow.js';
import { Stepper } from '../parts/Stepper.js';
import { WeekStrip } from '../parts/WeekStrip.js';
import { YearBar } from '../parts/YearBar.js';
import type { PlanDay, PlanLift, PlannerQuery, PlanWeek, ViewOf } from '../types.js';

const draw = (piece: ReactElement): string => renderToStaticMarkup(piece);
const source = createMadeUpSource();

async function view<Q extends PlannerQuery>(query: Q): Promise<ViewOf<Q>> {
  const read = await source.read(query);
  if (read.kind === 'none') throw new Error('nothing there');
  return read.view;
}
async function thisWeek(): Promise<{ week: PlanWeek; today: string }> {
  const { week, today } = await view({ page: 'today' });
  return { week: week!, today };
}
const weekOf = (week: PlanWeek, days: PlanDay[]): PlanWeek => ({ ...week, days });

describe('a lift row', () => {
  const row = async (over: Partial<PlanLift>): Promise<string> => {
    const { week } = await thisWeek();
    return draw(createElement(LiftRow, { row: { ...week.days[0]!.lifts[0]!, ...over } }));
  };
  const reads = { lbs: 140, scale: 'each_unit', reads: 'each_unit' } as const;

  it('shows an estimate as one, for eyes and for a screen reader', async () => {
    const html = await row({ load: { kind: 'projected', ...reads } });
    expect(html).toContain('>estimate<');
    expect(html).toContain('reps, about 140 lb"');
  });

  it('shows a settled load with no word of an estimate', async () => {
    const html = await row({ load: { kind: 'chosen', ...reads } });
    expect(html).not.toContain('estimate');
    expect(html).toContain('reps, 140 lb"');
  });
});

describe('the week strip', () => {
  it('has seven days and names today', async () => {
    const { week, today } = await thisWeek();
    const html = draw(createElement(WeekStrip, { week, today }));
    expect(html.match(/aria-label=/g)).toHaveLength(7);
    expect(html).toContain('>Today<');
    expect(html).toContain('>Rest<');
  });

  it('keeps a skipped day, and the day a workout moved from, in sight', async () => {
    const { week, today } = await thisWeek();
    const [first, second] = week.days as [PlanDay, PlanDay];
    const skipped: PlanDay = { ...first, status: 'skipped' };
    const moved: PlanDay = { ...second, on: week.endsOn };
    const html = draw(createElement(WeekStrip, { week: weekOf(week, [skipped, moved]), today }));
    expect(html).toContain('>skipped<');
    expect(html).toContain('>moved<');
  });

  it('shows the workout that was moved onto a skipped day', async () => {
    const { week, today } = await thisWeek();
    const [first, second] = week.days as [PlanDay, PlanDay];
    const skipped: PlanDay = { ...first, status: 'skipped' };
    const moved: PlanDay = { ...second, on: first.on, status: 'planned' };
    const html = draw(createElement(WeekStrip, { week: weekOf(week, [skipped, moved]), today }));
    expect(html).toContain(`${moved.name}, planned"`);
    expect(html).not.toContain('>skipped<');
  });

  it('offers only the free days while a workout is moved', async () => {
    const { week, today } = await thisWeek();
    const freeDays = [week.endsOn];
    const html = draw(createElement(WeekStrip, { week, today, freeDays, onPickFree: () => {} }));
    expect(html.match(/role="button"/g)).toHaveLength(1);
    expect(html).toContain('>Free<');
  });
});

describe('the year bar', () => {
  it('draws every block in its own dates, and today', async () => {
    const { blocks, today } = await view({ page: 'program' });
    const html = draw(createElement(YearBar, { blocks, today, onPick: () => {} }));
    for (const { name } of blocks) expect(html).toContain(`aria-label="${name}, `);
    expect(html).toContain('>Today, ');
  });

  it('draws a block with no goal', async () => {
    const { blocks, today } = await view({ page: 'program' });
    const imported = [{ ...blocks[0]!, goal: null }];
    const html = draw(createElement(YearBar, { blocks: imported, today, onPick: () => {} }));
    expect(html).toContain('>Block<');
  });
});

it('a stepper cannot go under its lowest number', () => {
  const html = draw(
    createElement(Stepper, { label: 'Sets', value: 1, step: 1, min: 1, onChange: () => {} }),
  );
  expect(html).toMatch(/<button[^>]*(aria-disabled="true"[^>]*Sets, less|Sets, less[^>]*disabled)/);
});
