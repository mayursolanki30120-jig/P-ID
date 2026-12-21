// The service worker must cache every file the app loads, or the installed app breaks offline (ROADMAP F7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../helpers/load.mjs';

const read = f => readFileSync(join(ROOT, f), 'utf8');
const html = read('index.html');
const sw = read('sw.js');
const precache = [...sw.match(/const PRECACHE = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
const loaded = [...html.matchAll(/(?:src|href)="((?:js|css|vendor)\/[^"]+)"/g)].map(m => m[1]);

test('every script and stylesheet in index.html is precached', () => {
  const missing = loaded.filter(f => !precache.includes(f));
  assert.deepEqual(missing, [], 'add these to PRECACHE in sw.js');
});

test('every precached file exists', () => {
  const gone = precache.filter(f => f !== './' && !existsSync(join(ROOT, f)));
  assert.deepEqual(gone, []);
});

test('manifest is valid JSON and its icons exist', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some(i => i.sizes === '192x192') && m.icons.some(i => i.sizes === '512x512'), 'Chrome needs 192 and 512 px icons');
  for (const i of m.icons) assert.ok(existsSync(join(ROOT, i.src)), i.src);
  for (const i of m.icons) assert.ok(precache.includes(i.src), `${i.src} not precached`);
});

test('index.html has a Content-Security-Policy and no inline scripts', () => {
  assert.match(html, /http-equiv="Content-Security-Policy"/);
  assert.equal((html.match(/<script>(?!\s*<\/script>)/g) || []).length, 0);
});
