/**
 * The Archon checkout this plugin builds and tests against.
 *
 * `@archon/forge` is not published to npm: it is a workspace package inside Archon. So the
 * contract is read from a checkout pinned by commit in `archon-contract.json`, and this module
 * is the only place that pin is interpreted. One copy of the contract, no vendored fork of it,
 * and the pin says exactly which revision this plugin claims to speak.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ContractPin {
  repository: string;
  commit: string;
  /** Where this plugin's source is overlaid inside the checkout, so it joins the workspace. */
  package: string;
}

const root = join(import.meta.dir, '..');

export async function readPin(): Promise<ContractPin> {
  const pin = JSON.parse(await readFile(join(root, 'archon-contract.json'), 'utf8')) as ContractPin;
  if (!/^[0-9a-f]{40}$/.test(pin.commit))
    throw new Error(`archon-contract.json must pin a full commit, not "${pin.commit}"`);
  return pin;
}

/**
 * A checkout of Archon at the pinned commit, with this plugin's source overlaid at `pin.package`.
 *
 * The overlay is what makes `workspace:*` resolve: Archon's workspace lists `packages/*`, so a
 * directory there is a member and `@archon/forge` resolves to the pinned source rather than to a
 * registry version that does not exist.
 */
export async function prepareContract(pin: ContractPin): Promise<string> {
  const work = join(root, '.contract');
  const checkout = join(work, 'archon');
  await mkdir(work, { recursive: true });
  if ((await Bun.$`git -C ${checkout} rev-parse HEAD`.nothrow().quiet()).exitCode !== 0) {
    await Bun.$`rm -rf ${checkout}`.quiet();
    await mkdir(checkout, { recursive: true });
    await Bun.$`git -C ${checkout} init -q`.quiet();
    await Bun.$`git -C ${checkout} remote add origin ${pin.repository}`.quiet();
  }
  const head = await Bun.$`git -C ${checkout} rev-parse HEAD`.nothrow().quiet();
  if (head.text().trim() !== pin.commit) {
    await Bun.$`git -C ${checkout} fetch -q --depth 1 origin ${pin.commit}`.quiet();
    await Bun.$`git -C ${checkout} checkout -q ${pin.commit}`.quiet();
  }
  const target = join(checkout, pin.package);
  await Bun.$`rm -rf ${target}`.quiet();
  await mkdir(target, { recursive: true });
  for (const entry of ['src', 'tsconfig.json', 'package.json'])
    await Bun.$`cp -R ${join(root, entry)} ${join(target, entry)}`.quiet();
  await Bun.$`bun install`.cwd(checkout).quiet();
  return checkout;
}

export { root, writeFile };
