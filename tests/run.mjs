// tests/run.mjs: zero-dependency test runner. Usage: node tests/run.mjs
// Runs every tests/unit/*.test.mjs. Each file exports `tests`: { 'name': fn }.

import { readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const dir = path.join(import.meta.dirname, 'unit');
const files = (await readdir(dir)).filter((f) => f.endsWith('.test.mjs')).sort();
let passed = 0, failed = 0;

for (const file of files) {
  const { tests } = await import(pathToFileURL(path.join(dir, file)));
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); passed++; }
    catch (e) { failed++; console.log(`✗ ${file} › ${name}\n    ${e.stack?.split('\n').slice(0, 3).join('\n    ')}`); }
  }
}
console.log(`\n${passed} passed, ${failed} failed (${files.length} files)`);
process.exit(failed ? 1 : 0);
