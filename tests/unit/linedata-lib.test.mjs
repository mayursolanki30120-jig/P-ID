// PID.LineDataLib: operating, vacuum, test, tracing and heat-treatment data of lines (ROADMAP A3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPID } from '../helpers/load.mjs';

const PID = loadPID('js/core.js', 'js/procdata-lib.js', 'js/specs-lib.js', 'js/linedata-lib.js', 'js/model.js');
const L = PID.LineDataLib;
const pipe = props => ({ type: 'pipe', props });
const data = props => L.effective(pipe(props));
const keys = (props, cls) => Array.from(L.check(data(props), cls), r => r.key);
const near = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) < d, `${a} is not ${b}`);

test('values with units are read; what cannot be read is refused', () => {
  const cases = [['opP', '10 barg', 10], ['opP', 7, 7], ['opP', '150 psig', 10.342], ['opP', '1 bar(a)', -0.013], ['opP', '14.696 psia', 0], ['opP', '1,5 MPa', 15], ['opP', '-20 kPa', -0.2],
    ['opT', '176 °F', 80], ['opT', '80C', 80], ['opT', '−40 deg C', -40], ['insThk', '2 in', 50.8], ['insThk', '5cm', 50], ['designPmin', 'full vacuum', -1.013], ['designPmin', true, -1.013],
    ['tracing', 'Steam', 'ST'], ['tracing', 'electrically', null], ['tracing', 'steam jacketed', 'SJ'], ['tracing', 'none', ''], ['pwht', true, 'Y'], ['pwht', 'not required', 'N'], ['testMedium', 'nitrogen', 'P'],
    ['testMedium', 'hydrotest', 'H'], ['opP', '10 or 12', null], ['opP', '10 °C', null], ['opT', 'hot', null], ['opT', '', ''], ['opP', 'constructor', null], ['opP', '5 constructor', null], ['spec', 'A1', null]];
  for (const [k, v, want] of cases) typeof want === 'number' ? near(L.parse(k, v), want, 0.002) : assert.equal(L.parse(k, v), want, `${k} ${v}`);
});

test('opening a drawing turns texts into numbers and keeps what it cannot read', () => {
  const d = new PID.Doc(null, { silent: true }), json = JSON.parse(JSON.stringify(d.toJSON()));
  json.items = [{ id: 'p', type: 'pipe', points: [[0, 0], [100, 0]], lineType: 'process', props: { designP: '10 barg', opT: 'see note', tracing: 'electric', opP: 3, note: '5 barg' } }];
  const p = PID.Model.migrate(json).items[0].props;
  assert.deepEqual([p.designP, p.opT, p.tracing, p.opP, p.note], [10, 'see note', 'ET', 3, '5 barg']);
  assert.equal(L.read(pipe(p)).opT, null);
});

test('the pieces of a line share their data: highest, lowest, first', () => {
  const list = [pipe({ opP: 3, designP: 6, designPmin: -0.5 }), pipe({ opP: 5, designPmin: -1.013, tracing: 'ST', pwht: 'N' }), pipe({ insulation: 'H', pwht: 'Y' })];
  const m = L.merge(list);
  assert.deepEqual([m.opP, m.designP, m.designPmin, m.tracing, m.insulation, m.pwht, m.testP, m.testMedium], [5, 6, -1.013, 'ST', 'H', 'Y', null, '']);
  const e = L.effective(list[0], list);
  assert.deepEqual([e.opP, e.tracing, e.designPmin], [3, 'ST', -0.5]); // its own values first
  assert.equal(L.effective(pipe({ opP: 0 }), list).opP, 0);
});

test('test pressure after B31.3 §345', () => {
  const A1 = PID.SpecLib.starter('A1'), s = T => PID.SpecLib.interp(A1.stress, T);
  near(L.requiredTest(data({ designP: 10 })).P, 15);
  near(L.requiredTest(data({ designP: 10, designT: 38 }), A1).P, 15);
  assert.ok(s(300) < s(38));
  near(L.requiredTest(data({ designP: 10, designT: 300 }), A1).P, 15 * s(38) / s(300));
  near(L.requiredTest(data({ designP: 10, designT: 300, testMedium: 'P' }), A1).P, 11);
  near(L.requiredTest(data({ designP: 10, testMedium: 'P' })).max, 13.3);
  near(L.requiredTest(data({ designPmin: -1.013 })).P, 1.5195);
  near(L.requiredTest(data({ designPmin: -0.1 })).P, 1.05);
  assert.equal(L.requiredTest(data({ designP: 10, designPmin: -1 })).vacuum, false);
  for (const x of [{}, { designP: 0 }, { designP: 10, testMedium: 'S' }]) assert.equal(L.requiredTest(data(x)), null);
});

test('checks: operating against design, vacuum, test, tracing', () => {
  const A1 = PID.SpecLib.starter('A1');
  const ok = { opP: 5, opT: 60, designP: 10, designT: 100, designTmin: -10, testP: 15, testMedium: 'H', tracing: 'ET', traceT: 60, insulation: 'E', insThk: 40 };
  assert.deepEqual(keys(ok), []);
  assert.deepEqual(keys({}), []);
  for (const [change, want] of [[{ opP: 10.1 }, 'opP'], [{ opT: 101 }, 'opT'], [{ opT: -11 }, 'opTmin'], [{ opP: -0.5 }, 'vacuum'], [{ opP: -0.5, designPmin: -0.3 }, 'opPmin'], [{ testP: 14.9 }, 'low'],
    [{ testMedium: 'P' }, 'air'], [{ testMedium: 'P', testP: 10.9 }, 'low'], [{ testMedium: 'S', designP: 11 }, 'service'], [{ traceT: 110 }, 'traceT'], [{ insulation: 'N', insThk: null }, 'bare'], [{ tracing: '' }, 'noTracing']]) {
    assert.deepEqual(keys(Object.assign({}, ok, change)), [want], JSON.stringify(change));
  }
  assert.deepEqual(keys(Object.assign({}, ok, { opP: 10, opT: 100, traceT: 100 })), []); // the limits themselves are fine
  assert.deepEqual(keys(Object.assign({}, ok, { tracing: 'SJ', insulation: '', insThk: null })), []);
  assert.deepEqual([keys({ testP: 30 }, A1), keys({ testP: 31 }, A1)], [[], ['flange']]); // B16.5 class 150: 1.5 × 19.6, rounded up
});
