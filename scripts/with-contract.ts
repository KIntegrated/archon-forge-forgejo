/** Runs `type-check` or `test` against the pinned Archon checkout, inside the overlay. */
import { join } from 'node:path';
import { prepareContract, readPin } from './contract';

const task = process.argv[2];
if (task !== 'type-check' && task !== 'test') throw new Error('usage: with-contract.ts <type-check|test>');

const pin = await readPin();
const checkout = await prepareContract(pin);
const cwd = join(checkout, pin.package);
const run =
  task === 'type-check'
    ? Bun.$`bun x tsc --noEmit`.cwd(cwd)
    : Bun.$`bun test ./src`.cwd(cwd);
const done = await run.nothrow();
process.exit(done.exitCode);
