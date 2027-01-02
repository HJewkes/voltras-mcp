# sync-server

Keeps every version of every synced document, so that devices can pass workouts to each other
(VW-1304). Nothing here is installed or started for you.

- `src/versions/database.ts`: the server's own SQLite file. Its triggers refuse to change, delete
  or replace a stored version.
- `src/versions/version-store.ts`: push, list and fetch. The requests and replies are in
  `src/sync/protocol.ts`, and the rules in `src/sync/version-server.ts`.

- `src/auth/`: pairing codes and device keys, kept as hashes.
- `src/http/`: the listener. It binds `127.0.0.1` only, and Tailscale Serve passes requests to it.
- `src/backup/`: nightly copies, the encrypted weekly copy, and restoring either.
- `src/cli/`: the commands.

```bash
npm run sync-server -- serve
npm run sync-server -- pair --label "iPad"
npm run sync-server -- devices
npm run sync-server -- revoke <device id>
npm run sync-server -- copy
npm run sync-server -- make-key
npm run sync-server -- restore <copy> --to <new file>
```

| Setting                    | Needed by                   | What it is                                                        |
| -------------------------- | --------------------------- | ----------------------------------------------------------------- |
| `SYNC_SERVER_DB_PATH`      | all                         | The server's own file. `serve` makes it; the others never do      |
| `SYNC_SERVER_PORT`         | `serve`                     | The loopback port that Tailscale Serve passes to                  |
| `SYNC_SERVER_HOST`         | `serve`                     | This computer's private-network name                              |
| `SYNC_SERVER_LOGIN`        | `serve`                     | The owner's Tailscale login, a second check beside the device key |
| `SYNC_SERVER_COPIES_DIR`   | `serve`, `copy`, `make-key` | The folder for nightly copies, not the one the server file is in  |
| `SYNC_SERVER_NAS_DIR`      | optional                    | The connected network folder for the weekly copy                  |
| `SYNC_SERVER_NAS_KEY_PATH` | with the one above          | The key for network copies                                        |

## Copies

`serve` looks at the start and then every hour. It makes one checked copy a day, and keeps the
newest 30 and the first of every month. If a network folder is set, it sends the newest copy there
once a week, encrypted, and reads it back. Nothing is ever removed from the network folder.

Setting up the network folder:

1. Connect it, and put an empty file named `sync-server-nas-marker` in it. Without that file nothing
   is written, because a folder that is not connected looks like an ordinary one.
2. Choose a place for the key that is in neither folder of copies, and run `make-key`.
3. **Keep a second copy of the key away from this computer.** If this computer is lost, the network
   copies cannot be opened without it.

`restore` always makes a new file, and never changes the copy or the file in use. Devices then send
again whatever the copy lacks. A device revoked after the copy was made stays revoked if the file in
use can still be read; otherwise `restore` tells you to check.

The server goes on answering while it makes a copy. On a made-up two-year history of one unit
(75 MB) the copy took under a second, and held up another request for 0.2 seconds at most.

## Filling a new device

`src/store/first-copy/` makes the file on the device that has the history: its store without the
unit events, the unit-to-side bindings and the button trail. This server holds it, in the folder
`<server file>.first-copy`, until the new device confirms it or a day has passed. Any paired device
can fetch it, and it is not encrypted there. `src/sync/first-copy.ts` describes the requests. Nothing
sends or fetches one yet.

## Limits

A first copy may be up to 4 GB, and is refused if it would leave less than 1 GB free.

A push may be up to 32 MB and a pairing request up to 1 KB.

`src/sync/__tests__/version-server-contract.ts` is the test that this server and the in-memory one
both have to pass.

The server never opens a document body, and its log holds only ids, counts and sizes.
