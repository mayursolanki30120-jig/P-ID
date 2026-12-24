/* P&ID Designer — 3D tour and movie (PID.Tour3D).
 *
 * Adds a "Tour" tab next to P&ID | 3D. The tour is a scripted camera flight through the current 3D plant:
 *   - an opening wide shot of the whole plant,
 *   - a visit to each piece of equipment (lowest floor first, then left to right), slowly circling it while a caption
 *     names it (tag, type, floor),
 *   - a closing overview that rises above the plant.
 * Play / pause, restart and a scrub bar control it; dragging the 3D view pauses it.
 * "Record movie" (Tour bar and 3D toolbar) plays the tour from the start and saves it as a video (MP4 where the browser
 * can record it, else WebM) with the tag labels, captions and a title card drawn in.
 *
 * Works on the live plant of js/view3d.js through PID.View3D._state() (camera orbit, frame hooks, renderer).
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const bus = PID.bus;

  const OPEN_S = 4.2;      // opening shot (s)
  const TRAVEL_S = 2.3;    // flight from one stop to the next (s)
  const DWELL_S = 2.0;     // circling at a stop (s)
  const CLOSE_S = 5.0;     // closing overview (s)
  const MAX_STOPS = 8;     // equipment visited (evenly picked when there are more)
  const MOVIE_MAX_W = 1920;
  const FPS = 30;
  const ENCODER_WAIT = 15000; // ms to wait at the end for an encoder that has not delivered anything yet
  const NO_VIDEO = 1000;      // bytes: less than this is a file header without pictures

  const safe = (fn, fb) => { try { return fn(); } catch (e) { console.warn('[PID.Tour3D]', e); return fb; } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const V = () => PID.View3D;
  const S = () => (PID.View3D && typeof PID.View3D._state === 'function' ? PID.View3D._state() : null);

  if (UI && typeof UI.registerIcon === 'function') {
    const reg = (n, svg) => { if (!UI.hasIcon || !UI.hasIcon(n)) UI.registerIcon(n, svg); };
    reg('film', '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 8h4M3 12h4M3 16h4M17 8h4M17 12h4M17 16h4"/>');
    reg('play', '<path d="M7 4.5v15l12-7.5z"/>');
    reg('pause', '<path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z"/>');
    reg('restart', '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4.5h4.5"/>');
    reg('record', '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.6" fill="currentColor"/>');
  }

  const T = {
    inited: false, touring: false, playing: false,
    t: 0, dur: 0, last: 0, keys: [], captions: [], title: '',
    ui: null, rec: null,
  };

  /* ================================================================================================================
   * Path
   * ============================================================================================================== */

  function fitDistance(s, r) {
    const fov = s.camera.fov * Math.PI / 180;
    const fovH = 2 * Math.atan(Math.tan(fov / 2) * s.camera.aspect);
    return r / Math.sin(Math.min(fov, fovH) / 2) * 0.86;
  }
  /** Angle closest to `ref` that equals `a` modulo 2π (keeps the camera turning the short way). */
  function unwrap(a, ref) {
    while (a - ref > Math.PI) a -= Math.PI * 2;
    while (a - ref < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function floorText(id) {
    const d = PID.app && PID.app.doc;
    const it = d && d.get ? d.get(id) : null;
    if (!it || !PID.Model || !PID.Model.floorOf) return '';
    const f = PID.Model.floorOf(it, d.settings);
    return f && (f.set || f.elev) ? `${f.name} · ${PID.Model.fmtElev(f.elev)}` : '';
  }

  /** Build keyframes {t, v:[tx,ty,tz,r,theta,phi]} and captions [{t0,t1,title,sub}] for the current plant. */
  function buildPath() {
    const s = S();
    const THREE = window.THREE;
    if (!s || !s.plant || !s.plant.bounds || !THREE) return false;
    const sph = s.plant.bounds.getBoundingSphere(new THREE.Sphere());
    const c = sph.center.clone();
    const R = Math.max(3, sph.radius);
    const D = fitDistance(s, R);
    const keys = [], caps = [];
    let t = 0;
    const key = (target, r, theta, phi) => keys.push({ t, v: [target.x, target.y, target.z, r, theta, phi] });

    // opening: high and wide, swinging round to the usual iso angle
    let th = 0.62 - 0.7;
    key(c, D * 1.3, th, 0.72);
    t += OPEN_S;
    th = 0.62;
    key(c, D * 1.0, th, 0.98);
    const proj = (PID.app && PID.app.project && PID.app.project.name) || 'Plant';
    caps.push({ t0: 0, t1: OPEN_S, title: proj, sub: '3D plant tour' });

    // stops: equipment, lowest first, then left -> right
    let eq = [];
    s.plant.objects.forEach(o => {
      if (o.kind !== 'equipment' || o.alias || !o.groups || !o.groups.length) return;
      const b = new THREE.Box3();
      o.groups.forEach(g => b.expandByObject(g));
      if (b.isEmpty()) return;
      const bs = b.getBoundingSphere(new THREE.Sphere());
      eq.push({ o, c: bs.center, r: Math.max(0.8, bs.radius), base: b.min.y });
    });
    eq.sort((a, b) => (Math.round(a.base) - Math.round(b.base)) || (a.c.x - b.c.x) || (a.c.z - b.c.z));
    if (eq.length > MAX_STOPS) {
      const pick = [];
      for (let i = 0; i < MAX_STOPS; i++) pick.push(eq[Math.round(i * (eq.length - 1) / (MAX_STOPS - 1))]);
      eq = pick;
    }
    for (const e of eq) {
      // look at it from the outside of the plant (camera on the far side from the centre), a little from above
      const away = Math.hypot(e.c.x - c.x, e.c.z - c.z) > 0.5 ? Math.atan2(e.c.x - c.x, e.c.z - c.z) : th + 0.6;
      const a = unwrap(away, th);
      const r = clamp(fitDistance(s, e.r) * 1.55, 3.5, Math.max(4, D * 0.7));
      t += TRAVEL_S;
      key(e.c, r, a - 0.22, 1.08);
      const t0 = t;
      t += DWELL_S;
      key(e.c, r * 0.94, a + 0.22, 1.0);
      th = a + 0.22;
      const l = e.o.label || {};
      const sub = [l.desc && l.desc !== l.tag ? String(l.desc).split('\n')[0] : '', floorText(e.o.id)].filter(Boolean).join(' — ');
      caps.push({ t0: t0 - 0.4, t1: t + 0.3, title: l.tag || 'Equipment', sub });
    }

    // closing: pull back, then rise above the plant
    t += CLOSE_S * 0.5;
    key(c, D * 1.05, th + 0.7, 0.92);
    const t0 = t;
    t += CLOSE_S * 0.5;
    key(c, D * 1.25, th + 1.25, 0.5);
    const st = s.plant.stats || {};
    const parts = [];
    if (st.equipment) parts.push(`${st.equipment} equipment`);
    if (st.pipes) parts.push(`${st.pipes} lines`);
    if (st.instruments) parts.push(`${st.instruments} instruments`);
    caps.push({ t0: t0 - 0.6, t1: t + 1, title: proj, sub: parts.join(' · ') || 'Overview' });

    T.keys = keys;
    T.captions = caps;
    T.title = proj;
    T.dur = t;
    T.t = clamp(T.t, 0, T.dur);
    return true;
  }

  /** Camera parameters at time t: Catmull-Rom through the keyframes (eased at both ends). */
  function sample(t) {
    const k = T.keys;
    if (!k.length) return null;
    if (t <= k[0].t) return k[0].v.slice();
    if (t >= k[k.length - 1].t) return k[k.length - 1].v.slice();
    let i = 0;
    while (i < k.length - 2 && t > k[i + 1].t) i++;
    const p0 = k[Math.max(0, i - 1)].v, p1 = k[i].v, p2 = k[i + 1].v, p3 = k[Math.min(k.length - 1, i + 2)].v;
    let u = (t - k[i].t) / Math.max(1e-6, k[i + 1].t - k[i].t);
    if (i === 0 || i === k.length - 2) u = u * u * (3 - 2 * u); // ease in / out of the first and last segment
    const u2 = u * u, u3 = u2 * u;
    return p1.map((_, j) => 0.5 * ((2 * p1[j]) + (-p0[j] + p2[j]) * u + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * u2 +
      (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * u3));
  }

  /** Put the camera at the tour position. Sets the orbit directly: Orbit.set() would request another render loop
   *  from inside the frame hook (loops would multiply); callers outside the frame loop call requestRender(). */
  function applyCamera() {
    const s = S();
    const v = sample(T.t);
    if (!s || !s.orbit || !v) return;
    const o = s.orbit;
    o.goal.target.set(v[0], v[1], v[2]);
    o.goal.r = clamp(v[3], o.minR, o.maxR);
    o.goal.theta = v[4];
    o.goal.phi = clamp(v[5], 0.001, Math.PI / 2 - 0.005);
    o.cur.target.copy(o.goal.target);
    o.cur.r = o.goal.r; o.cur.theta = o.goal.theta; o.cur.phi = o.goal.phi;
    o.apply();
  }

  function captionAt(t) {
    return T.captions.find(c => t >= c.t0 && t <= c.t1) || null;
  }

  /* ================================================================================================================
   * Playback
   * ============================================================================================================== */

  function frameHook() {
    if (!T.touring || !T.playing) return false;
    const now = performance.now();
    const dt = clamp((now - T.last) / 1000, 0, 0.1);
    T.last = now;
    T.t = Math.min(T.dur, T.t + dt);
    applyCamera();
    if (T.rec) drawMovieFrame();
    syncUI();
    if (T.t >= T.dur) { finished(); return false; }
    return true;
  }

  function play() {
    if (!T.touring) return;
    if (!T.keys.length && !buildPath()) { UI.toast('Nothing to tour yet — add some equipment to the drawing.', { type: 'warn' }); return; }
    if (T.t >= T.dur) T.t = 0;
    T.playing = true;
    T.last = performance.now();
    applyCamera();
    V().requestRender();
    syncUI();
  }
  function pause() {
    T.playing = false;
    syncUI();
  }
  function restart() {
    T.t = 0;
    applyCamera();
    V().requestRender();
    play();
  }
  function seek(t) {
    T.t = clamp(t, 0, T.dur);
    applyCamera();
    V().requestRender();
    syncUI();
  }
  function finished() {
    T.playing = false;
    if (T.rec) stopRecording(true);
    syncUI();
  }

  /* ================================================================================================================
   * Tour mode (tab)
   * ============================================================================================================== */

  function enterTour(opts = {}) {
    const v = V(), s = S();
    if (!v || !s) return false;
    if (!v.isActive()) v.show();
    if (!S().renderer || !S().plant) { UI.toast('The 3D view is not available.', { type: 'error' }); return false; }
    T.touring = true;
    s.touring = true;
    if (v.syncToggle) v.syncToggle();
    buildUI();
    s.el.classList.add('tour-on');
    T.t = 0;
    buildPath();
    if (opts.play !== false) play(); else { applyCamera(); V().requestRender(); syncUI(); }
    bus.emit('status', '3D tour — space to pause · drag to look around (pauses the tour) · Esc to leave');
    return true;
  }
  function exitTour() {
    if (!T.touring) return;
    if (T.rec) stopRecording(false);
    T.touring = false;
    T.playing = false;
    const s = S();
    if (s) {
      s.touring = false;
      if (s.el) s.el.classList.remove('tour-on');
    }
    if (V() && V().syncToggle) V().syncToggle();
    syncUI();
  }

  /* ================================================================================================================
   * Movie recording
   * ============================================================================================================== */

  let mp4Failed = false; // the MP4 encoder gave no pictures: use WebM from then on
  const bytesOf = chunks => chunks.reduce((n, c) => n + c.size, 0);

  function pickMime() {
    if (!window.MediaRecorder) return null;
    // MP4 (H.264) first: it plays and shares everywhere (phones, PowerPoint); WebM where MP4 cannot be recorded
    const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    return list.filter(m => !mp4Failed || !/mp4/.test(m)).find(m => safe(() => MediaRecorder.isTypeSupported(m), false)) || '';
  }

  function startRecording() {
    const mime = pickMime();
    if (mime === null || !HTMLCanvasElement.prototype.captureStream) {
      UI.toast('This browser cannot record video. Try Chrome or Edge.', { type: 'error' });
      return;
    }
    if (!T.touring && !enterTour({ play: false })) return;
    if (T.rec) return;
    const s = S();
    const src = s.renderer.domElement;
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    const w = even(Math.min(src.width, MOVIE_MAX_W));
    const h = even(src.height * w / src.width);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(FPS);
    let rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : { videoBitsPerSecond: 8e6 }); } catch (e) {
      UI.toast('Could not start the video recorder.', { type: 'error' });
      return;
    }
    const chunks = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    T.rec = { rec, canvas, ctx, chunks, mime: rec.mimeType || mime || 'video/webm', keep: true, t0: performance.now() };
    rec.onstop = () => {
      const r = T.rec && T.rec.rec === rec ? T.rec : { chunks, keep: rec._keep, mime: rec.mimeType };
      T.rec = null;
      stream.getTracks().forEach(tr => tr.stop());
      syncUI();
      if (!rec._keep) return;
      const type = (r.mime || 'video/webm').split(';')[0];
      if (bytesOf(chunks) < NO_VIDEO) {
        const again = /mp4/.test(type);
        if (again) mp4Failed = true;
        UI.toast(again ? 'The movie could not be saved: the MP4 video encoder is busy or not available. Record it again and it is saved as WebM.' :
          'The movie could not be saved: the video encoder gave no pictures.', { type: 'error', timeout: 10000 });
        return;
      }
      const blob = new Blob(chunks, { type });
      const name = (T.title || 'plant').replace(/[\\/:*?"<>|]+/g, '_');
      UI.download(`${name} - 3D tour.${/mp4/.test(type) ? 'mp4' : 'webm'}`, blob, type);
      UI.toast(`3D tour movie saved (${Math.round(T.dur)} s)`, { type: 'success' });
      if (PID.History && typeof PID.History.log === 'function') safe(() => PID.History.log('export', 'Exported 3D tour movie'));
    };
    rec._keep = true;
    T.t = 0;
    applyCamera();
    rec.start(250);
    play();
    syncUI();
  }
  function stopRecording(keep) {
    const r = T.rec;
    if (!r) return;
    clearInterval(r.wait);
    r.rec._keep = !!keep;
    const stop = () => { clearInterval(r.wait); if (r.rec.state !== 'inactive') safe(() => r.rec.stop()); };
    // An encoder can start seconds late, and stop() drops what it has not delivered: wait for its first pictures.
    if (keep && bytesOf(r.chunks) < NO_VIDEO) {
      const until = performance.now() + ENCODER_WAIT;
      r.saving = true;
      r.wait = setInterval(() => { if (bytesOf(r.chunks) >= NO_VIDEO || performance.now() > until) stop(); }, 100);
    } else stop();
    if (!keep) UI.toast('Recording cancelled', { type: 'info' });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /** One movie frame: background, the WebGL frame just rendered, tag labels, caption, title card. */
  function drawMovieFrame() {
    const s = S(), R = T.rec;
    if (!s || !R) return;
    const { ctx, canvas } = R;
    const W = canvas.width, H = canvas.height;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, dark ? '#1d2128' : '#f5f7fa');
    grad.addColorStop(1, dark ? '#121418' : '#dde2e8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(s.renderer.domElement, 0, 0, W, H);
    const k = W / (s.el.clientWidth || W);
    const font = getComputedStyle(s.el).fontFamily || 'sans-serif';
    // tag labels (as laid out on screen)
    s.labelNodes.forEach(n => {
      if (!n.vis) return;
      const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(n.el.style.transform || '');
      if (!m) return;
      const x = +m[1] * k, y = +m[2] * k, w = n.w * k, h = n.h * k;
      ctx.fillStyle = dark ? 'rgba(27,30,36,0.9)' : 'rgba(255,255,255,0.92)';
      roundRect(ctx, x, y, w, h, 4 * k);
      ctx.fill();
      ctx.fillStyle = dark ? '#e5e8ec' : '#1b2130';
      ctx.font = `${n.l.major ? 600 : 500} ${(n.l.major ? 12 : 10.5) * k}px ${font}`;
      ctx.textBaseline = 'middle';
      const tag = n.el.querySelector('.v3d-label-tag');
      const desc = n.el.querySelector('.v3d-label-desc');
      ctx.fillText(tag ? tag.textContent : '', x + 6 * k, y + (desc ? h * 0.32 : h / 2));
      if (desc) {
        ctx.fillStyle = dark ? '#a3aab5' : '#586172';
        ctx.font = `400 ${9.5 * k}px ${font}`;
        ctx.fillText(desc.textContent, x + 6 * k, y + h * 0.72);
      }
    });
    // caption (lower left)
    const cap = captionAt(T.t);
    const u = Math.max(1, W / 1280);
    if (cap) {
      const fade = clamp(Math.min(T.t - cap.t0, cap.t1 - T.t) / 0.4, 0, 1);
      ctx.globalAlpha = fade;
      ctx.font = `700 ${26 * u}px ${font}`;
      const tw = ctx.measureText(cap.title).width;
      ctx.font = `400 ${16 * u}px ${font}`;
      const sw = cap.sub ? ctx.measureText(cap.sub).width : 0;
      const bw = Math.max(tw, sw) + 36 * u, bh = (cap.sub ? 74 : 50) * u;
      const bx = 28 * u, by = H - bh - 28 * u;
      ctx.fillStyle = 'rgba(16,22,32,0.78)';
      roundRect(ctx, bx, by, bw, bh, 10 * u);
      ctx.fill();
      ctx.fillStyle = '#4c8dff';
      ctx.fillRect(bx, by + 12 * u, 4 * u, bh - 24 * u);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `700 ${26 * u}px ${font}`;
      ctx.fillText(cap.title, bx + 20 * u, by + 34 * u);
      if (cap.sub) {
        ctx.fillStyle = '#c9d3e0';
        ctx.font = `400 ${16 * u}px ${font}`;
        ctx.fillText(cap.sub, bx + 20 * u, by + 60 * u);
      }
      ctx.globalAlpha = 1;
    }
    // small credit (top right)
    ctx.font = `500 ${12 * u}px ${font}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = dark ? 'rgba(229,232,236,0.7)' : 'rgba(27,33,48,0.6)';
    ctx.fillText('P&ID Designer · 3D tour', W - 20 * u, 26 * u);
    ctx.textAlign = 'left';
  }

  /* ================================================================================================================
   * UI
   * ============================================================================================================== */

  const fmtT = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function btn(icon, tip, onClick, cls) {
    const b = UI.el('button', { type: 'button', class: `icon-btn sm ${cls || ''}`, 'aria-label': tip, 'data-tip': tip, html: UI.icon(icon, 15) });
    b.addEventListener('click', e => { e.preventDefault(); onClick(b); });
    b.addEventListener('mousedown', e => e.preventDefault());
    return b;
  }

  function buildUI() {
    const s = S();
    if (!s || !s.el) return;
    // "Tour" tab in the P&ID | 3D switch
    if (s.toggleEl && !s.toggleEl.querySelector('[data-mode="tour"]')) {
      const b = UI.el('button', { type: 'button', role: 'tab', 'aria-selected': 'false', dataset: { mode: 'tour' }, html: UI.icon('film', 14) + '<span>Tour</span>' });
      b.setAttribute('data-tip', '3D tour — fly through the plant · record a movie');
      b.addEventListener('click', () => { if (T.touring) { if (!T.playing) play(); } else enterTour(); });
      b.addEventListener('mousedown', e => e.preventDefault());
      s.toggleEl.appendChild(b);
      const b3 = s.toggleEl.querySelector('[data-mode="3d"]');
      if (b3) b3.addEventListener('click', () => exitTour());
    }
    // "Record movie" in the 3D toolbar
    if (s.barEl && !s.barEl.querySelector('.tour-rec-btn')) {
      s.barEl.appendChild(btn('record', 'Record a 3D tour movie (video)', () => startRecording(), 'tour-rec-btn'));
    }
    if (T.ui) return;
    // tour bar (bottom centre) + on-screen caption
    const bar = UI.el('div', { class: 'tour-bar', role: 'toolbar', 'aria-label': '3D tour' });
    const playBtn = btn('play', 'Play', () => (T.playing ? pause() : play()), 'tour-play');
    const restartBtn = btn('restart', 'Restart', () => restart());
    const range = UI.el('input', { type: 'range', class: 'tour-range', min: '0', max: '1000', value: '0', 'aria-label': 'Tour position' });
    range.addEventListener('input', () => { pause(); seek(+range.value / 1000 * T.dur); });
    const time = UI.el('span', { class: 'tour-time' }, '0:00');
    const recBtn = UI.el('button', { type: 'button', class: 'btn btn-sm tour-rec', 'data-tip': 'Play the tour from the start and save it as a video' },
      UI.el('span', { class: 'btn-icon', html: UI.icon('record', 14) }), UI.el('span', { class: 'tour-rec-label' }, 'Record movie'));
    recBtn.addEventListener('click', () => (T.rec ? stopRecording(false) : startRecording()));
    const exitBtn = btn('x', 'Leave the tour (back to 3D)', () => { exitTour(); bus.emit('status', ''); });
    bar.append(playBtn, restartBtn, range, time, UI.el('span', { class: 'v3d-sep' }), recBtn, exitBtn);
    const cap = UI.el('div', { class: 'tour-caption', 'aria-live': 'polite' },
      UI.el('div', { class: 'tour-cap-title' }), UI.el('div', { class: 'tour-cap-sub' }));
    s.el.append(bar, cap);
    T.ui = { bar, playBtn, range, time, recBtn, cap, capKey: '' };
    // looking around by hand pauses the tour (not while recording)
    const host = s.canvasHost || s.el;
    host.addEventListener('pointerdown', () => { if (T.touring && T.playing && !T.rec) pause(); }, true);
    host.addEventListener('wheel', () => { if (T.touring && T.playing && !T.rec) pause(); }, { capture: true, passive: true });
    syncUI();
  }

  function syncUI() {
    const u = T.ui;
    if (!u) return;
    u.bar.hidden = !T.touring;
    u.cap.hidden = !T.touring;
    if (!T.touring) return;
    u.playBtn.innerHTML = UI.icon(T.playing ? 'pause' : 'play', 15);
    u.playBtn.setAttribute('aria-label', T.playing ? 'Pause' : 'Play');
    u.playBtn.setAttribute('data-tip', T.playing ? 'Pause (Space)' : 'Play (Space)');
    u.range.value = String(T.dur ? Math.round(T.t / T.dur * 1000) : 0);
    u.time.textContent = `${fmtT(T.t)} / ${fmtT(T.dur)}`;
    u.recBtn.classList.toggle('recording', !!T.rec);
    u.recBtn.querySelector('.tour-rec-label').textContent = T.rec ? (T.rec.saving ? 'Saving movie… · Cancel' : `Recording ${fmtT(T.t)} · Cancel`) : 'Record movie';
    u.range.disabled = !!T.rec;
    const c = captionAt(T.t);
    const key = c ? c.title + '|' + c.sub : '';
    if (key !== u.capKey) {
      u.capKey = key;
      u.cap.classList.toggle('on', !!c);
      if (c) {
        u.cap.querySelector('.tour-cap-title').textContent = c.title;
        u.cap.querySelector('.tour-cap-sub').textContent = c.sub || '';
      }
    }
  }

  function onKey(e) {
    if (!T.touring) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.target.type !== 'range') return;
    if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); e.stopPropagation(); if (T.playing) pause(); else play(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); exitTour(); }
  }

  /* ================================================================================================================
   * Init
   * ============================================================================================================== */

  function init() {
    if (T.inited) return Tour3D;
    T.inited = true;
    const s = S();
    if (s) {
      s.frameHooks = s.frameHooks || [];
      if (s.frameHooks.indexOf(frameHook) < 0) s.frameHooks.push(frameHook);
      if (s.toggleEl) buildUI();
    }
    if (PID.Commands) {
      PID.Commands.register('view.tour3d', { label: '3D tour', icon: 'film', group: 'view', run: () => enterTour() });
      PID.Commands.register('view.recordTour3d', { label: 'Record 3D tour movie', icon: 'record', group: 'view', run: () => startRecording() });
    }
    window.addEventListener('keydown', onKey, true);
    bus.on('view3d:change', e => {
      if (e && e.active) buildUI();
      else exitTour();
    });
    // the drawing changed while touring: rebuild the path, keep the position
    bus.on('view3d:rebuilt', () => { if (T.touring) { buildPath(); applyCamera(); V().requestRender(); syncUI(); } });
    return Tour3D;
  }

  const Tour3D = {
    init, enterTour, exitTour, play, pause, restart, seek, startRecording, stopRecording,
    get state() { return { touring: T.touring, playing: T.playing, t: T.t, dur: T.dur, recording: !!T.rec, stops: T.captions.length - 2 }; },
    _buildPath: buildPath, _sample: sample,
  };
  PID.Tour3D = Tour3D;
})(window.PID);
