/* P&ID Designer — offline rule-based process parser (PID.AIRules).
 *
 * PID.AIRules.parse(text, {doc?}) -> {topology, understood: [string], unrecognised: [string], mode: 'replace'|'append'}
 *                                  | {mode: 'edit', ops, topology: null, understood, unrecognised}   (edit commands)
 * PID.AIRules.parseEdit(text, {doc?}) -> the 'edit' result or null: delete / rename / bypass / parallel / move / relief /
 *   set / insert-on-line commands about the open drawing become PID.AIEdit ops (js/ai/edit.js).
 *
 * Understands structured English, for example
 *   "tank T-101 -> pump P-101 -> heat exchanger E-101 -> reactor R-101"
 *   "feed tank feeds two pumps in parallel, then a heater and a reactor. product goes to storage."
 *   "with gate valve and check valve on the pump discharge"
 *   "add level control on T-101", "temperature control on R-101 using cooling water"
 * and edit commands on the current drawing ("add a pressure indicator on P-101", "add a gate valve between T-101 and
 * P-101"). The result is the shared topology JSON consumed by PID.AutoDraw (see js/ai/autodraw.js).
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const AD = () => PID.AutoDraw;
  const up = s => String(s === null || s === undefined ? '' : s).toUpperCase();
  const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9+\-/ ]+/g, ' ').replace(/\s+/g, ' ').trim();

  const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, twin: 2, dual: 2, duplex: 2, both: 2, pair: 2 };
  const TAG_RE = /\b([A-Z]{1,4})-?(\d{2,5})([A-Z]?)\b/i;
  const TAG_RE_G = /\b([A-Z]{1,4})-?(\d{2,5})([A-Z]?)(?:\s*\/\s*([A-Z]|\d{2,5}[A-Z]?))?\b/gi;

  // single words that may stand alone as an equipment / item kind (others need a longer phrase)
  const SINGLE_OK = new Set(('tank tanks vessel vessels drum drums column columns tower towers reactor reactors bioreactor ' +
    'fermenter fermentor exchanger exchangers hx heater heaters preheater cooler coolers chiller condenser reboiler kettle ' +
    'pump pumps compressor compressors blower blowers fan filter filters separator separators cyclone centrifuge mixer ' +
    'agitator dryer drier evaporator crystallizer crystalliser clarifier thickener scrubber absorber stripper silo hopper ' +
    'boiler furnace receiver accumulator sphere conveyor strainer strainers reducer reducers orifice rotameter thermowell ' +
    'sightglass eductor ejector decanter cstr pfr sump').split(' '));
  // nouns that must never be read as an item kind on their own
  const NOT_KIND = new Set(['check', 'gate', 'ball', 'plug', 'cap', 'union', 'flag', 'scale', 'screen', 'blind', 'trap', 'probe',
    'cylinder', 'bottle', 'bin', 'motor', 'engine', 'cv', 'fe', 'hv', 'lv', 'pv', 'tv', 'fv', 'av', 'ro', 'vent', 'drain', 'mill',
    'coil', 'hose', 'turbine', 'flange', 'valve', 'valves', 'spectacle', 'tote', 'ibc', 'pit', 'pond', 'basin', 'truck']);

  // tag prefix -> kind when only a tag is written ('T-101 -> P-101')
  const PREFIX_KIND = { T: 'tank', TK: 'tank', P: 'pump', E: 'heatExchanger', HX: 'heatExchanger', R: 'reactor', C: 'column',
    K: 'compressor', V: 'vessel', D: 'drum', F: 'filter', M: 'mixer', MX: 'mixer', B: 'blower', S: 'separator', H: 'furnace',
    BL: 'boiler', CT: 'cooling tower', DR: 'dryer', EV: 'evaporator', CR: 'crystallizer', CF: 'centrifuge' };

  const UTILITIES = [
    { re: /\b(lp |low pressure |mp |hp |high pressure )?steam\b/, sup: 'LP STEAM', ret: 'CONDENSATE', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES', retItem: 'steamTrap' },
    { re: /\bchilled water\b/, sup: 'CHILLED WATER', ret: 'CHILLED WATER RETURN', supRef: 'CHWS', retRef: 'CHWR' },
    { re: /\bcooling water\b|\bcw\b/, sup: 'COOLING WATER', ret: 'COOLING WATER RETURN', supRef: 'CWS', retRef: 'CWR' },
    { re: /\bhot oil\b|\bthermal oil\b/, sup: 'HOT OIL SUPPLY', ret: 'HOT OIL RETURN', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES' },
    { re: /\brefrigerant\b/, sup: 'REFRIGERANT', ret: 'REFRIGERANT RETURN', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES' },
    { re: /\bbrine\b/, sup: 'BRINE SUPPLY', ret: 'BRINE RETURN', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES' },
    { re: /\bglycol\b/, sup: 'GLYCOL SUPPLY', ret: 'GLYCOL RETURN', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES' },
    { re: /\bhot water\b/, sup: 'HOT WATER SUPPLY', ret: 'HOT WATER RETURN', supRef: 'FROM UTILITIES', retRef: 'TO UTILITIES' },
  ];

  /* ================================================================================================================
   * Lexicon helpers
   * ============================================================================================================== */

  /** Symbol id of an equipment / item phrase, or null. */
  function kindOf(phrase) {
    const p = norm(phrase).replace(/^(the|a|an|one|some|new)\s+/, '');
    if (!p) return null;
    const words = p.split(' ');
    if (words.length === 1 && NOT_KIND.has(words[0])) return null;
    const A = AD();
    const id = A && A.kindExact ? A.kindExact(p) : null;
    if (!id) return null;
    return id;
  }
  const defOf = id => (id && PID.Symbols ? PID.Symbols.get(id) : null);
  const isInlineId = id => { const d = defOf(id); return !!d && !d.equipment && (d.inline || /^relief\.|^elem\.gauge|^pipe\.(vent|drain)$|^elem\.sample$/.test(d.id)); };
  const isEquipId = id => { const d = defOf(id); return !!d && !!d.equipment && !d.instrument; };

  /** Longest kind phrases in a text: [{start, end, id, phrase}] (word indices), left to right, no overlaps. */
  function scanKinds(text, filter) {
    const words = norm(text).split(' ').filter(Boolean);
    const out = [];
    for (let i = 0; i < words.length;) {
      let hitK = null;
      for (let len = Math.min(5, words.length - i); len >= 1; len--) {
        const ph = words.slice(i, i + len).join(' ');
        let id = kindOf(ph);
        if (!id && len >= 1 && /s$/.test(words[i + len - 1])) id = kindOf(words.slice(i, i + len - 1).concat(words[i + len - 1].replace(/e?s$/, '')).join(' '));
        if (!id && /s$/.test(words[i + len - 1])) id = kindOf(words.slice(i, i + len - 1).concat(words[i + len - 1].replace(/s$/, '')).join(' '));
        if (id && (!filter || filter(id))) { hitK = { start: i, end: i + len, id, phrase: ph }; break; }
      }
      if (hitK) { out.push(hitK); i = hitK.end; } else i++;
    }
    return { words, hits: out };
  }

  /** Contract kind name for a symbol id (keeps exact ids for specific symbols). */
  function kindName(id) {
    const generic = { 'tank.coneroof': 'tank', 'pump.centrifugal': 'pump', 'hx.singlepass': 'heatExchanger', 'reactor.stirred': 'reactor',
      'column.tray': 'column', 'vessel.vertical': 'vessel', 'comp.centrifugal': 'compressor', 'filter.generic': 'filter',
      'valve.gate': 'gateValve', 'valve.check': 'checkValve', 'valve.control': 'controlValve', 'pipe.reducer': 'reducer',
      'pipe.strainer.y': 'strainer', 'elem.flow.magnetic': 'flowMeter', 'valve.globe': 'globeValve', 'valve.ball': 'ballValve' };
    return generic[id] || id;
  }

  /* ================================================================================================================
   * Instruments
   * ============================================================================================================== */

  const VARS = [
    [/\bdifferential pressure\b|\bdp\b|\bdelta p\b|\bpressure drop\b/, 'PD'],
    [/\blevels?\b/, 'L'], [/\btemp(?:erature)?s?\b/, 'T'], [/\bpressures?\b/, 'P'], [/\bflows?\b|\bflow ?rate\b/, 'F'],
    [/\bph\b|\banaly[sz](?:is|er|ers)\b|\bcomposition\b|\bconcentration\b|\bconductivity\b|\bdissolved oxygen\b|\boxygen\b|\bdensity\b/, 'A'],
    [/\bspeed\b/, 'S'], [/\bweight\b|\bmass\b/, 'W'],
  ];
  const FUNCS = [
    [/\b(high ?high|hh) (alarm|switch)\b/, 'hh'], [/\b(low ?low|ll) (alarm|switch)\b/, 'll'],
    [/\bhigh\b.*\bswitch\b|\bswitch\b.*\bhigh\b/, 'SH'], [/\blow\b.*\bswitch\b|\bswitch\b.*\blow\b/, 'SL'],
    [/\bhigh\b.*\balarm\b|\balarm\b.*\bhigh\b/, 'AH'], [/\blow\b.*\balarm\b|\balarm\b.*\blow\b/, 'AL'],
    [/\brecord(?:er|ing)? controller\b/, 'RC'], [/\bindicating controller\b|\bcontrol(?:ler|led|s|ling)?\b|\bregulat(?:e|or|ion|ing)\b/, 'IC'],
    [/\btransmitters?\b/, 'T'], [/\brecorders?\b/, 'R'], [/\bswitch(?:es)?\b/, 'SH'], [/\balarms?\b/, 'AH'],
    [/\bglass\b|\bsight\b/, 'G'], [/\btotali[sz]er\b/, 'Q'],
    [/\bindicat(?:or|ors|ion|ing)\b|\bgauges?\b|\bmeasurement\b|\bmonitor(?:ing)?\b|\bdisplay\b|\breadout\b/, 'I'],
  ];
  const ISA_FN = /^(F|L|T|P|PD|A|S|W|D|H)(I|T|E|G|R|Q|IC|IRC|RC|C|SH|SL|SHH|SLL|AH|AL|AHH|ALL|IT|S|Y|V)?$/;

  /** Instrument phrases in a clause: [{fn, loop?}] (explicit ISA tags first, then 'level control' style phrases). */
  function findInstruments(clause) {
    const out = [];
    const raw = String(clause);
    // explicit tags: LIC-101, TIC 205, PI
    const re = /\b([A-Z]{2,5})(?:[- ]?(\d{2,5}))?\b/g;
    let m;
    while ((m = re.exec(raw))) {
      const fn = m[1];
      if (fn !== fn.toUpperCase()) continue;
      if (!ISA_FN.test(fn) || fn.length < 2 || /^(PSV|PRV|PV|LV|TV|FV|AV|HV|CV|SV|DV|FE|TE|PE|LE|AE|TW)$/.test(fn) || /V$/.test(fn)) continue;
      out.push({ fn, loop: m[2] || '', text: m[0] });
    }
    if (out.length) return out;
    // item phrases are not instrument functions ('control valve', 'flow meter', 'pressure relief valve')
    const n = norm(raw)
      .replace(/\b(control|check|gate|globe|ball|relief|safety|solenoid|butterfly|needle|plug|diaphragm|isolation|block|non return|pressure relief|pressure safety|pressure reducing|back pressure)\s+valves?\b/g, ' ')
      .replace(/\b(magnetic |mag |coriolis |vortex |turbine |ultrasonic |mass )?flow ?meters?\b/g, ' ')
      .replace(/\bpressure regulators?\b/g, ' ')
      .replace(/\s+/g, ' ').trim();
    for (const [vre, v] of VARS) {
      if (!vre.test(n)) continue;
      let f = null;
      for (const [fre, code] of FUNCS) if (fre.test(n)) { f = code; break; }
      if (!f) {
        // 'add a level on T-101' → indicator; a bare variable after a verb means measurement
        if (/\b(add|install|put|place|include|provide|measure|show|monitor)\b/.test(n)) f = 'I'; else continue;
      }
      let fn = v + (f === 'hh' ? 'SHH' : f === 'll' ? 'SLL' : f);
      if (v === 'L' && f === 'G') fn = 'LG';
      if (/\bswitch/.test(n) && /\blow\b/.test(n)) fn = v + 'SL';
      out.push({ fn, loop: '', text: vre.exec(n)[0] });
      break;
    }
    return out;
  }

  function locOf(clause) {
    const n = norm(clause);
    if (/\b(dcs|distributed control|scada|hmi)\b/.test(n)) return 'dcs';
    if (/\bplc\b/.test(n)) return 'plc';
    if (/\b(control room|main panel|panel)\b/.test(n)) return 'panel';
    if (/\blocal(ly)?\b|\bfield\b/.test(n)) return 'field';
    return null;
  }

  /* ================================================================================================================
   * Parser
   * ============================================================================================================== */

  function Parser(opts) {
    const doc = opts.doc || null;
    const existing = new Map(); // upper tag -> component
    if (doc && doc.components) for (const c of doc.components()) if (c.tag) existing.set(up(c.tag), c);
    const st = {
      equipment: [], lines: [], instruments: [], offPage: [], notes: [], title: '',
      understood: [], unrecognised: [], usedTags: new Set(), mentioned: [], lastLine: null, lastGroup: null, edit: false, groups: [], errors: [],
    };
    if (opts.append) for (const t of existing.keys()) st.usedTags.add(t);

    const findEq = ref => st.equipment.find(e => up(e.ref) === up(ref));
    function nextTag(prefix) {
      // number untagged equipment after its tagged neighbour ('T-301 feeds two pumps' -> P-301A/B, not P-101A/B)
      let n = 101;
      for (let i = st.mentioned.length - 1; i >= 0; i--) {
        const m = /-(\d{2,5})[A-Z]?$/.exec(String(st.mentioned[i].ref || ''));
        if (m) { n = parseInt(m[1], 10); break; }
      }
      while (st.usedTags.has(`${prefix}-${n}`) || existing.has(`${prefix}-${n}`) || (doc && PID.TagLib.blocked(doc.settings && doc.settings.tags, `${prefix}-${n}`))) n++;
      const t = `${prefix}-${n}`;
      st.usedTags.add(t);
      return t;
    }
    /** Create (or reuse) an equipment entry. */
    function addEquipment(id, tag, name) {
      if (tag) {
        const e = findEq(tag);
        if (e) return e;
        if (existing.has(up(tag)) && !st.equipment.length && opts.allowExisting !== false) {
          st.edit = true;
          return { ref: up(tag), existing: true, kind: existing.get(up(tag)).symbol };
        }
        if (existing.has(up(tag))) { st.edit = true; return { ref: up(tag), existing: true, kind: existing.get(up(tag)).symbol }; }
      }
      const def = defOf(id);
      const ref = tag ? up(tag) : nextTag((def && def.tagPrefix) || 'X');
      st.usedTags.add(ref);
      const e = { ref, kind: kindName(id), name: name ? up(name) : '' };
      st.equipment.push(e);
      st.mentioned.push(e);
      st.understood.push(`${def ? def.name : id} ${ref}${e.name && e.name !== up(def && def.name) ? ' (' + e.name + ')' : ''}`);
      return e;
    }
    /** Equipment reference by tag or kind ('the pump' = last pump mentioned). */
    function refByText(text) {
      const t = TAG_RE.exec(String(text));
      if (t) {
        const tag = up(t[1] + '-' + t[2] + (t[3] || ''));
        const e = findEq(tag) || findEq(t[0]);
        if (e) return e.ref;
        if (existing.has(tag)) { st.edit = true; return tag; }
        if (existing.has(up(t[0]))) { st.edit = true; return up(t[0]); }
      }
      const { hits } = scanKinds(text, isEquipId);
      if (hits.length) {
        const id = hits[hits.length - 1].id;
        const def = defOf(id);
        for (let i = st.mentioned.length - 1; i >= 0; i--) {
          const e = st.mentioned[i];
          const sym = PID.AutoDraw.resolveSymbol(e.kind);
          if (sym === id || (def && defOf(sym) && defOf(sym).category === def.category)) return e.ref;
        }
        if (doc) {
          const c = doc.components().find(x => x.symbol === id) || doc.components().find(x => { const d = defOf(x.symbol); return d && def && d.category === def.category && d.equipment; });
          if (c && c.tag) { st.edit = true; return up(c.tag); }
        }
      }
      return null;
    }

    /** One element of a chain: an equipment phrase, a group ('two pumps in parallel'), an in-line item or a stream. */
    function element(raw, pos) {
      const text = String(raw).trim().replace(/^(and|then|a|an|the)\s+/i, '');
      if (!text) return null;
      const n = norm(text);
      // count + kind: 'two pumps in parallel', 'pumps P-101A/B', 'duty and standby pumps'
      let count = 1;
      const cm = /\b(one|two|three|four|five|six|twin|dual|duplex|\d)\b/.exec(n);
      if (cm) count = NUMBERS[cm[1]] || parseInt(cm[1], 10) || 1;
      if (/\bduty\b.*\bstandby\b|\bduty\/standby\b|\bspare\b|\bstandby\b|\bredundant\b|\bin parallel\b/.test(n)) count = Math.max(count, 2);
      const tags = [];
      let tm;
      TAG_RE_G.lastIndex = 0;
      while ((tm = TAG_RE_G.exec(text))) {
        const base = up(tm[1] + '-' + tm[2] + (tm[3] || ''));
        tags.push(base);
        if (tm[4]) {
          // P-101A/B or P-101/102
          if (/^[A-Z]$/i.test(tm[4]) && tm[3]) tags.push(up(tm[1] + '-' + tm[2] + tm[4]));
          else if (/^\d/.test(tm[4])) tags.push(up(tm[1] + '-' + tm[4]));
        }
      }
      const { hits, words } = scanKinds(text);
      const eqHits = hits.filter(h => isEquipId(h.id));
      const inHits = hits.filter(h => isInlineId(h.id));
      // 'pumps P-201A/B' names the members of the group
      if (eqHits.length && count === 1 && tags.length > 1 && tags.every(t => t.replace(/[A-Z]$/, '') === tags[0].replace(/[A-Z]$/, ''))) count = tags.length;
      // explicit tags only: kind from the prefix (or the existing drawing)
      if (!eqHits.length && tags.length) {
        const out = [];
        for (const tag of tags) {
          if (findEq(tag)) { out.push(findEq(tag)); continue; }
          if (existing.has(tag)) { st.edit = true; out.push({ ref: tag, existing: true }); continue; }
          const pre = /^([A-Z]+)/.exec(tag)[1];
          const k = PREFIX_KIND[pre] || PREFIX_KIND[pre.charAt(0)];
          if (!k) continue;
          out.push(addEquipment(PID.AutoDraw.resolveSymbol(k), tag, ''));
        }
        if (out.length) { elementUtility(n, out); return { kind: 'equip', nodes: out, inline: inHits.map(h => h.id), text }; }
      }
      if (eqHits.length) {
        const h = eqHits[eqHits.length - 1];
        // name: the words before the kind noun that are not numbers / articles / connectives
        const pre = words.slice(0, h.start).filter(w => !/^(a|an|the|one|two|three|four|five|six|twin|dual|duplex|\d+|of|in|parallel|series|duty|standby|and|with|new|then|to|from|into)$/.test(w) && !TAG_RE.test(w));
        const name = pre.concat(words.slice(h.start, h.end)).join(' ').replace(/([^s])s$/, '$1');
        const nodes = [];
        const post = words.slice(h.end);
        const portWord = post.find(w => /^(top|bottom|bottoms|overhead|discharge|suction|outlet|inlet|side|shell|tube|jacket|vapou?r|liquid)$/.test(w)) || null;
        // a bare kind ('column', 'the pump') or the same name refers back to equipment already described
        if (!tags.length && count === 1) {
          const qualified = pre.length > 0 || h.end - h.start > 1;
          const nm = up(qualified ? name : '');
          for (let i = st.mentioned.length - 1; i >= 0; i--) {
            const e = st.mentioned[i];
            if (PID.AutoDraw.resolveSymbol(e.kind) !== h.id) continue;
            if (!nm || up(e.name) === nm) return { kind: 'equip', nodes: [e], port: portWord, inline: inHits.filter(x => x.start > h.end).map(x => x.id), text };
          }
        }
        if (count > 1) {
          const def = defOf(h.id);
          let base = tags[0] && !/[A-Z]$/.test(tags[0]) ? tags[0] : null;
          if (!base) base = nextTag((def && def.tagPrefix) || 'X');
          for (let i = 0; i < count; i++) {
            const tag = tags[i] && tags.length >= count ? tags[i] : base + String.fromCharCode(65 + i);
            const standby = count === 2 && i === 1 && /standby|spare/.test(n);
            nodes.push(addEquipment(h.id, tag, pre.length ? name + (standby ? ' (standby)' : '') : (standby ? 'standby' : '')));
          }
          st.understood.push(`${count} × ${defOf(h.id).name} in parallel`);
          st.groups.push(nodes.map(x => x.ref));
        } else {
          nodes.push(addEquipment(h.id, tags[0] || null, h.phrase.split(' ').length > 1 || pre.length ? name : ''));
        }
        elementUtility(n, nodes);
        return { kind: 'equip', nodes, port: portWord, inline: inHits.filter(x => x.start > h.end).map(x => x.id), text };
      }
      if (inHits.length) return { kind: 'inline', ids: inHits.map(h => h.id), text };
      // a stream: 'feed', 'product', 'from unit 1', 'to storage', 'cooling water'
      const stream = n.replace(/^(from|to|into|towards)\s+/, '');
      if (stream && stream.split(' ').length <= 6) return { kind: 'stream', text: up(stream), raw: n, pos };
      return null;
    }

    /** 'heat exchanger E-101 heated with steam' inside a chain: utility supply / return on that equipment. */
    function elementUtility(n, nodes) {
      const u = utilityOf(n);
      if (!u || !/\b(heated|cooled|condensed|chilled|using|uses|with|by|via)\b/.test(n)) return;
      for (const nd of nodes) if (nd && !nd.existing) addUtility(nd.ref, u, 'stated');
    }

    function addLine(fromRef, toRef, extra) {
      if (!fromRef || !toRef || fromRef === toRef) return null;
      const L = Object.assign({ from: fromRef, to: toRef }, extra || {});
      st.lines.push(L);
      st.lastLine = L;
      st.understood.push('Line ' + fromRef + ' → ' + toRef);
      return L;
    }
    function streamNode(text, dir, other) {
      const t = up(text).replace(/\s+/g, ' ').trim();
      const split = /^(.+?)\s+(TO|FROM)\s+(.+)$/.exec(t);
      if (split) {
        const o = { text: split[1], ref: (dir === 'in' ? 'FROM ' : 'TO ') + split[3], dir, id: 'OP' + (st.offPage.length + 1) };
        if (dir === 'in') o.to = other; else o.from = other;
        st.offPage.push(o);
        st.understood.push(`${dir === 'in' ? 'Incoming' : 'Outgoing'} stream ${o.text} (${o.ref.toLowerCase()})`);
        return o;
      }
      const ref = /^(FEED|PRODUCT|PRODUCTS)$/.test(t) ? (dir === 'in' ? 'FROM BATTERY LIMIT' : 'TO BATTERY LIMIT') :
        /\bUNIT\b|\bAREA\b|\bPLANT\b/.test(t) ? (dir === 'in' ? 'FROM ' : 'TO ') + t : (dir === 'in' ? 'FROM BATTERY LIMIT' : 'TO BATTERY LIMIT');
      const label = /\bUNIT\b|\bAREA\b|\bPLANT\b/.test(t) ? (dir === 'in' ? 'FEED' : 'PRODUCT') : t;
      const o = { text: label, ref, dir, id: 'OP' + (st.offPage.length + 1) };
      if (dir === 'in') o.to = other; else o.from = other;
      st.offPage.push(o);
      st.understood.push(`${dir === 'in' ? 'Incoming' : 'Outgoing'} stream ${label} (${ref.toLowerCase()})`);
      return o;
    }

    /** A flow chain: 'A -> B -> C', 'A feeds B', 'from A to B'. */
    function chain(parts) {
      const els = parts.map((p, i) => element(p, i === 0 ? 'first' : i === parts.length - 1 ? 'last' : 'mid'));
      if (els.filter(e => e && e.kind === 'equip').length + els.filter(e => e && e.kind === 'stream').length < 2 &&
          !(els.length >= 2 && els.some(e => e && e.kind === 'equip'))) return false;
      let prev = null;       // previous equipment element
      let pending = [];      // in-line items waiting for the next line
      let pendingStream = null;
      for (let i = 0; i < els.length; i++) {
        const e = els[i];
        if (!e) { st.unrecognised.push(parts[i].trim()); continue; }
        if (e.kind === 'inline') { pending = pending.concat(e.ids); continue; }
        if (e.kind === 'stream') {
          if (!prev) { pendingStream = e; continue; }
          // outgoing stream after the last equipment
          for (const nd of prev.nodes) {
            const o = streamNode(e.text, 'out', nd.ref);
            if (pending.length) o.inline = pending.map(id => ({ kind: kindName(id) }));
          }
          pending = [];
          prev = null;
          continue;
        }
        if (pendingStream) {
          for (const nd of e.nodes) {
            const o = streamNode(pendingStream.text, 'in', nd.ref);
            if (pending.length) o.inline = pending.map(id => ({ kind: kindName(id) }));
          }
          if (e.nodes.length > 1) {
            // one header feeds the group: keep a single connector, the other pumps branch off it
            const first = st.offPage[st.offPage.length - e.nodes.length];
            st.offPage.splice(st.offPage.length - e.nodes.length + 1, e.nodes.length - 1);
            delete first.to;
            for (const nd of e.nodes) st.lines.push({ from: first.id, to: nd.ref, inline: pending.map(id => ({ kind: kindName(id) })) });
          }
          pending = []; pendingStream = null;
        }
        if (prev) {
          for (const a of prev.nodes) {
            for (const b of e.nodes) {
              const last = i === els.length - 1 || (i === els.length - 2 && els[i + 1] && els[i + 1].kind === 'stream');
              const inl = pending.concat(prev.inline || [], last && !(prev.inline || []).length ? (e.inline || []) : []).map(id => ({ kind: kindName(id) }));
              const L = addLine(a.ref, b.ref, inl.length ? { inline: inl } : {});
              if (L && prev.port) L.from = { ref: a.ref, port: prev.port };
              if (L && e.port && i === els.length - 1) L.to = { ref: b.ref, port: e.port };
            }
          }
          pending = [];
        }
        prev = e;
        st.lastGroup = e;
      }
      if (pendingStream && !prev) st.unrecognised.push(pendingStream.text);
      return true;
    }

    /** Where an item / instrument goes: {ref} | {line: L} | {lines: [L]} | null. */
    function location(clause) {
      const n = norm(clause);
      let m = /\bbetween (.+?) and (.+?)(?:$|\b(?:with|using|on|in)\b)/.exec(n);
      if (m) {
        const a = refByText(m[1]), b = refByText(m[2]);
        if (a && b) return { between: [a, b] };
      }
      m = /\b(?:line|pipe|piping) from (.+?) to (.+?)(?:$|\b(?:with|using)\b)/.exec(n);
      if (m) {
        const a = refByText(m[1]), b = refByText(m[2]);
        if (a && b) return { between: [a, b] };
      }
      m = /\b(?:on|at|in|to|for|of|after|before|downstream of|upstream of)\s+(?:the\s+)?(.+)$/.exec(n);
      const target = m ? m[1] : n;
      const side = /\b(discharge|outlet|out|delivery|downstream)\b/.test(target) || /\bafter\b|\bdownstream of\b/.test(n) ? 'out' :
        /\b(suction|inlet|in|upstream|feed line)\b/.test(target) || /\bbefore\b|\bupstream of\b/.test(n) ? 'in' : null;
      // all pumps of a group: 'the pump discharge' after 'two pumps in parallel'
      const t = TAG_RE.exec(String(clause).slice(String(clause).search(/\b(on|at|in|to|for|of|after|before)\b/i) + 1 || 0));
      let ref = null;
      if (t) ref = refByText(t[0]);
      if (!ref) ref = refByText(target);
      if (!ref && /\bfeed line\b/.test(target)) { const L = st.lines[0]; if (L) return { line: L }; }
      if (!ref && /\bproduct line\b/.test(target)) { const L = st.lines[st.lines.length - 1]; if (L) return { line: L }; }
      if (!ref) return null;
      if (side) {
        // every member of a parallel group shares the treatment
        const grp = (!t && st.groups.find(g => g.indexOf(ref) >= 0)) || [ref];
        const ls = st.lines.filter(L => grp.indexOf(side === 'out' ? L.from : L.to) >= 0);
        if (ls.length) return { lines: ls, ref, side, group: grp };
        return { ref, side, group: grp };
      }
      return { ref };
    }

    function utilityOf(clause) {
      const n = norm(clause);
      for (const u of UTILITIES) if (u.re.test(n)) return u;
      return null;
    }

    /** Utility supply / return connectors on an equipment's utility side (jacket, shell, tube ...). */
    function addUtility(ref, u, why) {
      const key = ref + '|' + u.sup;
      if (st.offPage.some(o => o.__u === key)) return;
      const sup = { text: u.sup, ref: u.supRef, dir: 'in', to: ref, lineType: 'utility', __u: key };
      const ret = { text: u.ret, ref: u.retRef, dir: 'out', from: ref, lineType: 'utility', __u: key };
      if (u.retItem) ret.inline = [{ kind: u.retItem }];
      st.offPage.push(sup, ret);
      st.understood.push(`${u.sup.toLowerCase()} supply and return on ${ref}${why ? ' (' + why + ')' : ''}`);
    }

    /** 'with gate valve and check valve on the pump discharge' / 'add a strainer between T-101 and P-101'. */
    function inlineClause(clause) {
      const { hits } = scanKinds(clause, isInlineId);
      if (!hits.length) return false;
      const ids = [];
      const n = norm(clause);
      for (const h of hits) {
        // 'two gate valves' / 'isolation valves on both sides'
        const before = n.split(' ').slice(Math.max(0, h.start - 1), h.start).join(' ');
        const k = NUMBERS[before] || parseInt(before, 10) || 1;
        for (let i = 0; i < Math.min(k, 3); i++) ids.push(h.id);
      }
      const where = location(clause);
      const items = ids.map(id => ({ kind: kindName(id) }));
      const describe = ids.map(id => defOf(id).name.toLowerCase()).join(', ');
      if (where && where.between) {
        let L = st.lines.find(x => (x.from === where.between[0] && x.to === where.between[1]) || (x.from === where.between[1] && x.to === where.between[0]));
        if (!L) L = addLine(where.between[0], where.between[1], {});
        L.inline = (L.inline || []).concat(items);
        st.understood.push(`${describe} between ${where.between[0]} and ${where.between[1]}`);
        return true;
      }
      const targets = where ? (where.lines || (where.line ? [where.line] : null)) : (st.lastLine ? [st.lastLine] : null);
      if (targets && targets.length) {
        for (const L of targets) L.inline = (L.inline || []).concat(items.map(x => Object.assign({}, x)));
        st.understood.push(`${describe} on ${targets.map(L => L.from + ' → ' + L.to).join(', ')}`);
        return true;
      }
      if (where && where.ref && st.edit) {
        // edit command on the drawing: a line from / to existing equipment; AutoDraw puts the items on the existing pipe
        const L = { from: where.side === 'in' ? null : where.ref, to: where.side === 'in' ? where.ref : null, inline: items, onExisting: true, side: where.side || 'out' };
        st.lines.push(L);
        st.understood.push(`${describe} on the ${where.side === 'in' ? 'inlet' : 'outlet'} of ${where.ref}`);
        return true;
      }
      return false;
    }

    function instrumentClause(clause) {
      const found = findInstruments(clause);
      if (!found.length) return false;
      const n = norm(clause);
      let where = location(clause.replace(/\b(using|with|by|via)\b.*$/i, ''));
      if (!where && st.mentioned.length) {
        // 'add level control' right after describing a vessel
        const last = st.mentioned.slice().reverse().find(e => /tank|vessel|drum|column|reactor|separator|mixer/.test(norm(e.kind)));
        if (last) where = { ref: last.ref };
      }
      if (!where) { st.unrecognised.push(clause.trim()); return true; }
      const loc = locOf(clause);
      for (const f of found) {
        const I = { fn: f.fn };
        if (f.loop) I.loop = f.loop;
        if (loc) I.loc = loc;
        if (where.between) I.on = { from: where.between[0], to: where.between[1] };
        else if (where.lines && where.lines.length && /^[FA]/.test(f.fn)) I.on = { from: where.lines[0].from, to: where.lines[0].to };
        else if (where.side === 'out') I.on = where.ref + ' discharge';
        else if (where.side === 'in') I.on = where.ref + ' suction';
        else I.on = where.ref;
        const cv = /\bvalve\s+([A-Z]{1,3}V-?\d{2,5})\b/i.exec(clause);
        if (cv) I.controls = up(cv[1]);
        st.instruments.push(I);
        st.understood.push(`${f.fn}${f.loop ? '-' + f.loop : ''} on ${typeof I.on === 'string' ? I.on : I.on.from + ' → ' + I.on.to}${loc ? ' (' + loc + ')' : ''}`);
        // temperature control using a utility: supply / return on the equipment's utility side
        const u = utilityOf(clause);
        const ref = where.ref || (where.between && where.between[1]);
        if (u && ref && /^T/.test(f.fn)) addUtility(ref, u, 'manipulated by ' + f.fn);
      }
      return true;
    }

    /** Sentences that describe a utility on a heat exchanger: 'E-101 is heated with steam'. */
    function utilityClause(clause) {
      const u = utilityOf(clause);
      if (!u) return false;
      if (!/\b(heated|cooled|condensed|using|with|by|uses|use|via|supplied|served)\b/.test(norm(clause))) return false;
      const ref = refByText(clause.replace(/\b(cooling water|chilled water|steam|hot oil|brine|glycol|refrigerant)\b/ig, ''));
      if (!ref) return false;
      addUtility(ref, u);
      return true;
    }

    function titleClause(clause) {
      const m = /^\s*(?:title|drawing|p&?id|name)\s*[:=]\s*(.+)$/i.exec(clause) || /^\s*(?:draw|create|make)?\s*(?:a|an|the)?\s*p&?id (?:for|of) (.+)$/i.exec(clause);
      if (!m) return false;
      st.title = m[1].trim().replace(/[.]$/, '');
      st.understood.push(`Title: ${st.title}`);
      return true;
    }

    const CHAIN_SPLIT = /\s*(?:-+>|→|=>|⇒|>|\bthen\b|\bfeeds(?:\s+(?:into|to))?\b|\bfeed\s+(?:into|to)\b|\bflows?\s+(?:in)?to\b|\bgoes\s+(?:in)?to\b|\b(?:is|are|gets?)?\s*(?:pumped|sent|transferred|routed|fed|piped|discharged|delivered|returned|recycled)\s+(?:back\s+)?(?:in)?to\b|\bpumps?\s+(?:it\s+)?(?:in)?to\b|\bsupplies\b|\bdischarges?\s+(?:in)?to\b|\binto\b|\bfollowed by\b|,\s*then\b)\s*/i;

    function sentence(s) {
      const raw = s.trim();
      if (!raw) return;
      if (titleClause(raw)) return;
      const lower = norm(raw);
      const editVerb = /^(please\s+)?(add|install|put|place|insert|include|provide|attach|fit|mount|connect)\b/.test(lower);
      // 'with ...' / 'add ... on ...' clauses about in-line items and instruments
      const instFirst = findInstruments(raw).length > 0;
      // chain?
      let body = raw.replace(/^(please\s+)?(draw|create|make|design|build|show|generate)\s+(me\s+)?(a\s+|an\s+|the\s+)?(p&?id|diagram|drawing|process)?\s*(of|for|with)?\s*:?\s*/i, '');
      // split off trailing 'with ...' clauses (in-line items / instruments for the chain just described)
      // ', two pumps in parallel' after a chain is about the chain's pump, not a new chain element
      const later = [];
      if (body.indexOf(',') > 0) {
        const segs = body.split(/\s*,\s*/);
        const keep = [segs[0]];
        for (const sg of segs.slice(1)) {
          if (SPARE_RE.test(norm(sg)) && !CHAIN_SPLIT.test(sg) && !/\bwith\s+(?:an?\s+|the\s+)?[a-z ]*valves?\b/i.test(sg)) later.push(sg); else keep.push(sg);
        }
        if (later.length) body = keep.join(', ');
      }
      let tail = null;
      const wm =/^(.*?)(?:,\s*|\s+)(with\s+(?:an?\s+|the\s+)?(?:[a-z0-9 ,/-]*?)(?:valve|valves|strainer|reducer|meter|filter|orifice|trap|control|controller|indicator|transmitter|gauge|alarm|switch)\b.*)$/i.exec(body);
      if (wm && CHAIN_SPLIT.test(wm[1])) { body = wm[1]; tail = wm[2]; }
      if (!editVerb && CHAIN_SPLIT.test(body)) {
        const parts = body.split(CHAIN_SPLIT).map(x => x.trim()).filter(Boolean);
        if (parts.length >= 2 && chain(parts)) {
          if (tail) clause(tail);
          later.forEach(clause);
          return;
        }
      }
      // 'from X to Y'
      let m = /\bfrom\s+(.+?)\s+to\s+(.+)$/i.exec(body);
      if (!editVerb && m && !instFirst) {
        // 'Bottoms pump P-202 from the column bottom to bottoms product': the tagged subject sits between the two ends
        const subj = body.slice(0, m.index).trim().replace(/[,;:]+$/, '');
        if (subj && TAG_RE.test(subj) && !/\bfrom\b/i.test(subj) && chain([m[1], subj, m[2]])) { later.forEach(clause); return; }
        if (chain([m[1], m[2]])) { later.forEach(clause); return; }
      }
      clause(raw);
    }

    /** 'LI on T-601, PI on P-601 and LSH on T-602' -> one clause per location; parts without one join the next. */
    function splitCompound(text) {
      const prot = text.replace(/\bbetween\s+(.+?)\s+and\s+/gi, m => m.replace(/\s+and\s+$/i, ' \u0001 '));
      const parts = prot.split(/\s*(?:,|;|\band\b|\balso\b)\s*/i).map(p => p.replace(/\u0001/g, 'and').trim()).filter(Boolean);
      if (parts.length < 2) return [text];
      const LOC = /\b(on|at|for|between|after|before|downstream of|upstream of|of|to)\b/i;
      const hasLoc = p => {
        const k = p.search(LOC);
        if (k < 0) return false;
        const rest = p.slice(k);
        return TAG_RE.test(rest) || scanKinds(rest, isEquipId).hits.length > 0 || /\b(line|discharge|suction|outlet|inlet)\b/i.test(rest);
      };
      const out = [];
      let carry = '';
      for (const p of parts) {
        if (hasLoc(p)) { out.push((carry ? carry + ' and ' : '') + p); carry = ''; } else carry = carry ? carry + ' and ' + p : p;
      }
      if (carry) { if (out.length) out[out.length - 1] += ' and ' + carry; else out.push(carry); }
      // the verb of the first part applies to all
      const verb = /^(please\s+)?(add|install|put|place|insert|include|provide|attach)\s+/i.exec(text);
      return out.map((p, i) => (i && verb && !/^(add|install|put|place|insert|include|provide|attach)\b/i.test(p) ? verb[0] + p : p));
    }

    function clause(c) {
      const text0 = c.trim().replace(/^(and|also|plus)\s+/i, '');
      if (!text0) return;
      const parts = splitCompound(text0);
      if (parts.length > 1) { for (const p of parts) clause1(p); return; }
      clause1(text0);
    }

    function clause1(c) {
      const text = c.trim().replace(/^(and|also|plus)\s+/i, '');
      if (!text) return;
      if (/^(please\s+)?(add|install|put|place|insert|include|provide|attach)\b/i.test(text) && st.equipment.length === 0 && existing.size) st.edit = true;
      // 'two pumps in parallel' / 'P-201 with a standby' about equipment of the flow: spare it (resolved in finish())
      if (spareClause(text)) return;
      // equipment additions in edit mode: 'add a pump after T-101', 'add a filter between P-101 and E-101'
      if (instrumentClause(text)) return;
      if (inlineClause(text)) return;
      if (utilityClause(text)) return;
      if (addEquipmentClause(text)) return;
      // 'add a drain on the pump': the pump is where it goes, not something to add
      const put = /^(?:please\s+)?(?:add|install|put|place|insert|include|provide|attach|fit|mount)\s+(.+?)\s+(?:on|onto|to|at|for|of|in|into|after|before|between|downstream|upstream)\s/i.exec(text);
      if (put && !scanKinds(put[1], isEquipId).hits.length && !TAG_RE.test(put[1])) { st.unrecognised.push(text); return; }
      // a lone equipment list: 'a reactor R-101 and a pump P-101'
      const { hits } = scanKinds(text, isEquipId);
      if (hits.length) {
        for (const part of text.split(/\s*(?:,|\band\b)\s*/i)) { const e = element(part); if (!e || e.kind !== 'equip') st.unrecognised.push(part); }
        return;
      }
      st.unrecognised.push(text);
    }

    /** 'add a pump after T-101' / 'add a filter between P-101 and E-101' (new equipment wired to existing items). */
    function addEquipmentClause(text) {
      const m = /^(?:please\s+)?(?:add|install|put|place|insert|include|provide)\s+(.+?)\s+(after|downstream of|before|upstream of|between|on|to|at)\s+(.+)$/i.exec(text);
      if (!m) return false;
      const { hits } = scanKinds(m[1], isEquipId);
      if (!hits.length) return false;
      const el = element(m[1]);
      if (!el || el.kind !== 'equip') return false;
      const rel = m[2].toLowerCase();
      if (rel === 'between') {
        const bm = /^(.+?)\s+and\s+(.+)$/i.exec(m[3]);
        const a = bm && refByText(bm[1]), b = bm && refByText(bm[2]);
        if (!a || !b) return false;
        for (const nd of el.nodes) { addLine(a, nd.ref); addLine(nd.ref, b); }
        st.understood.push(`${el.nodes.map(x => x.ref).join(', ')} inserted between ${a} and ${b} (the old ${a} → ${b} line stays — delete it if needed)`);
        return true;
      }
      const ref = refByText(m[3]);
      if (!ref) return false;
      for (const nd of el.nodes) {
        if (/before|upstream/.test(rel)) addLine(nd.ref, ref); else addLine(ref, nd.ref);
      }
      return true;
    }

    /* ---------- spared equipment: duty / standby pairs and parallel groups ---------- */

    const SPARE_RE = /\bin parallel\b|\bparallel\b|\bduty\b|\bstandby\b|\bstand by\b|\bspares?\b|\bredundant\b|\bback ?up\b/;
    const spares = [];

    /** True when a clause (outside a chain) asks for a spare of equipment: recorded, applied by finish(). */
    function spareClause(text) {
      const n = norm(text);
      if (!SPARE_RE.test(n) || CHAIN_SPLIT.test(text)) return false;
      if (/\b(alarm|switch|valve|valves|indicator|transmitter|controller|control)\b/.test(n)) return false;
      const tags = [];
      let tm;
      TAG_RE_G.lastIndex = 0;
      while ((tm = TAG_RE_G.exec(text))) tags.push(up(tm[1] + '-' + tm[2] + (tm[3] || '')));
      const kinds = scanKinds(text, isEquipId).hits;
      if (!tags.length && !kinds.length) return false;
      const cm = /\b(two|three|four|twin|dual|duplex|pair|[2-4])\b/.exec(n);
      const count = Math.min(4, Math.max(2, cm ? (NUMBERS[cm[1]] || parseInt(cm[1], 10) || 2) : 2));
      // the first tag naming equipment of the flow is the target; any other tag is a location hint
      // ('two pumps in parallel after R-201': R-201 is not a pump, so it only says where)
      const kindId = kinds.length ? kinds[0].id : null;
      const target = tags.find(t => findEq(t) && !findEq(t).existing && (!kindId || sameKind(findEq(t), kindId))) || null;
      const hintTag = tags.find(t => t !== target && findEq(t)) || null;
      const after = /\b(after|downstream of|from|below|under|for|of)\b/.test(n);
      spares.push({ text, n, count, target, tags, kindId, hintTag, after,
        standby: /\b(duty|standby|stand by|spares?|back ?up|redundant)\b/.test(n) });
      return true;
    }

    const refOfEnd = e => (typeof e === 'string' ? e : e && typeof e === 'object' ? e.ref : null);
    const withRef = (e, ref) => (typeof e === 'string' ? ref : Object.assign({}, e, { ref }));
    const inGroup = ref => st.groups.some(g => g.indexOf(ref) >= 0);
    function sameKind(e, id) {
      const sym = PID.AutoDraw.resolveSymbol(e.kind);
      if (sym === id) return true;
      const a = defOf(sym), b = defOf(id);
      return !!(a && b && a.category === b.category);
    }

    /** Turn one equipment entry into a group of `count` members with common suction and discharge headers. */
    function makeGroup(e, count, standby) {
      const R = e.ref;
      const base = /\d[A-Z]$/.test(R) ? R.slice(0, -1) : R;
      const members = [];
      for (let i = 0; i < count; i++) members.push(base + String.fromCharCode(65 + i));
      if (members.some(m => m !== R && (findEq(m) || existing.has(m)))) return null;
      e.ref = members[0];
      const idx = st.equipment.indexOf(e);
      const extra = members.slice(1).map((m, i) => {
        const nm = standby && count === 2 ? (e.name ? e.name + ' (STANDBY)' : 'STANDBY') : e.name;
        return { ref: m, kind: e.kind, name: nm };
      });
      st.equipment.splice(idx + 1, 0, ...extra);
      for (const x of extra) { st.mentioned.push(x); st.usedTags.add(x.ref); }
      st.usedTags.add(members[0]);
      // every line on R is repeated for each member; the shared ends become headers in AutoDraw
      const out = [];
      for (const L of st.lines) {
        const fr = refOfEnd(L.from) === R, to = refOfEnd(L.to) === R;
        if (L.onExisting || (!fr && !to)) { out.push(L); continue; }
        members.forEach((m, i) => {
          const C = i === 0 ? L : PID.clone(L);
          if (fr) C.from = withRef(L.from, m);
          if (to) C.to = withRef(L.to, m);
          out.push(C);
        });
      }
      st.lines.length = 0;
      st.lines.push(...out);
      // a stream into / out of R keeps one connector; each member branches off it
      let k = 0;
      for (const o of st.offPage) {
        const into = o.to === R, from = o.from === R;
        if (!into && !from) continue;
        if (!o.id) { do { k++; } while (st.offPage.some(x => x.id === 'OPS' + k)); o.id = 'OPS' + k; }
        for (const m of members) {
          const L = into ? { from: o.id, to: m } : { from: m, to: o.id };
          if (o.inline && o.inline.length) L.inline = o.inline.map(x => Object.assign({}, x));
          if (o.lineType) L.lineType = o.lineType;
          st.lines.push(L);
        }
        delete o.inline;
        if (into) delete o.to; else delete o.from;
      }
      // instruments: local indicators are repeated per member, everything else measures the duty member
      const inst = [];
      for (const I of st.instruments) {
        const on = I.on;
        const hit = typeof on === 'string' ? new RegExp('^' + R.replace(/[-]/g, '\\-') + '(\\s|$)').test(on) : on && (on.from === R || on.to === R);
        if (!hit) { inst.push(I); continue; }
        const local = /^[A-Z]{1,2}[IG]$/.test(I.fn) && !I.loop;
        (local ? members : members.slice(0, 1)).forEach((m, i) => {
          const C = i === 0 ? I : PID.clone(I);
          C.on = typeof on === 'string' ? on.replace(R, m) : { from: on.from === R ? m : on.from, to: on.to === R ? m : on.to };
          inst.push(C);
        });
      }
      st.instruments.length = 0;
      st.instruments.push(...inst);
      for (const I of st.instruments) if (I.controls === R) I.controls = members[0];
      st.groups.push(members);
      const def = defOf(PID.AutoDraw.resolveSymbol(e.kind));
      st.understood.push(`${R} → ${members.join(' / ')}: ${count} × ${def ? def.name.toLowerCase() : 'item'} ${standby ? 'duty / standby' : 'in parallel'} with common suction and discharge headers`);
      return members;
    }

    /** Apply the recorded spare requests once every sentence is read. */
    function finish() {
      for (const q of spares) {
        let e = q.target ? findEq(q.target) : null;
        if (!e && q.kindId) {
          const cands = st.equipment.filter(x => !x.existing && sameKind(x, q.kindId) && !inGroup(x.ref));
          if (cands.length) {
            // 'two pumps in parallel after T-201': the candidate connected to the named equipment
            const down = c => st.lines.some(L => refOfEnd(L.from) === q.hintTag && refOfEnd(L.to) === c.ref);
            const upst = c => st.lines.some(L => refOfEnd(L.to) === q.hintTag && refOfEnd(L.from) === c.ref);
            let linked = [];
            if (q.hintTag) {
              const before = /\b(before|upstream of|to|into|feeding)\b/.test(q.n);
              linked = cands.filter(before ? upst : down);
              if (!linked.length) linked = cands.filter(c => down(c) || upst(c));
            }
            if (linked.length) e = linked[0];
            else if (/\b(product|transfer|outlet|discharge|last)\b/.test(q.n) && !/\bfeed\b/.test(q.n)) e = cands[cands.length - 1];
            else e = cands[0];
          }
        }
        if (e && !inGroup(e.ref)) { if (makeGroup(e, q.count, q.standby)) continue; }
        if (e && inGroup(e.ref)) continue; // already a group ('pumps P-201A/B ... two pumps in parallel')
        // nothing in the flow to spare: describe new equipment as before ('two pumps in parallel' on its own)
        const el = q.kindId ? element(q.text) : null;
        if (!el || el.kind !== 'equip') st.unrecognised.push(q.text);
      }
      spares.length = 0;
    }

    return { st, sentence, existing, finish };
  }

  /** Split text into sentences: full stops, semicolons and new lines (not inside tags like P-101.5). */
  function sentences(text) {
    return String(text || '')
      .replace(/\r/g, '')
      .split(/(?:\n+|;|\.(?=\s|$)|!|\?)/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  function defaultUtilities(P) {
    // heaters, coolers, condensers and reboilers without a stated utility get the usual one
    const st = P.st;
    for (const e of st.equipment) {
      if (e.existing) continue;
      const id = PID.AutoDraw.resolveSymbol(e.kind);
      const has = st.offPage.some(o => (o.to === e.ref || o.from === e.ref) && o.lineType === 'utility') ||
        st.lines.some(L => (L.to === e.ref || L.from === e.ref) && L.lineType === 'utility');
      if (has) continue;
      if (id === 'hx.heater' || id === 'hx.kettle' || /\b(HEATER|PREHEATER|REBOILER|VAPORI[SZ]ER)\b/.test(e.name)) P.addUtil(e.ref, UTILITIES[0], 'assumed');
      else if (id === 'hx.cooler' || id === 'hx.condenser' || /\b(COOLER|CONDENSER|AFTERCOOLER|CHILLER)\b/.test(e.name)) P.addUtil(e.ref, UTILITIES[2], 'assumed');
    }
  }

  function makeTitle(st) {
    if (st.title) return st.title;
    const main = st.equipment.find(e => /reactor|column|bioreactor/i.test(e.kind)) || st.equipment.find(e => !/pump|Valve/i.test(e.kind));
    if (!main) return st.equipment.length ? 'Process' : '';
    const d = defOf(PID.AutoDraw.resolveSymbol(main.kind));
    return `${main.name || (d ? d.name : 'Process')} ${main.ref}`.replace(/\s+/g, ' ').trim();
  }

  /**
   * Parse a structured English description.
   * opts.doc: the open drawing (edit commands refer to its tags); default PID.app.doc.
   */
  function parse(text, opts) {
    opts = opts || {};
    const doc = opts.doc !== undefined ? opts.doc : (PID.app && PID.app.doc) || null;
    const hasDrawing = !!(doc && doc.components && doc.components().some(c => c.tag));
    // edit commands on the open drawing (delete, rename, bypass, parallel, move, relief, set, insert): ops for PID.AIEdit
    if (hasDrawing && opts.edits !== false) {
      let ed = null;
      try { ed = parseEdit(text, { doc }); } catch (e) { ed = null; }
      if (ed && (ed.ops.length || ed.missing)) return ed;
    }
    const lower = norm(text);
    const editLike = hasDrawing && (/^(please\s+)?(add|install|put|place|insert|include|provide|attach|fit|mount|connect)\b/.test(lower) ||
      (!/->|→|=>|\bfeeds?\b|\bthen\b/.test(lower) && /\b[a-z]{1,4}-?\d{2,5}[a-z]?\b/.test(lower)));
    const first = run(editLike);
    const own = parallelPumpOps(first);
    if (own.length) {
      const t = first.topology, left = ['equipment', 'lines', 'instruments', 'offPage', 'edits'].some(k => (t[k] || []).length);
      return { mode: 'edit', ops: left ? own.concat({ op: 'add', topology: t }) : own, topology: null, understood: first.understood, unrecognised: first.unrecognised };
    }
    // A description that turns out to be a new sheet must not borrow equipment from the open drawing: with the
    // sample open (it has a P-101), 'tank T-101 -> pump P-101 -> filter F-101' used to drop the pump and draw
    // battery-limit flags for it. Parse such a text again as if the sheet were empty.
    if (editLike && first.mode === 'replace') return run(false);
    return first;

   // 'add a check valve on the P-101B discharge' where P-101A/B share a header: the valve belongs on that pump's own
   // branch, before the header. PID.AIEdit places it there (or says there is no room); AutoDraw's edit path does not know.
   function parallelPumpOps(r) {
    const AE = PID.AIEdit && PID.AIEdit._helpers;
    const t = r && r.topology;
    if (!AE || !AE.inParallelGroup || !doc || r.mode !== 'append' || !t || !t.edits) return [];
    const mine = t.edits.filter(e => (e.inline || []).length && e.inline.every(it => /valve/i.test(String(it.kind || ''))) && AE.inParallelGroup(doc, e.on, e.side)), ops = [];
    t.edits = t.edits.filter(e => !mine.includes(e));
    for (const e of mine) for (const it of e.inline) ops.push(Object.assign({ op: 'insertInline', on: `${e.on} ${e.side === 'in' ? 'suction' : 'discharge'}`, kind: it.kind }, it.tag ? { tag: it.tag } : {}));
    return ops;
   }

   function run(editLike) {
    const P = Parser({ doc: editLike ? doc : null, append: editLike });
    const st = P.st;
    P.addUtil = (ref, u, why) => {
      const key = ref + '|' + u.sup;
      if (st.offPage.some(o => o.__u === key)) return;
      const sup = { text: u.sup, ref: u.supRef, dir: 'in', to: ref, lineType: 'utility', __u: key };
      const ret = { text: u.ret, ref: u.retRef, dir: 'out', from: ref, lineType: 'utility', __u: key };
      if (u.retItem) ret.inline = [{ kind: u.retItem }];
      st.offPage.push(sup, ret);
      st.understood.push(`${u.sup.toLowerCase()} supply and return on ${ref} (${why})`);
    };
    for (const s of sentences(text)) {
      try { P.sentence(s); } catch (e) { st.unrecognised.push(s); st.errors.push(String(e && e.stack || e)); }
    }
    try { P.finish(); } catch (e) { st.errors.push(String(e && e.stack || e)); }
    const mode = (st.edit || editLike) && hasDrawing && !st.equipment.some(e => !e.existing && st.lines.filter(L => L.from === e.ref || L.to === e.ref).length > 1 && st.equipment.length > 2) ? 'append' : 'replace';
    if (mode === 'replace' && opts.defaultUtilities !== false) defaultUtilities(P);
    const topology = {
      title: mode === 'replace' ? makeTitle(st) : '',
      equipment: st.equipment.filter(e => !e.existing).map(e => ({ ref: e.ref, kind: e.kind, name: e.name || undefined })),
      lines: st.lines.filter(L => L.from && L.to && !L.onExisting).map(L => {
        const o = { from: L.from, to: L.to };
        if (L.inline && L.inline.length) o.inline = L.inline;
        if (L.lineType) o.lineType = L.lineType;
        if (L.fluid) o.fluid = L.fluid;
        return o;
      }),
      instruments: st.instruments,
      offPage: st.offPage.map(o => { const c = Object.assign({}, o); delete c.__u; return c; }),
      notes: st.notes,
    };
    // edit commands that put items on an existing pipe ('add a check valve on the P-101 discharge')
    const onExisting = st.lines.filter(L => L.onExisting);
    if (onExisting.length) topology.edits = onExisting.map(L => ({ on: L.from || L.to, side: L.side, inline: L.inline }));
    const res = { topology, understood: st.understood, unrecognised: st.unrecognised.filter(Boolean), mode };
    if (st.errors.length) res.errors = st.errors;
    return res;
   }
  }

  /* ================================================================================================================
   * Edit commands on the open drawing -> PID.AIEdit ops (mode 'edit')
   *   delete / remove X · rename X to Y · add a bypass (with a globe valve) around FV-101 · change P-101 to two pumps in
   *   parallel / make P-101 duty/standby / add a standby pump to P-101 · move the cooler after the reactor · add a PSV on
   *   R-201 to flare (set at 10 barg) · set line P-1003 size to 4 inch / make FV-101 fail open / set the description of
   *   T-101 to FEED TANK · add a flow meter on line P-1004 · add a gate valve between T-101 and P-101
   * ============================================================================================================== */

  const EDIT_START = /^(?:please\s+)?(?:delete|remove|erase|drop|rename|retag|re-tag|renumber|move|relocate|shift|set|change|make|resize|update|convert|replace|turn|upgrade|duplicate|double|bypass|add|insert|install|put|place|provide|fit|give|mount|spare|connect|join|link|draw|run|route)\b/i;
  const VALVE_KINDS = { globe: 'globeValve', gate: 'gateValve', ball: 'ballValve', butterfly: 'butterflyValve', plug: 'valve.plug', needle: 'valve.needle', diaphragm: 'valve.diaphragm' };

  function EditParser(doc) {
    const K = t => up(t).replace(/[\s-]/g, '');
    const comps = doc.components();
    const byTag = new Map();
    for (const c of comps) if (c.tag) byTag.set(K(c.tag), { tag: up(c.tag), c });
    const lineNos = [];
    for (const p of doc.pipes()) if (p.lineNo && lineNos.indexOf(p.lineNo) < 0) lineNos.push(p.lineNo);
    const out = { ops: [], understood: [], unrecognised: [], unread: [] };
    const say = s => out.understood.push(s);
    const tokens = text => {
      const r = [];
      const re = /\b([A-Z]{1,4})-?(\d{2,5})([A-Z]?)\b/gi;
      let m;
      while ((m = re.exec(String(text)))) r.push({ raw: m[0], key: K(m[1] + m[2] + (m[3] || '')), at: m.index });
      return r;
    };
    const compTag = text => { for (const t of tokens(text)) { const e = byTag.get(t.key); if (e) return e.tag; } return null; };
    function lineOf(text) {
      const T = up(text);
      const m = /\bLINE\s+(?:NO\.?\s+|NUMBER\s+)?([A-Z0-9"'\-/.]+)/.exec(T);
      const cand = m ? m[1].replace(/[.,]+$/, '') : null;
      const hit = no => lineNos.find(n => up(n) === up(no)) || lineNos.find(n => new RegExp('(^|[^A-Z0-9])' + up(no).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^A-Z0-9])').test(up(n)));
      if (cand) { const h = hit(cand); if (h) return cand; }
      for (const t of tokens(text)) if (!byTag.has(t.key) && hit(t.raw)) return up(t.raw);
      return null;
    }
    const symOf = c => c.symbol;
    const catOf = id => { const d = defOf(id); return d ? d.category : ''; };
    /** Equipment / item named by tag or by kind ('the cooler', 'the control valve') -> tag on the drawing. */
    function ref(text, opts) {
      opts = opts || {};
      const t = compTag(text);
      if (t) return t;
      for (const filter of opts.inline ? [isInlineId, isEquipId] : [isEquipId]) {
        const { hits } = scanKinds(text, filter);
        if (!hits.length) continue;
        const id = hits[hits.length - 1].id;
        let list = comps.filter(c => c.tag && symOf(c) === id);
        if (!list.length) list = comps.filter(c => c.tag && catOf(symOf(c)) === catOf(id) && (filter === isEquipId ? isEquipId(symOf(c)) : isInlineId(symOf(c))));
        if (list.length === 1 || (list.length > 1 && !opts.unique)) {
          const c = list.slice().sort((a, b) => a.x - b.x)[0];
          if (list.length === 1 && !/\b[A-Z]{1,4}-?\d{2,5}/i.test(text)) say(`"${String(text).trim()}" = ${up(c.tag)}`);
          return up(c.tag);
        }
      }
      return null;
    }
    const isEquipTag = tag => { const e = byTag.get(K(tag)); return !!e && isEquipId(e.c.symbol); };
    const clean = s => String(s || '').trim().replace(/^(?:the|a|an)\s+/i, '').replace(/[.,;:!]+$/, '').trim();
    /* ---- 'add a PSV and a drain on R-201 and V-201 set at 5 barg, a vent on T-101': items, places and what goes with them.
     * Relief devices, vents, drains and sample points go anywhere, in-line items and gauges on a numbered line or between
     * two items. What else such a sentence asks for goes back as a sentence of its own (back). Every word is read, or it
     * is named (unread). A place that cannot be read: nothing of it is done (fail). ---- */
    const RELIEF = /^relief\./, BRANCH = /^relief\.|^pipe\.(vent|drain)$|^elem\.sample$/;
    const PLAIN = /^(?:low point|high point|open|local)$/i; // says nothing more about a vent, drain or gauge
    const PUT = /^(?:(?:please|can you|could you|kindly)\s+)*(?:add|insert|install|put|place|provide|fit|mount|include|attach|(?:i|we)\s+(?:need|want))\s+/i;
    const ON = /^(on|onto|to|for|at|of|in|into|between)\s+/i, MORE = /^(?:,\s*(?:and\s+)?|and\s+)/i;
    const SIDES = '(suction|discharge|inlet|outlet|top|bottom|overhead)(?:\\s+(?:side|nozzle|line|pipe|connection))?';
    const SIDE_OF = new RegExp('^' + SIDES + '(?:\\s+of(?:\\s+the)?\\s+|$)', 'i'), SIDE_END = new RegExp('\\s' + SIDES + '$', 'i');
    const HINTS = 'upstream|downstream|before|after|ahead|behind|close|near|next|by|from|using|via|through|around|across';
    const DEST = '(?:(?:venting|discharging|relieving|routed|piped|going|exhausting|blowing off|draining|returning|back|leading)\\s+)*(?:to|into)\\s';
    const SIZE = '(?:size\\s+)?(?:DN\\s*\\d+|\\d+(?:[./]\\d+)?\\s*(?:"|\'\'|-?inch(?:es)?|mm))(?=[\\s,]|$)';
    const EXTRA = '(?:set|setting|with|without|tag|tagged|named|called|as|' + HINTS + ')\\s|' + DEST + '|' + SIZE;
    const ITEM_END = new RegExp('\\s*,|(?:^|\\s+)(?:(?:and|on|onto|to|for|at|of|in|into|between)\\s|' + EXTRA + ')', 'i');
    const PLACE_END = new RegExp('\\s*,|\\s+(?:and\\s|at\\s+\\d|' + EXTRA + ')', 'i');
    const X = { // what may follow an item or a place
      set: /^(?:with\s+(?:an?\s+)?)?set(?:ting)?(?:\s+(?:pressure|point))?\s*(?:at|to|of|@|=)?\s*(\d[\d.]*\s*(?:m?bar|psi|[km]?pa|kg\/cm2?|atm|(?:in|mm)\s?wc|%)?\s*(?:\(?[ga]\)?)?)(?=[\s,]|$)/i,
      tag: /^(?:with\s+)?(?:tag(?:ged)?(?:\s+(?:number|no\.?))?|named|called|as)\s+([A-Z]{1,4}-?\d{2,5}[A-Z]?)(?=[\s,]|$)/i,
      to: new RegExp('^' + DEST + '+(?:the\\s+)?(.+?)(?=\\s*,|\\s+(?:and|set|setting|with|at)\\s|$)', 'i'),
      at: /^at\s+(\d[\d.]*\s*(?:m?bar|psi|[km]?pa|kg\/cm2?|atm)\s*(?:\(?[ga]\)?)?)(?=[\s,]|$)/i,
      size: new RegExp('^' + SIZE, 'i'),
      with: /^with(?:out)?\s.+?(?=\s*,|\s+and\s+(?:an?|one)\s.+?\s(?:on|at|to|in|into|between)\s|\s+(?:on|at|to|in|into|onto|between)\s|$)/i,
      hint: new RegExp('^(?:(?:just|right|directly)\\s+)?(?:' + HINTS + ')\\s.+?(?=\\s*,|\\s+and\\s|$)', 'i'),
    };
    const POS = /^(?:(?:just|right|directly)\s+)?(?:(after|behind|downstream of)|before|ahead of|upstream of)\s+/i; // a place next to an item
    const plural = w => /[^s]s$/i.test(w);
    const sameKind = (a, b) => a.split('.')[0] === b.split('.')[0];
    /** A line number, or a part of one that is no tag -> as the drawing has it | as written | null. */
    const lineNo = w => (/^\S+$/.test(w) && !byTag.has(K(w)) ? lineNos.find(n => up(n) === up(w)) || lineOf('line ' + w) : null);

    /** The places that the words of one place name: [TAG | 'TAG side' | {line}] | null (no place) | {unknown: tag}. With a
     *  side ('FV-101 inlet', or `beside`: before / after it) an in-line item is a place too. */
    function placesIn(words, last, beside) {
      const q = /^(both|all|each|every)\s+(?:of\s+)?/i.exec(words);
      let w = (q ? words.slice(q[0].length) : words).replace(/^(?:the|an?)\s+/i, '').trim();
      const L = /^(?:lines?|pipes?)\s+(?:no\.?\s+|number\s+)?(\S+)$/i.exec(w), no = lineNo(L ? L[1] : w);
      if (no) return [{ line: no }];
      if (L || /^(?:lines?|pipes?)\b/i.test(w)) return null;
      let side = SIDE_OF.exec(w);
      if (side) w = w.slice(side[0].length); else if ((side = SIDE_END.exec(w))) w = w.slice(0, side.index);
      side = side ? ' ' + side[1].toLowerCase() : '';
      if (!w) return side && last ? [last + side] : null;
      const twin = /^([A-Z]{1,4}-?\d{2,5})([A-Z])\/([A-Z])$/i.exec(w), t = twin ? [] : tokens(w); // P-101A/B
      if (twin) { const both = [twin[1] + twin[2], twin[1] + twin[3]].map(compTag); return both.every(Boolean) ? both.map(x => x + side) : { unknown: up(w) }; }
      if (/(?:^|\s)(?:on|onto|at|of|for|in|to|and|between)\s/i.test(w) || t.length > 1) return null;
      if (t.length) {
        if (!byTag.has(t[0].key)) return lineOf(t[0].raw) ? null : { unknown: up(t[0].raw) };
        const tag = byTag.get(t[0].key).tag, rest = w.slice(t[0].at + t[0].raw.length).replace(/^['’]s$/, '').trim(), before = w.slice(0, t[0].at);
        if (!(side || beside || isEquipTag(tag)) || (rest && !kindOf(rest)) || isItem(before)) return null;
        return [tag + side];
      }
      const { words: ws, hits } = scanKinds(w, isEquipId), hit = hits[0];
      if (hits.length !== 1 || hit.end !== ws.length || isItem(ws.slice(0, hit.start).join(' '))) return null;
      const all = comps.filter(c => c.tag && isEquipId(c.symbol)).sort((a, b) => a.x - b.x), about = ws.slice(0, hit.start);
      if (q || plural(ws[ws.length - 1])) {
        const list = all.filter(c => sameKind(c.symbol, hit.id));
        return !list.length || (q && /both/i.test(q[1]) && list.length !== 2) ? null : list.map(c => up(c.tag) + side);
      }
      const like = [c => c.symbol === hit.id, c => sameKind(c.symbol, hit.id), c => catOf(c.symbol) === catOf(hit.id)].map(f => all.filter(f)).find(l => l.length) || [];
      const c = like.find(x => about.length && about.every(a => norm(x.desc).split(' ').includes(a))) || like[0];
      if (!c) return null;
      said.push(`"${w}" = ${up(c.tag)}`);
      return [up(c.tag) + side];
    }
    /** Do the words name something to add? */
    const isItem = w => /\b(vents?|drains?)\b/i.test(w) || scanKinds(w, isInlineId).hits.length > 0 || findInstruments(w).length > 0;
    let said = [];

    function additions(text) {
      text = text.replace(/\s+\(([^)]*)\)/g, ', $1');
      const verb = PUT.exec(text), found = { ops: [], back: [], unread: [] };
      let s = (verb ? text.slice(verb[0].length) : text).replace(/[\s,]+(?:please|thanks|thank you|now|too|also|as well)$/i, '').trim(), items = [], places = null, lead = '', mixed = false;
      said = [];
      const take = re => { const m = re.exec(s); if (m) s = s.slice(m[0].length).trim(); return m; };
      const until = re => { const m = re.exec(s), w = (m ? s.slice(0, m.index) : s).trim(); s = m ? s.slice(m.index).trim() : ''; return w; };
      const peek = fn => { const was = s, n = said.length, r = fn(); s = was; said.length = n; return r; };

      /** One item: {raw, kind, count, tag, extra}; kind '' = not for this reader. */
      function item(before) {
        if (before && take(/^(?:one|another(?:\s+one)?|the same)\s+(?=(?:on|at|to|for|in|between)\s)/i)) return Object.assign({}, before, { tag: '', extra: [] });
        const was = s, head = take(/^(?:(an?|one|two|three|four|[2-4](?=\s+(?!inch)[a-z]{3})|another|the)\s+)?(?:(?:new|extra|additional|second|third|spare)\s+)?/i), size = take(X.size);
        const w = until(ITEM_END), raw = was.slice(0, was.length - s.length).trim();
        const tag = tokens(w).find(t => !/^DN/i.test(t.raw)), words = norm(tag ? w.replace(tag.raw, ' ') : w), o = { raw, kind: '', count: +head[1] || NUMBERS[(head[1] || '').toLowerCase()] || 1, tag: tag ? up(tag.raw) : '', extra: [] };
        const { words: ws, hits } = scanKinds(words), hit = hits[0], own = /^(.*?)\s*\b(vent|drain|relief device)s?$/.exec(words);
        if (hits.length === 1) { o.kind = hit.id; o.extra = ws.filter((x, i) => i < hit.start || i >= hit.end); }
        else if (!hits.length && own) { o.kind = own[2] === 'relief device' ? 'relief.psv' : 'pipe.' + own[2]; o.extra = own[1].split(' ').filter(Boolean); }
        else if (!words && tag && /^P[SR]V/.test(o.tag)) o.kind = /^PR/.test(o.tag) ? 'relief.prv' : 'relief.psv';
        o.branch = BRANCH.test(o.kind);
        if (!o.branch && !isInlineId(o.kind)) o.kind = '';
        o.extra = [size && size[0].trim(), o.extra.join(' ')].filter(x => x && !PLAIN.test(x));
        return o;
      }
      /** What follows an item or a place and belongs to it. */
      function extras(o, place) {
        for (;;) {
          const was = s;
          if (place) take(MORE);
          let m = take(X.set) || take(X.at);
          if (m) { o.set = up(m[1]).replace(/\s+/g, ' ').trim(); continue; }
          if ((m = take(X.tag))) { o.tag = up(m[1]); continue; }
          if (place && (m = take(X.to))) { if (compTag(m[1])) o.extra.push(m[0].trim()); else { o.to = up(clean(m[1])); o.toText = m[0].trim(); } continue; }
          if ((m = take(X.size) || take(X.with) || (place && take(X.hint)))) { o.extra.push(m[0].trim()); continue; }
          s = was;
          return;
        }
      }
      /** The places after 'on' (or after 'before', 'behind': on that side of the item): [{on, line, raw, set, to, tag, extra}] | null. */
      function placeList(word, side) {
        const list = [], line = /^between$/i.test(word) ? null : take(/^(?:the\s+)?(?:line|pipe)\s+(between|from)\s+/i);
        if (/^between$/i.test(word) || line) {
          const a = until(line && /from/i.test(line[1]) ? /\s+to\s/i : /\s+and\s/i), b = take(/^(?:to|and)\s+/i) && until(PLACE_END), ends = [a, b].map(w => (w ? placesIn(w) : null));
          for (const e of ends) if (e && e.unknown) return e;
          if (!ends.every(e => e && e.length === 1 && typeof e[0] === 'string')) return null;
          const [from, to] = ends.map(e => compTag(e[0])), p = { on: { from, to }, line: true, raw: `between ${a} and ${b}`, extra: [] };
          extras(p, true);
          return [p];
        }
        for (;;) {
          const was = s, again = list.length ? take(ON) : null, raw = until(PLACE_END), last = list.length ? compTag(String(list[list.length - 1].on)) : null, r = placesIn(raw, last, side);
          if (again) word = again[1].toLowerCase();
          if (r && r.unknown) return r;
          if (!r) { if (!list.length) return null; s = was; return list; }
          const o = { extra: [] };
          extras(o, true);
          list.push(...r.map((on, i) => Object.assign({}, o, { extra: i ? [] : o.extra, raw: `${word} ${raw}`, on: on.line || (side && compTag(on) === on ? on + side : on), line: !!on.line || !isEquipTag(compTag(on)) })));
          const next = s;
          if (!take(MORE)) return list;
          const p = !/^(?:an?|one|another|two|three|four|new)\s/i.test(s) && peek(() => { take(ON); return placesIn(until(PLACE_END), compTag(String(list[list.length - 1].on)), side); }); // 'and a pump': an item
          if (!p) { s = next; return list; }
        }
      }

      while (s) {
        const start = s;
        items = [];
        do {
          const it = item(items[items.length - 1] || lead);
          extras(it, false);
          items.push(it);
        } while (!ON.test(s) && take(MORE));
        // a gauge and a valve on the same side of an item, a valve on two sides: the general reader takes one at a time
        const gauge = i => (i.kind ? /^elem\.gauge/.test(i.kind) : findInstruments(i.raw).length > 0);
        if (verb && items.some(gauge) && items.some(i => i.kind && !gauge(i))) mixed = true;
        const mine = items.some(i => i.kind);
        if (!mine) { // not for this reader: up to the next item that is
          const on = verb && take(ON), at = on && placeList(on[1].toLowerCase()); // 'a TI on T-101 and T-201': one sentence for each
          if (at && at.length > 1 && at.every(p => typeof p.on === 'string' && !p.set && !p.tag && !p.to && !p.extra.length) && (!s || peek(() => take(MORE) && item().raw))) {
            for (const it of items) for (const p of at) found.back.push(`${it.raw} on ${p.on}`);
            mixed = true;
            take(MORE);
            continue;
          }
          s = start;
          let raw = '';
          do { raw += until(/\s*,|\s+and\s/i); const sep = peek(() => take(MORE)); if (!sep || peek(() => { take(MORE); return item().kind; })) break; take(MORE); raw += sep[0].replace(/^(?=and)/i, ' '); } while (s);
          found.back.push(raw);
          take(MORE);
          continue;
        }
        const on = take(ON), by = !on && take(POS), at = on ? placeList(on[1].toLowerCase()) : by ? placeList(by[0].trim(), by[1] ? ' outlet' : ' inlet') : places;
        if (!at || at.unknown) return verb && items.some(i => i.branch) ? { fail: true, unknown: at && at.unknown } : null;
        places = at;
        lead = items[items.length - 1];
        // 'on V-201 and V-301 set at 5 barg' is about both
        for (const k of ['set', 'to']) { const z = at[at.length - 1]; if ((on || by) && z[k]) for (const p of at) if (!p[k]) { p[k] = z[k]; p.toText = p.toText || z.toText; } }
        for (const it of items) {
          const each = it.count > 1 && it.count === at.length ? 1 : it.count;
          at.forEach((p, i) => {
            if (!it.kind || !(it.branch || p.line)) { if (verb && it.kind && i) mixed = true; if (it.kind || !i) found.back.push(it.raw + ' ' + (it.kind ? (typeof p.on === 'string' ? 'on ' + p.on : p.raw) : at.map(x => x.raw).filter((x, k, l) => l.indexOf(x) === k).join(' and '))); return; }
            const relief = RELIEF.test(it.kind), o = { op: relief ? 'relief' : 'insertInline', on: p.on }, set = it.set || p.set, tag = it.tag || p.tag, more = [];
            const name = it.kind === 'relief.psv' ? 'relief valve' : defOf(it.kind).name.toLowerCase();
            if (it.kind !== 'relief.psv') o.kind = it.kind;
            if (relief && set) { o.set = set; more.push(' set at ' + set); } else if (set) found.unread.push('set at ' + set.toLowerCase());
            if (relief && p.to) { o.to = p.to; more.push(' discharging to ' + p.to.toLowerCase()); } else if (p.to && !(it.kind === 'pipe.vent' && /^ATMOS/.test(p.to))) found.unread.push(p.toText);
            if (tag && each === 1 && at.length === 1) { o.tag = tag; more.unshift(' ' + tag); } else if (tag && !i) found.unread.push('tag ' + tag);
            if (!i) found.unread.push(...it.extra);
            found.unread.push(...p.extra);
            const where = p.on.from ? `${it.branch ? '' : 'in the line '}between ${p.on.from} and ${p.on.to}` : `on ${p.line && !it.branch && !compTag(p.on) ? 'line ' : ''}${p.on}`;
            for (let n = 0; n < each; n++) found.ops.push(Object.assign({}, o));
            said.push(`${each > 1 ? each + ' × ' : ''}${name}${/^ [A-Z]/.test(more[0] || '') ? more.shift() : ''} ${where}${more.join('')}`);
          });
        }
        if (s && !take(MORE)) { found.unread.push(until(/\s*,|\s+and\s/i)); take(MORE); }
      }
      if (!found.ops.length && !mixed) return null;
      out.ops.push(...found.ops);
      said.forEach(say);
      return { back: found.back.map(b => (EDIT_START.test(b) || /^(?:re)?connect\b/i.test(b) ? b : 'add ' + b)), unread: found.unread.filter((x, i, l) => x && l.indexOf(x) === i) };
    }

    /** 'connect P-101 to V-101 with a gate valve and a drain': a new line, or the items go on the line that is drawn. */
    function connect(text) {
      const m = /^(?:please\s+)?(?:connect|join|link)\s+(.+?)\s+(?:to|into)\s+(.+?)(?:\s+(?:with|via|through)\s+(.+))?$/i.exec(text) ||
        /^(?:please\s+)?(?:connect|join|link)\s+(.+?)\s+(?:and|with)\s+(.+?)(?:\s+(?:with|via|through)\s+(.+))?$/i.exec(text) ||
        /^(?:please\s+)?(?:add|draw|run|route|put|install)\s+(?:an?\s+)?(?:new\s+)?(?:line|pipe|piping)\s+(?:from|between)\s+(.+?)\s+(?:to|and|into)\s+(.+?)(?:\s+with\s+(.+))?$/i.exec(text);
      if (!m) return null;
      const n = out.understood.length, drop = () => { out.understood.length = n; return null; };
      // 'T-101 and T-201', 'both tanks', 'P-101 discharge'
      const ends = w => { const l = w.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(x => placesIn(clean(x), null, true)); return l.every(x => Array.isArray(x) && x.every(y => typeof y === 'string')) ? l.flat() : []; };
      const A = ends(m[1]), B = ends(m[2]), pairs = A.length === 1 || B.length === 1 ? A.flatMap(from => B.map(to => ({ from, to }))) : [];
      if (!pairs.length || pairs.some(p => compTag(p.from) === compTag(p.to))) return drop();
      const o = {}, L = /^(?:an?\s+)?(?:new\s+)?(?:(DN\s*\d+|(\d[\d./]*)\s*("|''|-?inch(?:es)?|mm))\s+)?(?:process\s+)?(?:line|pipe)\b\s*(?:(?:,|and|with)\s*)*/i.exec(m[3] || '');
      if (L && L[1]) o.size = /^DN/i.test(L[1]) ? up(L[1]).replace(/\s/g, '') : /mm/i.test(L[3]) ? 'DN' + L[2] : L[2] + '"';
      const items = (m[3] || '').slice(L ? L[0].length : 0), at = out.ops.length, all = [];
      for (const { from, to } of pairs) {
        const on = { from: compTag(from), to: compTag(to) }, k = out.understood.length;
        let ops = [], instruments = [], unread = [];
        if (items) {
          const text = `add ${items} between ${on.from} and ${on.to}`, add = additions(text);
          ops = out.ops.splice(at);
          // instruments go back as sentences; when there is nothing else, the whole of it does
          const back = add ? add.back || [] : [text], found = back.map(b => findInstruments(b)), odd = back.filter((b, i) => !found[i].length).map(b => b.replace(/^add\s+|\s+between\s.*$/g, ''));
          if ((add && add.fail) || odd.some(w => /\b(?:lines?|pipes?|hose|tubing)\b/i.test(w) || scanKinds(w, isInlineId).hits.length)) return drop();
          instruments = found.flat().map(f => Object.assign({ fn: f.fn, on }, f.loop && { loop: f.loop }));
          unread = (add ? add.unread || [] : []).concat(odd);
        }
        const drawn = PID.AIEdit._helpers.isConnected(doc, from, to), topology = { equipment: [], lines: [], instruments };
        out.unread.push(...unread);
        if (drawn && items) all.push(...ops);
        else {
          const line = Object.assign({ from, to }, o, ops.length && { inline: ops.map(x => Object.assign({ kind: x.kind || 'psv' }, x.tag && { tag: x.tag }, x.set && { props: { setp: x.set } })) });
          out.understood.length = k;
          say(`connect ${from} to ${to}${items ? ' with ' + items : ''}`);
          out.unread.push(...ops.filter(x => x.to).map(x => 'to ' + x.to.toLowerCase()));
          if (instruments.length) topology.lines.push(line); else all.push(Object.assign({ op: 'connect' }, line));
        }
        if (instruments.length) all.push({ op: 'add', topology });
      }
      return all;
    }

    const H = [connect];
    // delete / remove
    H.push(text => {
      const m = /^(?:please\s+)?(?:delete|remove|erase|drop|take out|get rid of)\s+(.+)$/i.exec(text);
      if (!m) return null;
      const body = m[1].replace(/\s+from the (drawing|sheet|p&?id)$/i, '');
      const ops = [];
      for (const part of body.split(/\s*(?:,|\band\b)\s*/i).map(clean).filter(Boolean)) {
        if (/^line\b/i.test(part) || (!compTag(part) && lineOf(part))) {
          const no = lineOf(part);
          if (!no) return null;
          ops.push({ op: 'remove', lineNo: no });
          continue;
        }
        const t = ref(part, { inline: true, unique: true });
        if (!t) return null;
        ops.push({ op: 'remove', tag: t });
      }
      ops.forEach(o => say(`delete ${o.tag || 'line ' + o.lineNo}`));
      return ops.length ? ops : null;
    });
    // rename
    H.push(text => {
      const m = /^(?:please\s+)?(?:rename|retag|re-tag|renumber)\s+(.+?)\s+(?:to|as|into)\s+(\S+)$/i.exec(text) ||
        /^(?:please\s+)?change\s+(?:the\s+)?(?:tag|name|tag number|number|line number)\s+(?:of\s+)?(.+?)\s+(?:to|into)\s+(\S+)$/i.exec(text) ||
        /^(?:please\s+)?change\s+(.+?)(?:['’]s)?\s+(?:tag|tag number|line number)\s+to\s+(\S+)$/i.exec(text) ||
        /^(?:please\s+)?change\s+(\S+)\s+to\s+([A-Z]{1,4}-?\d{2,5}[A-Z]?)$/i.exec(text);
      if (!m) return null;
      const to = up(clean(m[2]));
      if (!to) return null;
      const target = clean(m[1]);
      if (/^line\b/i.test(target) || (!compTag(target) && lineOf(target))) {
        const no = lineOf(target);
        if (!no) return null;
        say(`rename line ${no} to ${to}`);
        return [{ op: 'rename', lineNo: no, to }];
      }
      const t = ref(target, { inline: true, unique: true });
      if (!t) return null;
      const was = byTag.get(K(t));
      byTag.delete(K(t));
      byTag.set(K(to), { tag: to, c: was.c });
      say(`rename ${t} to ${to}`);
      return [{ op: 'rename', tag: t, to }];
    });
    // bypass
    H.push(text => {
      const n = norm(text);
      if (!/\bbypass(es|ed)?\b/.test(n)) return null;
      if (!/^(please )?(add|install|put|provide|fit|give|bypass|place|include)\b/.test(n)) return null;
      const m = /\b(?:around|round|on|for|of|across|to|at)\s+(?:the\s+)?(.+?)(?:\s+with\b.*)?$/i.exec(text.replace(/^.*?\bbypass(?:es|ed)?\b/i, ' x '));
      const target = m ? m[1] : text.replace(/^.*?\bbypass\s+/i, '');
      const t = ref(target, { inline: true, unique: true });
      if (!t) return null;
      const vk = /\b(globe|gate|ball|butterfly|plug|needle|diaphragm)\b/.exec(n);
      const o = { op: 'bypass', around: t, kind: vk ? VALVE_KINDS[vk[1]] : 'globeValve' };
      if (/\bwithout\b[^.]*\bblock/.test(n) || /\bno block valves?\b/.test(n)) o.blocks = false;
      else if (/\bblock valves?\b|\bisolation valves?\b/.test(n)) o.blocks = true;
      say(`bypass with a ${(vk ? vk[1] : 'globe')} valve around ${t}${o.blocks === true ? ', with block valves' : o.blocks === false ? ', without block valves' : ''}`);
      return [o];
    });
    // parallel / duty-standby
    H.push(text => {
      const n = norm(text);
      if (!/\b(in parallel|parallel|duty|standby|stand by|spare|redundant|back ?up|second|another|twin|duplicate|double)\b/.test(n)) return null;
      if (!/^(please )?(change|convert|replace|make|turn|upgrade|add|give|provide|install|put|duplicate|double|spare|fit)\b|\bwith an? (standby|spare|backup|back up)\b/.test(n)) return null;
      if (/\b(valve|valves|alarm|switch|indicator|transmitter|control|controller)\b/.test(n)) return null;
      const kinds = scanKinds(text, isEquipId).hits;
      const kindId = kinds.length ? kinds[0].id : null;
      let target = null;
      const ts = tokens(text).map(x => byTag.get(x.key)).filter(Boolean);
      const sameKind = e => !kindId || e.c.symbol === kindId || catOf(e.c.symbol) === catOf(kindId);
      const direct = ts.find(e => isEquipId(e.c.symbol) && sameKind(e));
      if (direct) target = direct.tag;
      else if (kindId) {
        const cands = comps.filter(c => c.tag && (c.symbol === kindId || catOf(c.symbol) === catOf(kindId)) && isEquipId(c.symbol));
        const hint = ts.find(e => isEquipId(e.c.symbol));
        const AE = PID.AIEdit && PID.AIEdit._helpers;
        let pick = null;
        if (hint && AE && cands.length > 1) {
          const before = /\b(before|upstream of|feeding|to|into)\b/.test(n);
          pick = cands.find(c => {
            for (const fp of AE.flowPorts(doc, c, before ? 'out' : 'in')) {
              const r = AE.sideRun(doc, c.id, fp.port.id);
              if (r.end.comp && r.end.comp.id === hint.c.id) return true;
            }
            return false;
          });
        }
        if (!pick && cands.length === 1) pick = cands[0];
        if (!pick && cands.length > 1 && !hint) pick = cands.slice().sort((a, b) => a.x - b.x)[0];
        if (pick) target = up(pick.tag);
      }
      if (!target) return null;
      const cm = /\b(two|three|four|twin|dual|pair|[2-4])\b/.exec(n);
      let count = cm ? (NUMBERS[cm[1]] || parseInt(cm[1], 10) || 2) : 2;
      if (/\b(add|give|provide|install|fit)\b/.test(n) && /\b(a|an|one|second|another)\s+(spare|standby|backup|second|parallel|redundant)/.test(n)) count = 2;
      count = Math.max(2, Math.min(4, count));
      const standby = !(/\bparallel\b/.test(n) && !/\b(duty|standby|stand by|spare|backup|back up)\b/.test(n));
      say(`${target} becomes ${count} ${standby ? 'duty / standby' : 'parallel'} units`);
      return [{ op: 'replaceWithParallel', tag: target, count, standby }];
    });
    // move
    H.push(text => {
      const m = /^(?:please\s+)?(?:move|relocate|shift|put|place)\s+(.+?)\s+(after|downstream of|before|upstream of|between)\s+(.+)$/i.exec(text);
      if (!m) return null;
      if (/^(?:put|place)$/i.test(text.split(/\s+/)[0]) && /^(a|an|new|another)\b/i.test(m[1].trim())) return null;
      const X = ref(clean(m[1]), { inline: true });
      if (!X) return null;
      const rel = m[2].toLowerCase();
      const o = { op: 'reconnect', tag: X };
      if (rel === 'between') {
        const b = /^(.+?)\s+and\s+(.+)$/i.exec(m[3]);
        const A = b && ref(clean(b[1])), B = b && ref(clean(b[2]));
        if (!A || !B) return null;
        o.between = [A, B];
        say(`move ${X} into the line between ${A} and ${B}`);
      } else {
        const R = ref(clean(m[3]));
        if (!R || R === X) return null;
        o[/after|downstream/.test(rel) ? 'after' : 'before'] = R;
        say(`move ${X} ${/after|downstream/.test(rel) ? 'after' : 'before'} ${R}`);
      }
      return [o];
    });
    // set properties
    H.push(text => {
      const n = norm(text);
      const T = String(text);
      const verb = /^(please )?(set|change|make|resize|update|specify|mark)\b/.test(n) || /\b(should be|must be|is)\b/.test(n);
      if (!verb) return null;
      const isLine = /^(?:please\s+)?(?:set|change|make|resize|update|specify)?\s*(?:the\s+)?(?:size|diameter|fluid|service|spec|specification|class|insulation|line type)?\s*(?:of\s+)?(?:the\s+)?line\b/i.test(T) || (!compTag(T) && !!lineOf(T));
      const no = isLine ? lineOf(T) : null;
      const tag = !no ? ref(T.replace(/\bto\s+.+$/i, ''), { inline: true, unique: true }) || compTag(T) : null;
      if (!no && !tag) return null;
      const props = {};
      const after = re => { const x = re.exec(T); return x ? clean(x[x.length - 1]) : null; };
      // operating, design and test conditions, vacuum, tracing, heat treatment
      const ld = no && /\b((?:operating|test|minimum design|min\.? design|design) (?:pressure|temperature|temp)|test medium|insulation thickness|(?:heat )?tracing temperature|(?:heat )?tracing|pwht|(?:postweld )?heat treatment|full vacuum)\b/i.exec(T);
      if (ld) {
        const v = /^full vacuum$/i.test(ld[1]) ? 'full vacuum' : after(/\b(?:to|=|as|is|at|be)\s+(.+)$/i);
        if (v) props[ld[1].toLowerCase().replace('.', '')] = v;
      }
      // size
      if (!ld && /\b(size|diameter|resize|dn ?\d+|inch|inches|mm)\b|\d\s*("|'')/.test(n + ' ' + T)) {
        const s = /(\d+(?:\.\d+)?(?:\s+\d+\/\d+|\s*\/\s*\d+)?)\s*(?:"|''|-?\s*inch(?:es)?\b|in\b)/i.exec(T);
        const dn = /\bDN\s*(\d+)\b/i.exec(T) || /\b(\d+)\s*mm\b/i.exec(T);
        if (s) props.size = s[1].replace(/\s*\/\s*/, '/') + '"';
        else if (dn) props.size = 'DN' + dn[1];
        else { const b = /\b(?:size|diameter)\b.*?\b(?:to|=|as|of)\s+(\d+(?:\.\d+)?)\s*$/i.exec(T); if (b) props.size = b[1] + '"'; }
      }
      const fl = /\b(fail)[\s-]*(open|opened|closed?|locked|last|in place|safe)\b/i.exec(T) || /\b(FO|FC|FL|FI)\b/.exec(T);
      if (fl && tag) {
        const w = (fl[2] || '').toLowerCase();
        props.fail = !fl[2] ? fl[1] : /^open/.test(w) ? 'FO' : /^clos/.test(w) ? 'FC' : /locked|last|in place/.test(w) ? 'FL' : 'fail ' + w;
      }
      const setp = after(/\bset\s*(?:pressure|point)\b.*?\b(?:to|=|at|of)\s+(.+)$/i);
      if (setp && tag) props.setp = up(setp);
      const fluid = after(/\b(?:fluid|medium)\b.*?\b(?:to|=|as)\s+(.+)$/i) || (no ? after(/\bservice\b.*?\b(?:to|=|as)\s+(.+)$/i) : null);
      if (fluid) props.fluid = up(fluid);
      const spec = after(/\b(?:spec|specification|pipe class|class|material)\b.*?\b(?:to|=|as)\s+(.+)$/i);
      if (spec && no) props.spec = up(spec);
      const ins = after(/\binsulation\b.*?\b(?:to|=|as)\s+(.+)$/i);
      if (ins && no && !ld) props.insulation = up(ins);
      const lt = after(/\bline ?type\b.*?\b(?:to|=|as)\s+(.+)$/i);
      if (lt && no) props.lineType = lt;
      const desc = tag ? after(/\b(?:description|desc|service name|service|name)\b.*?\b(?:to|=|as)\s+(.+)$/i) : null;
      if (desc) props.desc = up(desc);
      if (!Object.keys(props).length) return null;
      const o = no ? { op: 'set', lineNo: no, props } : { op: 'set', tag, props };
      const PN = { fail: 'fail position', setp: 'set pressure', desc: 'description', lineType: 'line type' };
      say(`${no ? 'line ' + no : tag}: ${Object.entries(props).map(([k, v]) => (PN[k] || k) + ' ' + v).join(', ')}`);
      return [o];
    });
    function clause(text) {
      for (const h of H) {
        let r = null;
        try { r = h(text); } catch (e) { r = null; }
        if (r && r.length) { out.ops.push(...r); return true; }
      }
      return false;
    }
    /** Tag-like words in a text that name nothing on the drawing ('delete E-999'). */
    const unknownTags = text => tokens(text).filter(t => !byTag.has(t.key) && !lineOf(t.raw)).map(t => up(t.raw));
    return { out, additions, connect, clause, unknownTags };
  }

  /**
   * Edit commands on the open drawing -> {ops, understood, unrecognised, mode: 'edit', topology: null} | null when
   * the text holds no edit command (the normal parser handles it then). Parts that are not edit commands but describe
   * additions ('add level control on T-101') become one {op: 'add', topology}.
   */
  function parseEdit(text, opts) {
    opts = opts || {};
    const doc = opts.doc !== undefined ? opts.doc : (PID.app && PID.app.doc) || null;
    if (!doc || !doc.components || !doc.components().some(c => c.tag)) return null;
    if (!PID.AIEdit) return null;
    const P = EditParser(doc);
    const rest = [], missing = [], unread = [];
    let other = false, split = false; // more than additions; one sentence that became several
    // ', set at 3.5 barg' belongs to the clause before it; 'set X …' after a comma / 'and' starts a new one
    const SPLIT = /\s*(?:,\s*(?:and\s+|then\s+)?|\s+and\s+(?:then\s+)?|\s+then\s+|\s+also\s+)(?=(?:please\s+)?(?:delete|remove|erase|rename|retag|move|relocate|set(?!\s+(?:pressure\s+|point\s+)?(?:at|to|of|@|=)?\s*\d)|change|make|resize|convert|replace|turn|add|insert|install|put|bypass|connect)\b)/i;
    const BOTH = /\bon\s+both\s+sides\s+of\s+(?:the\s+)?([A-Z]{1,4}-?\d{2,5}[A-Z]?)\b/gi;
    const TWO = /\b(suction|discharge|inlet|outlet)\s+and\s+(?:the\s+)?(suction|discharge|inlet|outlet)\s+of\s+(?:the\s+)?([A-Z]{1,4}-?\d{2,5}[A-Z]?)\b/gi;
    for (const s of sentences(text)) {
      for (const part0 of s.replace(TWO, '$3 $1 and $3 $2').replace(BOTH, 'on $1 inlet and $1 outlet').split(SPLIT)) {
        const part = part0.trim().replace(/^(?:and|also|then|plus)\s+/i, '');
        if (!part) continue;
        const line = P.connect(part); // before the items of 'add a line from … to … with …' are read as additions
        if (line) { P.out.ops.push(...line); other = true; split = split || !line.length; continue; }
        const add = P.additions(part);
        if (add) {
          if (add.unknown) missing.push(add.unknown); else if (add.fail) unread.push(part);
          for (const b of add.back || []) if (P.clause(b)) other = true; else rest.push(b);
          unread.push(...add.unread || []);
          split = split || (add.back || []).length > 1;
          continue;
        }
        if ((EDIT_START.test(part) || /\b(?:should|must) be\b/i.test(part)) && P.clause(part)) other = true;
        else {
          // 'delete E-999': an edit verb about a tag that is not on the drawing
          if (/^(?:please\s+)?(?:delete|remove|erase|rename|retag|move|relocate|bypass)\b/i.test(part)) {
            const miss = P.unknownTags(part);
            if (miss.length) { missing.push(...miss); other = true; continue; }
          }
          rest.push(part);
        }
      }
    }
    if (!P.out.ops.length && !missing.length && !split) return null;
    const res = { mode: 'edit', topology: null, ops: P.out.ops, understood: P.out.understood, unrecognised: unread.concat(P.out.unread) };
    if (missing.length) res.missing = Array.from(new Set(missing));
    if (rest.length) {
      const r = parse(rest.join('. '), { doc, edits: false });
      const t = r && r.topology;
      const n = t ? t.equipment.length + t.lines.length + t.instruments.length + (t.offPage || []).length + (t.edits || []).length : 0;
      // the text describes a new process: what it adds belongs to that one, not to the open drawing
      if (r && r.mode === 'replace' && !other && t.equipment.length > 1 && t.lines.length) return null;
      if (r && r.mode === 'append' && n) {
        res.ops.push({ op: 'add', topology: t });
        res.understood.push(...r.understood);
        res.unrecognised.push(...r.unrecognised);
      } else if (r && r.mode === 'edit') { // valves on the branch of a parallel pump
        res.ops.push(...r.ops);
        res.understood.push(...r.understood);
        res.unrecognised.push(...r.unrecognised);
      } else res.unrecognised.push(...rest);
    }
    return res;
  }

  PID.AIRules = {
    parse, parseEdit,
    // exposed for tests / other modules
    _findInstruments: findInstruments, _scanKinds: scanKinds, _sentences: sentences,
    examples: [
      'Feed tank T-101 -> pump P-101 -> heater E-101 -> reactor R-101 -> product cooler E-102 -> product',
      'Add level control on T-101 and temperature control on R-101 using cooling water',
      'Buffer tank feeds two pumps in parallel, then a heat exchanger. With gate valve and check valve on the pump discharge',
      'Feed -> distillation column C-101. Column top -> condenser -> reflux drum -> reflux pump -> column. Column bottom -> reboiler -> column',
      'Add a pressure indicator on P-101',
    ],
  };
})(window.PID);
