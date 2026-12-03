// tools/embed-sql.mjs: copies ll-setup.sql into config/setup-sql.js so the setup screen can show it.
// Run after editing the SQL: npm run sql:embed. A unit test fails if the two ever differ.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const sql = await readFile(path.join(root, 'll-setup.sql'), 'utf8');
await writeFile(path.join(root, 'config', 'setup-sql.js'),
  `// GENERATED from ll-setup.sql by tools/embed-sql.mjs. Do not edit by hand.\nexport const SETUP_SQL = ${JSON.stringify(sql)};\n`);
console.log('config/setup-sql.js updated');
