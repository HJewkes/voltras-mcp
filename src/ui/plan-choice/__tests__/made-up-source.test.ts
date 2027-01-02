import { describe, expect, it, vi } from 'vitest';

import { createMadeUpPlanChoices, MADE_UP_QUESTIONS } from '../made-up/source.js';
import type { VersionsQuestion } from '../types.js';

describe('the made-up plan questions', () => {
  it('never come with a version chosen', async () => {
    for (const which of MADE_UP_QUESTIONS) {
      const questions = await createMadeUpPlanChoices(which).read();
      const versions = questions.filter((one) => one.kind === 'versions');
      expect(versions.map(({ chosen }) => chosen)).toEqual(versions.map(() => null));
    }
  });

  it.each(['changed', 'failed'] as const)('stay as they are when the answer %s', async (result) => {
    const source = createMadeUpPlanChoices('two');
    const before = await source.read();
    source.result = result;
    const { id, versions } = before[0] as VersionsQuestion;
    const answer = {
      kind: 'version',
      id,
      versionId: versions[0]!.versionId,
      keepOthers: false,
    } as const;

    expect(await source.answer(answer)).toBe(result);

    expect(await source.read()).toEqual(before);
    expect(source.answers).toEqual([answer]);
  });

  it('wait with the chosen version once saved, and say so', async () => {
    const source = createMadeUpPlanChoices('two');
    const onChange = vi.fn();
    source.subscribe(onChange);

    await source.answer({ kind: 'version', id: 'winter', versionId: 'v-2', keepOthers: true });

    expect(await source.read()).toMatchObject([{ chosen: 'v-2' }]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
