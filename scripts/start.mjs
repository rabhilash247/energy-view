// `npm start`: set up web/.env, install the web packages if needed, run the app.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureWebPackages } from './ensure-web.mjs';

const root = path.resolve(import.meta.dirname, '..');
const onWindows = process.platform === 'win32';

function npm(args) {
  const result = spawnSync(onWindows ? 'npm.cmd' : 'npm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: onWindows,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const envPath = path.join(root, 'web', '.env');
if (!fs.existsSync(envPath)) {
  // Only the VITE_ values belong in the browser app. Server keys are left out.
  const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const lines = example.split(/\r?\n/).filter((line) => line.startsWith('VITE_'));
  fs.writeFileSync(envPath, `${lines.join('\n')}\n`);
  console.log('Created web/.env from .env.example');
}

ensureWebPackages();

npm(['--prefix', 'web', 'run', 'dev', '--', ...process.argv.slice(2)]);
