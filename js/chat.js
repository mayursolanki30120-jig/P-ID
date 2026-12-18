/* P&ID Designer — Assistant chat panel (PID.Chat).
 *
 * Describe a process in words and the app draws the P&ID. Uses Claude (PID.AIClaude) when the user has stored their
 * own API key, otherwise the offline rule parser (PID.AIRules); network failures fall back to the rules and say so.
 * Every reply that can be drawn comes with a preview card (thumbnail, counts, warnings) and Draw / Add to drawing /
 * Discard buttons; applying is one undo step ('AI: draw <title>', PID.AutoDraw.apply).
 *
 * UI: a 4th right-panel tab 'Assistant' (#assistant-panel, created here if index.html has none), command
 * 'tools.assistant' (Ctrl+Shift+A, Alt+A) and 'tools.assistantSettings'. Chat history is kept per project in
 * PID.Store meta ('chat:<projectId>', localStorage fallback) and prompts are written to the activity log.
 *
 * Edit requests on the open drawing ('delete E-202', 'add a bypass around FV-101') come back as PID.AIEdit ops and are
 * shown as edit cards (dry-run preview, sheet highlight, Apply = one undo step). 'Review my P&ID' (tools.review, Alt+R)
 * posts a design review card (PID.AIReview); its suggestions become edit cards through proposeEdit().
 *
 * API: init(); open({focus}); send(text); stop(); clear(); openSettings(); messages(); engine() -> 'claude'|'offline';
 *      review({text, engine}); proposeEdit(ops, {title, origin}); applyEdit(msgOrId); isReviewRequest(text)
 */
(function (PID) {
  'use strict';
  if (!PID) return;
  const UI = PID.UI;

  const MAX_MSGS = 80;
  const SAVE_DELAY = 400;
  const META_PREFIX = 'chat:';
  const LS_PREFIX = 'pid.chat.';

  // icons used by the panel (registered at load time so the toolbar can use them before init)
  if (UI && UI.registerIcon) {
    if (!UI.hasIcon('sparkles')) UI.registerIcon('sparkles', '<path d="M10 3.5l1.7 4.6 4.6 1.7-4.6 1.7L10 16.1l-1.7-4.6-4.6-1.7 4.6-1.7z"/><path d="M18 13.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z"/><path d="M18 3v3M16.5 4.5h3"/>');
    if (!UI.hasIcon('send')) UI.registerIcon('send', '<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.5 18-4-7.5-7.5-4z"/>');
    if (!UI.hasIcon('stop')) UI.registerIcon('stop', '<rect x="6" y="6" width="12" height="12" rx="2"/>');
    if (!UI.hasIcon('key')) UI.registerIcon('key', '<circle cx="7.5" cy="15.5" r="4"/><path d="M10.5 12.5L20 3"/><path d="M16 7l3 3M18.5 4.5l2 2"/>');
    if (!UI.hasIcon('wifi-off')) UI.registerIcon('wifi-off', '<path d="M3 3l18 18"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.8a10 10 0 0 1 4.2-2.4M19 12.8a10 10 0 0 0-3-2"/><path d="M2 9.2a15 15 0 0 1 4.3-2.6M22 9.2A15 15 0 0 0 11 5.1"/><path d="M12 20h.01"/>');
  }

  const st = {
    inited: false, root: null, list: null, input: null, sendBtn: null, pill: null, head: null, chipsEl: null,
    msgs: [], projectId: null, busy: false, abort: null, progress: null, progressTimer: 0, saveTimer: 0,
    previews: new Map(), lastSent: '', loadSeq: 0, freshId: null,
  };
  // extension points for feature modules (js/ai/vision.js, voice.js, templates.js, explain.js):
  //   handlers: [{id, match(text, opts) -> bool, run(text, api, opts) -> Promise, decorate?(userMsg, opts)}]
  //   renderers: [(msg, bubbleEl) => void]  — add parts to a rendered message (user and assistant)
  const hooks = { handlers: [], renderers: [] };

  const str = v => (v === null || v === undefined ? '' : String(v));
  const esc = s => PID.escapeHTML(str(s));
  const now = () => Date.now();
  const uid = () => (PID.uid ? PID.uid('m') : 'm' + Math.random().toString(36).slice(2));
  const doc = () => (PID.app && PID.app.doc) || null;
  const AIC = () => PID.AIClaude || null;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
  const clip = (s, n) => { s = str(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const el = (tag, attrs, ...kids) => UI.el(tag, attrs || {}, ...kids);
  const icon = (name, size) => { const t = document.createElement('template'); t.innerHTML = UI.icon(name, size || 16); return t.content.firstChild; };
  function safe(fn, fb) { try { return fn(); } catch (e) { console.error('[PID.Chat]', e); return fb; } }

  /** 'claude' when a key is stored and offline mode is not forced, else 'offline'. */
  function engine() { const A = AIC(); return A && A.active() ? 'claude' : 'offline'; }
  function engineLabel(eng, model) {
    const A = AIC();
    if ((eng || engine()) === 'claude' && A) return A.modelLabel(model || A.settings().model);
    return 'Offline rules';
  }

  /* ================================================================================================================
   * Markdown-lite (escaped first; **bold**, *italic*, `code`, bullet / numbered lists, paragraphs)
   * ============================================================================================================== */

  function inlineMd(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  }
  function md(text) {
    const lines = str(text).replace(/\r/g, '').split('\n');
    const out = [];
    let list = null, para = [];
    const flushPara = () => { if (para.length) { out.push('<p>' + para.map(inlineMd).join('<br>') + '</p>'); para = []; } };
    const flushList = () => { if (list) { out.push(`<${list.tag}>` + list.items.map(i => '<li>' + inlineMd(i) + '</li>').join('') + `</${list.tag}>`); list = null; } };
    for (const raw of lines) {
      const line = raw.trimEnd();
      const hd = /^\s*#{1,6}\s+(.*)$/.exec(line);
      if (hd) { flushPara(); flushList(); out.push('<p><strong>' + inlineMd(hd[1]) + '</strong></p>'); continue; }
      const b = /^\s*[-*•]\s+(.*)$/.exec(line);
      const n = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (b || n) {
        flushPara();
        const tag = b ? 'ul' : 'ol';
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push((b || n)[1]);
      } else if (!line.trim()) { flushPara(); flushList(); }
      else { flushList(); para.push(line.trim()); }
    }
    flushPara(); flushList();
    return out.join('');
  }

  /* ================================================================================================================
   * Persistence (per project)
   * ============================================================================================================== */

  function currentProjectId() {
    const P = PID.Projects;
    const p = P && typeof P.current === 'function' ? safe(() => P.current(), null) : null;
    return p && p.id ? p.id : null;
  }
  async function loadFor(pid) {
    const seq = ++st.loadSeq;
    let data = null;
    if (pid) {
      const S = PID.Store;
      if (S && typeof S.getMeta === 'function') {
        try { data = await S.getMeta(META_PREFIX + pid); } catch (e) { data = null; }
      }
      if (!data) { try { const s = localStorage.getItem(LS_PREFIX + pid); data = s ? JSON.parse(s) : null; } catch (e) { data = null; } }
    }
    if (seq !== st.loadSeq) return;     // a newer project opened meanwhile
    st.projectId = pid;
    st.msgs = data && Array.isArray(data.msgs) ? data.msgs.filter(m => m && m.id && m.role) : [];
    // a reply that was in flight when the page closed cannot resume
    st.msgs.forEach(m => { if (m.draw && m.draw.status === 'working') m.draw.status = 'pending'; });
    st.previews.clear();
    renderAll();
  }
  function scheduleSave() {
    clearTimeout(st.saveTimer);
    st.saveTimer = setTimeout(saveNow, SAVE_DELAY);
  }
  async function saveNow() {
    clearTimeout(st.saveTimer); st.saveTimer = 0;
    // the chat belongs to the project it was loaded for; before any load only a non-empty chat adopts the open project
    const pid = st.projectId || (st.msgs.length ? currentProjectId() : null);
    if (!pid) return;
    st.projectId = pid;
    if (st.msgs.length > MAX_MSGS) st.msgs = st.msgs.slice(-MAX_MSGS);
    const data = { v: 1, updatedAt: now(), msgs: st.msgs };
    const S = PID.Store;
    let ok = false;
    if (S && typeof S.setMeta === 'function') {
      try { await S.setMeta(META_PREFIX + pid, data); ok = true; } catch (e) { ok = false; }
    }
    if (!ok || (S && S.backend === 'memory')) {
      try { localStorage.setItem(LS_PREFIX + pid, JSON.stringify(data)); } catch (e) { /* full or blocked */ }
    }
  }
  function logActivity(text, data) {
    const H = PID.History;
    if (H && typeof H.log === 'function') safe(() => { const r = H.log('edit', text, data); if (r && r.catch) r.catch(() => {}); });
  }

  /* ================================================================================================================
   * Panel / tab
   * ============================================================================================================== */

  function ensureTab() {
    const tabs = document.getElementById('right-tabs');
    const panel = document.getElementById('right-panel');
    if (!tabs || !panel) return null;
    let btn = tabs.querySelector('[data-tab="assistant"]');
    if (!btn) {
      btn = el('button', {
        type: 'button', class: 'tab tab-assistant', role: 'tab', 'aria-selected': 'false', 'aria-controls': 'assistant-panel',
        dataset: { tab: 'assistant' }, tabindex: '-1', title: 'Assistant (Alt+A)',
      });
      btn.appendChild(icon('sparkles', 13));
      btn.appendChild(el('span', { class: 'tab-assistant-label' }, 'Assistant'));
      tabs.appendChild(btn);
    }
    let pane = document.getElementById('assistant-panel');
    if (!pane) {
      pane = el('div', { id: 'assistant-panel', class: 'tab-pane', role: 'tabpanel', hidden: true });
      panel.appendChild(pane);
    }
    return pane;
  }

  function build() {
    const pane = ensureTab();
    if (!pane) return false;
    pane.classList.add('chat');
    pane.textContent = '';
    st.root = pane;

    // header: engine pill + actions
    st.pill = el('button', { type: 'button', class: 'chat-engine', 'data-tip': 'Assistant settings', 'data-tip-pos': 'bottom-right' });
    st.pill.addEventListener('click', () => openSettings());
    const clearBtn = el('button', { type: 'button', class: 'icon-btn chat-head-btn', 'aria-label': 'Clear conversation', 'data-tip': 'Clear conversation', 'data-tip-pos': 'bottom-left', html: UI.icon('trash', 15) });
    clearBtn.addEventListener('click', () => clear());
    const gearBtn = el('button', { type: 'button', class: 'icon-btn chat-head-btn', 'aria-label': 'Assistant settings', 'data-tip': 'Settings', 'data-tip-pos': 'bottom-left', html: UI.icon('settings', 15) });
    gearBtn.addEventListener('click', () => openSettings());
    const reviewBtn = el('button', { type: 'button', class: 'btn btn-sm btn-ghost chat-review-btn', 'aria-label': 'Review my P&ID', 'data-tip': `Design review (${PID.Commands ? PID.Commands.format('Alt+R') : 'Alt+R'})`, 'data-tip-pos': 'bottom-left' },
      icon(UI.hasIcon('clipboard-check') ? 'clipboard-check' : 'check-circle', 14), el('span', {}, 'Review'));
    reviewBtn.addEventListener('click', () => review());
    st.reviewBtn = reviewBtn;
    st.head = el('div', { class: 'chat-head' }, st.pill, el('div', { class: 'spacer' }), reviewBtn, clearBtn, gearBtn);

    st.list = el('div', { class: 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });

    // composer
    st.input = el('textarea', {
      class: 'input chat-input', rows: '1', placeholder: 'Describe a process…',
      'aria-label': 'Message the assistant', spellcheck: 'true', autocomplete: 'off',
    });
    st.input.addEventListener('input', () => { autosize(); updateSend(); });
    st.input.addEventListener('keydown', onInputKey);
    st.sendBtn = el('button', { type: 'button', class: 'btn btn-primary chat-send', 'aria-label': 'Send' });
    st.sendBtn.addEventListener('mousedown', e => e.preventDefault());
    st.sendBtn.addEventListener('click', () => { if (st.busy) stop(); else submit(); });
    const compose = el('div', { class: 'chat-compose' }, st.input, st.sendBtn);
    const foot = el('div', { class: 'chat-foot' },
      el('span', { class: 'chat-foot-hint' }, el('kbd', {}, 'Enter'), ' to send · ', el('kbd', {}, 'Shift+Enter'), ' new line'));
    st.footNote = el('span', { class: 'chat-foot-note' });
    foot.appendChild(st.footNote);

    pane.appendChild(st.head);
    pane.appendChild(st.list);
    pane.appendChild(el('div', { class: 'chat-bottom' }, compose, foot));
    st.compose = compose; st.foot = foot;
    PID.bus.emit('chat:build', { root: pane, compose, foot, head: st.head, input: st.input });  // composer tools (voice, attachments)
    updateEngine();
    updateSend();
    renderAll();
    return true;
  }

  function autosize() {
    const t = st.input;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(160, Math.max(34, t.scrollHeight + 2)) + 'px';
  }
  function updateSend() {
    if (!st.sendBtn) return;
    st.sendBtn.innerHTML = st.busy ? UI.icon('stop', 15) : UI.icon('send', 15);
    st.sendBtn.setAttribute('aria-label', st.busy ? 'Stop' : 'Send');
    st.sendBtn.setAttribute('data-tip', st.busy ? 'Stop (Esc)' : 'Send (Enter)');
    st.sendBtn.setAttribute('data-tip-pos', 'top-left');
    st.sendBtn.classList.toggle('busy', st.busy);
    st.sendBtn.disabled = !st.busy && !str(st.input && st.input.value).trim();
  }
  function updateEngine() {
    if (!st.pill) return;
    const eng = engine();
    const A = AIC();
    st.pill.textContent = '';
    st.pill.classList.toggle('claude', eng === 'claude');
    st.pill.appendChild(el('span', { class: 'chat-engine-dot' }));
    st.pill.appendChild(el('span', { class: 'chat-engine-label' }, engineLabel(eng)));
    st.pill.appendChild(icon('chevron-down', 12));
    const why = eng === 'claude' ? 'Uses the Claude API with your key' :
      (A && A.hasKey() ? 'Offline mode is on (key stored)' : 'No API key — using the offline rules');
    st.pill.setAttribute('data-tip', why);
    if (st.footNote) st.footNote.textContent = eng === 'claude' ? 'Claude API' : 'Runs offline';
  }
  function onInputKey(e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.altKey) {
      e.preventDefault();
      if (!st.busy) submit();
    } else if (e.key === 'Escape') {
      if (st.busy) { e.preventDefault(); e.stopPropagation(); stop(); }
    } else if (e.key === 'ArrowUp' && !st.input.value && st.lastSent) {
      e.preventDefault();
      st.input.value = st.lastSent;
      autosize(); updateSend();
    }
  }
  function submit() {
    const text = str(st.input.value).trim();
    if (!text || st.busy) return;
    st.input.value = '';
    autosize();
    send(text);
  }

  /** Show the Assistant tab and focus the input. */
  function open(opts) {
    if (!st.inited) init();
    PID.bus.emit('panel:show', 'assistant');
    if (!opts || opts.focus !== false) {
      requestAnimationFrame(() => { if (st.input && !st.input.disabled) { try { st.input.focus({ preventScroll: true }); } catch (e) { st.input.focus(); } } });
    }
    return true;
  }

  /* ================================================================================================================
   * Rendering
   * ============================================================================================================== */

  function renderAll() {
    if (!st.list) return;
    st.list.textContent = '';
    if (!st.msgs.length) st.list.appendChild(emptyState());
    for (const m of st.msgs) st.list.appendChild(renderMsg(m));
    if (st.busy && st.progress) st.list.appendChild(st.progress.el);
    scrollToEnd(true);
  }
  function scrollToEnd(force) {
    const L = st.list;
    if (!L) return;
    const near = L.scrollHeight - L.scrollTop - L.clientHeight < 140;
    if (force || near) requestAnimationFrame(() => { L.scrollTop = L.scrollHeight; });
  }
  /** Scroll a new message into view: to the end, or to its top when it is taller than the list (a review card). */
  function revealMsg(node) {
    const L = st.list;
    if (!L) return;
    requestAnimationFrame(() => {
      const end = L.scrollHeight - L.clientHeight;
      if (!node.isConnected || node.offsetHeight <= L.clientHeight * 0.85) { L.scrollTop = L.scrollHeight; return; }
      const top = node.getBoundingClientRect().top - L.getBoundingClientRect().top + L.scrollTop - 8;
      L.scrollTop = Math.max(0, Math.min(top, end));
    });
  }
  function appendMsg(m) {
    st.msgs.push(m);
    if (st.list) {
      const empty = st.list.querySelector('.chat-empty');
      if (empty) empty.remove();
      const node = renderMsg(m);
      if (st.progress && st.progress.el.parentNode === st.list) st.list.insertBefore(node, st.progress.el);
      else st.list.appendChild(node);
      revealMsg(node);
    }
    scheduleSave();
    PID.bus.emit('chat:message', m);
    return m;
  }
  function extRender(m, b) {
    for (const fn of hooks.renderers) if (typeof fn === 'function') safe(() => fn(m, b));
  }
  function rerender(m) {
    if (!st.list) return;
    const old = st.list.querySelector(`[data-msg="${m.id}"]`);
    const node = renderMsg(m);
    if (old) old.replaceWith(node); else st.list.appendChild(node);
  }

  function examples() {
    const R = PID.AIRules;
    const list = R && Array.isArray(R.examples) && R.examples.length ? R.examples.slice(0, 5) : [
      'Feed tank T-101 -> pump P-101 -> heater E-101 -> reactor R-101 -> product cooler E-102 -> product',
      'Add level control on T-101',
    ];
    return list;
  }
  function chips(list, onPick) {
    const wrap = el('div', { class: 'chat-chips' });
    for (const ex of list) {
      const c = el('button', { type: 'button', class: 'chat-chip', title: ex }, clip(ex, 64));
      c.addEventListener('click', () => onPick(ex));
      wrap.appendChild(c);
    }
    return wrap;
  }
  function pickExample(ex) {
    if (st.busy) return;
    st.input.value = ex;
    autosize(); updateSend();
    try { st.input.focus({ preventScroll: true }); } catch (e) { st.input.focus(); }
  }

  function emptyState() {
    const eng = engine();
    const box = el('div', { class: 'chat-empty' });
    const badge = el('div', { class: 'chat-empty-icon' });
    badge.appendChild(icon('sparkles', 22));
    box.appendChild(badge);
    box.appendChild(el('div', { class: 'chat-empty-title' }, 'Describe a process, get a P&ID'));
    box.appendChild(el('div', { class: 'chat-empty-text', html: eng === 'claude'
      ? 'Write in plain words what the plant does. <strong>' + esc(engineLabel(eng)) + '</strong> turns it into equipment, lines and control loops, and you preview it before anything is drawn.'
      : 'Write the process as a chain of equipment and name the instruments you want:' }));
    if (eng !== 'claude') {
      box.appendChild(el('div', { class: 'chat-empty-example' },
        el('div', {}, 'tank T-101 -> pump P-101 -> heat exchanger E-101'), el('div', {}, 'add level control on T-101')));
      box.appendChild(el('div', { class: 'chat-empty-text' }, 'With a Claude API key you can describe the process in your own words.'));
    }
    box.appendChild(el('div', { class: 'chat-empty-sub' }, 'Try an example'));
    const d = doc();
    const ex = examples();
    if (d && d.items.some(i => i.type === 'component' && i.tag)) {
      // a drawing is open: offer a review and an edit command on one of its own tags
      const tags = d.components().map(c => c.tag).filter(Boolean);
      const pump = tags.find(t => /^P-?\d+$/.test(t)), cv = tags.find(t => /^[FLTP]V-?\d/.test(t));
      ex.unshift('Review my P&ID');
      if (cv) ex.splice(2, 0, `Add a bypass with a globe valve around ${cv}`);
      else if (pump) ex.splice(2, 0, `Make ${pump} duty/standby`);
    }
    box.appendChild(chips(ex.slice(0, 6), pickExample));
    if (eng !== 'claude') {
      const b = el('button', { type: 'button', class: 'btn btn-sm btn-ghost chat-empty-key' }, icon('key', 14), 'Add a Claude API key…');
      b.addEventListener('click', () => openSettings());
      box.appendChild(b);
    }
    return box;
  }

  function timeText(t) {
    const d = new Date(t);
    const pad = n => String(n).padStart(2, '0');
    const today = new Date();
    const same = d.toDateString() === today.toDateString();
    return (same ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ' ') + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function renderMsg(m) {
    const row = el('div', { class: `chat-msg ${m.role} kind-${m.kind || 'text'}`, dataset: { msg: m.id } });
    if (m.role === 'user') {
      const b = el('div', { class: 'chat-bubble' });
      b.appendChild(el('div', { class: 'chat-text' }, ...str(m.text).split('\n').flatMap((l, i) => (i ? [el('br'), l] : [l]))));
      extRender(m, b);
      row.appendChild(b);
      row.appendChild(el('div', { class: 'chat-meta' }, timeText(m.time)));
      return row;
    }
    const av = el('div', { class: 'chat-avatar' + (m.engine === 'claude' ? ' claude' : '') });
    av.appendChild(icon(m.kind === 'error' ? 'alert' : m.kind === 'note' ? (m.noteIcon || 'info') : 'sparkles', 14));
    const body = el('div', { class: 'chat-body' });
    if (m.kind === 'note') {
      row.classList.add('note');
      body.appendChild(el('div', { class: 'chat-note', html: md(m.text) }));
      row.appendChild(av); row.appendChild(body);
      return row;
    }
    const b = el('div', { class: 'chat-bubble' });
    if (m.text) b.appendChild(el('div', { class: 'chat-text md', html: md(m.text) }));
    if (m.kind === 'error' && m.error) b.appendChild(errorActions(m));
    if (m.kind === 'question' && m.question && m.question.options && m.question.options.length) {
      b.appendChild(chips(m.question.options, opt => { if (!st.busy) send(opt); }));
    }
    if (m.kind === 'draw' && m.draw) b.appendChild(drawCard(m));
    if (m.kind === 'edit' && m.edit) b.appendChild(editCard(m));
    if (m.kind === 'review' && m.review) b.appendChild(reviewCard(m));
    if (m.kind === 'help') b.appendChild(chips(examples(), pickExample));
    extRender(m, b);
    if (b.childNodes.length) body.appendChild(b);
    const meta = [timeText(m.time)];
    if (m.engine) meta.push(m.engine === 'claude' ? engineLabel('claude', m.model) : 'Offline rules');
    body.appendChild(el('div', { class: 'chat-meta' }, meta.join(' · ')));
    row.appendChild(av);
    row.appendChild(body);
    return row;
  }

  function errorActions(m) {
    const wrap = el('div', { class: 'chat-actions' });
    const code = m.error.code;
    const add = (label, ic, fn, primary) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm' + (primary ? ' btn-primary' : '') }, ic ? icon(ic, 13) : null, label);
      b.addEventListener('click', fn);
      wrap.appendChild(b);
    };
    if (/^(auth|no_key|not_found|permission|billing)$/.test(code)) add('Open settings', 'settings', () => openSettings(), true);
    if (m.error.prompt && code !== 'refusal') {
      const again = o => (m.error.review ? review(Object.assign({ text: m.error.prompt }, o)) : send(m.error.prompt, o));
      if (!/^(auth|no_key|billing)$/.test(code)) add('Retry', 'refresh', () => { if (!st.busy) again({ retry: true }); }, !/^(not_found|permission)$/.test(code));
      add(m.error.review ? 'Offline review' : 'Use offline rules', 'wifi-off', () => { if (!st.busy) again({ retry: true, engine: 'offline' }); });
    }
    return wrap;
  }

  /* ------------------------------------------------ draw card ------------------------------------------------- */

  function titleOf(m) {
    const t = m.draw && m.draw.topology ? str(m.draw.topology.title).trim() : '';
    return t || (m.draw && m.draw.mode === 'append' ? 'Changes to the drawing' : 'New drawing');
  }
  function commitLabel(m, res) {
    return 'AI: draw ' + ((res && res.title) || (m.draw.topology && m.draw.topology.title) || 'process');
  }

  /** Lay out once for the preview (no changes to the drawing); cached per message. */
  function preview(m) {
    const cached = st.previews.get(m.id);
    if (cached) return cached;
    const AD = PID.AutoDraw;
    let p;
    if (!AD) p = { ok: false, errors: ['The auto-draw engine is not loaded.'], warnings: [] };
    else {
      const d = doc();
      p = safe(() => AD.layout(m.draw.topology, { mode: m.draw.mode, existingDoc: m.draw.mode === 'append' ? d : null }), null) ||
        { ok: false, errors: ['The drawing could not be laid out.'], warnings: [] };
      if (p.ok) p.svg = safe(() => thumbnail(m, p, d), '');
    }
    st.previews.set(m.id, p);
    return p;
  }
  function previewDoc(m, p, d) {
    const silent = m.draw.mode === 'append' && d
      ? new PID.Doc(d.toJSON(), { silent: true })
      : new PID.Doc(PID.Model.defaultDoc(), { silent: true });
    if (p.sheet) silent.setSheet(p.sheet);
    const added = silent.add(PID.clone(p.items)) || [];
    if (p.updates && p.updates.length) silent.updateMany(p.updates);
    return { silent, added };
  }
  function thumbnail(m, p, d, big) {
    const E = PID.Export;
    if (!E || typeof E.svgString !== 'function') return '';
    const { silent, added } = previewDoc(m, p, d);
    const opts = { thumbnail: true, maxWidth: big ? 1400 : 560, maxHeight: big ? 900 : 360, background: '#ffffff' };
    if (!big) {
      // crop to the new equipment / instruments (feed and product connectors sit at the far sheet edges)
      const boxOf = list => {
        let box = null;
        for (const it of list) {
          const b = safe(() => silent.itemBounds(it.id), null);
          if (b) box = box ? PID.Geom.unionBox(box, b) : b;
        }
        return box;
      };
      const core = added.filter(it => {
        if (it.type !== 'component') return false;
        const def = safe(() => silent.symbolDef(it), null);
        return !(def && def.category === 'Connectors & Labels');
      });
      const box = (core.length ? boxOf(core) : null) || boxOf(added);
      if (box) { const pad = m.draw.mode === 'append' ? 80 : 30; opts.area = { x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad }; }
      else opts.area = 'drawing';
    }
    return E.svgString(silent, opts);
  }

  function statCell(n, label) {
    return el('div', { class: 'chat-stat' }, el('div', { class: 'chat-stat-n' }, String(n || 0)), el('div', { class: 'chat-stat-l' }, label));
  }
  function details(label, items, cls) {
    const d = el('details', { class: 'chat-details ' + (cls || '') });
    d.appendChild(el('summary', {}, label));
    const ul = el('ul');
    for (const it of items) ul.appendChild(el('li', {}, str(it)));
    d.appendChild(ul);
    return d;
  }

  /** Where the card's commit is in the undo history: 'current' | 'past' | 'undone' | null. */
  function historyState(m) {
    const D = m.draw || m.edit;
    const H = PID.History;
    if (!D || !H || typeof H.entries !== 'function' || !D.label) return null;
    const ents = safe(() => H.entries(), []);
    for (let i = ents.length - 1; i >= 0; i--) {
      const e = ents[i];
      if (e.label !== D.label || (D.appliedAt && e.time < D.appliedAt - 2000)) continue;
      return e.current ? 'current' : e.future ? 'undone' : 'past';
    }
    return null;
  }

  function drawCard(m) {
    const D = m.draw;
    const card = el('div', { class: 'chat-card status-' + D.status });
    const head = el('div', { class: 'chat-card-head' });
    head.appendChild(icon(D.mode === 'append' ? 'plus' : 'file-plus', 15));
    const badges = el('div', { class: 'chat-card-badges' },
      el('span', { class: 'badge ' + (D.mode === 'append' ? 'badge-accent' : 'badge-outline') }, D.mode === 'append' ? 'Adds to drawing' : 'New sheet'));
    if (D.repaired) badges.appendChild(el('span', { class: 'badge', title: 'Claude corrected its first plan automatically' }, 'Corrected'));
    head.appendChild(el('div', { class: 'chat-card-headtext' }, el('div', { class: 'chat-card-title', title: titleOf(m) }, titleOf(m)), badges));
    card.appendChild(head);

    const hs = D.status === 'drawn' || D.status === 'added' ? historyState(m) : null;
    const undone = hs === 'undone';
    const pending = D.status === 'pending' || D.status === 'failed' || undone;

    // preview (only while it can still be drawn; drawn / discarded cards stay compact)
    const thumb = el('button', { type: 'button', class: 'chat-thumb', 'aria-label': 'Enlarge preview', 'data-tip': 'Enlarge preview' });
    const statsRow = el('div', { class: 'chat-stats' });
    const extra = el('div', { class: 'chat-card-extra' });
    const fill = p => {
      if (!p.ok) {
        thumb.remove();
        statsRow.remove();
        extra.appendChild(details(`Cannot draw: ${plural(p.errors.length, 'problem')}`, p.errors, 'danger open'));
        const dd = extra.querySelector('details'); if (dd) dd.open = true;
        return false;
      }
      const r = p.report || {};
      thumb.innerHTML = p.svg || '';
      if (!p.svg) thumb.remove();
      statsRow.append(statCell(r.equipment, 'Equip.'), statCell(r.lines, 'Lines'), statCell(r.instruments, 'Instr.'), statCell(r.inline, 'In-line'));
      if (r.sheet) badges.appendChild(el('span', { class: 'badge', title: 'Sheet size' }, r.sheet));
      const warns = p.warnings || [];
      if (warns.length) extra.appendChild(details(plural(warns.length, 'warning'), warns, 'warn'));
      return true;
    };
    if (pending) {
      card.appendChild(thumb);
      card.appendChild(statsRow);
      thumb.classList.add('loading');
      thumb.addEventListener('click', () => enlarge(m));
      const cached = st.previews.get(m.id);
      if (cached) { thumb.classList.remove('loading'); if (!fill(cached)) setActionsEnabled(card, false); }
      else {
        setTimeout(() => {
          const p = preview(m);
          thumb.classList.remove('loading');
          if (!fill(p)) setActionsEnabled(card, false);
        }, 30);
      }
    } else if (D.report) {
      const r = D.report;
      statsRow.append(statCell(r.equipment, 'Equip.'), statCell(r.lines, 'Lines'), statCell(r.instruments, 'Instr.'), statCell(r.inline, 'In-line'));
      card.appendChild(statsRow);
      if (D.warnings && D.warnings.length) extra.appendChild(details(plural(D.warnings.length, 'warning'), D.warnings, 'warn'));
    }
    if (D.unrecognised && D.unrecognised.length) extra.appendChild(details(`Not understood (${D.unrecognised.length})`, D.unrecognised, 'warn'));
    if (D.understood && D.understood.length) extra.appendChild(details(`Understood (${D.understood.length})`, D.understood, ''));
    if (D.errors && D.errors.length && D.status === 'failed') extra.appendChild(details(`Could not draw (${D.errors.length})`, D.errors, 'danger'));
    card.appendChild(extra);

    const actions = el('div', { class: 'chat-card-actions' });
    const btn = (label, ic, cls, fn, tip) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm ' + (cls || ''), 'data-tip': tip || null, 'data-tip-pos': 'top' }, ic ? icon(ic, 13) : null, label);
      b.addEventListener('click', fn);
      actions.appendChild(b);
      return b;
    };
    const hasItems = !!(doc() && doc().items.length);
    if (pending) {
      if (D.mode === 'append') {
        btn('Add to drawing', 'plus', 'btn-primary', () => applyDraw(m, 'append'), 'Adds to the open drawing (one undo step)');
        if (D.topology && D.topology.equipment && D.topology.equipment.length > 1 && !D.topology.edits) btn('New sheet', 'file-plus', '', () => applyDraw(m, 'replace'), 'Replaces the drawing (undo with Ctrl+Z)');
      } else {
        btn(hasItems ? 'Draw (replace)' : 'Draw', 'check', 'btn-primary', () => applyDraw(m, 'replace'), hasItems ? 'Replaces the current drawing (undo with Ctrl+Z)' : 'Draws on the empty sheet');
        if (hasItems) btn('Add to drawing', 'plus', '', () => applyDraw(m, 'append'), 'Keeps the drawing and adds this beside it');
      }
      btn('Discard', 'x', 'btn-ghost', () => discard(m));
    }
    card.appendChild(actions);

    // status line
    const status = el('div', { class: 'chat-card-status' });
    if (undone) {
      status.appendChild(icon('undo', 13));
      status.appendChild(el('span', {}, 'Undone. You can draw it again.'));
    } else if (D.status === 'drawn' || D.status === 'added') {
      status.appendChild(icon('check-circle', 13));
      status.appendChild(el('span', {}, D.status === 'drawn' ? 'Drawn on the sheet' : 'Added to the drawing'));
      if (hs === 'current') {
        const u = el('button', { type: 'button', class: 'chat-link' }, 'Undo');
        u.addEventListener('click', () => { if (PID.History && historyState(m) === 'current') { PID.History.undo(); } });
        status.appendChild(u);
      }
    } else if (D.status === 'discarded') {
      status.appendChild(icon('x-circle', 13));
      status.appendChild(el('span', {}, 'Discarded'));
      const r = el('button', { type: 'button', class: 'chat-link' }, 'Show again');
      r.addEventListener('click', () => { D.status = 'pending'; rerender(m); scheduleSave(); });
      status.appendChild(r);
    }
    if (status.childNodes.length) card.appendChild(status);
    return card;
  }
  function setActionsEnabled(card, on) {
    card.querySelectorAll('.chat-card-actions .btn:not(.btn-ghost)').forEach(b => { b.disabled = !on; });
  }

  function enlarge(m) {
    const p = preview(m);
    if (!p || !p.ok) return;
    const holder = el('div', { class: 'chat-preview-big' });
    holder.innerHTML = safe(() => thumbnail(m, p, doc(), true), '') || '';
    const r = p.report || {};
    const D = m.draw;
    const buttons = [{ label: 'Close' }];
    if (D.status === 'pending' || historyState(m) === 'undone') {
      buttons.unshift({ label: D.mode === 'append' ? 'Add to drawing' : 'Draw', primary: true, onClick: () => { applyDraw(m, D.mode); } });
    }
    UI.modal({
      title: `Preview — ${titleOf(m)}`,
      body: el('div', {}, holder, el('div', { class: 'chat-preview-cap' }, r.text || '')),
      width: 1000, className: 'chat-preview-modal', buttons,
    });
  }

  /* ------------------------------------------------ edit card ------------------------------------------------- */

  const AIE = () => PID.AIEdit || null;
  const editPending = m => m.edit && (m.edit.status === 'pending' || m.edit.status === 'failed' || ((m.edit.status === 'applied') && historyState(m) === 'undone'));

  /** Dry run of the card's ops on the open drawing (restored afterwards); cached per message. */
  function editPreview(m) {
    const cached = st.previews.get(m.id);
    if (cached) return cached;
    const A = AIE();
    let p = A ? safe(() => A.preview(m.edit.ops), null) : null;
    if (!p) p = { ok: false, changes: [], errors: [A ? 'The changes could not be previewed.' : 'The edit engine is not loaded.'], warnings: [], diff: { added: [], removed: [], modified: [] } };
    if (p.ok && p.after) p.svg = safe(() => editThumb(p), '');
    st.previews.set(m.id, p);
    return p;
  }
  function editThumb(p) {
    const E = PID.Export;
    if (!E || typeof E.svgString !== 'function' || !p.box) return '';
    const silent = new PID.Doc(PID.clone(p.after), { silent: true });
    const b = p.box;
    const pad = Math.max(50, 0.25 * Math.max(b.w, b.h));
    return E.svgString(silent, { thumbnail: true, maxWidth: 560, maxHeight: 300, background: '#ffffff', area: { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad } });
  }
  const CHANGE_ICON = { add: 'plus', remove: 'minus', modify: 'edit' };
  function changeList(changes) {
    const ul = el('ul', { class: 'chat-changes' });
    for (const c of changes) {
      const li = el('li', { class: 'chat-change ' + (c.ok ? 'k-' + (c.kind || 'modify') : 'failed') });
      li.appendChild(el('span', { class: 'chat-change-ic' }, icon(c.ok ? CHANGE_ICON[c.kind] || 'edit' : 'x', 11)));
      const t = el('div', { class: 'chat-change-text' }, el('div', {}, c.text));
      if (!c.ok && c.error) t.appendChild(el('div', { class: 'chat-change-err' }, c.error));
      li.appendChild(t);
      ul.appendChild(li);
    }
    return ul;
  }

  function editCard(m) {
    const D = m.edit;
    const hs = D.status === 'applied' ? historyState(m) : null;
    const undone = hs === 'undone';
    const pending = D.status === 'pending' || D.status === 'failed' || undone;
    const card = el('div', { class: 'chat-card chat-edit-card status-' + (undone ? 'pending' : D.status) });
    const n = (D.ops || []).length;
    const head = el('div', { class: 'chat-card-head' });
    head.appendChild(icon('edit', 15));
    const badges = el('div', { class: 'chat-card-badges' }, el('span', { class: 'badge badge-accent' }, 'Edits drawing'), el('span', { class: 'badge' }, plural(n, 'change')));
    if (D.repaired) badges.appendChild(el('span', { class: 'badge', title: 'Claude corrected its first plan automatically' }, 'Corrected'));
    if (D.origin === 'review') badges.appendChild(el('span', { class: 'badge badge-outline' }, 'From review'));
    const title = D.title || 'Changes to the drawing';
    head.appendChild(el('div', { class: 'chat-card-headtext' }, el('div', { class: 'chat-card-title', title }, title), badges));
    card.appendChild(head);
    const extra = el('div', { class: 'chat-card-extra' });
    const actions = el('div', { class: 'chat-card-actions' });
    const btn = (label, ic, cls, fn, tip) => {
      const b = el('button', { type: 'button', class: 'btn btn-sm ' + (cls || ''), 'data-tip': tip || null, 'data-tip-pos': 'top' }, ic ? icon(ic, 13) : null, label);
      b.addEventListener('click', fn);
      actions.appendChild(b);
      return b;
    };

    if (pending) {
      const thumb = el('button', { type: 'button', class: 'chat-thumb loading', 'aria-label': 'Show the changes on the sheet', 'data-tip': 'Show on the sheet' });
      const listHolder = el('div', { class: 'chat-changes-wrap' });
      card.appendChild(thumb);
      card.appendChild(listHolder);
      const apply = btn(undone ? 'Apply again' : 'Apply', 'check', 'btn-primary', () => applyEdit(m), 'Applies all changes as one undo step');
      apply.disabled = true;
      const showB = btn('Show', 'crosshair', '', () => showEdit(m, true), 'Highlight the changes on the sheet');
      btn('Discard', 'x', 'btn-ghost', () => discardEdit(m));
      const fill = p => {
        thumb.classList.remove('loading');
        if (p.svg) thumb.innerHTML = p.svg; else thumb.remove();
        listHolder.textContent = '';
        listHolder.appendChild(changeList(p.changes && p.changes.length ? p.changes : (p.errors || []).map(e => ({ ok: false, text: 'Change', error: e }))));
        const okN = (p.changes || []).filter(c => c.ok).length;
        apply.disabled = !p.ok;
        showB.disabled = !p.ok;
        if (p.ok && okN < (p.changes || []).length) apply.lastChild.textContent = `Apply ${okN} of ${p.changes.length}`;
        if (p.warnings && p.warnings.length) extra.appendChild(details(plural(p.warnings.length, 'warning'), p.warnings, 'warn'));
        if (!p.ok) extra.appendChild(el('div', { class: 'chat-edit-none' }, icon('alert', 13), el('span', {}, 'None of the changes can be made on this drawing.')));
        if (st.freshId === m.id && p.ok) { st.freshId = null; showEdit(m, 'auto'); }
      };
      thumb.addEventListener('click', () => showEdit(m, true));
      card.addEventListener('mouseenter', () => { const p = st.previews.get(m.id); if (p && p.ok && AIE()) AIE().highlight(p, { zoom: false, timeout: 4000 }); });
      card.addEventListener('mouseleave', () => { if (AIE()) AIE().clearHighlight(); });
      const cached = st.previews.get(m.id);
      const recent = st.msgs.indexOf(m) >= st.msgs.length - 6;
      if (cached) fill(cached);
      else if (recent || undone) setTimeout(() => { if (card.isConnected || st.msgs.indexOf(m) >= 0) fill(editPreview(m)); }, 30);
      else {
        thumb.remove();
        const b = el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, icon('eye', 13), 'Preview the changes');
        b.addEventListener('click', () => { b.remove(); card.insertBefore(thumb, listHolder); thumb.classList.add('loading'); setTimeout(() => fill(editPreview(m)), 30); });
        listHolder.appendChild(b);
      }
    } else if (D.result) {
      card.appendChild(changeList(D.result.changes || []));
      if (D.result.warnings && D.result.warnings.length) extra.appendChild(details(plural(D.result.warnings.length, 'warning'), D.result.warnings, 'warn'));
    }
    if (D.unrecognised && D.unrecognised.length) extra.appendChild(details(`Not understood (${D.unrecognised.length})`, D.unrecognised, 'warn'));
    if (D.understood && D.understood.length) extra.appendChild(details(`Understood (${D.understood.length})`, D.understood, ''));
    if (D.errors && D.errors.length && D.status === 'failed') extra.appendChild(details(`Could not apply (${D.errors.length})`, D.errors, 'danger'));
    card.appendChild(extra);
    card.appendChild(actions);

    const status = el('div', { class: 'chat-card-status' });
    if (undone) {
      status.appendChild(icon('undo', 13));
      status.appendChild(el('span', {}, 'Undone. You can apply it again.'));
    } else if (D.status === 'applied') {
      status.appendChild(icon('check-circle', 13));
      status.appendChild(el('span', {}, 'Applied to the drawing'));
      if (hs === 'current') {
        const u = el('button', { type: 'button', class: 'chat-link' }, 'Undo');
        u.addEventListener('click', () => { if (PID.History && historyState(m) === 'current') PID.History.undo(); });
        status.appendChild(u);
      }
    } else if (D.status === 'discarded') {
      status.appendChild(icon('x-circle', 13));
      status.appendChild(el('span', {}, 'Discarded'));
      const r = el('button', { type: 'button', class: 'chat-link' }, 'Show again');
      r.addEventListener('click', () => { D.status = 'pending'; st.previews.delete(m.id); rerender(m); scheduleSave(); });
      status.appendChild(r);
    }
    if (status.childNodes.length) card.appendChild(status);
    return card;
  }

  /** Highlight the card's changes on the sheet (and zoom to them). */
  function showEdit(m, zoom) {
    const A = AIE();
    if (!A) return;
    const p = editPreview(m);
    if (!p || !p.ok) { if (zoom !== 'auto') UI.toast('There is nothing to show on the sheet.', { type: 'warn' }); return; }
    if (PID.View3D && PID.View3D.isActive && PID.View3D.isActive()) {
      // the automatic highlight of a fresh card must not throw the user out of the 3D view; Show / the thumbnail do
      if (zoom === 'auto') return;
      safe(() => PID.View3D.hide());
    }
    A.highlight(p, { zoom: zoom === true ? 'force' : !!zoom, timeout: zoom === true ? 7000 : 5000 });
  }

  function applyEdit(m) {
    const A = AIE();
    if (!A || !doc()) { UI.toast('The edit engine is not available.', { type: 'error' }); return false; }
    A.clearHighlight();
    let res;
    try { res = A.apply(m.edit.ops); }
    catch (e) { console.error('[PID.Chat] edit failed:', e); res = { applied: false, errors: ['The changes could not be made: ' + (e && e.message || e)] }; }
    const E = m.edit;
    if (!res || !res.applied) {
      E.status = 'failed';
      E.errors = (res && res.errors && res.errors.length ? res.errors : ['Nothing could be changed.']).slice(0, 12);
      st.previews.delete(m.id);
      if (!panelVisible()) UI.toast('Could not apply: ' + clip(E.errors[0], 120), { type: 'error', timeout: 5000 });
      rerender(m); scheduleSave();
      return false;
    }
    E.status = 'applied';
    E.label = res.label;
    E.appliedAt = now();
    E.errors = null;
    E.result = { changes: res.changes.map(c => ({ ok: c.ok, text: c.text, kind: c.kind, error: c.error })), warnings: (res.warnings || []).slice(0, 12) };
    st.previews.delete(m.id);
    logActivity(`Assistant edit: ${clip(res.label.replace(/^AI: /, ''), 120)}`, { assistant: true, edit: true });
    if (!panelVisible()) UI.toast(`Applied: ${clip(res.label.replace(/^AI: /, ''), 90)}. Undo with ${PID.Commands.format('Ctrl+Z')}.`, { type: 'success', timeout: 4000 });
    rerender(m);
    scheduleSave();
    return true;
  }
  function discardEdit(m) {
    m.edit.status = 'discarded';
    st.previews.delete(m.id);
    if (AIE()) AIE().clearHighlight();
    rerender(m);
    scheduleSave();
  }

  /** Add an edit card with ops proposed elsewhere (review suggestions). */
  function proposeEdit(ops, info) {
    info = info || {};
    if (!st.inited) init();
    const list = (Array.isArray(ops) ? ops : []).filter(o => o && typeof o === 'object');
    if (!list.length) return null;
    open({ focus: false });
    const m = {
      id: uid(), role: 'assistant', time: now(), kind: 'edit', engine: info.engine || 'offline', model: info.model,
      text: info.text || `Suggested change${list.length === 1 ? '' : 's'}${info.title ? ' for **' + info.title + '**' : ''}. Check the preview, then apply.`,
      edit: { ops: PID.clone(list), status: 'pending', origin: info.origin || 'review', title: info.cardTitle || '' },
    };
    st.freshId = m.id;
    return appendMsg(m);
  }

  /* ------------------------------------------------ review card ----------------------------------------------- */

  function reviewCard(m) {
    const R = PID.AIReview;
    if (!R) return el('div', { class: 'chat-note' }, 'The design review module is not loaded.');
    return R.card(m.review, {
      onApply: (ops, f) => proposeEdit(ops, { title: f.title, origin: 'review', engine: m.engine, model: m.model }),
      onFocus: items => R.focus(items),
      onRerun: () => review({ text: 'Review my P&ID again' }),
    });
  }

  /* ================================================================================================================
   * Apply / discard
   * ============================================================================================================== */

  function applyDraw(m, mode) {
    const AD = PID.AutoDraw;
    if (!AD || !doc()) { UI.toast('The auto-draw engine is not available.', { type: 'error' }); return false; }
    let res;
    try { res = AD.apply(m.draw.topology, { mode }); }
    catch (e) { console.error('[PID.Chat] auto-draw failed:', e); res = { ok: false, errors: ['The drawing could not be created: ' + (e && e.message || e)] }; }
    if (!res || !res.ok) {
      m.draw.status = 'failed';
      m.draw.errors = (res && res.errors) || ['Unknown error'];
      if (!panelVisible()) UI.toast('Could not draw: ' + clip(m.draw.errors[0], 120), { type: 'error', timeout: 5000 });
      rerender(m); scheduleSave();
      return false;
    }
    m.draw.status = mode === 'append' ? 'added' : 'drawn';
    m.draw.appliedMode = mode;
    m.draw.label = commitLabel(m, res);
    m.draw.appliedAt = now();
    m.draw.report = res.report ? {
      equipment: res.report.equipment, lines: res.report.lines, instruments: res.report.instruments, inline: res.report.inline, sheet: res.report.sheet,
    } : null;
    m.draw.errors = null;
    m.draw.warnings = (res.warnings || []).slice(0, 20);
    st.previews.delete(m.id);
    // the card shows the result; a toast only when the panel is out of sight (it would cover the composer)
    if (!panelVisible()) {
      const w = m.draw.warnings.length;
      UI.toast(`${mode === 'append' ? 'Added to the drawing' : 'Drawn'}${res.report ? ': ' + res.report.text : ''}${w ? ` (${plural(w, 'warning')})` : ''}. Undo with ${PID.Commands.format('Ctrl+Z')}.`,
        { type: 'success', timeout: 4000 });
    }
    // other pending previews in append mode depend on the drawing: lay them out again when shown
    st.msgs.forEach(x => { if (x !== m && x.draw && x.draw.mode === 'append') st.previews.delete(x.id); });
    renderAll();
    scheduleSave();
    return true;
  }
  function panelVisible() {
    const app = document.getElementById('app');
    return !!(st.root && !st.root.hidden && st.root.offsetParent !== null && !(app && app.classList.contains('right-collapsed')));
  }
  function discard(m) {
    m.draw.status = 'discarded';
    st.previews.delete(m.id);
    rerender(m);
    scheduleSave();
  }

  /* ================================================================================================================
   * Progress indicator
   * ============================================================================================================== */

  const PHASES = {
    connecting: 'Connecting to Claude…', thinking: 'Thinking…', drawing: 'Planning the drawing…', asking: 'Preparing a question…',
    writing: 'Writing…', repairing: 'Fixing the drawing plan…', offline: 'Reading your description…', layout: 'Laying out the preview…',
    editing: 'Planning the changes…', reviewing: 'Writing the review…', review: 'Reviewing the drawing…',
  };
  function showProgress(phase, eng) {
    hideProgress();
    const label = el('span', { class: 'chat-progress-label' }, PHASES[phase] || PHASES.thinking);
    const time = el('span', { class: 'chat-progress-time' });
    const node = el('div', { class: 'chat-msg assistant chat-progress' });
    const av = el('div', { class: 'chat-avatar' + (eng === 'claude' ? ' claude' : '') });
    av.appendChild(icon('sparkles', 14));
    const bubble = el('div', { class: 'chat-bubble' }, el('span', { class: 'chat-dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')), label, time);
    node.appendChild(av);
    node.appendChild(el('div', { class: 'chat-body' }, bubble));
    st.progress = { el: node, label, time, start: now(), phase };
    if (st.list) { st.list.appendChild(node); scrollToEnd(true); }
    st.progressTimer = setInterval(() => {
      if (!st.progress) return;
      const s = Math.round((now() - st.progress.start) / 1000);
      st.progress.time.textContent = s >= 3 ? `${s} s` : '';
    }, 500);
  }
  function setProgress(info) {
    if (!st.progress || !info) return;
    let t = PHASES[info.phase] || PHASES.thinking;
    if (info.phase === 'drawing' && info.chars > 400) t = `Planning the drawing… ${(info.chars / 1000).toFixed(1)}k`;
    if (info.phase === 'reviewing' && info.chars > 400) t = `Writing the review… ${(info.chars / 1000).toFixed(1)}k`;
    if (st.progress.label.textContent !== t) st.progress.label.textContent = t;
  }
  function hideProgress() {
    clearInterval(st.progressTimer); st.progressTimer = 0;
    if (st.progress && st.progress.el.parentNode) st.progress.el.remove();
    st.progress = null;
  }
  function setBusy(on) {
    st.busy = !!on;
    if (st.root) st.root.classList.toggle('busy', st.busy);
    updateSend();
  }

  /* ================================================================================================================
   * Conversation
   * ============================================================================================================== */

  /** Prior turns as plain text for Claude. */
  function historyForClaude() {
    const out = [];
    for (const m of st.msgs) {
      if (m.role === 'user') out.push({ role: 'user', text: m.text });
      else if (m.kind === 'draw' && m.draw) {
        const t = m.draw.topology || {};
        const eq = (t.equipment || []).map(e => `${e.ref} ${e.kind}`).join(', ');
        const status = { pending: 'not drawn yet', drawn: 'drawn on the sheet', added: 'added to the drawing', discarded: 'discarded by the user', failed: 'could not be drawn' }[m.draw.status] || m.draw.status;
        out.push({ role: 'assistant', text: `${m.text ? m.text + '\n' : ''}[draw_pid ${m.draw.mode}: "${t.title || ''}"; equipment: ${eq || 'none'}; ${(t.lines || []).length} lines, ${(t.instruments || []).length} instruments; ${status}]` });
      } else if (m.kind === 'edit' && m.edit) {
        const A = AIE();
        const ops = (m.edit.ops || []).map(o => (A ? A.describeOp(o) : String(o.op))).join('; ');
        const status = { pending: 'not applied yet', applied: 'applied to the drawing', discarded: 'discarded by the user', failed: 'could not be applied' }[m.edit.status] || m.edit.status;
        out.push({ role: 'assistant', text: `${m.text ? m.text + '\n' : ''}[edit_drawing: ${ops}; ${status}]` });
      } else if (m.kind === 'review' && m.review) {
        const R = m.review;
        const c = R.counts || {};
        out.push({ role: 'assistant', text: `[design review: ${c.high || 0} high, ${c.medium || 0} medium, ${c.low || 0} low findings. ${(R.findings || []).slice(0, 8).map(f => `${f.severity}: ${f.title}`).join('; ')}]` });
      } else if (m.kind === 'question' || m.kind === 'text') out.push({ role: 'assistant', text: m.text });
    }
    // drop the user turn being sent now (the caller passes it separately)
    if (out.length && out[out.length - 1].role === 'user') out.pop();
    return out;
  }

  function isEmptyTopology(t, unrec) {
    if (!t) return true;
    const n = (t.equipment || []).length + (t.lines || []).length + (t.instruments || []).length + (t.offPage || []).length + (t.edits || []).length;
    return n === 0;
  }

  /** Run the offline parser and add its reply. */
  function replyOffline(text, note) {
    const R = PID.AIRules;
    if (!R || typeof R.parse !== 'function') {
      appendMsg({ id: uid(), role: 'assistant', time: now(), kind: 'error', engine: 'offline', text: 'The offline rules are not loaded.', error: { code: 'missing' } });
      return;
    }
    const r = safe(() => R.parse(text, { doc: doc() }), null) || { topology: null, understood: [], unrecognised: [text] };
    const und = r.understood || [], unrec = (r.unrecognised || []).filter(Boolean);
    const missText = miss => {
      const d = doc();
      const tags = d ? d.components().map(c => c.tag).filter(Boolean) : [];
      const eq = d ? d.components().filter(c => c.tag && (safe(() => d.symbolDef(c), null) || {}).equipment).map(c => c.tag) : [];
      return `${miss.join(', ')} ${miss.length === 1 ? 'is' : 'are'} not on the drawing.` +
        (tags.length ? ` Tags on this sheet include ${(eq.length ? eq : tags).slice(0, 10).join(', ')}${(eq.length ? eq : tags).length > 10 ? ' …' : ''}.` : '');
    };
    if (r.mode === 'edit' && Array.isArray(r.ops) && !r.ops.length) {
      appendMsg({ id: uid(), role: 'assistant', time: now(), kind: 'text', engine: 'offline', text: [note, missText(r.missing || [])].filter(Boolean).join('\n\n') });
      return;
    }
    if (r.mode === 'edit' && Array.isArray(r.ops) && r.ops.length) {
      const parts = [];
      if (note) parts.push(note);
      if (r.missing && r.missing.length) parts.push(missText(r.missing) + ' That part is left out.');
      const m = { id: uid(), role: 'assistant', time: now(), kind: 'edit', engine: 'offline', text: '',
        edit: { ops: r.ops, status: 'pending', understood: und, unrecognised: unrec } };
      // the dry run tells whether the changes can be made, so the reply does not promise what the card then refuses
      const p = editPreview(m);
      const total = p && p.changes && p.changes.length ? p.changes.length : r.ops.length;
      const okN = p && p.changes ? p.changes.filter(c => c.ok).length : 0;
      if (!p || !p.ok) parts.push(`I understood ${total === 1 ? 'the change' : 'the changes'}, but ${total === 1 ? 'it cannot' : 'they cannot'} be made on this drawing. The reason is on the card.`);
      else if (okN < total) parts.push(`I can make ${okN} of the ${total} changes to the open drawing; the card says why the rest cannot be made. Check the preview (the changes are highlighted on the sheet), then apply.`);
      else parts.push(`I can make ${total === 1 ? 'this change' : 'these ' + total + ' changes'} to the open drawing. Check the preview (the changes are highlighted on the sheet), then apply.`);
      if (unrec.length) parts.push('Some parts were not understood and are left out — see below.');
      m.text = parts.join('\n\n');
      st.freshId = m.id;
      appendMsg(m);
      return;
    }
    if (isEmptyTopology(r.topology)) {
      const lines = [note ? note + '\n' : '',
        'I could not find equipment, lines or instruments to draw in that.',
        'The offline rules understand chains with arrows and phrases such as "X feeds Y", "with a check valve on the pump discharge" or "add level control on T-101". Try one of these:'];
      appendMsg({ id: uid(), role: 'assistant', time: now(), kind: 'help', engine: 'offline', text: lines.filter(Boolean).join('\n') });
      return;
    }
    const t = r.topology;
    const parts = [];
    if (note) parts.push(note);
    const mode = r.mode === 'append' ? 'append' : 'replace';
    const counts = [
      (t.equipment || []).length ? plural(t.equipment.length, 'equipment item') : '',
      (t.lines || []).length ? plural(t.lines.length, 'line') : '',
      (t.instruments || []).length ? plural(t.instruments.length, 'instrument') : '',
      (t.edits || []).length ? plural(t.edits.length, 'pipe edit') : '',
    ].filter(Boolean).join(', ');
    parts.push(mode === 'append'
      ? `I can add this to the open drawing (${counts}). Check the preview, then add it.`
      : `Here is a drawing plan${t.title ? ' for **' + t.title + '**' : ''}. Check the preview, then draw it.`);
    if (unrec.length) parts.push(`Some parts were not understood and are left out — see below.`);
    appendMsg({
      id: uid(), role: 'assistant', time: now(), kind: 'draw', engine: 'offline', text: parts.join('\n\n'),
      draw: { topology: t, mode, status: 'pending', understood: und, unrecognised: unrec },
    });
  }

  /** Send a message (or a retry of one). opts: {retry, engine: 'offline'} */
  async function send(text, opts) {
    opts = opts || {};
    text = str(text).trim();
    if (!text || st.busy) return false;
    if (!st.inited) init();
    if (isReviewRequest(text)) return review({ text, retry: opts.retry, engine: opts.engine });
    const hook = hooks.handlers.find(hd => hd && typeof hd.match === 'function' && safe(() => hd.match(text, opts), false));
    if (hook) return runHook(hook, text, opts);
    if (!opts.retry) {
      appendMsg({ id: uid(), role: 'user', time: now(), text });
      st.lastSent = text;
    }
    const eng = opts.engine === 'offline' ? 'offline' : engine();
    logActivity(`Assistant (${engineLabel(eng)}): "${clip(text, 140)}"`, { assistant: true, engine: eng });
    setBusy(true);
    if (eng === 'offline') {
      showProgress('offline', eng);
      await new Promise(r => setTimeout(r, 160));   // let the indicator paint; parsing is synchronous
      hideProgress();
      replyOffline(text);
      setBusy(false);
      return true;
    }
    const A = AIC();
    const pid0 = st.projectId;
    // the project may change while waiting: a late reply is dropped rather than shown in another project's chat
    const post = m => (st.projectId === pid0 ? appendMsg(m) : null);
    const fallbackOffline = (t, note) => { if (st.projectId === pid0) replyOffline(t, note); };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    st.abort = ctrl;
    showProgress('connecting', eng);
    const model = A.settings().model;
    try {
      const r = await A.request(text, {
        history: historyForClaude(), currentDoc: doc(), signal: ctrl ? ctrl.signal : undefined, model,
        onProgress: info => setProgress(info),
      });
      hideProgress();
      if (r.type === 'topology') {
        const t = r.topology || {};
        if (isEmptyTopology(t)) {
          post({ id: uid(), role: 'assistant', time: now(), kind: 'text', engine: 'claude', model: r.model, text: r.summary || r.text || 'There was nothing to draw.' });
        } else {
          post({
            id: uid(), role: 'assistant', time: now(), kind: 'draw', engine: 'claude', model: r.model,
            text: [r.text, r.summary].filter(Boolean).join('\n\n') || 'Here is the drawing plan.',
            draw: { topology: t, mode: r.mode, status: 'pending', repaired: !!r.repaired },
          });
        }
      } else if (r.type === 'edit') {
        if (!r.ops || !r.ops.length) {
          post({ id: uid(), role: 'assistant', time: now(), kind: 'text', engine: 'claude', model: r.model, text: r.summary || r.text || 'There was nothing to change.' });
        } else {
          const m = { id: uid(), role: 'assistant', time: now(), kind: 'edit', engine: 'claude', model: r.model,
            text: [r.text, r.summary].filter(Boolean).join('\n\n') || 'Here are the changes. Check the preview, then apply.',
            edit: { ops: r.ops, status: 'pending', repaired: !!r.repaired } };
          if (st.projectId === pid0) st.freshId = m.id;
          post(m);
        }
      } else if (r.type === 'question') {
        post({ id: uid(), role: 'assistant', time: now(), kind: 'question', engine: 'claude', model: r.model, text: r.question, question: { options: r.options || [] } });
      } else {
        post({ id: uid(), role: 'assistant', time: now(), kind: 'text', engine: 'claude', model: r.model, text: r.text });
      }
    } catch (e) {
      hideProgress();
      const code = e && e.code ? e.code : 'server';
      if (code === 'aborted') {
        post({ id: uid(), role: 'assistant', time: now(), kind: 'note', noteIcon: 'stop', engine: 'claude', text: 'Stopped.' });
      } else if (e && e.fallback) {
        const why = code === 'offline' ? 'you appear to be offline' : code === 'network' ? 'api.anthropic.com could not be reached' : 'the Claude API is busy or failing';
        fallbackOffline(text, `Claude was not available (${why}), so I used the **offline rules** instead.`);
      } else {
        if (!(e instanceof Error) || !e.code) console.error('[PID.Chat] request failed:', e);
        post({
          id: uid(), role: 'assistant', time: now(), kind: 'error', engine: 'claude',
          text: str(e && e.message) || 'The request failed.',
          error: { code, prompt: text },
        });
      }
    } finally {
      st.abort = null;
      setBusy(false);
    }
    return true;
  }

  /** A feature module's request (hooks.handlers): posts the user turn, runs the handler with a small API, keeps busy state. */
  async function runHook(hook, text, opts) {
    if (!opts.retry) {
      const um = { id: uid(), role: 'user', time: now(), text };
      if (typeof hook.decorate === 'function') safe(() => hook.decorate(um, opts));
      appendMsg(um);
      st.lastSent = text;
    }
    const eng = opts.engine === 'offline' ? 'offline' : engine();
    logActivity(`Assistant (${engineLabel(eng)}): "${clip(text, 140)}"`, { assistant: true, engine: eng, feature: hook.id || 'ext' });
    setBusy(true);
    const pid0 = st.projectId;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    st.abort = ctrl;
    const api = {
      engine: eng, signal: ctrl ? ctrl.signal : undefined, projectId: pid0,
      post: m => (st.projectId === pid0 ? appendMsg(Object.assign({ id: uid(), role: 'assistant', time: now(), engine: eng }, m)) : null),
      progress: (phase, e) => showProgress(phase, e || eng), setProgress, hideProgress,
      fresh: id => { st.freshId = id; },
    };
    try { await hook.run(text, api, opts); }
    catch (e) {
      hideProgress();
      const code = e && e.code ? e.code : 'server';
      if (code === 'aborted') api.post({ kind: 'note', noteIcon: 'stop', text: 'Stopped.' });
      else {
        if (!(e instanceof Error) || !e.code) console.error('[PID.Chat] request failed:', e);
        api.post({ kind: 'error', text: str(e && e.message) || 'The request failed.', error: { code, prompt: text } });
      }
    } finally {
      hideProgress();
      st.abort = null;
      setBusy(false);
    }
    return true;
  }

  /** 'review my P&ID', 'do a HAZOP', 'check the drawing' … (not 'check valve on …', not a process description). */
  function isReviewRequest(text) {
    const n = str(text).toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
    if (/->|→|=>|\bfeeds?\b|\bvalves?\b/.test(n)) return false;
    const body = n.replace(/^(please\s+)?((can|could|would|will)\s+you\s+)?(please\s+)?/, '');
    return /^((do|run|make|give me|perform|start)\s+(a|an|the|my)?\s*)?(full\s+|quick\s+)?(design\s+|safety\s+|ai\s+)?(review|hazop|audit)\b/.test(body) ||
      /^(check|assess|evaluate|critique|audit)\s+(my|the|this|our)\s+(p&?id|pid|drawing|design|diagram|sheet)\b/.test(body) ||
      /\b(review|hazop|audit)\s+(of\s+)?(my|the|this|our)\s+(p&?id|pid|drawing|design|diagram|sheet)\b/.test(body);
  }

  /** Design review of the open drawing (Claude with a key, else offline) as a review card. opts: {text, retry, engine} */
  async function review(opts) {
    opts = opts || {};
    if (!st.inited) init();
    if (st.busy) return false;
    open({ focus: false });
    const R = PID.AIReview;
    const text = str(opts.text).trim() || 'Review my P&ID';
    if (!opts.retry) {
      appendMsg({ id: uid(), role: 'user', time: now(), text });
      st.lastSent = text;
    }
    if (!R) { appendMsg({ id: uid(), role: 'assistant', time: now(), kind: 'error', engine: 'offline', text: 'The design review module is not loaded.', error: { code: 'missing' } }); return false; }
    const d = doc();
    if (!d || !d.items.some(i => i.type === 'component')) {
      appendMsg({ id: uid(), role: 'assistant', time: now(), kind: 'text', engine: engine(), text: 'The drawing is empty, so there is nothing to review yet. Draw a process (or open a project) and ask again.' });
      return false;
    }
    const eng = opts.engine === 'offline' ? 'offline' : engine();
    logActivity(`Assistant (${engineLabel(eng)}): design review`, { assistant: true, engine: eng, review: true });
    setBusy(true);
    const pid0 = st.projectId;
    const post = m => (st.projectId === pid0 ? appendMsg(m) : null);
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    st.abort = ctrl;
    showProgress(eng === 'claude' ? 'connecting' : 'review', eng);
    try {
      const rv = await R.run({ engine: eng, signal: ctrl ? ctrl.signal : undefined, onProgress: info => setProgress(info), model: AIC() ? AIC().settings().model : undefined });
      hideProgress();
      post({ id: uid(), role: 'assistant', time: now(), kind: 'review', engine: rv.source === 'claude' ? 'claude' : 'offline', model: rv.model, text: rv.summary || '', review: rv });
    } catch (e) {
      hideProgress();
      const code = e && e.code ? e.code : 'server';
      if (code === 'aborted') {
        post({ id: uid(), role: 'assistant', time: now(), kind: 'note', noteIcon: 'stop', engine: 'claude', text: 'Stopped.' });
      } else if (e && e.fallback) {
        const why = code === 'offline' ? 'you appear to be offline' : code === 'network' ? 'api.anthropic.com could not be reached' : 'the Claude API is busy or failing';
        const rv = safe(() => R.offline(doc()), null);
        if (rv) {
          rv.note = `Claude was not available (${why}), so this is the offline review: built-in rules and checklist.`;
          post({ id: uid(), role: 'assistant', time: now(), kind: 'review', engine: 'offline', text: rv.summary || '', review: rv });
        }
      } else {
        if (!(e instanceof Error) || !e.code) console.error('[PID.Chat] review failed:', e);
        post({ id: uid(), role: 'assistant', time: now(), kind: 'error', engine: 'claude', text: str(e && e.message) || 'The review failed.', error: { code, prompt: text, review: true } });
      }
    } finally {
      st.abort = null;
      setBusy(false);
    }
    return true;
  }

  function stop() {
    if (st.abort) { try { st.abort.abort(); } catch (e) { /* ignore */ } }
  }

  async function clear() {
    if (!st.msgs.length) return;
    const ok = await UI.confirm('Clear this project\'s conversation with the assistant? Drawings already made are not affected.', { title: 'Clear conversation', okLabel: 'Clear', danger: true });
    if (!ok) return;
    stop();
    st.msgs = [];
    st.previews.clear();
    renderAll();
    saveNow();
  }

  /* ================================================================================================================
   * Settings dialog
   * ============================================================================================================== */

  function openSettings() {
    const A = AIC();
    if (!A) { UI.toast('The Claude connector is not loaded; the assistant runs offline.', { type: 'warn' }); return null; }
    const s = A.settings();
    let engineSel = s.engine;
    let cleared = false;
    let testCtrl = null;

    // engine segmented control
    const seg = el('div', { class: 'seg chat-seg', role: 'radiogroup', 'aria-label': 'Engine' });
    const segBtn = (val, label, ic) => {
      const b = el('button', { type: 'button', role: 'radio', dataset: { val } }, icon(ic, 14), label);
      b.addEventListener('click', () => { engineSel = val; syncSeg(); });
      seg.appendChild(b);
      return b;
    };
    segBtn('auto', 'Claude API', 'sparkles');
    segBtn('offline', 'Offline rules only', 'wifi-off');
    const syncSeg = () => seg.querySelectorAll('button').forEach(b => {
      const on = b.dataset.val === engineSel;
      b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on));
    });
    syncSeg();

    // key
    const keyInput = el('input', {
      class: 'input mono chat-key-input', type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off',
      placeholder: s.hasKey ? 'Stored: ' + A.maskedKey() + ' — type to replace' : 'sk-ant-…', 'aria-label': 'Anthropic API key',
      'data-lpignore': 'true', 'data-1p-ignore': 'true',
    });
    const eye = el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Show key', 'data-tip': 'Show / hide', 'data-tip-pos': 'top', html: UI.icon('eye', 15) });
    eye.addEventListener('click', () => {
      const show = keyInput.type === 'password';
      keyInput.type = show ? 'text' : 'password';
      eye.innerHTML = UI.icon(show ? 'eye-off' : 'eye', 15);
      eye.setAttribute('aria-label', show ? 'Hide key' : 'Show key');
    });
    const clearKeyBtn = el('button', { type: 'button', class: 'btn btn-sm btn-ghost chat-danger-ghost', disabled: !s.hasKey }, icon('trash', 13), 'Clear key');
    const keyState = el('div', { class: 'field-hint chat-key-state' });
    const syncKeyState = () => {
      const stored = A.hasKey() && !cleared;
      keyState.textContent = stored ? `A key is stored in this browser (${A.maskedKey()}).` : 'No key stored. Without a key the assistant uses the offline rules.';
      clearKeyBtn.disabled = !stored;
      keyInput.placeholder = stored ? 'Stored: ' + A.maskedKey() + ' — type to replace' : 'sk-ant-…';
    };
    clearKeyBtn.addEventListener('click', () => { cleared = true; keyInput.value = ''; syncKeyState(); setTest('', ''); });
    syncKeyState();

    // model
    const modelSel = el('select', { class: 'select', 'aria-label': 'Model' });
    for (const m of A.MODELS) modelSel.appendChild(el('option', { value: m.id }, `${m.label} — ${m.note}`));
    modelSel.value = s.model;

    // test connection
    const testBtn = el('button', { type: 'button', class: 'btn btn-sm' }, icon('refresh', 13), 'Test connection');
    const testOut = el('div', { class: 'chat-test', role: 'status', 'aria-live': 'polite' });
    const setTest = (kind, text) => { testOut.className = 'chat-test' + (kind ? ' ' + kind : ''); testOut.textContent = text; };
    testBtn.addEventListener('click', async () => {
      const typed = keyInput.value.trim();
      const key = typed || (!cleared && A.hasKey() ? null : '');
      if (key === '') { setTest('error', 'Enter an API key first.'); return; }
      if (testCtrl) testCtrl.abort();
      testCtrl = typeof AbortController === 'function' ? new AbortController() : null;
      testBtn.disabled = true;
      setTest('busy', 'Testing…');
      try {
        const r = await A.testConnection({ apiKey: typed || undefined, model: modelSel.value, signal: testCtrl ? testCtrl.signal : undefined });
        setTest('ok', r.message);
      } catch (e) {
        if (e && e.code === 'aborted') return;
        setTest('error', str(e && e.message) || 'The connection test failed.');
      } finally { testBtn.disabled = false; }
    });

    const body = el('div', { class: 'chat-settings' },
      el('div', { class: 'field' }, el('label', {}, 'Engine'), seg,
        el('div', { class: 'field-hint' }, 'Claude understands free-form descriptions. The offline rules need structured phrases but work without a key or a connection.')),
      el('div', { class: 'field' }, el('label', {}, 'Anthropic API key'),
        el('div', { class: 'input-group chat-key-row' }, keyInput, eye), keyState,
        el('div', { class: 'chat-key-actions' }, testBtn, clearKeyBtn), testOut),
      el('div', { class: 'field' }, el('label', {}, 'Model'), modelSel),
      el('div', { class: 'chat-privacy' }, icon('lock', 14), el('div', {},
        'Your key is stored only in this browser (local storage) and is sent only to ', el('code', {}, 'api.anthropic.com'),
        '. Requests include your message and a summary of the open drawing. Anyone who can use this browser profile can read the key; clear it on shared computers.')),
    );

    const handle = UI.modal({
      title: 'Assistant settings', body, width: 520, className: 'chat-settings-modal',
      onClose: () => { if (testCtrl) testCtrl.abort(); },
      buttons: [
        { label: 'Cancel' },
        {
          label: 'Save', primary: true, onClick: () => {
            const typed = keyInput.value.trim();
            if (typed && !/^sk-ant-/i.test(typed) && !handle._warned) {
              handle._warned = true;
              setTest('error', 'This does not look like an Anthropic key (they start with "sk-ant-"). Press Save again to keep it anyway.');
              return false;
            }
            const patch = { model: modelSel.value, engine: engineSel };
            if (typed) patch.apiKey = typed; else if (cleared) patch.apiKey = '';
            A.saveSettings(patch);
            updateEngine();
            if (st.list && !st.msgs.length) renderAll();
            UI.toast(engine() === 'claude' ? `Assistant uses ${engineLabel('claude')}` : 'Assistant uses the offline rules', { type: 'success' });
            return true;
          },
        },
      ],
    });
    return handle;
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  function registerCommands() {
    const C = PID.Commands;
    if (!C) return;
    C.register('tools.assistant', {
      label: 'Assistant', icon: 'sparkles', group: 'tools', shortcut: ['Ctrl+Shift+A', 'Alt+A'],
      run: () => open({ focus: true }),
    });
    C.register('tools.assistantSettings', { label: 'Assistant settings…', icon: 'settings', group: 'tools', run: () => openSettings() });
  }

  function init() {
    if (st.inited) return true;
    st.inited = true;
    registerCommands();
    build();
    const bus = PID.bus;
    bus.on('project:opened', p => {
      const id = p && p.id ? p.id : currentProjectId();
      if (st.busy && id !== st.projectId) stop();   // a reply must not land in another project's chat
      if (st.saveTimer && st.projectId && st.projectId !== id) saveNow();   // flush the previous project's chat
      if (id !== st.projectId || !st.msgs.length) loadFor(id);
    });
    bus.on('ai:settings', () => { updateEngine(); });
    // card undo links and "drawn" states follow the undo history
    let hTimer = 0;
    bus.on('history:change', () => {
      clearTimeout(hTimer);
      hTimer = setTimeout(() => {
        for (const m of st.msgs) if ((m.draw && (m.draw.status === 'drawn' || m.draw.status === 'added')) || (m.edit && m.edit.status === 'applied')) rerender(m);
      }, 60);
    });
    // pending edit previews are dry runs on the drawing: after any change they are made again
    let eTimer = 0;
    bus.on('doc:commit', () => {
      clearTimeout(eTimer);
      eTimer = setTimeout(() => {
        for (const m of st.msgs) if (m.kind === 'edit' && editPending(m) && st.previews.has(m.id)) { st.previews.delete(m.id); rerender(m); }
      }, 250);
    });
    bus.on('project:opened', () => { if (AIE()) AIE().clearHighlight(); });
    window.addEventListener('storage', e => { if (e.key === (AIC() && AIC().STORE_KEY)) updateEngine(); });
    window.addEventListener('online', updateEngine);
    // chat.css moves toasts left of the right panel while the Assistant tab is open; it needs the panel's width
    const rp = document.getElementById('right-panel');
    if (rp && typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        document.documentElement.style.setProperty('--chat-rp-w', Math.round(rp.getBoundingClientRect().width) + 'px');
      }).observe(rp);
    }
    window.addEventListener('beforeunload', () => { if (st.saveTimer) saveNow(); });
    const pid = currentProjectId();
    if (pid) loadFor(pid);
    return true;
  }

  PID.Chat = {
    init, open, send, stop, clear, openSettings, engine, review, proposeEdit, applyEdit: m => applyEdit(typeof m === 'string' ? st.msgs.find(x => x.id === m) : m),
    isReviewRequest,
    hooks, PHASES, rerender, panelVisible,
    /** Add an assistant message (feature modules); id / time / role default. */
    post: m => appendMsg(Object.assign({ id: uid(), role: 'assistant', time: now() }, m)),
    messages: () => st.msgs.slice(),
    isBusy: () => st.busy,
    _md: md, _state: st, _save: saveNow,
  };
})(window.PID);
