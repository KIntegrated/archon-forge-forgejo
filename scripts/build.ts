/**
 * Builds one executable per platform, then (with `--checksums`) the `checksums.txt` an install
 * verifies. Targets are cross-compiled from any host, so a single CI runner produces the set.
 *
 * Asset names follow the plugin guide: `archon-forge-forgejo-<os>-<arch>`, `.exe` on Windows.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareContract, readPin, root } from './contract';

const targets = [
  ['bun-linux-x64', 'linux-x64'],
  ['bun-linux-arm64', 'linux-arm64'],
  ['bun-darwin-x64', 'darwin-x64'],
  ['bun-darwin-arm64', 'darwin-arm64'],
  ['bun-windows-x64', 'windows-x64'],
] as const;

const pin = await readPin();
const checkout = await prepareContract(pin);
const dist = join(root, 'dist');
await mkdir(dist, { recursive: true });

const assets: string[] = [];
for (const [target, name] of targets) {
  const file = `archon-forge-forgejo-${name}${name.startsWith('windows') ? '.exe' : ''}`;
  console.log(`building ${file}`);
  const built = await Bun.$`bun build --compile --target=${target} ${join(checkout, pin.package, 'src/plugin.ts')} --outfile ${join(dist, file)}`
    .cwd(checkout)
    .nothrow();
  if (built.exitCode !== 0) throw new Error(`build failed for ${target}: ${built.stderr.toString()}`);
  assets.push(file);
}

if (process.argv.includes('--checksums')) {
  const lines: string[] = [];
  for (const asset of assets) {
    const hash = new Bun.CryptoHasher('sha256').update(await Bun.file(join(dist, asset)).arrayBuffer()).digest('hex');
    lines.push(`${hash}  ${asset}`);
  }
  await writeFile(join(dist, 'checksums.txt'), `${lines.join('\n')}\n`);
  console.log('wrote dist/checksums.txt');
}
