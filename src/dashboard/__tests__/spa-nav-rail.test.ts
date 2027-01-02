// The dashboard nav rail (VW-845): every route the SPA serves highlights a rail
// item that exists, and the Goals page is reachable from the rail rather than by
// URL only.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DashboardChrome, NAV_ROUTES, navKeyForRoute } from '../spa/panels/DashboardChrome.js';
import { parseRoute, routeHash, type Route } from '../spa/routing.js';

/** One route per name; the `Record` makes a new route name fail to compile here. */
const EVERY_ROUTE: Record<Route['name'], Route> = {
  live: { name: 'live' },
  plan: { name: 'plan' },
  summary: { name: 'summary', sessionId: 'latest' },
  goals: { name: 'goals' },
  body: { name: 'body' },
  days: { name: 'days' },
  checkin: { name: 'checkin' },
  weight: { name: 'weight' },
  devices: { name: 'devices' },
};

function renderRail(route: Route): string {
  return renderToStaticMarkup(createElement(DashboardChrome, { route, children: null }));
}

describe('the dashboard nav rail', () => {
  it.each(Object.values(EVERY_ROUTE))('highlights a rail entry on the $name route', (route) => {
    expect(Object.keys(NAV_ROUTES)).toContain(navKeyForRoute(route));
  });

  it('sends the Goals entry to the goals page', () => {
    expect(navKeyForRoute({ name: 'goals' })).toBe('goals');
    expect(routeHash(NAV_ROUTES.goals)).toBe('#/goals');
  });

  it('lights Goals on the review-days page, which has no rail item of its own (VW-847)', () => {
    const markup = renderRail({ name: 'days' });

    expect(navKeyForRoute({ name: 'days' })).toBe('goals');
    expect(markup).not.toContain('aria-label="Days"');
  });

  it('keeps the weight page off the rail and lights Goals there (VW-1010)', () => {
    const markup = renderRail({ name: 'weight' });

    expect(navKeyForRoute({ name: 'weight' })).toBe('goals');
    expect(Object.values(NAV_ROUTES).map((route) => route.name)).not.toContain('weight');
    expect(markup).not.toContain('aria-label="Weight"');
    expect(parseRoute(routeHash({ name: 'weight' }))).toEqual({ name: 'weight' });
  });

  it('round-trips the check-in route through its hash', () => {
    expect(routeHash({ name: 'checkin' })).toBe('#/checkin');
    expect(parseRoute('#/checkin')).toEqual({ name: 'checkin' });
    expect(parseRoute(routeHash(NAV_ROUTES.checkin))).toEqual({ name: 'checkin' });
  });

  it('highlights the Check-in entry on the check-in route', () => {
    expect(navKeyForRoute({ name: 'checkin' })).toBe('checkin');
    expect(renderRail({ name: 'checkin' })).toContain('aria-label="Check-in"');
  });

  it('puts Phones on the rail on the Mac and not on a paired phone (VW-854)', () => {
    expect(parseRoute(routeHash(NAV_ROUTES.phones))).toEqual({ name: 'devices' });
    expect(navKeyForRoute({ name: 'devices' })).toBe('phones');
    expect(renderRail({ name: 'devices' })).toContain('aria-label="Phones"');

    vi.stubGlobal('window', { location: { hostname: 'mac.example.ts.net' } });
    const onPhone = renderRail({ name: 'live' });
    vi.unstubAllGlobals();

    expect(onPhone).toContain('aria-label="Live"');
    expect(onPhone).not.toContain('aria-label="Phones"');
  });

  it('shows Goals between Plan and Check-in, then Body and Phones', () => {
    const markup = renderRail({ name: 'live' });
    const order = ['Live', 'Review', 'Plan', 'Goals', 'Check-in', 'Body', 'Phones'].map((label) =>
      markup.indexOf(`aria-label="${label}"`),
    );

    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
