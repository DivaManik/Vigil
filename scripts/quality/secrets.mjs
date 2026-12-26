// Secret scan with gitleaks: first the whole git history, then the working tree (untracked and ignored
// files too, apart from the paths listed in .gitleaks.toml). Uses .cache/tools/gitleaks/gitleaks when
// present, otherwise `gitleaks` from PATH. Found values are redacted.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const local = path.resolve('.cache/tools/gitleaks/gitleaks');
const gitleaks = existsSync(local) ? local : 'gitleaks';

let failed = false;
for (const args of [
  ['git', '--log-opts=--all', '.'],
  ['dir', '.'],
]) {
  console.log(`\n== gitleaks ${args.join(' ')}`);
  const result = spawnSync(gitleaks, [...args, '--config', '.gitleaks.toml', '--redact', '--no-banner'], {
    stdio: 'inherit',
  });
  if (result.error) console.error(`Could not run gitleaks: ${result.error.message}`);
  if (result.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
