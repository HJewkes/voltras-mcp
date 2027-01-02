# sync-server

Keeps every version of every synced document, so that devices can pass workouts to each other
(VW-1304). So far this is storage only: nothing here listens on a port or runs as a service.

- `src/versions/database.ts`: the server's own SQLite file. Its triggers refuse to change, delete
  or replace a stored version.
- `src/versions/version-store.ts`: push, list and fetch. The requests and replies are in
  `src/sync/protocol.ts`, and the rules in `src/sync/version-server.ts`.

`src/sync/__tests__/version-server-contract.ts` is the test that this server and the in-memory one
both have to pass.

The server never opens a document body, and its log holds only ids, counts and sizes.
