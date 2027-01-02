import { runCommand } from './commands.js';

process.exitCode = await runCommand(process.argv.slice(2), {
  env: process.env,
  now: () => new Date(),
  print: (line) => void process.stdout.write(`${line}\n`),
});
