import { parentOf, parseRoute, pathOf, placeOf, type Route } from '../../src/frame/routes';

const PATHS = [
  '/today',
  '/today/lift/d-2027-01-11%2Fcable-row',
  '/workout',
  '/program',
  '/program/block/b9',
  '/program/block/b9/week/b9-w3',
  '/program/workout/d-2027-01-11',
  '/plan-choice',
  '/build',
  '/build/draft',
  '/review',
  '/review/block',
  '/review/next',
  '/progress',
  '/progress/calendar',
  '/progress/records',
  '/progress/muscles',
  '/progress/goals',
  '/progress/weight',
  '/progress/lift/cable-row',
  '/progress/workout/s-2027-01-08',
  '/sync',
];

test.each(PATHS)('%s opens one screen, whose own path it is', (path) => {
  expect(pathOf(parseRoute(path))).toBe(path);
});

test.each(['', '/', '/gone', '/today/lift', '/%E0%A4%A'])('%p opens Today', (path) => {
  expect(parseRoute(path)).toEqual({ screen: 'today', at: 'day' });
});

test.each(PATHS)('Back from %s ends at one of the three places', (path) => {
  let route: Route = parseRoute(path);
  for (let steps = 0; steps < 5; steps += 1) route = parentOf(route) ?? route;

  expect(['/today', '/program', '/progress']).toContain(pathOf(route));
  const opensFrom = path.startsWith('/review') ? 'today' : placeOf(parseRoute(path));
  expect(pathOf(route)).toBe(`/${opensFrom}`);
});

test.each([
  ['/review', 'today'],
  ['/review/block', 'program'],
  ['/review/next', 'program'],
  ['/workout', 'today'],
  ['/plan-choice', 'program'],
  ['/build/draft', 'program'],
  ['/sync', 'progress'],
])('%s lights %s', (path, place) => {
  expect(placeOf(parseRoute(path))).toBe(place);
});
