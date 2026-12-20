// `npm test`: every test plus coverage, for the TypeScript and the Python code.
// Fails if a test fails or line coverage drops below the minimum.
import { spawnSync } from 'node:child_process';
import { filesInScope, ROOT } from '../tests/coverage-scope.mjs';
import { ensureWebPackages } from './ensure-web.mjs';

const MINIMUM = 60;
const python = process.platform === 'win32' ? 'python' : 'python3';

function run(title, command, args) {
  console.log(`\n=== ${title}`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error) console.error(`Could not run ${command}: ${result.error.message}`);
  return result.status === 0;
}

ensureWebPackages();
const node = run('App and backend (TypeScript)', process.execPath, [
  '--import',
  './scripts/test-loader.mjs',
  '--test',
  '--experimental-test-coverage',
  `--test-coverage-lines=${MINIMUM}`,
  ...filesInScope().map((file) => `--test-coverage-include=${file}`),
  'tests/**/*.test.mjs',
  'web/src/**/*.test.ts',
]);
const wallet = run('Wallet backend (Python)', python, ['-B', 'scripts/py-coverage.py', String(MINIMUM)]);

console.log(`\nTypeScript: ${node ? 'passed' : 'FAILED'}   Python: ${wallet ? 'passed' : 'FAILED'}`);
process.exit(node && wallet ? 0 : 1);
