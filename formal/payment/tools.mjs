import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('./', import.meta.url);
const local = new URL('.toolchain/bin/lake', root);
const lake = existsSync(local) ? fileURLToPath(local) : 'lake';
const env = existsSync(local)
  ? { ...process.env, PATH: `${fileURLToPath(new URL('.toolchain/bin/', root))}:${process.env.PATH}` }
  : process.env;

[
  ['build'],
  ['env', 'lean', '-DwarningAsError=true', 'ProofAudit.lean'],
].forEach((args) => {
  const result = spawnSync(lake, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) {
    console.error(`Cannot run Lean: ${result.error.message}. Install the pinned toolchain from lean-toolchain.`);
  }
  if (result.error || result.status !== 0) process.exit(result.status || 1);
});
