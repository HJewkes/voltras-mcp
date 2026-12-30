---
diataxis: how-to
audience: [lifter, coach, developer]
status: available
sources:
  - README.md
  - src/server.ts
  - src/dashboard/server.ts
  - src/tools/server-tools.ts
  - src/dashboard/spa/panels/DashboardChrome.tsx
  - src/dashboard/spa/adapter.ts
  - src/state/live-state.ts
  - plugins/voltras-channel/bin/voltras-mcp-launch.sh
  - scripts/voltra-pt
  - site/reference/environment-variables.md
lastVerified: 2026-09-30
sourced: 2026-09-30
---

# Set up and open the dashboard

This page gets the wall dashboard onto a screen: build it, launch the server so the dashboard
is on, find its address, and open it. It assumes you have
[installed](/start/install) the server. For what the dashboard shows, read the
[dashboard overview](/guides/dashboard).

## 1. Build the dashboard

The server and the dashboard are two build steps. Run both from the repository root:

```sh
npm run build && npm run build:dashboard
```

`npm run build` alone gives you a working server whose `/app` page shows only a "SPA not
built" placeholder (`src/dashboard/server.ts`<!-- anchor: sendHtml(res, 503, SPA_NOT_BUILT_HTML); -->). The plugin
launcher runs `npm run build:dashboard` for you when the built dashboard is missing or older
than its source (`plugins/voltras-channel/bin/voltras-mcp-launch.sh`<!-- anchor: echo "voltras-channel: dashboard SPA missing or stale, running npm run build:dashboard" >&2 -->).

## 2. Launch so the dashboard is on

Whether the dashboard starts depends on how you launch the server:

- **Registered with `claude mcp add`.** The dashboard is on. The server starts it unless
  `VMCP_DASHBOARD_PORT` is `off` or `0` (`src/server.ts`<!-- anchor: raw === 'off' || raw === '0' -->).
- **`scripts/voltra-pt`.** The dashboard is on. In its default plugin mode the script sets `VOLTRA_PT=1`, which tells
  the plugin launcher to leave the dashboard at its default port (`scripts/voltra-pt`<!-- anchor: export VOLTRA_PT=1 -->).
- **Any other plugin launch.** The dashboard is off. The plugin launcher sets
  `VMCP_DASHBOARD_PORT=off` when that variable is unset and `VOLTRA_PT` is not `1`, so a
  session that is not a workout does not hold a port
  (`plugins/voltras-channel/bin/voltras-mcp-launch.sh`<!-- anchor: export VMCP_DASHBOARD_PORT=off -->). To turn it on, set
  `VMCP_DASHBOARD_PORT=7723` in your environment or in `.launch.env` at the repository root,
  which the launcher reads after that default (`plugins/voltras-channel/bin/voltras-mcp-launch.sh`<!-- anchor: if [ -f "$repo_root/.launch.env" ]; then -->).

[Launch options](/start/launch-options) compares the launch routes, and the
[environment variables](/reference/environment-variables) reference lists
`VMCP_DASHBOARD_PORT`.

## 3. Find its address

Ask Claude to call [`server.health`](/reference/server), or call it yourself. Three fields
answer the question:

- `dashboardAvailable` is `true` when the dashboard is running.
- `dashboardUrl` is the full address to open. It ends in `/app` and names the port this
  session actually bound (`src/tools/server-tools.ts`<!-- anchor: names the port THIS -->).
- `dashboardDisabledReason` is `"disabled"` when `VMCP_DASHBOARD_PORT` set to `off` or `0`
  turned the dashboard off, and `null` otherwise (`src/server.ts`<!-- anchor: raw === 'off' || raw === '0' -->, `src/server.ts`<!-- anchor: disabledReason -->).

The default port is `7723` (`src/dashboard/server.ts`<!-- anchor: DEFAULT_DASHBOARD_PORT = 7723 -->). When another process already
holds it, for example a second Claude Code session, the dashboard binds a port the operating
system picks instead of failing (`src/server.ts`<!-- anchor: Fall back -->, `src/dashboard/server.ts`<!-- anchor: listen(EPHEMERAL_PORT -->). So read `dashboardUrl` rather than
typing `7723`. The server also writes the address it bound to stderr, as an `info` log
line (`src/server.ts`<!-- anchor: dashboard sidecar listening at -->).

## 4. Open it

Open `dashboardUrl` in a browser on the same machine. The dashboard binds `127.0.0.1` only,
so another computer or a phone on your network cannot reach it
(`src/dashboard/server.ts`<!-- anchor: DEFAULT_DASHBOARD_HOST = '127.0.0.1' -->).

Phones and tablets use a second port, through Tailscale, that answers only devices you have
paired. It is off until you set `VMCP_REMOTE_HOST`. You pair a device from the **phones** page on
the Mac. The steps are in `docs/remote-access.md`.

The live page asks the browser to keep the screen on while it is open. If the browser refuses,
the page asks again at your next click (`src/dashboard/spa/use-screen-wake-lock.ts`). Where
[`VMCP_DASHBOARD_CONTROL`](/reference/environment-variables) gives the page workout buttons, a phone's
screen may go dark during a set, so a phone in a pocket takes no taps.

You can open it at any point in a session. While a session is open, the server sends that
session's finished sets with every update, so a page opened or reloaded mid-session shows
the sets already done (`src/state/live-state.ts`<!-- anchor: snapshotCompletedSets(): CompletedSetRecord[] { -->,
`src/dashboard/spa/adapter.ts`<!-- anchor: function summariseCompletedEntry -->). When the session ends, the live page clears its set
log; the **review** screen shows the finished session.

Before a Voltra connects, the live page says so instead of showing empty panels:

![The wall dashboard before a Voltra is connected.](/captures/dashboard-cold.png)

The nav rail on the left moves between the screens: **live**, **review** (the latest session
summary), **plan** (the plan builder), **goals**, **check-in** (the weekly check-in),
**body** and **phones** (`src/dashboard/spa/panels/DashboardChrome.tsx`). The
[overview](/guides/dashboard#the-screens) says which screens are available.

## When it does not open

### `dashboardUrl` is null

Read `dashboardDisabledReason`. If it is `"disabled"`, `VMCP_DASHBOARD_PORT` is `off` or
`0`; step 2 says where that comes from and how to turn the dashboard on. If it is `null`, the
dashboard failed to start. Either the port was held and the fallback port the operating
system picked failed too, or the bind failed for another reason, which gets no fallback. The
server logs the reason to stderr and keeps running without a dashboard
(`src/server.ts`<!-- anchor: isAddressInUse(err) -->, `src/dashboard/server.ts`<!-- anchor: if (!retryable) throw err -->).

### The page says "SPA not built"

The server is built but the dashboard is not. Run `npm run build:dashboard` and reload the
page (`src/dashboard/server.ts`<!-- anchor: sendHtml(res, 503, SPA_NOT_BUILT_HTML); -->).

### The page shows a different session

Another session's server holds `7723`, and you opened that one. This session's dashboard is
on another port: open the `dashboardUrl` that this session's `server.health` returns.
[Troubleshooting](/guides/troubleshooting#the-dashboard-is-unreachable) covers the same case.
