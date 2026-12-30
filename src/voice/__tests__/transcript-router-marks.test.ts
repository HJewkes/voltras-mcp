// What the router hands the weight parser. The parser decides which marks make a
// number no weight ("70?", "70%"), so the router must not trim them first.

import { expect, it, vi } from 'vitest';

const parseWeightCommand = vi.hoisted(() => vi.fn(() => null));
vi.mock('../weight-command.js', () => ({ parseWeightCommand }));

const { routeTranscript } = await import('../transcript-router.js');

it.each(['set it to 70%', 'set it to 70?', '-30', '$70'])(
  'hands %j to the weight parser with its marks',
  (text) => {
    routeTranscript(text);
    expect(parseWeightCommand).toHaveBeenLastCalledWith(text);
  },
);
