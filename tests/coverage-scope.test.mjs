// Node only measures files that get loaded, so load every counted file. A file with no
// tests then shows up with low coverage instead of being left out of the total.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { setup } from './helpers/edge.mjs';
import { filesInScope, ROOT } from './coverage-scope.mjs';

test('every backend and logic file loads', async () => {
  await setup();
  const files = filesInScope();
  assert.ok(files.length > 30, `only ${files.length} files found`);
  for (const file of files) await import(pathToFileURL(join(ROOT, file)).href);
});
