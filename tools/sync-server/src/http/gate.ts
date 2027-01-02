// Who may speak to the listener at all (VW-1304). It is reached through Tailscale Serve, which adds
// these headers. A process on this computer can forge every one of them; the device key is what
// proves a device. These checks catch a wrong Serve setup, a public Funnel, and a tailnet user who
// is not the owner.

import { type IncomingHttpHeaders } from 'node:http';

export interface ProxyRules {
  /** The server's private-network name, lower-case. */
  readonly host: string;
  /** The owner's login. */
  readonly login: string;
}

export type ProxyProblem = 'funnel' | 'foreign_host' | 'not_https' | 'no_login' | 'other_login';

/** What is wrong with how a request arrived, or `null`. */
export function checkProxy(headers: IncomingHttpHeaders, rules: ProxyRules): ProxyProblem | null {
  if (headers['tailscale-funnel-request'] !== undefined) return 'funnel';
  const named = [headers.host, headers['x-forwarded-host']];
  if (named.some((name) => typeof name !== 'string' || name.toLowerCase() !== rules.host)) {
    return 'foreign_host';
  }
  if (headers['x-forwarded-proto'] !== 'https') return 'not_https';
  const login = headers['tailscale-user-login'];
  if (typeof login !== 'string' || login === '') return 'no_login';
  return login === rules.login ? null : 'other_login';
}
