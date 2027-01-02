#!/usr/bin/env node
import { nodeFloorProblem } from './node-floor.js';

const problem = nodeFloorProblem(process.versions.node);
if (problem) {
  console.error(problem);
  process.exit(1);
}

// Dynamic so the check above runs before the import graph reaches node:sqlite.
const [, , command, ...args] = process.argv;
const run = async (): Promise<void> => {
  if (command === 'serve') return (await import('./serve.js')).runServe();
  if (command === 'stop') return (await import('./stop-command.js')).runStop(args);
  if (command === 'sync') return (await import('./sync-command.js')).runSync(args);
  return (await import('./server.js')).runServer();
};
run().catch((err) => {
  console.error(err);
  process.exit(1);
});
