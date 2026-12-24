// The model list in js/ai/claude.js is the single place the app names Claude models (ROADMAP H8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPID, FOUNDATION, ROOT } from '../helpers/load.mjs';

const A = loadPID(...FOUNDATION, 'js/ai/claude.js').AIClaude;
const ids = A.MODELS.map(m => m.id);

test('model ids are unique, well-formed, and include the default', () => {
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^claude-[a-z]+-\d+(-\d+)?$/);
  assert.ok(ids.includes(A.DEFAULT_MODEL));
});

test('no other app script hard-codes a model id', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/src="(js\/[^"]+)"/g)].map(m => m[1]).filter(f => f !== 'js/ai/claude.js');
  const offenders = scripts.filter(f => /['"`]claude-[a-z]+-\d/.test(readFileSync(join(ROOT, f), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('every model gets a request it accepts: tool_choice auto, no sampling parameters', () => {
  for (const id of ids) {
    const body = A._buildBody(id, [{ role: 'user', content: 'x' }], {});
    assert.deepEqual({ ...body.tool_choice }, { type: 'auto' }, id);
    for (const k of ['temperature', 'top_p', 'top_k']) assert.ok(!(k in body), `${id} sends ${k}`);
  }
  // server-side fallback is not offered on Haiku
  assert.ok(!('fallbacks' in A._buildBody('claude-haiku-5-5', [], {})));
});

test('README price table lists every model', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  for (const m of A.MODELS) assert.ok(readme.includes(`| ${m.label} `), `${m.label} missing from README §8`);
});
