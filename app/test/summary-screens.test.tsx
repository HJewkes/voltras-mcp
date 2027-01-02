import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { SessionSummaryView } from '../../src/dashboard/read-models/session-summary-view';
import { dashboardStore } from '../../src/dashboard/spa/store';
import { SessionSummaryPage } from '../../src/ui/summary/SessionSummaryPage';
import { SHARED_DIR } from '../bundler/shared-code';
import { IPAD_SIDEWAYS, IPAD_UPRIGHT, IPHONE, useDevice, webElements } from './native-draw';

const SIZES = [
  ['iPhone', IPHONE, 1],
  ['iPad sideways', IPAD_SIDEWAYS, 3],
  ['iPad upright', IPAD_UPRIGHT, 2],
] as const;
const FIXTURES = ['1-current', '2-full-session', '3-edges', '4-form-breakdown'] as const;

/** The same made-up sessions the web page's tests read. */
function summaryOf(name: (typeof FIXTURES)[number]): SessionSummaryView {
  const file = path.join(SHARED_DIR, `dashboard/__tests__/fixtures/session-summary/${name}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as SessionSummaryView;
}

async function open(view: SessionSummaryView | null, status = 200): Promise<void> {
  globalThis.fetch = jest
    .fn()
    .mockImplementation(async () => new Response(JSON.stringify(view ?? {}), { status }));
  await render(<SessionSummaryPage sessionId="latest" />);
  await act(async () => {});
}

const textIn = (node: Parameters<typeof within>[0]): string =>
  within(node)
    .queryAllByText(/./)
    .map((text) => [text.props.children].flat().join(''))
    .join('');
const rows = (): string[] => screen.getAllByTestId('summary-set').map(textIn);

beforeEach(() => dashboardStore.setState(dashboardStore.getInitialState()));

describe.each(SIZES)('on an %s', (_name, size, columns) => {
  beforeEach(() => act(async () => useDevice(size)));

  test.each(FIXTURES)('the %s summary draws natively, every set of it', async (name) => {
    const view = summaryOf(name);
    await open(view);

    expect(screen.getAllByTestId('summary-card')).toHaveLength(view.exercises.length);
    expect(rows()).toHaveLength(view.exercises.flatMap(({ sets }) => sets).length);
    expect(screen.getAllByTestId('summary-column')).toHaveLength(columns);
    expect(webElements()).toEqual([]);
  });

  test('a lift opens to its reps', async () => {
    await open(summaryOf('2-full-session'));

    await fireEvent.press(screen.getAllByRole('button', { expanded: false })[0]);

    expect(screen.getByText('Best rep 0.62 m/s, last 0.53 · est. max 168 lb (best)')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the check-in form opens', async () => {
    const checkin = { answers: {}, notes: null, gatedOpen: true };
    await open({ ...summaryOf('2-full-session'), checkin });

    await fireEvent.press(screen.getByText('Add check-in'));

    expect(screen.getByLabelText('How did you feel?')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });
});

// The web page's tests hold these same rows, so a figure cannot differ between the two.
describe('the same figures as the web page', () => {
  test('on a wide screen', async () => {
    await act(async () => useDevice(IPAD_SIDEWAYS));
    await open(summaryOf('2-full-session'));

    const deadlift = screen.getAllByTestId('summary-card')[0];
    expect(within(deadlift).getAllByTestId('summary-set').map(textIn)).toEqual([
      'Warm-up860 lb5%',
      'Warm-up690 lb6%',
      '112120 lb14%',
      '211120 lb18%',
      '310120 lb23%',
    ]);
    expect(textIn(screen.getByTestId('summary-totals'))).toMatch(/^4lifts/);
  });

  test('on a phone, with the load before the reps', async () => {
    await act(async () => useDevice(IPHONE));
    await open(summaryOf('2-full-session'));

    expect(rows().slice(0, 5)).toEqual([
      'Warm-up60 lb×85%',
      'Warm-up90 lb×66%',
      '1120 lb×1214%',
      '2120 lb×1118%',
      '3120 lb×1023%',
    ]);
  });
});

test.each([
  ['nothing finished yet', 404, 'No sessions yet'],
  ['a server that fails', 500, /./],
])('%s draws natively', async (_name, status, text) => {
  await open(null, status);

  expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  expect(webElements()).toEqual([]);
});
