// PID.TagLib (js/tags-lib.js): tag formats, numbering, reserved and retired tags, and Doc.nextTag / nextLoop on top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID, FOUNDATION } from '../helpers/load.mjs';

const PID = loadPID(...FOUNDATION);
const T = PID.TagLib;
const plain = v => JSON.parse(JSON.stringify(v));

test('without rules the numbering is PREFIX-<highest + 1>, at least the start number', () => {
  assert.equal(T.nextTag(undefined, 'P', [], 101), 'P-101');
  assert.equal(T.nextTag(null, 'P', ['P-101', 'p-104B', 'PV-300', 'E-200', ''], 101), 'P-105');
  assert.equal(T.nextTag({}, '10-P', ['10-P-7'], 1), '10-P-8');
  assert.equal(T.nextTag({}, '', [], 101), '');
  assert.equal(T.nextLoop({}, ['101', '103A', ''], 101), '104');
});

test('reserved ranges and retired tags are skipped', () => {
  const r = { reserved: [{ from: 'P-102', to: 'P-109' }, { from: 'LOOP-101', to: 'LOOP-150' }], retired: [{ tag: 'P-110' }, { tag: 'P-111A' }, { tag: 'FT-151', inst: true }, { tag: 'E-152' }] };
  assert.equal(T.nextTag(r, 'P', ['P-101'], 101), 'P-112');
  assert.equal(T.nextTag(r, 'E', [], 101), 'E-101');
  assert.equal(T.nextLoop(r, [], 101), '152', 'retired equipment does not block a loop');
  assert.equal(T.blocked(r, 'p-105a'), 'reserved');
  assert.equal(T.blocked(r, 'P-111', true), '');
  assert.equal(T.blocked(r, 'P-111'), 'retired');
});

test('a huge reserved range is jumped over', () => {
  assert.equal(T.nextTag({ reserved: [{ from: 'P-1', to: 'P-999999999' }] }, 'P', [], 101), 'P-1000000000');
});

test('company formats: area code, padding, no separator', () => {
  const r = { format: '{area}-{type}-{seq}{suffix}', area: '10', digits: 4 };
  assert.equal(T.nextTag(r, 'P', ['10-P-0007', '20-P-0050', 'P-900'], 1), '10-P-0008');
  assert.equal(T.nextTag(r, '10-P', ['10-P-0007'], 1), '10-P-0008', 'a full stem is not doubled');
  assert.equal(T.nextTag({ format: '{area}{type}{seq}', area: '10' }, 'P', ['10P101'], 101), '10P102');
  assert.ok(T.matches(r, '10-P-0007A'));
  for (const bad of ['10-P-007', 'P-0007', '20-P-0007']) assert.ok(!T.matches(r, bad), bad);
});

test('unusable formats are explained, and stored ones fall back to the default', () => {
  assert.equal(T.formatError({ format: '{type}-{seq}' }), '');
  assert.match(T.formatError({ format: '{type}' }), /once each/);
  assert.match(T.formatError({ format: '{seq}-{type}' }), /must end with/);
  assert.match(T.formatError({ format: '{plant}-{type}-{seq}' }), /Only/);
  assert.match(T.formatError({ format: '{area}-{type}-{seq}' }), /area code/);
  assert.match(T.formatError({ format: '{type}{area}{seq}', area: '10' }), /told apart/);
  assert.match(T.formatError({ format: '<b>{type}-{seq}' }), /Between the parts/);
  assert.equal(T.normalize({ format: '{type}' }).format, T.DEFAULT_FORMAT);
});

test('reserved text is read and written back', () => {
  const r = T.parseReserved('P-110..P-119  future pumps\n\nv-7\nE-1..9 heat');
  assert.deepEqual(plain(r.reserved), [{ from: 'P-110', to: 'P-119', note: 'future pumps' }, { from: 'V-7', to: 'V-7', note: '' }, { from: 'E-1', to: 'E-9', note: 'heat' }]);
  assert.deepEqual(plain(T.parseReserved(T.reservedText(r))), plain(r));
  for (const bad of ['pumps', 'P-9..P-1', 'P-1..E-5']) assert.match(T.parseReserved(bad).error, /Cannot read/, bad);
});

test('Doc.nextTag and nextLoop follow the document\'s rules', () => {
  const d = new PID.Doc();
  assert.equal(d.nextTag('P'), 'P-101');
  d.setSettings({ tags: { reserved: [{ from: 'P-101', to: 'P-105' }, { from: 'LOOP-101', to: 'LOOP-101' }] } });
  assert.equal(d.nextTag('P'), 'P-106');
  assert.equal(d.nextLoop(), '102');
});
