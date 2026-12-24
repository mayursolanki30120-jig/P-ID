/* P&ID Designer — tags-lib.js: PID.TagLib (tag naming rules, pure logic; ROADMAP A4)
 *
 * One place that decides what the next tag or loop number is. The project's rules live in doc.settings.tags:
 *   { v: 1, format, area, digits, keepDeleted, reserved: [{from, to, note}], retired: [{tag, desc, at, inst}] }
 * - format: '{type}-{seq}{suffix}' by default; may also hold {area}. Used for equipment and valve tags; instrument tags
 *   stay function letters + loop number.
 * - reserved: tags or number ranges that automatic numbering skips ('P-110'…'P-119'; 'LOOP-200'…'LOOP-299' for loops).
 * - retired: tags of deleted items that must never be given out again (kept when keepDeleted is on).
 * Without settings the numbering is PREFIX-<highest + 1>, as it always was. No DOM; never mutates a document.
 */
(function (PID) {
  'use strict';

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = v => (v === null || v === undefined ? '' : String(v)).trim();
  const up = v => str(v).toUpperCase();
  const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const DEFAULT_FORMAT = '{type}-{seq}{suffix}';

  /** 'P-101A' -> {stem: 'P-', num: 101, suffix: 'A'}; null without a number. */
  function split(tag) {
    const m = /^(.*?)(\d+)([A-Z]*)$/.exec(up(tag));
    return m ? { stem: m[1], num: parseInt(m[2], 10), suffix: m[3] } : null;
  }

  function normalize(s) {
    s = isObj(s) ? s : {};
    const digits = Math.floor(+s.digits);
    const reserved = (Array.isArray(s.reserved) ? s.reserved : []).filter(isObj).map(r => {
      const from = up(r.from), to = up(r.to) || from, a = split(from), b = split(to);
      return a && b && a.stem === b.stem && b.num >= a.num ? { from, to, note: str(r.note) } : null;
    }).filter(Boolean);
    const seen = new Set();
    const retired = (Array.isArray(s.retired) ? s.retired : []).filter(isObj)
      .map(r => ({ tag: up(r.tag), desc: str(r.desc), at: +r.at || 0, inst: !!r.inst }))
      .filter(r => r.tag && !seen.has(r.tag) && seen.add(r.tag));
    const out = { v: 1, format: str(s.format) || DEFAULT_FORMAT, area: up(s.area), digits: digits >= 1 && digits <= 8 ? digits : 0, keepDeleted: !!s.keepDeleted, reserved, retired };
    if (formatError(out)) out.format = DEFAULT_FORMAT;
    return out;
  }

  /** Why a format cannot be used ('' when it can). */
  function formatError(r) {
    const f = str(r.format) || DEFAULT_FORMAT;
    if ((f.match(/\{type\}/g) || []).length !== 1 || (f.match(/\{seq\}/g) || []).length !== 1) return 'The format needs {type} and {seq}, once each.';
    if (!/\{type\}.*\{seq\}(\{suffix\})?$/.test(f)) return 'The format must end with {seq} or {seq}{suffix}, after {type}.';
    const rest = f.replace(/\{(type|seq|suffix|area)\}/g, '');
    if (/[{}]/.test(rest)) return 'Only {area}, {type}, {seq} and {suffix} can be used.';
    if (/[^A-Za-z0-9\-_./ ]/.test(rest)) return 'Between the parts use letters, digits, spaces or - _ . /';
    if (/\{area\}/.test(f) && !str(r.area)) return 'The format uses {area}: enter the area code.';
    const p = /\{type\}(.*)\{seq\}/.exec(f)[1].replace('{area}', str(r.area));
    if (/\d$/.test(p)) return 'A digit directly before {seq} cannot be told apart from the number: put a - between them.';
    return '';
  }

  const isDefault = r => r.format === DEFAULT_FORMAT && !r.digits;

  /** Text before the number for a type: 'P' -> 'P-' or '10-P-'. With the default format the prefix is used as it is. */
  function stemFor(r, prefix) {
    let type = str(prefix);
    if (r.format !== DEFAULT_FORMAT) { const m = /([A-Za-z]+)[^A-Za-z0-9]*$/.exec(type); if (m) type = m[1]; }
    return r.format.replace(/\{seq\}(\{suffix\})?$/, '').replace('{area}', () => r.area).replace('{type}', () => type);
  }

  /** 'reserved' | 'retired' | '' for a tag. exact: a retired P-101A does not cover P-101. */
  function blocked(rules, tag, exact) {
    const r = normalize(rules), t = split(tag), u = up(tag);
    if (r.retired.some(x => { if (x.tag === u) return true; const s = !exact && t && split(x.tag); return !!s && s.stem === t.stem && s.num === t.num; })) return 'retired';
    return t && inReserved(r, t.stem, t.num) ? 'reserved' : '';
  }
  /** End of the reserved range that holds stem + num, or null. */
  function reservedTo(r, stem, num) {
    for (const x of r.reserved) { const a = split(x.from), b = split(x.to); if (a.stem === stem && num >= a.num && num <= b.num) return b.num; }
    return null;
  }
  const inReserved = (r, stem, num) => reservedTo(r, stem, num) !== null;
  /** Loop numbers: reserved as LOOP-n, retired when a deleted instrument had the number. */
  function blockedLoop(rules, n) {
    const r = normalize(rules), num = parseInt(n, 10);
    return inReserved(r, 'LOOP-', num) || r.retired.some(x => x.inst && (split(x.tag) || {}).num === num);
  }

  /** First number from n that is neither retired nor inside a reserved range (ranges are jumped, not stepped). */
  function free(n, gone, rangeEnd) {
    for (;;) {
      const end = rangeEnd(n);
      if (end !== null) n = end + 1; else if (gone(n)) n++; else return n;
    }
  }

  /** Next free tag: highest number in use + 1 (at least start), skipping reserved and retired tags. */
  function nextTag(rules, prefix, tags, start) {
    if (!str(prefix)) return '';
    const r = normalize(rules), stem = stemFor(r, prefix);
    const re = new RegExp('^' + escRe(stem) + '(\\d+)', 'i');
    let n = (Number.isFinite(+start) ? Math.floor(+start) : 101) - 1;
    for (const t of tags || []) { const m = t && re.exec(t); if (m) n = Math.max(n, parseInt(m[1], 10)); }
    const make = k => stem + String(k).padStart(r.digits, '0');
    const key = split(make(1)).stem, gone = new Set(r.retired.map(x => split(x.tag)).filter(x => x && x.stem === key).map(x => x.num));
    return make(free(n + 1, k => gone.has(k), k => reservedTo(r, key, k)));
  }
  function nextLoop(rules, loops, start) {
    let n = (Number.isFinite(+start) ? Math.floor(+start) : 101) - 1;
    for (const l of loops || []) { const m = /(\d+)/.exec(str(l)); if (m) n = Math.max(n, parseInt(m[1], 10)); }
    const r = normalize(rules), gone = new Set(r.retired.filter(x => x.inst).map(x => (split(x.tag) || {}).num));
    return String(free(n + 1, k => gone.has(k), k => reservedTo(r, 'LOOP-', k)));
  }

  /** Does an equipment / valve tag follow the project's format? */
  function matches(rules, tag) {
    const r = normalize(rules);
    const seq = r.digits ? `\\d{${r.digits},}` : '\\d+';
    const re = r.format.split(/(\{\w+\})/).map(p => (p === '{type}' ? '[A-Z]+' : p === '{seq}' ? seq : p === '{suffix}' ? '[A-Z]*' : p === '{area}' ? escRe(r.area) : escRe(p))).join('');
    return new RegExp('^' + re + '$', 'i').test(str(tag));
  }

  const reservedText = r => (r.reserved || []).map(x => `${x.from}${x.to !== x.from ? '..' + x.to : ''}${x.note ? '  ' + x.note : ''}`).join('\n');
  /** 'P-110..P-119  future pumps' per line -> {reserved} or {error}. */
  function parseReserved(text) {
    const reserved = [];
    for (const raw of str(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const m = /^(\S+?)(?:\s*\.\.\s*(\S+))?(?:\s+(.*))?$/.exec(line);
      const from = up(m[1]), b = up(m[2]), a = split(from);
      const to = /^\d+$/.test(b) && a ? a.stem + b : b || from; // 'P-110..119'
      const e = split(to);
      if (!a || !e || a.stem !== e.stem || e.num < a.num) return { error: `Cannot read “${line}”: write a tag or a range such as P-110..P-119, then a note` };
      reserved.push({ from, to, note: str(m[3]) });
    }
    return { reserved };
  }

  PID.TagLib = { DEFAULT_FORMAT, normalize, formatError, isDefault, split, blocked, blockedLoop, nextTag, nextLoop, matches, reservedText, parseReserved };
})(window.PID);
