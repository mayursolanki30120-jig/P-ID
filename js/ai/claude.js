/* P&ID Designer — Claude API client for the drawing assistant (PID.AIClaude).
 *
 * The user enters their own Anthropic API key in the Assistant settings dialog. It is kept only in this browser
 * (localStorage 'pid.ai') and is sent only to https://api.anthropic.com. It is never logged or exported.
 *
 * API
 *   settings()                         -> {model, engine: 'auto'|'offline', hasKey}   (never the key itself)
 *   saveSettings({apiKey?, model?, engine?})
 *   clearKey(); hasKey(); maskedKey() -> 'sk-ant-…a1b2'; active() -> true when Claude will be used
 *   MODELS, DEFAULT_MODEL, modelLabel(id)
 *   request(text, {history, currentDoc, signal, onProgress, model}) -> Promise<
 *        {type: 'topology', topology, mode, summary, text, model, usage}
 *      | {type: 'question', question, options, text, model, usage}
 *      | {type: 'edit', ops, summary, text, model, usage, repaired?}      (tool 'edit_drawing', PID.AIEdit ops)
 *      | {type: 'text', text, model, usage}>
 *   review({doc, lint, notes, signal, onProgress, model}) -> Promise<{type: 'review', review: {summary, findings, hazop}, …}>
 *     (tool 'report_review'; used by PID.AIReview)
 *   docContext(doc): drawing summary sent with every request (PID.AIEdit.summarize when loaded, else describeDoc)
 *     rejects with PID.AIClaude.AIError {code, status, message, hint, retryAfter, fallback}
 *       codes: no_key auth permission billing not_found bad_request too_large rate_limit overloaded server
 *              network offline aborted refusal truncated bad_response
 *   testConnection({apiKey?, model?, signal}) -> Promise<{ok, model, message}>
 *   systemPrompt(), catalog(), tools(), describeDoc(doc)
 *
 * Request shape: POST /v1/messages (streamed), a 'draw_pid' tool whose input_schema is the topology contract shared
 * with PID.AutoDraw plus an 'ask_user' tool for clarifying questions. The current models reject a forced tool_choice,
 * so tool_choice is 'auto' and the system prompt tells Claude to always answer through one of the two tools (a plain
 * text reply is still handled). A topology that fails PID.AutoDraw.validate() gets one automatic repair round.
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const API_URL = 'https://api.anthropic.com/v1/messages';
  const MODELS_URL = 'https://api.anthropic.com/v1/models/';
  const API_VERSION = '2023-06-01';
  const STORE_KEY = 'pid.ai';
  const DEFAULT_MODEL = 'claude-sonnet-5-5';
  // The one list of models the app offers (every AI feature uses settings().model). When Anthropic releases a model,
  // update it here and the price table in README §8; tests/unit/claude-models.test.mjs checks the list is consistent.
  // All of them must accept tool_choice 'auto' with no temperature / top_p / top_k (Fable rejects forced tool use).
  const MODELS = [
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Balanced speed and quality (default)' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Very capable, slower' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', note: 'Most capable, for large or difficult drawings; highest price' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest and cheapest' },
  ];
  // models that accept the server-side refusal fallback (beta); Haiku supports only client-side fallback
  const FALLBACK_MODELS = { 'claude-sonnet-5-5': true, 'claude-opus-5-5': true, 'claude-fable-5-2': true };
  const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
  const MAX_TOKENS = 16000;
  const MAX_HISTORY = 16;           // turns of chat history sent with a request
  const DOC_LIMIT = { components: 160, pipes: 160 };

  const str = v => (v === null || v === undefined ? '' : String(v));
  const isObj = o => !!o && typeof o === 'object' && !Array.isArray(o);

  /* ================================================================================================================
   * Settings (localStorage 'pid.ai')
   * ============================================================================================================== */

  function readRaw() {
    try {
      const s = localStorage.getItem(STORE_KEY);
      const o = s ? JSON.parse(s) : null;
      return isObj(o) ? o : {};
    } catch (e) { return {}; }
  }
  function writeRaw(o) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(o)); return true; } catch (e) { return false; }
  }
  const validModel = id => MODELS.some(m => m.id === id);
  function settings() {
    const o = readRaw();
    return {
      model: validModel(o.model) ? o.model : DEFAULT_MODEL,
      engine: o.engine === 'offline' ? 'offline' : 'auto',
      hasKey: !!str(o.apiKey).trim(),
    };
  }
  function saveSettings(patch) {
    const o = readRaw();
    if (patch && 'apiKey' in patch) {
      const k = str(patch.apiKey).trim();
      if (k) o.apiKey = k; else delete o.apiKey;
    }
    if (patch && patch.model && validModel(patch.model)) o.model = patch.model;
    if (patch && patch.engine) o.engine = patch.engine === 'offline' ? 'offline' : 'auto';
    const ok = writeRaw(o);
    if (PID.bus) PID.bus.emit('ai:settings', settings());
    return ok;
  }
  function clearKey() { saveSettings({ apiKey: '' }); }
  function apiKey() { return str(readRaw().apiKey).trim(); }
  function hasKey() { return !!apiKey(); }
  function maskedKey() {
    const k = apiKey();
    if (!k) return '';
    return k.length <= 12 ? '•'.repeat(k.length) : k.slice(0, 7) + '…' + k.slice(-4);
  }
  /** True when the assistant will use Claude (a key is stored and offline mode is not forced). */
  function active() { const s = settings(); return s.hasKey && s.engine !== 'offline'; }
  function modelLabel(id) { const m = MODELS.find(x => x.id === id); return m ? m.label : str(id); }

  /* ================================================================================================================
   * Errors
   * ============================================================================================================== */

  class AIError extends Error {
    constructor(code, message, extra) {
      super(message);
      this.name = 'AIError';
      this.code = code;
      Object.assign(this, extra || {});
    }
  }
  const HINTS = {
    no_key: 'Add your Anthropic API key in the assistant settings, or use the offline rules.',
    auth: 'The API key was rejected. Check it in the assistant settings (it starts with "sk-ant-").',
    permission: 'This API key is not allowed to use this model or feature.',
    billing: 'Your Anthropic account has no remaining credit. Add credit in the Claude Console, or use the offline rules.',
    not_found: 'This model is not available for your API key. Choose another model in the assistant settings.',
    bad_request: 'The request was not accepted. Try rephrasing, or use the offline rules.',
    too_large: 'The request is too large. Clear the chat or describe a smaller part of the process.',
    rate_limit: 'Too many requests for now. Wait a moment and try again.',
    overloaded: 'Claude is busy right now. Try again in a minute, or use the offline rules.',
    server: 'The Claude API had a problem. Try again, or use the offline rules.',
    network: 'Could not reach api.anthropic.com. Check your connection, or use the offline rules.',
    offline: 'You appear to be offline. The offline rules work without a connection.',
    aborted: 'Stopped.',
    refusal: 'Claude declined this request. Try rephrasing it.',
    truncated: 'The reply was cut off. Try describing a smaller part of the process at a time.',
    bad_response: 'Claude\'s reply could not be read. Try again.',
  };
  function makeError(code, message, extra) {
    const e = new AIError(code, message || HINTS[code] || 'Request failed', extra);
    e.hint = HINTS[code] || '';
    // network-type failures: the chat falls back to the offline rules automatically
    e.fallback = code === 'network' || code === 'offline' || code === 'overloaded' || code === 'server';
    return e;
  }

  async function httpError(res) {
    let body = null, msg = '';
    try { body = await res.json(); } catch (e) { /* not JSON */ }
    const err = body && body.error ? body.error : {};
    msg = str(err.message);
    const type = str(err.type);
    const s = res.status;
    let code = 'server';
    if (s === 400) code = /credit balance|billing|purchase credits/i.test(msg) ? 'billing' : 'bad_request';
    else if (s === 401) code = 'auth';
    else if (s === 402) code = 'billing';
    else if (s === 403) code = 'permission';
    else if (s === 404) code = 'not_found';
    else if (s === 413) code = 'too_large';
    else if (s === 429) code = 'rate_limit';
    else if (s === 529 || type === 'overloaded_error') code = 'overloaded';
    else if (s >= 500) code = 'server';
    let retryAfter = null;
    try { const ra = res.headers.get('retry-after'); if (ra && +ra > 0) retryAfter = +ra; } catch (e) { /* header not exposed */ }
    const text = HINTS[code] + (msg && code !== 'auth' ? ` (${msg})` : '');
    return makeError(code, text, { status: s, apiType: type, apiMessage: msg, retryAfter });
  }

  /* ================================================================================================================
   * Tool definitions (the topology contract shared with PID.AutoDraw)
   * ============================================================================================================== */

  function lineTypeKeys() {
    const LT = PID.LineTypes;
    const keys = LT && Array.isArray(LT.order) ? LT.order.slice() : ['process', 'processMinor', 'utility'];
    return keys.length ? keys : ['process'];
  }
  const ITEM_INLINE = {
    type: 'object',
    properties: {
      kind: { type: 'string', description: 'In-line item kind (gateValve, globeValve, ballValve, checkValve, controlValve, reducer, strainer, flowMeter, orifice, steamTrap, psv, vent, drain, gauge, sample point) or an exact symbol id.' },
      tag: { type: 'string', description: 'Optional tag, e.g. "FV-101" for a control valve.' },
    },
    required: ['kind'],
  };
  const END = {
    anyOf: [
      { type: 'string', description: 'Equipment ref ("T-101"), optionally with a port alias ("P-101 discharge", "C-101 top").' },
      {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          port: { type: 'string', description: 'Port alias: top, bottom, overhead, shell, tube, jacket, reflux, feed, suction, discharge, inlet, outlet.' },
        },
        required: ['ref'],
      },
    ],
  };
  function topologySchema() {
    return {
      type: 'object',
      properties: {
        mode: {
          type: 'string', enum: ['replace', 'append'],
          description: '"replace" draws a complete new P&ID on a fresh sheet. "append" adds to or edits the drawing that is open now (refs may then name existing tags).',
        },
        summary: { type: 'string', description: 'One to three short sentences for the user: what will be drawn and any assumptions you made.' },
        title: { type: 'string', description: 'Short drawing title, e.g. "Crude feed preheat".' },
        equipment: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string', description: 'ISA-style equipment tag, unique: T-101, P-101A, E-101, R-101, C-101, V-101, K-101, F-101.' },
              kind: { type: 'string', description: 'Equipment kind from the catalog (tank, vessel, pump, heatExchanger, column, reactor, ...) or an exact symbol id.' },
              name: { type: 'string', description: 'Service name, e.g. "FEED TANK".' },
              service: { type: 'string' },
              props: { type: 'object', description: 'Optional symbol properties.' },
            },
            required: ['ref', 'kind'],
          },
        },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: END,
              to: END,
              lineType: { type: 'string', enum: lineTypeKeys() },
              fluid: { type: 'string' },
              size: { type: 'string', description: 'Nominal size, e.g. "3\\"" or "DN80".' },
              lineNo: { type: 'string' },
              inline: { type: 'array', items: ITEM_INLINE, description: 'In-line items in flow order.' },
            },
            required: ['from', 'to'],
          },
        },
        instruments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              fn: { type: 'string', description: 'ISA-5.1 function letters: LIC, TIC, FIC, PIC, AIC, PI, TI, LT, LSH, LAL, PSV ...' },
              loop: { type: 'string', description: 'Loop number, e.g. "101". Instruments of one loop share it.' },
              on: {
                anyOf: [
                  { type: 'string', description: 'Equipment ref or line number it measures, or "P-101 discharge".' },
                  { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'], description: 'The line between two refs.' },
                ],
              },
              loc: { type: 'string', enum: ['field', 'panel', 'panelBehind', 'local', 'dcs', 'dcsBehind', 'computer', 'plc'] },
              controls: { type: 'string', description: 'Tag of the control valve (e.g. "LV-101") or ref of the equipment it acts on.' },
            },
            required: ['fn', 'on'],
          },
        },
        offPage: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Stream name, e.g. "COOLING WATER SUPPLY".' },
              ref: { type: 'string', description: 'Where it comes from / goes to, e.g. "FROM UTILITIES" or "TO PID-002".' },
              dir: { type: 'string', enum: ['in', 'out'] },
              to: { type: 'string', description: 'For dir "in": the equipment ref it feeds.' },
              from: { type: 'string', description: 'For dir "out": the equipment ref it leaves.' },
              lineType: { type: 'string', enum: lineTypeKeys() },
            },
            required: ['text', 'dir'],
          },
        },
        edits: {
          type: 'array',
          description: 'Append mode only: put in-line items onto an existing pipe run of the open drawing.',
          items: {
            type: 'object',
            properties: {
              on: { type: 'string', description: 'Existing equipment tag whose line is meant.' },
              side: { type: 'string', enum: ['in', 'out'], description: 'Suction/inlet side or discharge/outlet side.' },
              inline: { type: 'array', items: ITEM_INLINE },
            },
            required: ['on', 'inline'],
          },
        },
        notes: { type: 'array', items: { type: 'string' }, description: 'Optional sheet notes.' },
      },
      required: ['mode', 'summary', 'equipment', 'lines', 'instruments'],
    };
  }
  function tools() {
    return [
      {
        name: 'draw_pid',
        description: 'Draw a P&ID on the user\'s sheet. The app lays it out automatically (flow left to right, pumps below their ' +
          'suction vessels, instruments near what they measure, signal lines to control valves) and shows the user a preview ' +
          'with Draw / Add to drawing / Discard buttons. Give complete, connected topology: every line joins two refs, every ' +
          'controller names what it controls.',
        input_schema: topologySchema(),
        eager_input_streaming: true,
      },
      editTool(),
      {
        name: 'ask_user',
        description: 'Ask the user one short clarifying question when the request is too ambiguous to draw (for example the ' +
          'basic process is unclear). Do not ask about details you can sensibly assume; state assumptions in draw_pid.summary instead.',
        input_schema: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            options: { type: 'array', items: { type: 'string' }, description: 'Two to four short suggested answers.' },
          },
          required: ['question'],
        },
      },
    ].filter(Boolean);
  }
  /** 'edit_drawing': a list of edit operations on the open drawing (PID.AIEdit contract), when edit.js is loaded. */
  function editTool() {
    const E = PID.AIEdit;
    if (!E || typeof E.toolSchema !== 'function') return null;
    return {
      name: 'edit_drawing',
      description: 'Change the drawing that is open now: delete, rename, set properties (line size, fluid, fail position, set ' +
        'pressure, description), put items into existing lines, add a bypass, turn equipment into a parallel / duty-standby ' +
        'set, move an item to another line, add a relief valve, or add new equipment / instruments wired to existing tags. ' +
        'The app previews the changes on the sheet and the user applies them as one undo step. Use the tags and line numbers ' +
        'exactly as they appear in the drawing summary.',
      input_schema: E.toolSchema(),
      eager_input_streaming: true,
    };
  }

  /* ================================================================================================================
   * System prompt: conventions + a compact symbol catalog generated from PID.Symbols
   * ============================================================================================================== */

  const KINDS = [
    'tank', 'vessel', 'drum', 'reflux drum', 'knockout drum', 'separator', 'column', 'packed column', 'reactor', 'bioreactor',
    'pump', 'metering pump', 'compressor', 'blower', 'heatExchanger', 'heater', 'cooler', 'condenser', 'reboiler',
    'filter', 'bag filter', 'mixer',
  ];
  const INLINE_KINDS = ['gateValve', 'globeValve', 'ballValve', 'checkValve', 'controlValve', 'reducer', 'strainer', 'flowMeter',
    'orifice', 'steamTrap', 'psv', 'vent', 'drain', 'gauge', 'sample point'];

  let catalogCache = null, catalogSize = -1;
  /** Compact catalog of registered symbols by palette category: "id (Name)". */
  function catalog() {
    const S = PID.Symbols;
    if (!S || typeof S.all !== 'function') return '';
    const all = S.all();
    if (catalogCache && catalogSize === all.length) return catalogCache;
    const groups = typeof S.byCategory === 'function' ? S.byCategory() : [{ name: 'Symbols', symbols: all }];
    const lines = [];
    for (const g of groups) {
      // instrument bubbles are chosen from fn + loc; connectors and labels are placed by the layout engine
      if (/^(Instruments|Connectors & Labels)$/.test(g.name)) continue;
      const items = g.symbols.filter(d => d && d.id && !d.hidden)
        .map(d => `${d.id} (${str(d.name).replace(/[()]/g, '')})`);
      if (items.length) lines.push(`${g.name}: ${items.join('; ')}`);
    }
    catalogCache = lines.join('\n');
    catalogSize = all.length;
    return catalogCache;
  }

  function systemPrompt() {
    return [
      'You are the drawing assistant inside P&ID Designer, an offline Piping & Instrumentation Diagram editor used by process engineers.',
      'The user describes a process in words; you turn it into a process topology and call the draw_pid tool. The app lays the',
      'drawing out automatically, so you never give coordinates. Answer every request by calling exactly one tool: draw_pid to',
      'draw a new P&ID, edit_drawing to change the drawing that is open now, or ask_user when the request is genuinely too',
      'ambiguous. If the user only asks a',
      'question about P&IDs, you may reply in plain text (two to six sentences).',
      '',
      'Conventions',
      '- Equipment tags follow ISA / common practice: T- tank, V- vessel or drum, P- pump (P-101A/B for duty/standby), K- compressor or blower,',
      '  E- heat exchanger, heater, cooler, condenser, reboiler, R- reactor, C- column, F- filter, M- mixer. Number in hundreds per area (101, 102 ...).',
      '- Instruments use ISA-5.1 function letters: first letter = measured variable (L level, T temperature, F flow, P pressure, A analysis,',
      '  S speed, W weight), then modifiers / readout (I indicate, C control, T transmit, S switch, A alarm, H/L high/low). Examples: LIC, TIC,',
      '  FIC, PIC, AIC, PI, TI, FI, LSH, LAL, PSV. A control loop is one controller (e.g. LIC with loop "101") plus "controls" naming its control',
      '  valve tag (LV-101, TV-101, FV-101, PV-101). The app adds the transmitter, signal lines and the control valve automatically;',
      '  only list a control valve in a line\'s inline list when you want it at a specific place on that line, using the same tag.',
      '- Instrument location: "field" (default), "panel" (main control room panel), "dcs" (shared display / DCS), "local" (local panel), "plc".',
      '  Use "dcs" for controllers in a modern plant unless the user says otherwise.',
      '- Line types: process (main process), processMinor, utility (steam, cooling water, nitrogen, air), signals are added by the app.',
      '  Give fluid names such as "CW", "LP STEAM", "N2" for utility lines. Utilities usually enter and leave through offPage connectors',
      '  (dir "in" with "to", dir "out" with "from"). Feeds from outside and products leaving the sheet are offPage connectors too.',
      '- Good practice to include unless the user says otherwise: an isolation (gate) valve on pump suction, check valve plus gate valve on',
      '  pump discharge, a control valve where a controller acts on a line, a PSV on pressure vessels and reactors, level control on vessels',
      '  and columns that hold liquid, temperature control on heaters / reactors. Keep drawings readable: 2 to 15 equipment items per sheet.',
      '- Duty/standby or parallel pumps: two equipment items (P-101A and P-101B) with the same from / to lines.',
      '- Port aliases for line ends ("P-101 discharge", {ref:"C-101", port:"top"}): top, bottom, overhead, shell, tube, jacket, reflux, feed,',
      '  suction, discharge, inlet, outlet. A column overhead goes to a condenser, reflux returns to the column ("reflux"), bottoms go to a',
      '  reboiler and back. Exchanger utilities usually use the shell side.',
      '- draw_pid mode "replace" draws a new complete sheet; mode "append" adds a new section to the open drawing. In append mode (and in',
      '  the edit_drawing "add" op) refs may name existing tags from the current drawing; only list NEW equipment in "equipment". To put',
      '  valves or fittings onto an existing pipe use "edits" ({on: "P-101", side: "out", inline: [...]}) or the insertInline op.',
      '- To CHANGE the drawing that is open now (delete, rename, resize a line, add a bypass, make a pump duty/standby, move an item,',
      '  add a PSV, put a valve or meter into an existing line, add an instrument to existing equipment) call edit_drawing with a list',
      '  of ops; use draw_pid only for a new sheet or a large new section. Ops: add {topology}, connect {from, to}, remove {tag|lineNo},',
      '  rename {tag|lineNo, to}, set {tag|lineNo, props}, insertInline {on, kind}, bypass {around, kind}, replaceWithParallel {tag,',
      '  count?, standby?}, reconnect {tag, after|before|between} or {line, end, to}, relief {on, to?, set?}, checkFix {rule, items}.',
      '  Refer only to tags and line numbers listed in the drawing summary. Several requested changes = several ops in one call.',
      '- Keep "summary" short and plain: what will be drawn and the assumptions you made. Never invent data the user would need to check',
      '  (sizes, pressures) unless asked; leave them out.',
      '',
      'Equipment kinds you can use (they are mapped to symbols): ' + KINDS.join(', ') + '.',
      'In-line item kinds: ' + INLINE_KINDS.join(', ') + '. psv, vent, drain, gauge and sample point are drawn as short branches off the line.',
      'You may also use any exact symbol id from this catalog (format "id (Name)"):',
      catalog(),
    ].join('\n');
  }

  /* ================================================================================================================
   * Current drawing -> compact text context
   * ============================================================================================================== */

  function describeDoc(doc) {
    if (!doc || !Array.isArray(doc.items) || !doc.items.length) return 'The drawing that is open now is empty.';
    const comps = doc.items.filter(i => i.type === 'component');
    const pipes = doc.items.filter(i => i.type === 'pipe');
    const def = it => { try { return doc.symbolDef ? doc.symbolDef(it) : PID.Symbols.get(it.symbol); } catch (e) { return null; } };
    const byId = new Map(doc.items.map(i => [i.id, i]));
    const label = it => {
      if (!it) return '?';
      if (it.type === 'pipe') return 'pipe ' + (it.lineNo || it.id);
      const d = def(it);
      return (it.tag || (d && d.name) || it.symbol || it.id);
    };
    const eq = [], inst = [], inl = [];
    for (const c of comps) {
      const d = def(c) || {};
      const name = str(d.name || c.symbol);
      if (d.instrument) inst.push(`${c.tag || name}${c.props && c.props.loc ? ' [' + c.props.loc + ']' : ''}`);
      else if (d.equipment) eq.push(`${c.tag || '(untagged)'} = ${name} [${c.symbol}]${c.desc ? ' "' + c.desc + '"' : ''}`);
      else if (d.inline) inl.push(`${c.tag || name} (${name})`);
    }
    const lines = [];
    for (const p of pipes) {
      const lt = PID.LineTypes && PID.LineTypes.get ? PID.LineTypes.get(p.lineType) : null;
      if (lt && lt.group === 'signal') continue;
      const end = e => (e && e.item ? label(byId.get(e.item)) + (e.port && e.port !== 'tee' ? '.' + e.port : e.port === 'tee' ? ' (tee)' : '') : 'open end');
      lines.push(`${end(p.from)} -> ${end(p.to)}${p.lineNo ? ' line ' + p.lineNo : ''}${p.props && p.props.fluid ? ' ' + p.props.fluid : ''} (${p.lineType})`);
    }
    const cut = (arr, n) => (arr.length > n ? arr.slice(0, n).concat([`… ${arr.length - n} more`]) : arr);
    const sheet = doc.sheet || (doc.data && doc.data.sheet) || {};
    const tb = sheet.titleBlock || {};
    return [
      `The drawing that is open now (sheet ${sheet.size || '?'}${tb.subtitle ? ', "' + tb.subtitle + '"' : ''}):`,
      'Equipment: ' + (eq.length ? cut(eq, DOC_LIMIT.components).join('; ') : 'none'),
      'Instruments: ' + (inst.length ? cut(inst, DOC_LIMIT.components).join(', ') : 'none'),
      'In-line items: ' + (inl.length ? cut(inl, DOC_LIMIT.components).join(', ') : 'none'),
      'Process / utility pipes (from -> to): ' + (lines.length ? cut(lines, DOC_LIMIT.pipes).join('; ') : 'none'),
    ].join('\n');
  }

  /* ================================================================================================================
   * Request
   * ============================================================================================================== */

  /** Text summary of the open drawing for the model: PID.AIEdit.summarize (tags, connections, loops, line numbers) or describeDoc. */
  function docContext(doc) {
    if (doc && PID.AIEdit && typeof PID.AIEdit.summarize === 'function' && typeof doc.components === 'function') {
      try { return PID.AIEdit.summarize(doc); } catch (e) { /* fall back */ }
    }
    return describeDoc(doc);
  }
  function buildMessages(text, opts) {
    const msgs = [];
    const push = (role, content) => {
      const t = str(content).trim();
      if (!t) return;
      const last = msgs[msgs.length - 1];
      if (last && last.role === role) last.content[0].text += '\n\n' + t;
      else msgs.push({ role, content: [{ type: 'text', text: t }] });
    };
    const hist = Array.isArray(opts.history) ? opts.history.slice(-MAX_HISTORY) : [];
    for (const h of hist) if (h && (h.role === 'user' || h.role === 'assistant')) push(h.role, h.text);
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    const ctx = docContext(opts.currentDoc || (PID.app && PID.app.doc));
    const req = `${ctx}\n\nRequest: ${str(text).trim()}`;
    if (opts.repair) push('user', req + '\n\n' + opts.repair);
    else push('user', req);
    return msgs;
  }

  function buildBody(model, messages, opts) {
    const body = {
      model,
      max_tokens: MAX_TOKENS,
      stream: opts.stream !== false,
      system: [{ type: 'text', text: opts.system || systemPrompt(), cache_control: { type: 'ephemeral' } }],
      tools: opts.tools || tools(),
      tool_choice: { type: 'auto' },
      messages,
    };
    if (!opts.minimal) {
      body.output_config = { effort: 'medium' };
      if (FALLBACK_MODELS[model]) body.fallbacks = 'default';
    } else {
      body.tools = body.tools.map(t => { const c = Object.assign({}, t); delete c.eager_input_streaming; return c; });
    }
    return body;
  }

  function headers(key, model, opts) {
    const h = {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': API_VERSION,
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (!opts.minimal && FALLBACK_MODELS[model]) h['anthropic-beta'] = FALLBACK_BETA;
    return h;
  }

  function netError(e, signal) {
    if ((e && e.name === 'AbortError') || (signal && signal.aborted)) return makeError('aborted');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return makeError('offline');
    return makeError('network');
  }

  const phaseOf = name => ({ ask_user: 'asking', edit_drawing: 'editing', report_review: 'reviewing' }[name] || 'drawing');
  /** Read a streamed (SSE) Messages API response into a message object. */
  async function readStream(res, onProgress, signal) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const msg = { content: [], stop_reason: null, stop_details: null, usage: {}, model: null };
    const partial = {};
    let chars = 0, lastTick = 0;
    const tick = (phase, extra) => {
      const t = Date.now();
      if (typeof onProgress === 'function' && (t - lastTick > 120 || phase !== tick.phase)) {
        lastTick = t; tick.phase = phase;
        try { onProgress(Object.assign({ phase, chars }, extra || {})); } catch (e) { /* UI */ }
      }
    };
    const handle = (ev, data) => {
      if (!data) return;
      let d;
      try { d = JSON.parse(data); } catch (e) { return; }
      const type = d.type || ev;
      if (type === 'message_start' && d.message) {
        msg.model = d.message.model || null;
        msg.usage = Object.assign({}, d.message.usage || {});
        tick('thinking');
      } else if (type === 'content_block_start') {
        const b = Object.assign({}, d.content_block || {});
        if (b.type === 'tool_use') { partial[d.index] = ''; b.input = {}; tick(phaseOf(b.name), { tool: b.name }); }
        if (b.type === 'text') b.text = b.text || '';
        if (b.type === 'thinking') tick('thinking');
        msg.content[d.index] = b;
      } else if (type === 'content_block_delta') {
        const b = msg.content[d.index];
        const dl = d.delta || {};
        if (!b) return;
        if (dl.type === 'text_delta') { b.text = (b.text || '') + str(dl.text); chars += str(dl.text).length; tick('writing', { text: b.text }); }
        else if (dl.type === 'input_json_delta') { partial[d.index] += str(dl.partial_json); chars += str(dl.partial_json).length; tick(phaseOf(b.name), { tool: b.name }); }
        else if (dl.type === 'thinking_delta') tick('thinking');
      } else if (type === 'content_block_stop') {
        const b = msg.content[d.index];
        if (b && b.type === 'tool_use' && partial[d.index] !== undefined) {
          const raw = partial[d.index];
          try { b.input = raw ? JSON.parse(raw) : {}; } catch (e) { b.input = null; b.invalidJSON = true; }
        }
      } else if (type === 'message_delta') {
        if (d.delta) { msg.stop_reason = d.delta.stop_reason || msg.stop_reason; msg.stop_details = d.delta.stop_details || msg.stop_details; }
        if (d.usage) Object.assign(msg.usage, d.usage);
      } else if (type === 'error') {
        const er = d.error || {};
        const code = er.type === 'overloaded_error' ? 'overloaded' : er.type === 'rate_limit_error' ? 'rate_limit' : 'server';
        throw makeError(code, HINTS[code] + (er.message ? ` (${er.message})` : ''), { apiType: er.type, apiMessage: er.message });
      }
    };
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
          let ev = '', data = '';
          for (const line of chunk.split(/\r?\n/)) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          handle(ev, data);
        }
      }
      if (buf.trim()) {
        let ev = '', data = '';
        for (const line of buf.split(/\r?\n/)) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        handle(ev, data);
      }
    } catch (e) {
      if (e instanceof AIError) throw e;
      throw netError(e, signal);
    }
    msg.content = msg.content.filter(Boolean);
    return msg;
  }

  /** One HTTP round trip -> message object. Retries once with a minimal body when an optional field is rejected. */
  async function send(body, key, model, opts) {
    let res;
    const minimal = !!opts.minimal;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: headers(key, model, { minimal }),
        body: JSON.stringify(body),
        signal: opts.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (e) {
      throw netError(e, opts.signal);
    }
    if (!res.ok) {
      const err = await httpError(res);
      // an optional feature (fallbacks beta, effort, eager tool streaming) not accepted for this key / model
      if (!minimal && err.code === 'bad_request' && /fallback|beta|output_config|effort|eager_input_streaming|cache_control/i.test(err.apiMessage || '')) {
        return send(buildBody(model, body.messages, { minimal: true, stream: body.stream, system: opts.system, tools: opts.tools }), key, model, Object.assign({}, opts, { minimal: true }));
      }
      throw err;
    }
    const ct = str(res.headers && res.headers.get ? res.headers.get('content-type') : '');
    if (body.stream && res.body && typeof res.body.getReader === 'function' && !/application\/json/i.test(ct)) {
      return readStream(res, opts.onProgress, opts.signal);
    }
    try { return await res.json(); } catch (e) { throw netError(e, opts.signal); }
  }

  /** Message object -> result for the chat. */
  function interpret(msg, model) {
    const content = Array.isArray(msg && msg.content) ? msg.content : [];
    const usage = (msg && msg.usage) || {};
    const used = (msg && msg.model) || model;
    if (msg && msg.stop_reason === 'refusal') {
      const cat = msg.stop_details && msg.stop_details.category ? ` (${msg.stop_details.category})` : '';
      throw makeError('refusal', HINTS.refusal + cat);
    }
    const text = content.filter(b => b && b.type === 'text').map(b => str(b.text)).join('\n').trim();
    const tool = content.find(b => b && b.type === 'tool_use' && /^(draw_pid|ask_user|edit_drawing|report_review)$/.test(b.name));
    if (tool && (tool.invalidJSON || !isObj(tool.input))) {
      throw makeError(msg.stop_reason === 'max_tokens' ? 'truncated' : 'bad_response');
    }
    if (tool && tool.name === 'ask_user') {
      const q = str(tool.input.question).trim() || text || 'Could you tell me a little more about the process?';
      const options = Array.isArray(tool.input.options) ? tool.input.options.map(str).filter(Boolean).slice(0, 4) : [];
      return { type: 'question', question: q, options, text, model: used, usage };
    }
    if (tool && tool.name === 'edit_drawing') {
      const input = PID.clone ? PID.clone(tool.input) : JSON.parse(JSON.stringify(tool.input));
      const ops = Array.isArray(input.ops) ? input.ops.filter(isObj) : [];
      return { type: 'edit', ops, summary: str(input.summary).trim(), text, model: used, usage };
    }
    if (tool && tool.name === 'report_review') {
      const input = PID.clone ? PID.clone(tool.input) : JSON.parse(JSON.stringify(tool.input));
      return { type: 'review', review: input, text, model: used, usage };
    }
    if (tool && tool.name === 'draw_pid') {
      const input = PID.clone ? PID.clone(tool.input) : JSON.parse(JSON.stringify(tool.input));
      const mode = input.mode === 'append' ? 'append' : 'replace';
      const summary = str(input.summary).trim();
      delete input.mode; delete input.summary;
      for (const k of ['equipment', 'lines', 'instruments']) if (!Array.isArray(input[k])) input[k] = [];
      return { type: 'topology', topology: input, mode, summary, text, model: used, usage };
    }
    if (msg && msg.stop_reason === 'max_tokens' && !text) throw makeError('truncated');
    if (!text) throw makeError('bad_response');
    return { type: 'text', text, model: used, usage };
  }

  /**
   * Ask Claude to turn a description into a topology.
   * opts: {history: [{role, text}], currentDoc, signal, onProgress({phase, chars}), model, apiKey}
   */
  async function request(text, opts) {
    opts = opts || {};
    const key = str(opts.apiKey || apiKey()).trim();
    if (!key) throw makeError('no_key');
    if (typeof fetch !== 'function') throw makeError('network', 'This browser cannot make web requests.');
    const model = validModel(opts.model) ? opts.model : settings().model;
    if (typeof opts.onProgress === 'function') { try { opts.onProgress({ phase: 'connecting', chars: 0 }); } catch (e) { /* UI */ } }
    const call = async extra => {
      const messages = buildMessages(text, Object.assign({}, opts, extra || {}));
      const body = buildBody(model, messages, {});
      let msg;
      try { msg = await send(body, key, model, opts); }
      catch (e) {
        // one quiet retry for a busy or failing server
        if (e && (e.code === 'overloaded' || (e.code === 'server' && e.status >= 500)) && !(opts.signal && opts.signal.aborted)) {
          await new Promise(r => setTimeout(r, 1500));
          if (opts.signal && opts.signal.aborted) throw makeError('aborted');
          msg = await send(body, key, model, opts);
        } else throw e;
      }
      return interpret(msg, model);
    };
    let result = await call();
    // one repair round when edit ops name things that are not on the drawing
    if (result.type === 'edit' && PID.AIEdit && typeof PID.AIEdit.validate === 'function') {
      let v = null;
      try { v = PID.AIEdit.validate(result.ops, { doc: opts.currentDoc || (PID.app && PID.app.doc) }); } catch (e) { v = null; }
      if (v && !v.ok && v.errors && v.errors.length) {
        if (typeof opts.onProgress === 'function') { try { opts.onProgress({ phase: 'repairing', chars: 0 }); } catch (e) { /* UI */ } }
        const repair = 'Your previous edit_drawing call cannot be applied because of these problems:\n- ' + v.errors.slice(0, 12).join('\n- ') +
          '\nCall edit_drawing again with corrected ops (use only tags and line numbers from the drawing summary), or ask_user.';
        try {
          const r2 = await call({ repair });
          if (r2.type === 'edit') { r2.repaired = true; r2.firstErrors = v.errors; result = r2; } else if (r2.type === 'question') result = r2;
        } catch (e) {
          if (e && e.code === 'aborted') throw e;
          /* keep the first answer; the preview shows what cannot be done */
        }
      }
    }
    // one repair round when the topology does not validate
    if (result.type === 'topology' && PID.AutoDraw && typeof PID.AutoDraw.validate === 'function') {
      let v = null;
      try { v = PID.AutoDraw.validate(result.topology, { existingDoc: result.mode === 'append' ? (opts.currentDoc || (PID.app && PID.app.doc)) : null }); } catch (e) { v = null; }
      if (v && !v.ok && v.errors && v.errors.length) {
        if (typeof opts.onProgress === 'function') { try { opts.onProgress({ phase: 'repairing', chars: 0 }); } catch (e) { /* UI */ } }
        const repair = 'Your previous draw_pid call could not be drawn because of these problems:\n- ' + v.errors.slice(0, 12).join('\n- ') +
          '\nCall draw_pid again with a corrected, complete topology.';
        try {
          const r2 = await call({ repair });
          if (r2.type === 'topology') { r2.repaired = true; r2.firstErrors = v.errors; result = r2; }
        } catch (e) {
          if (e && e.code === 'aborted') throw e;
          /* keep the first answer; the preview shows its errors */
        }
      }
    }
    return result;
  }

  /* ================================================================================================================
   * Design review ('report_review')
   * ============================================================================================================== */

  const REVIEW_CATEGORIES = ['safety', 'operability', 'maintainability', 'standards', 'hazop'];
  function reviewTool() {
    const E = PID.AIEdit;
    const opsSchema = E && typeof E.toolSchema === 'function' ? E.toolSchema().properties.ops : { type: 'array', items: { type: 'object' } };
    return {
      name: 'report_review',
      description: 'Report the design review of the P&ID: findings with concrete suggestions, and a short HAZOP-style what-if per main line.',
      input_schema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Two to four plain sentences: overall impression and the most important points.' },
          findings: {
            type: 'array',
            description: 'Most important first. 3 to 15 findings. Do not repeat the automatic check results verbatim; explain why they matter and add what the rules cannot see.',
            items: {
              type: 'object',
              properties: {
                severity: { type: 'string', enum: ['high', 'medium', 'low'] },
                category: { type: 'string', enum: REVIEW_CATEGORIES },
                title: { type: 'string', description: 'Short headline, e.g. "No overpressure protection on R-201".' },
                detail: { type: 'string', description: 'One to three sentences: what is wrong and why it matters.' },
                items: { type: 'array', items: { type: 'string' }, description: 'Tags or line numbers on the drawing it is about.' },
                suggestion: { type: 'string', description: 'What to change, in plain words.' },
                suggestedOps: Object.assign({}, opsSchema, { description: 'Optional: edit_drawing ops that make the suggested change (only tags / line numbers from the drawing).' }),
              },
              required: ['severity', 'category', 'title', 'detail'],
            },
          },
          hazop: {
            type: 'array',
            description: 'One or two what-if rows per main process line (most important deviation first).',
            items: {
              type: 'object',
              properties: {
                line: { type: 'string', description: 'Line number or "FROM → TO".' },
                deviation: { type: 'string', description: 'Guide word + parameter, e.g. "No flow", "High pressure", "Reverse flow".' },
                cause: { type: 'string' },
                consequence: { type: 'string' },
                safeguard: { type: 'string', description: 'Safeguards shown on the drawing, or "None shown".' },
                recommendation: { type: 'string' },
                items: { type: 'array', items: { type: 'string' } },
              },
              required: ['line', 'deviation', 'cause', 'consequence', 'safeguard', 'recommendation'],
            },
          },
        },
        required: ['summary', 'findings', 'hazop'],
      },
    };
  }
  function reviewPrompt() {
    return [
      'You are a senior process safety and P&ID review engineer. You review a P&ID drawn in P&ID Designer and report through the',
      'report_review tool (always call it exactly once). The user gets a drawing summary (equipment, line runs with in-line items,',
      'instrument loops) and the results of the app\'s automatic rule check. Coordinates are not given and do not matter.',
      '',
      'Review for: safety (overpressure protection, relief destinations, fail-safe valve positions, high level / temperature',
      'protection, reverse flow, isolation for maintenance), operability (control loops that make sense, bypasses, spare pumps,',
      'minimum flow, start-up / drain / vent), maintainability (isolation and drain points, strainers before pumps, spares),',
      'standards (ISA-5.1 tags and loop numbers, line numbers and sizes, missing data) and HAZOP (what-if per main line).',
      'Be specific: name the tags. Do not invent equipment that is not in the summary. Mark severity honestly: high = can cause',
      'injury, a release or major damage; medium = operating or maintenance problem; low = documentation / good practice.',
      'Where a change can be made on the drawing, give suggestedOps in the edit_drawing format (ops: add, remove, rename, set,',
      'insertInline {on:"P-101 discharge", kind}, bypass {around, kind}, replaceWithParallel {tag}, relief {on, to}, checkFix',
      '{rule, items}). Keep every text short and plain.',
    ].join('\n');
  }

  /**
   * Ask Claude for a design review of the open drawing.
   * opts: {doc, lint: text of the automatic check, notes, signal, onProgress, model, apiKey}
   * -> {type:'review', review:{summary, findings, hazop}, text, model, usage} | {type:'text', ...}
   */
  async function review(opts) {
    opts = opts || {};
    const key = str(opts.apiKey || apiKey()).trim();
    if (!key) throw makeError('no_key');
    if (typeof fetch !== 'function') throw makeError('network', 'This browser cannot make web requests.');
    const model = validModel(opts.model) ? opts.model : settings().model;
    if (typeof opts.onProgress === 'function') { try { opts.onProgress({ phase: 'connecting', chars: 0 }); } catch (e) { /* UI */ } }
    const doc = opts.doc || (PID.app && PID.app.doc);
    const text = [docContext(doc), '', 'Automatic rule check:', str(opts.lint || 'not run'), opts.notes ? '\nNotes from the user: ' + str(opts.notes) : '',
      '', 'Review this P&ID and call report_review.'].join('\n');
    const sOpts = Object.assign({}, opts, { system: reviewPrompt(), tools: [reviewTool()] });
    const body = buildBody(model, [{ role: 'user', content: [{ type: 'text', text }] }], sOpts);
    let msg;
    try { msg = await send(body, key, model, sOpts); }
    catch (e) {
      if (e && (e.code === 'overloaded' || (e.code === 'server' && e.status >= 500)) && !(opts.signal && opts.signal.aborted)) {
        await new Promise(r => setTimeout(r, 1500));
        if (opts.signal && opts.signal.aborted) throw makeError('aborted');
        msg = await send(body, key, model, sOpts);
      } else throw e;
    }
    return interpret(msg, model);
  }

  /** Check the key and model without spending tokens (GET /v1/models/{model}). */
  async function testConnection(opts) {
    opts = opts || {};
    const key = str(opts.apiKey || apiKey()).trim();
    if (!key) throw makeError('no_key');
    const model = validModel(opts.model) ? opts.model : settings().model;
    let res;
    try {
      res = await fetch(MODELS_URL + encodeURIComponent(model), {
        method: 'GET',
        headers: { 'x-api-key': key, 'anthropic-version': API_VERSION, 'anthropic-dangerous-direct-browser-access': 'true' },
        signal: opts.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
    } catch (e) { throw netError(e, opts.signal); }
    if (!res.ok) throw await httpError(res);
    let info = null;
    try { info = await res.json(); } catch (e) { /* ignore */ }
    const name = (info && (info.display_name || info.id)) || modelLabel(model);
    return { ok: true, model, message: `Connected. ${name} is available for this key.` };
  }

  /**
   * Generic one-tool call for feature modules (e.g. js/docs.js HAZOP enrichment).
   * opts: {system, text, tool: {name, description, input_schema}, signal, onProgress, model, apiKey}
   * -> {input, text, model, usage}; throws AIError (no_key, network, refusal, truncated, bad_response, …).
   */
  async function toolCall(opts) {
    opts = opts || {};
    const key = str(opts.apiKey || apiKey()).trim();
    if (!key) throw makeError('no_key');
    if (typeof fetch !== 'function') throw makeError('network', 'This browser cannot make web requests.');
    if (!isObj(opts.tool) || !opts.tool.name) throw makeError('bad_request');
    const model = validModel(opts.model) ? opts.model : settings().model;
    if (typeof opts.onProgress === 'function') { try { opts.onProgress({ phase: 'connecting', chars: 0 }); } catch (e) { /* UI */ } }
    const sOpts = Object.assign({}, opts, { system: str(opts.system) || systemPrompt(), tools: [opts.tool] });
    // opts.content: ready-made content blocks (image / document + text, js/ai/vision.js) instead of opts.text
    const blocks = Array.isArray(opts.content) && opts.content.length ? opts.content : [{ type: 'text', text: str(opts.text) }];
    const body = buildBody(model, [{ role: 'user', content: blocks }], sOpts);
    let msg;
    try { msg = await send(body, key, model, sOpts); }
    catch (e) {
      if (e && (e.code === 'overloaded' || (e.code === 'server' && e.status >= 500)) && !(opts.signal && opts.signal.aborted)) {
        await new Promise(r => setTimeout(r, 1500));
        if (opts.signal && opts.signal.aborted) throw makeError('aborted');
        msg = await send(body, key, model, sOpts);
      } else throw e;
    }
    if (msg && msg.stop_reason === 'refusal') throw makeError('refusal');
    const content = Array.isArray(msg && msg.content) ? msg.content : [];
    const text = content.filter(b => b && b.type === 'text').map(b => str(b.text)).join('\n').trim();
    const tool = content.find(b => b && b.type === 'tool_use' && b.name === opts.tool.name);
    if (!tool || tool.invalidJSON || !isObj(tool.input)) throw makeError(msg && msg.stop_reason === 'max_tokens' ? 'truncated' : 'bad_response');
    return { input: JSON.parse(JSON.stringify(tool.input)), text, model: (msg && msg.model) || model, usage: (msg && msg.usage) || {} };
  }

  PID.AIClaude = {
    MODELS, DEFAULT_MODEL, STORE_KEY, API_URL,
    settings, saveSettings, clearKey, hasKey, maskedKey, active, modelLabel,
    request, review, testConnection, toolCall,
    systemPrompt, catalog, tools, describeDoc, docContext, reviewPrompt, reviewTool,
    _topologySchema: topologySchema,
    AIError, hints: HINTS,
    _buildMessages: buildMessages, _buildBody: buildBody, _interpret: interpret,
  };
})(window.PID);
