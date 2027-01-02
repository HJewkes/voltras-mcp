# sync-server

Keeps every version of every synced document, so that devices can pass workouts to each other
(VW-1304). Nothing here is installed or started for you.

- `src/versions/database.ts`: the server's own SQLite file. Its triggers refuse to change, delete
  or replace a stored version.
- `src/versions/version-store.ts`: push, list and fetch. The requests and replies are in
  `src/sync/protocol.ts`, and the rules in `src/sync/version-server.ts`.

- `src/auth/`: pairing codes and device keys, kept as hashes.
- `src/http/`: the listener. It binds `127.0.0.1` only, and Tailscale Serve passes requests to it.
- `src/cli/`: the commands.

```bash
npm run sync-server -- serve
npm run sync-server -- pair --label "iPad"
npm run sync-server -- devices
npm run sync-server -- revoke <device id>
```

| Setting               | Needed by | What it is                                                        |
| --------------------- | --------- | ----------------------------------------------------------------- |
| `SYNC_SERVER_DB_PATH` | all       | The server's own file. `serve` makes it; the others never do      |
| `SYNC_SERVER_PORT`    | `serve`   | The loopback port that Tailscale Serve passes to                  |
| `SYNC_SERVER_HOST`    | `serve`   | This computer's private-network name                              |
| `SYNC_SERVER_LOGIN`   | `serve`   | The owner's Tailscale login, a second check beside the device key |

A push may be up to 32 MB and a pairing request up to 1 KB.

`src/sync/__tests__/version-server-contract.ts` is the test that this server and the in-memory one
both have to pass.

The server never opens a document body, and its log holds only ids, counts and sizes.
