// Loaded into a server that a test starts, with `node --import`. `serve` runs on when
// stdin closes, so a test runner that is killed would leave it behind with its port. The runner
// holds the other end of descriptor 3, and the system closes that end however the runner dies.
import { Socket } from 'node:net';
import process from 'node:process';

const runner = new Socket({ fd: 3 });
const end = () => process.kill(process.pid, 'SIGKILL');
runner.on('error', end);
runner.on('close', end);
runner.resume();
runner.unref();
