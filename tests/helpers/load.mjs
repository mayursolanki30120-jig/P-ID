// Loads the app's browser scripts (IIFEs that attach to window.PID) into an isolated Node VM context,
// so pure modules can be unit-tested without a browser.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Run the given scripts (paths relative to the repo root) in one fresh context and return its PID object. */
export function loadPID(...files) {
  const ctx = { console, Math, Date, JSON, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, URL };
  ctx.document = domStub();
  ctx.navigator = { platform: 'node', userAgent: 'node' };
  ctx.localStorage = memoryStorage();
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  ctx.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  ctx.requestAnimationFrame = fn => setTimeout(fn, 0);
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.PID = {};
  vm.createContext(ctx);
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    vm.runInContext(src, ctx, { filename: f });
  }
  return ctx.PID;
}

/** Assert |actual - expected| <= tol * |expected| (relative) — throws with a readable message. */
export function near(actual, expected, tol = 0.01, label = '') {
  const ok = typeof actual === 'number' && Math.abs(actual - expected) <= Math.abs(expected) * tol;
  if (!ok) throw new Error(`${label} expected ≈${expected} (±${tol * 100}%), got ${actual}`);
}

/** Just enough of `document` for modules that register listeners or create elements at load time. */
function domStub() {
  const el = () => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [], childNodes: [], setAttribute() {}, getAttribute: () => null, appendChild: c => c, append() {},
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] }, {
    get: (t, k) => (k in t ? t[k] : () => {}),
  });
  return { createElement: el, createElementNS: el, createTextNode: () => ({}), createDocumentFragment: el,
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
    getElementById: () => null, body: el(), head: el(), documentElement: el() };
}
function memoryStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}

/** The foundation scripts in index.html order (enough for PID.Model / PID.Doc). */
export const FOUNDATION = ['js/core.js', 'js/tags-lib.js', 'js/layers-lib.js', 'js/model.js', 'js/symbols/valves.js', 'js/symbols/equipment.js',
  'js/symbols/vessels.js', 'js/symbols/instruments.js', 'js/symbols/piping.js'];
