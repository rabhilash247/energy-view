// Installs the web packages on a fresh clone. The app, the tests and the speed checks
// all need them, so each command calls this first.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../web/', import.meta.url));

export function ensureWebPackages() {
  if (existsSync(`${web}node_modules`)) return;
  console.log('Installing the web packages (first run only)...');
  const onWindows = process.platform === 'win32';
  const result = spawnSync(onWindows ? 'npm.cmd' : 'npm', ['ci'], { cwd: web, stdio: 'inherit', shell: onWindows });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
