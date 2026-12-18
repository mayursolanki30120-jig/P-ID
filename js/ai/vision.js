/* P&ID Designer — image / PDF / sketch to P&ID (PID.Vision).
 *
 * In the Assistant, attach (paper-clip button, Alt+Shift+A), paste (Ctrl+V in the message box) or drop an image —
 * a photo of a whiteboard sketch, a scanned or exported P&ID, a screenshot — or a PDF, or draw a quick sketch
 * (Sketch pad). On send, with a Claude key, the file goes to the Messages API as an image / document content block
 * (base64) together with the draw_pid tool, and Claude's topology comes back as the usual preview card (Draw / Add to
 * drawing / Discard). Without a key the Assistant explains that reading images needs Claude and offers to place the
 * image under the sheet as a trace underlay (PID.Underlay) so it can be redrawn by hand.
 *
 *   - images are downscaled to <= 1568 px on the long edge (Claude's sweet spot) and re-encoded as JPEG when large;
 *     the original stays in memory for the underlay; the chat keeps only a small thumbnail (persisted with the chat)
 *   - one attachment at a time; it is consumed by the next message (and put back when the request fails)
 *   - nothing is uploaded anywhere except api.anthropic.com, and only when the user has a key and presses Send
 *
 * API: init(); attach(File|{name, type, dataURL}); pending(); clear(); pickFile(); openSketch(); placeUnderlay(id?)
 *      _prepare(file) (tests)
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const MAX_EDGE = 1568;
  const KEEP_BYTES = 3.5 * 1024 * 1024;       // an image already small enough is sent as it is
  const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
  const MAX_PDF_BYTES = 24 * 1024 * 1024;     // base64 grows by a third; the API takes 32 MB per request
  const THUMB_EDGE = 220;
  const IMG_RE = /^image\/(png|jpe?g|webp|gif|bmp)$/i;
  const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,application/pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.pdf';

  const str = v => (v === null || v === undefined ? '' : String(v));
  const appDoc = () => (PID.app && PID.app.doc) || null;
  function safe(fn, fb) { try { return fn(); } catch (e) { console.error('[PID.Vision]', e); return fb; } }
  const kb = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const AIC = () => PID.AIClaude || null;

  if (UI && UI.registerIcon) {
    if (!UI.hasIcon('paperclip')) UI.registerIcon('paperclip', '<path d="M20.5 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7"/>');
    if (!UI.hasIcon('scribble')) UI.registerIcon('scribble', '<path d="M3 17c3-6 5-9 7-9s-1 8 1 8 4-7 6-7-1 6 1 6 2-2 3-3"/>');
    if (!UI.hasIcon('file-pdf')) UI.registerIcon('file-pdf', '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 16.5v-4h1.3a1.2 1.2 0 0 1 0 2.4H8.5M13 12.5v4h.8a2 2 0 0 0 0-4zM17 12.5h-1.6v4M15.4 14.5h1.3"/>');
    if (!UI.hasIcon('trace')) UI.registerIcon('trace', '<rect x="3" y="5" width="14" height="14" rx="1.5" stroke-dasharray="3 2"/><path d="M8 10l3 3 7-7"/><path d="M21 9v10a2 2 0 0 1-2 2H9"/>');
  }

  const st = {
    pending: null,          // {id, name, kind:'image'|'pdf', mime, data (base64), w, h, bytes, thumb, href (original data URL)}
    cache: new Map(),       // id -> record (this session only; for "Trace as underlay" after sending)
    tray: null, btn: null, compose: null, input: null, root: null, drop: null,
  };

  /* ================================================================================================================
   * Preparing files
   * ============================================================================================================== */

  function loadImage(href) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('the image could not be decoded'));
      img.src = href;
    });
  }
  function readDataURL(file) {
    if (file && typeof file.dataURL === 'string') return Promise.resolve(file.dataURL);
    return UI.readDataURL(file);
  }
  function scaled(img, edge, mime, quality) {
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
    const k = Math.min(1, edge / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    return { href: c.toDataURL(mime || 'image/jpeg', quality || 0.88), w, h };
  }
  const b64Of = href => str(href).slice(str(href).indexOf(',') + 1);
  const bytesOfB64 = b => Math.floor(b.length * 3 / 4);

  /** File -> attachment record (throws Error with a user-facing message). */
  async function prepare(file, asName) {
    if (!file) throw new Error('no file');
    const name = str(asName || file.name) || 'image';
    const type = str(file.type) || (/\.pdf$/i.test(name) ? 'application/pdf' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.webp$/i.test(name) ? 'image/webp' : /\.gif$/i.test(name) ? 'image/gif' : '');
    const size = file.size || 0;
    const id = PID.uid ? PID.uid('att') : 'att' + Date.now();
    if (type === 'application/pdf') {
      if (size > MAX_PDF_BYTES) throw new Error(`the PDF is larger than ${Math.round(MAX_PDF_BYTES / 1048576)} MB — export only the sheet you need`);
      const href = await readDataURL(file);
      const data = b64Of(href);
      return { id, name, kind: 'pdf', mime: 'application/pdf', data, bytes: bytesOfB64(data), w: 0, h: 0, thumb: '', href: null };
    }
    if (!IMG_RE.test(type)) throw new Error('use a PNG, JPG, WebP, GIF or BMP image, or a PDF (HEIC photos: export them as JPG first)');
    if (size > MAX_IMAGE_BYTES) throw new Error(`the image is larger than ${Math.round(MAX_IMAGE_BYTES / 1048576)} MB`);
    const href = await readDataURL(file);
    const img = await loadImage(href);
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error('the image is empty');
    let send = { href, w: w0, h: h0 };
    let mime = type.toLowerCase().replace('jpg', 'jpeg');
    const okType = /^image\/(png|jpeg|webp|gif)$/.test(mime);
    if (!okType || Math.max(w0, h0) > MAX_EDGE || bytesOfB64(b64Of(href)) > KEEP_BYTES) {
      // line drawings stay crisp as PNG when that is not much bigger; photos go to JPEG
      const png = mime === 'image/png' ? scaled(img, MAX_EDGE, 'image/png') : null;
      if (png && bytesOfB64(b64Of(png.href)) <= KEEP_BYTES) { send = png; mime = 'image/png'; }
      else { send = scaled(img, MAX_EDGE, 'image/jpeg', 0.88); mime = 'image/jpeg'; }
    }
    const data = b64Of(send.href);
    const thumb = scaled(img, THUMB_EDGE, 'image/jpeg', 0.72).href;
    return { id, name, kind: 'image', mime, data, bytes: bytesOfB64(data), w: send.w, h: send.h, ow: w0, oh: h0, thumb, href };
  }

  /* ================================================================================================================
   * Composer UI: attach button, tray, paste, drop
   * ============================================================================================================== */

  function attachMenu(anchor) {
    UI.dropdown(anchor, [
      { label: 'Image or PDF…', icon: 'image', shortcut: PID.Commands ? PID.Commands.format('Alt+Shift+A') : '', onClick: () => pickFile() },
      { label: 'Draw a sketch…', icon: 'scribble', onClick: () => openSketch() },
      { label: 'Paste an image: Ctrl+V in the message box', icon: 'paste', disabled: true },
      '-',
      { label: 'Trace an image under the sheet…', icon: 'trace', disabled: !PID.Underlay, onClick: () => PID.Underlay && PID.Underlay.import() },
    ], { align: 'start' });
  }

  function mountComposer(info) {
    const compose = (info && info.compose) || (PID.Chat && PID.Chat._state && PID.Chat._state.compose);
    const input = (info && info.input) || (PID.Chat && PID.Chat._state && PID.Chat._state.input);
    const root = (info && info.root) || (PID.Chat && PID.Chat._state && PID.Chat._state.root);
    if (!compose || !input || !root) return false;
    if (compose.querySelector('.aip-attach-btn')) return true;
    st.compose = compose; st.input = input; st.root = root;
    const btn = UI.el('button', {
      type: 'button', class: 'icon-btn aip-attach-btn', 'aria-label': 'Attach an image, PDF or sketch',
      'data-tip': 'Image, PDF or sketch → P&ID', 'data-tip-pos': 'top-right', html: UI.icon('paperclip', 16),
    });
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => attachMenu(btn));
    compose.insertBefore(btn, compose.firstChild);
    st.btn = btn;
    // tray above the composer
    st.tray = UI.el('div', { class: 'aip-tray', hidden: true, role: 'group', 'aria-label': 'Attachment' });
    compose.parentNode.insertBefore(st.tray, compose);
    // paste
    input.addEventListener('paste', e => {
      const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
      const it = items.find(x => x.kind === 'file' && (IMG_RE.test(x.type) || x.type === 'application/pdf'));
      if (!it) return;
      const f = it.getAsFile();
      if (!f) return;
      e.preventDefault();
      attach(f, { source: 'paste', name: !f.name || /^image\.(png|jpe?g|gif|webp)$/i.test(f.name) ? 'Pasted image.' + (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg') : f.name });
    });
    // drop onto the Assistant panel
    if (!root.__aipDrop) {
      root.__aipDrop = true;
      st.drop = UI.el('div', { class: 'aip-drop', hidden: true }, UI.el('div', { class: 'aip-drop-inner', html: UI.icon('image', 26) + '<strong>Drop an image or PDF</strong><span>Claude recreates it as an editable P&amp;ID</span>' }));
      root.appendChild(st.drop);
      let depth = 0;
      const hasFile = e => Array.from((e.dataTransfer && e.dataTransfer.types) || []).indexOf('Files') >= 0;
      root.addEventListener('dragenter', e => { if (!hasFile(e)) return; depth++; st.drop.hidden = false; e.preventDefault(); });
      root.addEventListener('dragover', e => { if (!hasFile(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
      root.addEventListener('dragleave', e => { if (!hasFile(e)) return; depth = Math.max(0, depth - 1); if (!depth) st.drop.hidden = true; });
      root.addEventListener('drop', e => {
        if (!hasFile(e)) return;
        e.preventDefault();
        depth = 0; st.drop.hidden = true;
        const f = Array.from(e.dataTransfer.files || [])[0];
        if (f) attach(f, { source: 'drop' });
      });
    }
    renderTray();
    return true;
  }

  function renderTray() {
    const t = st.tray;
    if (!t) return;
    const p = st.pending;
    t.textContent = '';
    t.hidden = !p;
    if (st.btn) st.btn.classList.toggle('active', !!p);
    if (!p) return;
    const thumb = p.kind === 'image'
      ? UI.el('img', { class: 'aip-tray-thumb', src: p.thumb, alt: '' })
      : UI.el('div', { class: 'aip-tray-thumb pdf', html: UI.icon('file-pdf', 22) });
    const eng = PID.Chat && PID.Chat.engine ? PID.Chat.engine() : 'offline';
    const meta = p.kind === 'image' ? `${p.ow || p.w}×${p.oh || p.h} px · ${kb(p.bytes)}${p.ow && p.ow !== p.w ? ` · sent at ${p.w}×${p.h}` : ''}` : `PDF · ${kb(p.bytes)}`;
    const info = UI.el('div', { class: 'aip-tray-info' },
      UI.el('div', { class: 'aip-tray-name', title: p.name }, p.name),
      UI.el('div', { class: 'aip-tray-meta' }, meta),
      UI.el('div', { class: 'aip-tray-hint' + (eng === 'claude' ? '' : ' warn') }, eng === 'claude' ? 'Send to let Claude redraw it as an editable P&ID.' : 'Needs a Claude API key to read the image — you can still trace it.'));
    const acts = UI.el('div', { class: 'aip-tray-acts' });
    if (p.kind === 'image' && PID.Underlay) {
      const u = UI.el('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'data-tip': 'Place the image under the sheet as a locked trace layer', 'data-tip-pos': 'top' });
      u.innerHTML = UI.icon('trace', 13) + '<span>Trace</span>';
      u.addEventListener('click', () => placeUnderlay(p.id));
      acts.appendChild(u);
    }
    const x = UI.el('button', { type: 'button', class: 'icon-btn aip-tray-x', 'aria-label': 'Remove attachment', 'data-tip': 'Remove', 'data-tip-pos': 'top-left', html: UI.icon('x', 14) });
    x.addEventListener('click', () => { clear(); if (st.input) st.input.focus(); });
    acts.appendChild(x);
    t.appendChild(thumb); t.appendChild(info); t.appendChild(acts);
  }

  const DEFAULT_PROMPT = 'Recreate this drawing as an editable P&ID';
  async function attach(file, opts) {
    opts = opts || {};
    if (PID.Chat && !PID.Chat._state.inited) PID.Chat.init();
    if (PID.Chat) PID.Chat.open({ focus: false });
    mountComposer();
    let rec;
    try { rec = await prepare(file, opts.name); } catch (e) {
      UI.toast(`The file could not be attached: ${e.message}`, { type: 'error', timeout: 6000 });
      return null;
    }
    st.pending = rec;
    st.cache.set(rec.id, rec);
    renderTray();
    const inp = st.input;
    if (inp) {
      if (!str(inp.value).trim()) {
        inp.value = DEFAULT_PROMPT;
        inp.dispatchEvent(new Event('input'));
        setTimeout(() => { try { inp.focus({ preventScroll: true }); inp.select(); } catch (e) { /* ignore */ } }, 0);
      } else inp.focus();
    }
    return rec;
  }
  function clear() { st.pending = null; renderTray(); }
  async function pickFile() {
    const f = await UI.pickFile(ACCEPT);
    if (f) return attach(f, { source: 'pick' });
    return null;
  }

  /** Put an attachment under the sheet (exchange-underlay.js). */
  async function placeUnderlay(id) {
    const rec = st.cache.get(id || (st.pending && st.pending.id));
    if (!PID.Underlay) { UI.toast('The trace underlay module is not loaded.', { type: 'error' }); return null; }
    if (!rec || rec.kind !== 'image' || !rec.href) {
      UI.toast(rec && rec.kind === 'pdf' ? 'A PDF cannot be placed as an underlay — export the page as PNG first.' : 'The original image is no longer in memory — attach it again.', { type: 'info', timeout: 5000 });
      return null;
    }
    const name = rec.name.replace(/\.[a-z0-9]+$/i, '') + (/\.(png|jpe?g|webp|gif|bmp)$/i.test(rec.name) ? rec.name.slice(rec.name.lastIndexOf('.')) : '.png');
    return PID.Underlay.import({ file: { name, href: rec.href } });
  }

  /* ================================================================================================================
   * Sketch pad
   * ============================================================================================================== */

  function openSketch() {
    const W = 960, H = 600;
    const canvas = UI.el('canvas', { class: 'aip-sketch-canvas', width: W * 2, height: H * 2, 'aria-label': 'Sketch area' });
    const g = canvas.getContext('2d');
    g.scale(2, 2);
    const strokes = [];
    const hist = [];   // 'S' stroke / 'T' label, for undo
    let cur = null, tool = 'pen';
    const paint = () => {
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
      g.lineCap = 'round'; g.lineJoin = 'round';
      for (const s of strokes.concat(cur ? [cur] : [])) {
        g.strokeStyle = s.tool === 'eraser' ? '#ffffff' : '#111111';
        g.lineWidth = s.tool === 'eraser' ? 22 : s.w;
        g.beginPath();
        s.pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        if (s.pts.length === 1) g.lineTo(s.pts[0][0] + 0.1, s.pts[0][1]);
        g.stroke();
      }
      for (const t of texts) { g.fillStyle = '#111111'; g.font = '600 16px system-ui, sans-serif'; g.fillText(t.text, t.x, t.y); }
      ok.disabled = !strokes.length && !texts.length;
    };
    const texts = [];
    const pos = e => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height]; };
    canvas.addEventListener('pointerdown', async e => {
      if (e.button !== 0) return;
      if (tool === 'text') {
        const p = pos(e);
        const t = await UI.prompt('Label (a tag such as T-101, or a word such as "pump"):', '', { title: 'Add label' });
        if (t && str(t).trim()) { texts.push({ text: str(t).trim(), x: p[0], y: p[1] }); hist.push('T'); paint(); }
        return;
      }
      canvas.setPointerCapture(e.pointerId);
      cur = { tool, w: 2.6, pts: [pos(e)] };
      paint();
    });
    canvas.addEventListener('pointermove', e => { if (!cur) return; cur.pts.push(pos(e)); paint(); });
    const end = () => { if (!cur) return; strokes.push(cur); hist.push('S'); cur = null; paint(); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    const toolBtn = (id, label, ic) => {
      const b = UI.el('button', { type: 'button', class: 'btn btn-sm aip-sk-tool', dataset: { tool: id }, 'aria-pressed': String(id === tool) });
      b.innerHTML = UI.icon(ic, 14) + `<span>${label}</span>`;
      b.addEventListener('click', () => { tool = id; bar.querySelectorAll('.aip-sk-tool').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tool === tool))); canvas.dataset.tool = tool; });
      return b;
    };
    const undo = UI.el('button', { type: 'button', class: 'btn btn-sm' });
    undo.innerHTML = UI.icon('undo', 14) + '<span>Undo</span>';
    undo.addEventListener('click', () => { const k = hist.pop(); if (k === 'T') texts.pop(); else if (k === 'S') strokes.pop(); paint(); });
    const clr = UI.el('button', { type: 'button', class: 'btn btn-sm' });
    clr.innerHTML = UI.icon('trash', 14) + '<span>Clear</span>';
    clr.addEventListener('click', () => { strokes.length = 0; texts.length = 0; hist.length = 0; paint(); });
    const bar = UI.el('div', { class: 'aip-sk-bar' }, toolBtn('pen', 'Pen', 'pen-tool'), toolBtn('text', 'Label', 'text'), toolBtn('eraser', 'Eraser', 'minus'),
      UI.el('div', { class: 'spacer' }), undo, clr);
    const hint = UI.el('p', { class: 'aip-sk-hint' }, 'Sketch boxes for equipment, lines with arrows for flow, circles for instruments — and label them (T-101, P-101, LIC …). Claude turns it into a clean P&ID.');
    let ok;
    const m = UI.modal({
      title: 'Sketch a process', width: 1010, className: 'aip-sketch-modal',
      body: [hint, bar, UI.el('div', { class: 'aip-sk-wrap' }, canvas)],
      buttons: [
        { label: 'Cancel' },
        { label: 'Attach sketch', primary: true, icon: 'paperclip', onClick: () => {
          const href = canvas.toDataURL('image/png');
          attach({ name: 'sketch.png', type: 'image/png', dataURL: href, size: href.length * 0.75 }, { source: 'sketch' });
        } },
      ],
    });
    ok = m.primary;
    canvas.dataset.tool = tool;
    paint();
    return m;
  }

  /* ================================================================================================================
   * Chat hook
   * ============================================================================================================== */

  const VISION_PROMPT = [
    '',
    'IMAGE INPUT: the user attached an image or PDF — a photo of a whiteboard or paper sketch, a scanned or exported P&ID, a PFD or a',
    'screenshot. Recreate the process it shows by calling draw_pid:',
    '- Read every piece of equipment, its tag and service, every line (with its line number when shown) and its flow direction,',
    '  in-line valves and fittings in the order they sit on the line, and every instrument bubble (function letters + loop number)',
    '  with what it measures and what it controls. Keep tags and line numbers exactly as written.',
    '- Map each drawn symbol to the closest kind in the catalogue. Hand-drawn boxes / circles: infer the equipment from the label.',
    '- Ignore the title block, border, revision table, notes and legend unless they define tags.',
    '- Where text is illegible or a connection is ambiguous, make the most sensible engineering assumption and list it in summary.',
    '- Use mode "replace" (a new sheet) unless the request says to add it to the open drawing; then use "append".',
    '- If the image does not show a process at all, call draw_pid with empty equipment and lines and say what you see in summary.',
  ].join('\n');

  function blockOf(rec) {
    if (rec.kind === 'pdf') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: rec.data } };
    return { type: 'image', source: { type: 'base64', media_type: rec.mime, data: rec.data } };
  }

  async function runVision(text, api, rec) {
    const A = AIC();
    const d = appDoc();
    if (api.engine !== 'claude' || !A || !A.active()) {
      const has = A && A.hasKey && A.hasKey();
      api.post({
        kind: 'text', engine: 'offline',
        text: has
          ? 'Offline mode is on, so the image was not sent. Reading an image or PDF and redrawing it as a P&ID needs **Claude** — switch the engine to Claude in the Assistant settings and send it again.'
          : `Reading an ${rec.kind === 'pdf' ? 'PDF' : 'image'} and redrawing it as an editable P&ID needs **Claude's vision**, which needs your own Anthropic API key (Assistant settings ▸ API key). The offline rules cannot read pictures.` +
            (rec.kind === 'image' && PID.Underlay ? '\n\nMeanwhile you can place the image **under the sheet as a trace layer** and redraw it on top — or describe the process in words and I will draw it.' : '\n\nMeanwhile, describe the process in words and I will draw it with the offline rules.'),
        vision: { attachId: rec.id, needKey: !has, name: rec.name, kind: rec.kind },
      });
      return;
    }
    const drawTool = (A.tools() || []).find(t => t.name === 'draw_pid');
    const sys = A.systemPrompt() + '\n' + VISION_PROMPT;
    const ctx = d && A.docContext ? A.docContext(d) : '';
    const userText = str(text).trim() || DEFAULT_PROMPT;
    const append = /\b(add|append|insert|merge|extend|existing|open drawing|current drawing)\b/i.test(userText);
    const call = async repair => {
      const opts = {
        system: sys, tool: drawTool, signal: api.signal, onProgress: info => api.setProgress(info),
        content: [blockOf(rec), { type: 'text', text: `${append ? ctx + '\n\n' : ''}Request: ${userText}${repair ? '\n\n' + repair : ''}` }],
      };
      return A.toolCall(opts);
    };
    api.progress('connecting', 'claude');
    let r = await call();
    let input = r.input;
    let repaired = false;
    const norm = inp => {
      const t = PID.clone ? PID.clone(inp) : JSON.parse(JSON.stringify(inp));
      const mode = t.mode === 'append' ? 'append' : (append ? 'append' : 'replace');
      const summary = str(t.summary).trim();
      delete t.mode; delete t.summary;
      for (const k of ['equipment', 'lines', 'instruments']) if (!Array.isArray(t[k])) t[k] = [];
      return { topology: t, mode, summary };
    };
    let res = norm(input);
    if (PID.AutoDraw && PID.AutoDraw.validate) {
      const v = safe(() => PID.AutoDraw.validate(res.topology, { existingDoc: res.mode === 'append' ? d : null }), null);
      if (v && !v.ok && v.errors && v.errors.length) {
        api.setProgress({ phase: 'repairing', chars: 0 });
        try {
          const r2 = await call('Your previous draw_pid call could not be drawn because of these problems:\n- ' + v.errors.slice(0, 12).join('\n- ') + '\nCall draw_pid again with a corrected, complete topology.');
          r = r2; res = norm(r2.input); repaired = true;
        } catch (e) { if (e && e.code === 'aborted') throw e; }
      }
    }
    api.hideProgress();
    const t = res.topology;
    const counts = [t.equipment.length ? `${t.equipment.length} equipment` : '', t.lines.length ? `${t.lines.length} lines` : '', t.instruments.length ? `${t.instruments.length} instruments` : ''].filter(Boolean).join(', ');
    if (!t.equipment.length && !t.lines.length) {
      api.post({ kind: 'text', engine: 'claude', model: r.model, text: [r.text, res.summary].filter(Boolean).join('\n\n') || 'I could not find a process in this image.', vision: { attachId: rec.id, name: rec.name, kind: rec.kind } });
      return;
    }
    const intro = `I read **${rec.name}** and rebuilt it as an editable P&ID (${counts}). Check the preview, then ${res.mode === 'append' ? 'add it to the drawing' : 'draw it'} — every item stays editable.`;
    const m = api.post({
      kind: 'draw', engine: 'claude', model: r.model,
      text: [intro, r.text, res.summary].filter(Boolean).join('\n\n'),
      draw: { topology: t, mode: res.mode, status: 'pending', repaired },
      vision: { attachId: rec.id, name: rec.name, kind: rec.kind },
    });
    if (m && api.fresh) api.fresh(m.id);
  }

  function chatHandler() {
    let taken = null;
    return {
      id: 'vision',
      match: () => !!st.pending,
      decorate: um => {
        const p = st.pending;
        if (!p) return;
        um.attach = { id: p.id, name: p.name, kind: p.kind, w: p.ow || p.w, h: p.oh || p.h, thumb: p.thumb };
      },
      run: async (text, api) => {
        taken = st.pending;
        clear();
        if (!taken) return;
        const rec = taken;
        try { await runVision(text, api, rec); }
        catch (e) {
          api.hideProgress();
          if (e && e.code === 'aborted') throw e;
          // put the attachment back so the user can try again
          if (!st.pending) { st.pending = rec; renderTray(); }
          const code = e && e.code ? e.code : 'server';
          const hint = { too_large: 'The file is too large for one request — crop the image or export a single PDF page.', bad_request: 'Claude could not read this file. Try a PNG or JPG export.' }[code] || '';
          api.post({ kind: 'error', text: [str(e && e.message) || 'The request failed.', hint, 'The file is still attached — press **Send** to try again.'].filter(Boolean).join(' '), error: { code } });
        }
      },
    };
  }

  /** User bubbles: the attached thumbnail; assistant messages: underlay / settings actions. */
  function renderer(m, b) {
    if (m.role === 'user' && m.attach) {
      const a = m.attach;
      const fig = UI.el('button', { type: 'button', class: 'aip-att', title: a.name });
      if (a.thumb) fig.appendChild(UI.el('img', { src: a.thumb, alt: a.name }));
      else fig.appendChild(UI.el('span', { class: 'aip-att-pdf', html: UI.icon('file-pdf', 22) }));
      fig.appendChild(UI.el('span', { class: 'aip-att-cap' }, `${a.name}${a.w ? ` · ${a.w}×${a.h}` : ''}`));
      fig.addEventListener('click', () => preview(a));
      b.insertBefore(fig, b.firstChild);
      return;
    }
    const v = m.vision;
    if (!v || m.role !== 'assistant') return;
    const rec = st.cache.get(v.attachId);
    const wrap = UI.el('div', { class: 'chat-actions aip-vision-actions' });
    if (v.needKey) {
      const k = UI.el('button', { type: 'button', class: 'btn btn-sm btn-primary' });
      k.innerHTML = UI.icon('key', 13) + '<span>Add API key</span>';
      k.addEventListener('click', () => PID.Chat && PID.Chat.openSettings());
      wrap.appendChild(k);
    }
    if (rec && rec.kind === 'image' && PID.Underlay) {
      const u = UI.el('button', { type: 'button', class: 'btn btn-sm', 'data-tip': 'Place the original image under the sheet as a locked, faded trace layer' });
      u.innerHTML = UI.icon('trace', 13) + `<span>${m.kind === 'draw' ? 'Trace original under the sheet' : 'Trace under the sheet'}</span>`;
      u.addEventListener('click', () => placeUnderlay(rec.id));
      wrap.appendChild(u);
    }
    if (wrap.childNodes.length) b.appendChild(wrap);
  }

  function preview(a) {
    const rec = st.cache.get(a.id);
    const src = rec && rec.href ? rec.href : a.thumb;
    if (!src) return;
    const img = UI.el('img', { class: 'aip-preview-img', src, alt: a.name });
    const buttons = [{ label: 'Close', primary: true }];
    if (rec && rec.href && PID.Underlay) buttons.unshift({ label: 'Trace under the sheet', icon: 'trace', left: true, onClick: () => { placeUnderlay(rec.id); } });
    UI.modal({ title: a.name, body: [img, rec ? null : UI.el('p', { class: 'aip-preview-note' }, 'Only a thumbnail is kept with the chat.')], width: 880, buttons });
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  let inited = false;
  function free(C, sc) { return C.all().some(c => [].concat(c.shortcut || []).indexOf(sc) >= 0) ? undefined : sc; }
  function init() {
    if (inited) return true;
    inited = true;
    const C = PID.Commands;
    if (C) {
      C.register('ai.attachImage', { label: 'Image / PDF to P&ID…', icon: 'image', group: 'tools', shortcut: free(C, 'Alt+Shift+A'), enabled: () => !!PID.Chat, run: () => pickFile() });
      C.register('ai.sketch', { label: 'Sketch to P&ID…', icon: 'scribble', group: 'tools', enabled: () => !!PID.Chat, run: () => openSketch() });
    }
    if (PID.Chat && PID.Chat.hooks) {
      PID.Chat.hooks.handlers.unshift(chatHandler());   // an attachment goes before any phrase handler
      PID.Chat.hooks.renderers.push(renderer);
    }
    PID.bus.on('chat:build', info => { st.tray = null; mountComposer(info); });
    PID.bus.on('ai:settings', () => renderTray());
    mountComposer();
    return true;
  }

  PID.Vision = { init, attach, pending: () => st.pending, clear, pickFile, openSketch, placeUnderlay, _prepare: prepare, _blockOf: blockOf, PROMPT: VISION_PROMPT };
  PID.AIPlus = PID.AIPlus || { parts: [], init() { for (const [name, fn] of this.parts) { try { fn(); } catch (e) { console.error('[PID.AIPlus] ' + name + ' failed:', e); } } return true; } };
  PID.AIPlus.parts.push(['Vision', () => PID.Vision.init()]);
})(window.PID);
