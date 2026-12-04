import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SETUP_SQL } from '../../config/setup-sql.js';
import { csvCell, toCsv } from '../../services/export.js';
import { changeLines, newOffers } from '../../services/notify.js';
import { bySize } from '../../services/sync.js';

const root = path.join(import.meta.dirname, '..', '..');

export const tests = {
  async 'SQL shown in the app is character-for-character ll-setup.sql'() {
    const file = await readFile(path.join(root, 'll-setup.sql'), 'utf8');
    assert.equal(SETUP_SQL, file, 'run: npm run sql:embed');
  },
  async 'every file the boot watchdog checks exists, on both pages'() {
    for (const page of ['index.html', 'staff.html']) {
      const html = await readFile(path.join(root, page), 'utf8');
      const list = html.match(/data-files="([^"]+)"/)[1].split(/\s+/);
      for (const f of list) await readFile(path.join(root, f));
      assert.ok(list.length >= 5, page);
    }
  },
  async 'customer page has no staff screens; staff page is not indexed; both have a strict CSP and no inline script'() {
    const app = await readFile(path.join(root, 'app.js'), 'utf8');
    assert.doesNotMatch(app, /views\/(staff|admin|setup)\.js|addRoute\('admin'/);
    const staffHtml = await readFile(path.join(root, 'staff.html'), 'utf8');
    assert.match(staffHtml, /name="robots" content="noindex/);
    for (const page of ['index.html', 'staff.html']) {
      const html = await readFile(path.join(root, page), 'utf8');
      assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self';/, page);
      assert.doesNotMatch(html, /<script>(?!\s*<\/script>)|<script(?![^>]*\bsrc=)[^>]*>/, `${page} has an inline script the CSP would block`);
    }
    const { readdir } = await import('node:fs/promises');
    for (const dir of ['views', 'core', 'services']) {
      for (const f of (await readdir(path.join(root, dir))).filter((f) => f.endsWith('.js'))) {
        assert.doesNotMatch(await readFile(path.join(root, dir, f), 'utf8'), /\son(click|error|load|submit|change)="/, `${dir}/${f} uses an inline handler the CSP would block`);
      }
    }
  },
  async 'service worker caches only files that exist'() {
    const sw = await readFile(path.join(root, 'sw.js'), 'utf8');
    const list = JSON.parse(sw.match(/const FILES = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"').replace(/,\s*\]$/, ']'));
    for (const f of list.filter((f) => f !== './')) await readFile(path.join(root, f));
    // …and every app module is cached, so the app opens offline.
    const { readdir } = await import('node:fs/promises');
    for (const dir of ['core', 'db', 'repositories', 'services', 'views', 'config']) {
      for (const f of (await readdir(path.join(root, dir))).filter((f) => f.endsWith('.js') && f !== 'webpush.js')) {
        assert.ok(list.includes(`${dir}/${f}`), `sw.js FILES is missing ${dir}/${f}`);
      }
    }
  },
  'CSV: quoting, line breaks, BOM, formula injection'() {
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('two\nlines'), '"two\nlines"');
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell(-10), "'-10", 'negative numbers are text-safe too');
    assert.equal(csvCell(null), '');
    const csv = toCsv(['Name'], [['प्रिया']]);
    assert.ok(csv.startsWith('﻿'));
    assert.ok(csv.endsWith('\r\n'));
  },
  'uploads are split by size so posters never exceed the request limit; one huge row still goes alone'() {
    const row = (n) => ({ row: { kind: 'offers', ref: 'x', payload: { image: 'A'.repeat(n) } } });
    assert.equal(bySize([row(400_000), row(400_000), row(400_000)], 900_000).length, 2);
    assert.equal(bySize([row(2_000_000), row(10)], 900_000).length, 1, 'never an empty batch (no stuck queue)');
    assert.equal(bySize(Array.from({ length: 50 }, () => row(100)), 900_000).length, 50);
  },
  'new offers are detected once, by id'() {
    const before = { offers: [{ id: 'a', title: 'Old' }] };
    assert.deepEqual(newOffers(before, { offers: [{ id: 'a' }, { id: 'b', title: 'Combo' }] }).map((o) => o.id), ['b']);
    assert.deepEqual(newOffers(before, before), []);
    assert.deepEqual(newOffers({}, { offers: [{ id: 'c' }] }).map((o) => o.id), ['c']);
  },
  'card change notifications say what changed, once'() {
    const cafe = { n: 'OR coffee', pv: 10, rt: 30, rn: 'Free coffee' };
    const before = { p: 10, v: 1, b: [['☕', 'First Sip']], cafe };
    assert.deepEqual(changeLines(before, { ...before, p: 20, v: 2 }), ['+10 points! You now have 20 points.', 'Only 1 more visit to your Free coffee.']);
    assert.deepEqual(changeLines(before, { ...before, p: 30, v: 2, b: [...before.b, ['⭐', 'Regular']] }), ['+20 points! You now have 30 points.', '🎉 Your Free coffee is ready! Ask at the counter.', '⭐ New badge: Regular']);
    assert.deepEqual(changeLines(before, before), [], 'nothing changed → no notification');
    assert.deepEqual(changeLines(before, { ...before, p: 0 }), [], 'a redemption is not announced as points earned');
  },
};
