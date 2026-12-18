/* P&ID Designer — voice input and spoken replies for the Assistant (PID.Voice).
 *
 *   Dictation   microphone button in the Assistant's message box (command ai.voice, Alt+Shift+S). Uses the browser's
 *               Web Speech API (SpeechRecognition / webkitSpeechRecognition): the live transcript is written into the
 *               message box while you speak, with the interim words highlighted in a bar above it. Language select
 *               (English variants, Hindi and other Indian languages, and the major world languages — whatever the
 *               browser's speech service supports). Optional "send when I stop speaking".
 *   Replies     speaker toggle in the Assistant header (ai.speakReplies): new Assistant replies are read aloud with
 *               speechSynthesis in a voice matching the language. "Read aloud" buttons on explanations use speak().
 *   Unsupported browsers (no SpeechRecognition, e.g. Firefox, headless test browsers): the microphone is not shown;
 *   with no speechSynthesis the speaker toggle is not shown either. Settings: localStorage 'pid.voice'.
 *
 * API: init(); supported(); canSpeak(); start(); stop(); toggle(); listening(); speak(text, {force}); cancelSpeech();
 *      settings(); saveSettings(patch); openSettings(); LANGS; _useRecognition(Ctor) (tests: inject a fake engine)
 */
(function (PID) {
  'use strict';
  if (!PID) return;

  const UI = PID.UI;
  const KEY = 'pid.voice';
  const str = v => (v === null || v === undefined ? '' : String(v));
  function safe(fn, fb) { try { return fn(); } catch (e) { console.error('[PID.Voice]', e); return fb; } }

  if (UI && UI.registerIcon) {
    if (!UI.hasIcon('mic')) UI.registerIcon('mic', '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21M8.5 21h7"/>');
    if (!UI.hasIcon('mic-off')) UI.registerIcon('mic-off', '<path d="M3 3l18 18"/><path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.7-1.3"/><path d="M5.5 11a6.5 6.5 0 0 0 10.7 5M18.5 11a6.4 6.4 0 0 1-.6 2.7"/><path d="M12 17.5V21M8.5 21h7"/>');
    if (!UI.hasIcon('volume')) UI.registerIcon('volume', '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>');
    if (!UI.hasIcon('volume-off')) UI.registerIcon('volume-off', '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>');
  }

  // BCP-47 tags; recognition support depends on the browser's speech service (Chrome / Edge cover all of these)
  const LANGS = [
    ['en-US', 'English (United States)'], ['en-GB', 'English (United Kingdom)'], ['en-IN', 'English (India)'], ['en-AU', 'English (Australia)'],
    ['hi-IN', 'हिन्दी — Hindi'], ['mr-IN', 'मराठी — Marathi'], ['gu-IN', 'ગુજરાતી — Gujarati'], ['bn-IN', 'বাংলা — Bengali'],
    ['ta-IN', 'தமிழ் — Tamil'], ['te-IN', 'తెలుగు — Telugu'], ['kn-IN', 'ಕನ್ನಡ — Kannada'], ['ml-IN', 'മലയാളം — Malayalam'],
    ['pa-IN', 'ਪੰਜਾਬੀ — Punjabi'], ['ur-PK', 'اردو — Urdu'],
    ['ar-SA', 'العربية — Arabic'], ['de-DE', 'Deutsch — German'], ['es-ES', 'Español — Spanish'], ['es-MX', 'Español (México)'],
    ['fr-FR', 'Français — French'], ['it-IT', 'Italiano — Italian'], ['nl-NL', 'Nederlands — Dutch'], ['pl-PL', 'Polski — Polish'],
    ['pt-BR', 'Português (Brasil)'], ['pt-PT', 'Português (Portugal)'], ['ru-RU', 'Русский — Russian'], ['tr-TR', 'Türkçe — Turkish'],
    ['sv-SE', 'Svenska — Swedish'], ['id-ID', 'Bahasa Indonesia'], ['ms-MY', 'Bahasa Melayu'], ['th-TH', 'ไทย — Thai'],
    ['vi-VN', 'Tiếng Việt — Vietnamese'], ['zh-CN', '中文 (普通话) — Chinese'], ['ja-JP', '日本語 — Japanese'], ['ko-KR', '한국어 — Korean'],
  ];
  const langName = tag => { const l = LANGS.find(x => x[0] === tag); return l ? l[1] : tag; };

  const st = {
    Rec: null, rec: null, listening: false, starting: false, base: '', finalText: '', interim: '', error: '',
    micBtn: null, bar: null, spkBtn: null, input: null, compose: null, lastSpoken: null, stopReason: '',
  };

  /* ================================================================================================================
   * Settings
   * ============================================================================================================== */

  function defaultLang() {
    const n = str(typeof navigator !== 'undefined' && (navigator.language || '')).trim();
    if (LANGS.some(l => l[0] === n)) return n;
    const pre = n.split('-')[0];
    const m = LANGS.find(l => l[0].split('-')[0] === pre);
    return m ? m[0] : 'en-US';
  }
  function settings() {
    let o = {};
    try { o = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { o = {}; }
    return { lang: o.lang || defaultLang(), autoSend: !!o.autoSend, speak: !!o.speak, rate: +o.rate > 0 ? +o.rate : 1, voice: str(o.voice) };
  }
  function saveSettings(patch) {
    const s = Object.assign(settings(), patch || {});
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
    if (st.rec) st.rec.lang = s.lang;
    refresh();
    PID.bus.emit('voice:settings', s);
    return s;
  }

  /* ================================================================================================================
   * Recognition
   * ============================================================================================================== */

  function detect() { return st.Rec || (typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null; }
  function supported() { return !!detect(); }
  function canSpeak() { return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function'; }
  const listening = () => st.listening;

  const ERRORS = {
    'not-allowed': 'Microphone access was blocked. Allow the microphone for this page (click the icon at the left of the address bar) and try again.',
    'service-not-allowed': 'The browser does not allow speech recognition here. In Chrome or Edge it needs an internet connection and microphone permission.',
    'audio-capture': 'No microphone was found. Connect one, or check that no other app is using it.',
    network: 'Speech recognition needs an internet connection in this browser (the audio is transcribed by the browser’s speech service).',
    'language-not-supported': 'This language is not supported by the browser’s speech service. Pick another one.',
    'no-speech': 'No speech was heard. Click the microphone and try again.',
  };

  function setInput(text) {
    const inp = st.input;
    if (!inp) return;
    inp.value = text;
    inp.dispatchEvent(new Event('input'));
    inp.scrollTop = inp.scrollHeight;
  }
  const joinText = (a, b) => (!a ? b : !b ? a : /\s$/.test(a) ? a + b : a + ' ' + b);

  function start() {
    const Rec = detect();
    if (!Rec) { UI.toast('Voice input is not available in this browser. Use Chrome or Edge for dictation.', { type: 'info', timeout: 5000 }); return false; }
    if (st.listening || st.starting) return true;
    if (PID.Chat) { if (!PID.Chat._state.inited) PID.Chat.init(); PID.Chat.open({ focus: false }); }
    mount();
    cancelSpeech();
    const s = settings();
    let rec;
    try { rec = new Rec(); } catch (e) { UI.toast('The speech recogniser could not start.', { type: 'error' }); return false; }
    rec.lang = s.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    st.rec = rec;
    st.base = str(st.input && st.input.value).replace(/\s+$/, '');
    st.finalText = ''; st.interim = ''; st.error = ''; st.stopReason = '';
    rec.onstart = () => { st.starting = false; st.listening = true; refresh(); };
    rec.onresult = e => {
      let fin = '', interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const t = str(r[0] && r[0].transcript);
        if (r.isFinal) fin = joinText(fin, t.trim()); else interim = joinText(interim, t.trim());
      }
      st.finalText = fin; st.interim = interim;
      setInput(joinText(joinText(st.base, fin), interim));
      // "send it" / "send message" at the end of a final phrase sends
      if (/\b(send it|send message|send now)[.!]?$/i.test(fin.trim()) && !interim) {
        st.finalText = fin.replace(/\s*\b(send it|send message|send now)[.!]?$/i, '');
        setInput(joinText(st.base, st.finalText));
        st.stopReason = 'send';
        safe(() => rec.stop());
      }
      renderBar();
    };
    rec.onerror = e => {
      const code = str(e && e.error);
      if (code === 'aborted') return;
      st.error = ERRORS[code] || `Speech recognition stopped (${code || 'unknown error'}).`;
      // the bar above the message box shows the message; a toast only when the Assistant is out of sight
      const seen = st.bar && st.bar.isConnected && PID.Chat && PID.Chat.panelVisible && safe(() => PID.Chat.panelVisible(), false);
      if (!seen && code !== 'no-speech') UI.toast(st.error, { type: 'warn', timeout: 6500 });
      renderBar();
    };
    rec.onend = () => {
      const was = st.listening;
      st.listening = false; st.starting = false;
      const text = joinText(st.base, st.finalText).trim();
      setInput(text);
      st.interim = '';
      st.rec = null;
      refresh();
      if (was && text && (st.stopReason === 'send' || (settings().autoSend && st.stopReason !== 'user'))) {
        if (PID.Chat && !PID.Chat.isBusy()) { setInput(''); PID.Chat.send(text); }
      } else if (st.input) { try { st.input.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    };
    st.starting = true;
    refresh();
    try { rec.start(); } catch (e) { st.starting = false; st.rec = null; refresh(); UI.toast('The microphone could not be started: ' + str(e && e.message), { type: 'error' }); return false; }
    return true;
  }
  function stop(reason) {
    st.stopReason = reason || 'user';
    if (st.rec) safe(() => st.rec.stop());
    else { st.listening = false; st.starting = false; refresh(); }
  }
  function toggle() { return st.listening || st.starting ? (stop('user'), false) : start(); }

  /* ================================================================================================================
   * Speech synthesis
   * ============================================================================================================== */

  /** Markdown-lite -> speakable text. */
  function speakable(text) {
    let t = str(text)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/_([^_]+)_/g, '$1')
      .replace(/^\s*[-*•]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/\s*(→|->|=>)\s*/g, ' to ').replace(/[▸›]/g, ', ').replace(/[·|]/g, ', ')
      .replace(/[⛔⚠ℹ]/g, '').replace(/\[[^\]]*\]/g, '')
      .replace(/\n{2,}/g, '. ').replace(/\n/g, '. ').replace(/\s+/g, ' ').replace(/\.\s*\./g, '.').trim();
    if (t.length > 900) { const cut = t.lastIndexOf('. ', 880); t = t.slice(0, cut > 300 ? cut + 1 : 880) + ' The rest is in the chat.'; }
    return t;
  }
  function pickVoice(lang) {
    const vs = safe(() => window.speechSynthesis.getVoices(), []) || [];
    const s = settings();
    if (s.voice) { const v = vs.find(x => x.voiceURI === s.voice); if (v) return v; }
    return vs.find(v => v.lang === lang) || vs.find(v => str(v.lang).replace('_', '-').split('-')[0] === lang.split('-')[0]) || null;
  }
  function speak(text, opts) {
    opts = opts || {};
    if (!canSpeak()) return false;
    const s = settings();
    if (!s.speak && !opts.force) return false;
    const t = speakable(text);
    if (!t) return false;
    const u = new window.SpeechSynthesisUtterance(t);
    u.lang = s.lang;
    u.rate = s.rate;
    const v = pickVoice(s.lang);
    if (v) u.voice = v;
    safe(() => { window.speechSynthesis.cancel(); window.speechSynthesis.speak(u); });
    st.lastSpoken = t;
    return true;
  }
  function cancelSpeech() { if (canSpeak()) safe(() => window.speechSynthesis.cancel()); }

  /* ================================================================================================================
   * UI
   * ============================================================================================================== */

  function mount(info) {
    const S = PID.Chat && PID.Chat._state;
    const compose = (info && info.compose) || (S && S.compose);
    const input = (info && info.input) || (S && S.input);
    const head = (info && info.head) || (S && S.head);
    if (!compose || !input) return false;
    st.compose = compose; st.input = input;
    // microphone (only when the browser can recognise speech)
    if (!compose.querySelector('.aip-mic-btn')) {
      const mic = UI.el('button', { type: 'button', class: 'icon-btn aip-mic-btn', 'aria-label': 'Dictate', 'aria-pressed': 'false', 'data-tip-pos': 'top-left' });
      mic.addEventListener('mousedown', e => e.preventDefault());
      mic.addEventListener('click', () => toggle());
      mic.addEventListener('contextmenu', e => { e.preventDefault(); langMenu(mic); });
      const send = compose.querySelector('.chat-send');
      compose.insertBefore(mic, send || null);
      st.micBtn = mic;
      st.bar = UI.el('div', { class: 'aip-voice-bar', hidden: true, role: 'status', 'aria-live': 'polite' });
      compose.parentNode.insertBefore(st.bar, compose);
      input.addEventListener('keydown', e => {
        if (e.key === 'Escape' && (st.listening || st.starting)) { e.preventDefault(); e.stopPropagation(); stop('user'); return; }
        // app shortcuts are off while typing; dictation and attach also work from the message box
        if (!e.altKey || e.isComposing || !PID.Commands || !PID.Commands.match) return;
        const n = safe(() => PID.Commands.match(e), null);
        if (n === 'ai.voice' || n === 'ai.attachImage') { e.preventDefault(); e.stopPropagation(); PID.Commands.run(n); }
      }, true);
      input.addEventListener('input', () => { if (!st.listening) cancelSpeech(); });
    }
    // speaker toggle in the header
    if (head && !head.querySelector('.aip-spk-btn')) {
      const spk = UI.el('button', { type: 'button', class: 'icon-btn chat-head-btn aip-spk-btn', 'aria-pressed': 'false', 'data-tip-pos': 'bottom-left' });
      spk.addEventListener('click', () => { const on = !settings().speak; saveSettings({ speak: on }); if (!on) cancelSpeech(); UI.toast(on ? 'Assistant replies will be read aloud.' : 'Spoken replies off.', { type: 'info', timeout: 2200 }); });
      spk.addEventListener('contextmenu', e => { e.preventDefault(); openSettings(); });
      const anchor = head.querySelector('.chat-review-btn');
      head.insertBefore(spk, anchor || null);
      st.spkBtn = spk;
    }
    refresh();
    return true;
  }

  function refresh() {
    const s = settings();
    const fmt = sc => (PID.Commands && PID.Commands.format ? PID.Commands.format(sc) : sc);
    const cmd = PID.Commands && PID.Commands.get ? PID.Commands.get('ai.voice') : null;
    const sc = cmd && cmd.shortcut ? ` (${fmt([].concat(cmd.shortcut)[0])})` : '';
    if (st.micBtn) {
      const ok = supported();
      st.micBtn.hidden = !ok;
      const on = st.listening || st.starting;
      st.micBtn.innerHTML = UI.icon(on ? 'mic' : 'mic', 16);
      st.micBtn.classList.toggle('listening', on);
      st.micBtn.setAttribute('aria-pressed', String(on));
      st.micBtn.setAttribute('aria-label', on ? 'Stop dictation' : 'Dictate');
      st.micBtn.setAttribute('data-tip', on ? 'Stop dictation (Esc)' : `Dictate${sc} · ${langName(s.lang).split(' — ').pop()} · right-click for language`);
    }
    if (st.spkBtn) {
      st.spkBtn.hidden = !canSpeak();
      st.spkBtn.innerHTML = UI.icon(s.speak ? 'volume' : 'volume-off', 15);
      st.spkBtn.classList.toggle('active', s.speak);
      st.spkBtn.setAttribute('aria-pressed', String(s.speak));
      st.spkBtn.setAttribute('aria-label', s.speak ? 'Stop reading replies aloud' : 'Read replies aloud');
      st.spkBtn.setAttribute('data-tip', s.speak ? 'Spoken replies: on (right-click for voice settings)' : 'Spoken replies: off (right-click for voice settings)');
    }
    renderBar();
  }

  function renderBar() {
    const b = st.bar;
    if (!b) return;
    const on = st.listening || st.starting;
    b.hidden = !on && !st.error;
    b.classList.toggle('error', !on && !!st.error);
    b.textContent = '';
    if (b.hidden) return;
    const s = settings();
    if (!on) {
      b.appendChild(UI.el('span', { class: 'aip-vb-err', html: UI.icon('mic-off', 14) }));
      b.appendChild(UI.el('span', { class: 'aip-vb-text' }, st.error));
      const x = UI.el('button', { type: 'button', class: 'icon-btn aip-vb-x', 'aria-label': 'Dismiss', html: UI.icon('x', 13) });
      x.addEventListener('click', () => { st.error = ''; renderBar(); });
      b.appendChild(x);
      return;
    }
    const row1 = UI.el('div', { class: 'aip-vb-row' }), row2 = UI.el('div', { class: 'aip-vb-row aip-vb-ctl' });
    row1.appendChild(UI.el('span', { class: 'aip-vb-dot' + (st.starting ? ' starting' : '') }));
    const sel = UI.el('select', { class: 'aip-vb-lang', 'aria-label': 'Dictation language' });
    for (const [tag, name] of LANGS) sel.appendChild(UI.el('option', { value: tag, selected: tag === s.lang }, name));
    sel.addEventListener('change', () => {
      saveSettings({ lang: sel.value });
      // the recogniser takes the language at start: restart quietly
      if (st.rec) { const keep = joinText(st.base, st.finalText); st.stopReason = 'restart'; const r = st.rec; r.onend = () => { st.rec = null; st.listening = false; setInput(keep); start(); }; safe(() => r.stop()); }
    });
    const label = st.starting ? 'Starting the microphone…' : st.interim || st.finalText ? '' : 'Listening — speak now';
    const txt = UI.el('span', { class: 'aip-vb-text' });
    if (label) txt.appendChild(UI.el('span', { class: 'aip-vb-hint' }, label));
    else {
      if (st.finalText) txt.appendChild(UI.el('span', { class: 'aip-vb-final' }, st.finalText.split(' ').slice(-10).join(' ') + ' '));
      if (st.interim) txt.appendChild(UI.el('span', { class: 'aip-vb-interim' }, st.interim));
    }
    const auto = UI.el('label', { class: 'aip-vb-auto', 'data-tip': 'Send the message when you stop speaking. You can also say "send it".', 'data-tip-pos': 'top' },
      UI.el('input', { type: 'checkbox', checked: s.autoSend }), UI.el('span', {}, 'Auto-send'));
    auto.querySelector('input').addEventListener('change', e => saveSettings({ autoSend: e.target.checked }));
    const stopB = UI.el('button', { type: 'button', class: 'btn btn-sm aip-vb-stop' });
    stopB.innerHTML = UI.icon('stop', 12) + '<span>Done</span>';
    stopB.addEventListener('mousedown', e => e.preventDefault());
    stopB.addEventListener('click', () => stop('done'));
    row1.appendChild(txt);
    row2.appendChild(sel); row2.appendChild(auto); row2.appendChild(UI.el('span', { class: 'spacer' })); row2.appendChild(stopB);
    b.appendChild(row1); b.appendChild(row2);
  }

  function langMenu(anchor) {
    const s = settings();
    const items = LANGS.map(([tag, name]) => ({ label: name, checked: tag === s.lang, onClick: () => saveSettings({ lang: tag }) }));
    items.push('-', { label: 'Voice settings…', icon: 'settings', onClick: () => openSettings() });
    UI.dropdown(anchor, items, { maxHeight: 420 });
  }

  function openSettings() {
    const s = settings();
    const lang = UI.el('select', { class: 'input', id: 'aip-v-lang' });
    for (const [tag, name] of LANGS) lang.appendChild(UI.el('option', { value: tag, selected: tag === s.lang }, name));
    const auto = UI.el('input', { type: 'checkbox', id: 'aip-v-auto', checked: s.autoSend });
    const spk = UI.el('input', { type: 'checkbox', id: 'aip-v-spk', checked: s.speak, disabled: !canSpeak() });
    const voice = UI.el('select', { class: 'input', id: 'aip-v-voice', disabled: !canSpeak() });
    const fillVoices = () => {
      voice.textContent = '';
      voice.appendChild(UI.el('option', { value: '' }, 'Automatic (matches the language)'));
      const vs = canSpeak() ? (safe(() => window.speechSynthesis.getVoices(), []) || []) : [];
      const pre = lang.value.split('-')[0];
      vs.filter(v => str(v.lang).replace('_', '-').split('-')[0] === pre).forEach(v => voice.appendChild(UI.el('option', { value: v.voiceURI, selected: v.voiceURI === s.voice }, `${v.name} (${v.lang})`)));
    };
    fillVoices();
    lang.addEventListener('change', fillVoices);
    if (canSpeak()) safe(() => window.speechSynthesis.addEventListener('voiceschanged', fillVoices, { once: true }));
    const rate = UI.el('input', { type: 'range', min: '0.6', max: '1.6', step: '0.1', value: String(s.rate), id: 'aip-v-rate' });
    const rateOut = UI.el('span', { class: 'aip-v-rate-out' }, s.rate.toFixed(1) + '×');
    rate.addEventListener('input', () => { rateOut.textContent = (+rate.value).toFixed(1) + '×'; });
    const test = UI.el('button', { type: 'button', class: 'btn btn-sm', disabled: !canSpeak() });
    test.innerHTML = UI.icon('volume', 13) + '<span>Test voice</span>';
    test.addEventListener('click', () => {
      const keep = settings();
      saveSettings({ lang: lang.value, voice: voice.value, rate: +rate.value });
      speak(/^hi/.test(lang.value) ? 'नमस्ते। मैं आपका P&ID सहायक हूँ।' : 'Hello. I will read the Assistant’s replies aloud.', { force: true });
      saveSettings({ lang: keep.lang, voice: keep.voice, rate: keep.rate });
    });
    const field = (label, ctl, hint) => UI.el('div', { class: 'field' }, UI.el('label', { class: 'field-label', for: ctl.id }, label), ctl, hint ? UI.el('div', { class: 'field-hint' }, hint) : null);
    const check = (ctl, label, hint) => UI.el('label', { class: 'aip-v-check' }, ctl, UI.el('span', {}, UI.el('strong', {}, label), hint ? UI.el('small', {}, hint) : null));
    const body = UI.el('div', { class: 'aip-voice-settings' },
      supported() ? null : UI.el('div', { class: 'aip-v-note' }, 'This browser has no speech recognition, so dictation is not available. Use Chrome or Edge. Spoken replies may still work.'),
      field('Language', lang, 'Used for dictation and for spoken replies. The offline rules understand English; with Claude you can dictate in any of these languages.'),
      check(auto, 'Send when I stop speaking', 'Otherwise review the text and press Enter. Saying "send it" always sends.'),
      UI.el('hr', { class: 'aip-v-hr' }),
      check(spk, 'Read Assistant replies aloud', canSpeak() ? 'Uses the voices installed on this computer.' : 'Speech output is not available in this browser.'),
      field('Voice', voice),
      UI.el('div', { class: 'field' }, UI.el('label', { class: 'field-label', for: 'aip-v-rate' }, 'Speaking rate'), UI.el('div', { class: 'aip-v-rate' }, rate, rateOut, test)));
    UI.modal({
      title: 'Voice', width: 480, body,
      buttons: [{ label: 'Cancel' }, { label: 'Save', primary: true, onClick: () => { saveSettings({ lang: lang.value, autoSend: auto.checked, speak: spk.checked, voice: voice.value, rate: +rate.value }); } }],
    });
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
      C.register('ai.voice', { label: 'Dictate to the Assistant', icon: 'mic', group: 'tools', shortcut: free(C, 'Alt+Shift+S'), enabled: () => supported(), checked: () => st.listening, run: () => toggle() });
      C.register('ai.speakReplies', { label: 'Read replies aloud', icon: 'volume', group: 'tools', enabled: () => canSpeak(), checked: () => settings().speak, run: () => { const on = !settings().speak; saveSettings({ speak: on }); if (!on) cancelSpeech(); } });
      C.register('ai.voiceSettings', { label: 'Voice settings…', icon: 'mic', group: 'tools', run: () => openSettings() });
    }
    PID.bus.on('chat:build', info => mount(info));
    PID.bus.on('chat:message', m => {
      if (!m || m.role !== 'assistant') { if (m && m.role === 'user') cancelSpeech(); return; }
      if (m.kind === 'note' && /^Stopped/.test(str(m.text))) return;
      if (settings().speak) setTimeout(() => speak(m.text), 60);
    });
    PID.bus.on('project:opened', () => { if (st.listening) stop('user'); cancelSpeech(); });
    mount();
    return true;
  }

  // Tools ▸ AI tools submenu (app.js); only commands that exist are listed
  function menuItems() {
    const C = PID.Commands;
    const has = n => !!(C && C.get && C.get(n));
    const list = [
      'ai.explainDrawing', 'ai.explainItem', '-', 'ai.attachImage', 'ai.sketch', '-', 'ai.voice', 'ai.speakReplies', 'ai.voiceSettings', '-', 'templates.open',
    ].filter(n => n === '-' || has(n)).map(n => (n === '-' ? '-' : { command: n }));
    return list.filter((x, i, a) => !(x === '-' && (i === 0 || a[i - 1] === '-' || i === a.length - 1)));
  }

  PID.Voice = {
    init, supported, canSpeak, start, stop, toggle, listening, speak, cancelSpeech, settings, saveSettings, openSettings, LANGS,
    _useRecognition(Ctor) { st.Rec = Ctor || null; refresh(); }, _speakable: speakable, _state: st,
  };
  PID.AIPlus = PID.AIPlus || { parts: [], init() { for (const [name, fn] of this.parts) { try { fn(); } catch (e) { console.error('[PID.AIPlus] ' + name + ' failed:', e); } } return true; } };
  PID.AIPlus.menuItems = menuItems;
  PID.AIPlus.parts.push(['Voice', () => PID.Voice.init()]);
})(window.PID);
