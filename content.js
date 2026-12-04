// Detects Gmail's "Message sent" and "scheduled send" toasts and plays the
// selected theme's effect for each.
(function () {
  const DEBUG = false;

  const seenToastTargets = new WeakSet();
  const messageHistory = new Map();

  // Becomes irreversibly false for the rest of this page's life once the
  // extension is reloaded/updated while this tab was already open - any
  // chrome.* call after that throws "Extension context invalidated."
  function isExtensionContextValid() {
    return !!(chrome.runtime && chrome.runtime.id);
  }

  const CONTEXT_INVALIDATED_ERROR = { ok: false, error: 'The extension was reloaded - please refresh Gmail and try again.' };

  // Shared by every draggable element (the bubble, its dialog, and the
  // send/schedule celebration card) - a single popup toggle for whether any
  // of them can be repositioned at all. Read once at load and kept live via
  // storage.onChanged so flipping it in the popup takes effect immediately,
  // without needing to reload the Gmail tab.
  let mcDragEnabled = true;
  if (isExtensionContextValid()) {
    chrome.storage.sync.get({ dragEnabled: true }, ({ dragEnabled }) => { mcDragEnabled = dragEnabled; });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.dragEnabled) mcDragEnabled = changes.dragEnabled.newValue;
    });
  }

  // Feature switches from the popup (MC_SETTINGS_KEY / MC_SETTINGS_DEFAULTS
  // in themes.js), kept live the same way. Parts of the UI that show
  // something persistent register in mcSettingsListeners to refresh at once.
  let mcSettings = { ...MC_SETTINGS_DEFAULTS };
  const mcSettingsListeners = [];
  if (isExtensionContextValid()) {
    chrome.storage.sync.get({ [MC_SETTINGS_KEY]: {} }, (data) => {
      mcSettings = { ...MC_SETTINGS_DEFAULTS, ...data[MC_SETTINGS_KEY] };
      mcSettingsListeners.forEach((fn) => fn());
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes[MC_SETTINGS_KEY]) return;
      mcSettings = { ...MC_SETTINGS_DEFAULTS, ...changes[MC_SETTINGS_KEY].newValue };
      mcSettingsListeners.forEach((fn) => fn());
    });
  }

  function autoCountdownSeconds() {
    const s = Number(mcSettings.autoCountdown);
    return [3, 5, 10].includes(s) ? s : 5;
  }

  // The companion dialog is a page-lifetime singleton, created once in
  // initCompanion() - these live here (rather than as locals inside it) so
  // positionDialogForOpen() can also be called from view code elsewhere in
  // the file (e.g. right after "Compose a new email" opens a compose window
  // while the dialog is already sitting open on top of where it'll appear).
  let mcDialogEl = null;
  let mcDialogPos = null;

  function mcRectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }
  const MC_DIALOG_AVOID_MARGIN = 24;

  // An open compose/reply popup conventionally anchors to the bottom-right
  // corner of the page - if the dialog (default-centered, or wherever the
  // user last dragged it) would land on top of it, this nudges the dialog
  // into the top-left corner instead of covering the thing being written.
  //
  // Every call starts over from the "base" position (the remembered spot if
  // dragging is enabled, otherwise always the default center) before
  // checking for overlap - so a previous call's avoidance nudge, or a
  // remembered position that no longer applies because dragging just got
  // disabled, can never get stuck: the very next call always re-derives the
  // correct position from scratch instead of building on the last one.
  //
  // The remembered spot is the dialog's *centre*, not its corner: the
  // dialog changes size (menu vs the wide Notebook / Tidy up), and a saved
  // corner made the wide one sprawl off-centre and the small one jump to the
  // top-left after the wide one was centred. A centre keeps both sizes on
  // the same spot and lets the dialog grow and shrink around it.
  function positionDialogForOpen() {
    if (!mcDialogEl) return;
    if (mcDragEnabled && mcDialogPos) {
      // Anchored by its centre (left/top = centre, translate -50%), like the
      // default CSS centring, so the browser keeps that point fixed while
      // the content grows (the greeting typing out, a view switching).
      const w = mcDialogEl.offsetWidth || 460;
      const h = mcDialogEl.offsetHeight || 300;
      const clampCenter = (c, size, max) => (size + 8 >= max ? max / 2 : Math.max(size / 2 + 4, Math.min(max - size / 2 - 4, c)));
      mcDialogEl.style.left = clampCenter(mcDialogPos.cx, w, window.innerWidth) + 'px';
      mcDialogEl.style.top = clampCenter(mcDialogPos.cy, h, window.innerHeight) + 'px';
      mcDialogEl.style.transform = 'translate(-50%, -50%) scale(var(--mc-zoom-fix, 1))';
    } else {
      mcDialogEl.style.left = '';
      mcDialogEl.style.top = '';
      mcDialogEl.style.transform = '';
    }
    const composeFields = findComposeFields();
    const composeWindowEl = composeFields ? findComposeWindowEl(composeFields) : null;
    if (!composeWindowEl) return;
    if (mcRectsOverlap(mcDialogEl.getBoundingClientRect(), composeWindowEl.getBoundingClientRect())) {
      mcDialogEl.style.left = MC_DIALOG_AVOID_MARGIN + 'px';
      mcDialogEl.style.top = MC_DIALOG_AVOID_MARGIN + 'px';
      mcDialogEl.style.transform = 'scale(var(--mc-zoom-fix, 1))';
    }
  }

  // chrome.runtime.sendMessage throws synchronously (not a rejected promise)
  // once the context is invalidated, so a plain try/catch around the call
  // site isn't enough on its own - wrap it here so every caller gets back a
  // normal { ok: false, error } shape instead of an uncaught exception.
  function safeSendMessage(msg) {
    if (!isExtensionContextValid()) return Promise.resolve(CONTEXT_INVALIDATED_ERROR);
    try {
      return chrome.runtime.sendMessage(msg);
    } catch (e) {
      return Promise.resolve(CONTEXT_INVALIDATED_ERROR);
    }
  }

  function injectFontFace() {
    if (document.getElementById('send-fx-font-face')) return;
    const fontUrl = chrome.runtime.getURL('fonts/PressStart2P-Regular.ttf');
    const style = document.createElement('style');
    style.id = 'send-fx-font-face';
    style.textContent = `@font-face {
      font-family: 'PressStart2P';
      src: url('${fontUrl}') format('truetype');
      font-weight: normal;
      font-style: normal;
      font-display: swap;
    }`;
    document.head.appendChild(style);
  }
  injectFontFace();

  // Chrome only lets a page start audio after the user has clicked or typed
  // on it. Before that, sounds are skipped quietly instead of being blocked
  // (which logs an "AudioContext was not allowed to start" warning).
  function audioUnlocked() {
    const ua = navigator.userActivation;
    return !ua || ua.hasBeenActive;
  }

  function getAudioContext() {
    if (!audioUnlocked()) throw new Error('Sound waits for a first click or key press on the page.');
    if (!window.__sendFxAudioCtx) {
      window.__sendFxAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    return window.__sendFxAudioCtx;
  }

  function playCatSound() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    // A real meow rises sharply then trails off with a slight warble - a
    // bandpass filter sweep gives it a more "vocal" formant-like edge than a
    // bare sine tone would.
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.linearRampToValueAtTime(880, now + 0.1);
    osc.frequency.linearRampToValueAtTime(650, now + 0.22);
    osc.frequency.linearRampToValueAtTime(420, now + 0.4);
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(11, now);
    lfoGain.gain.setValueAtTime(20, now);
    lfo.connect(lfoGain).connect(osc.frequency);
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(3, now);
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.linearRampToValueAtTime(900, now + 0.4);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.05);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.2);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
    osc.connect(filter).connect(gain).connect(ctx.destination);
    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 0.45);
    osc.stop(now + 0.45);
  }

  function playCatPurr() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(70, now);
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(24, now);
    lfoGain.gain.setValueAtTime(18, now);
    lfo.connect(lfoGain).connect(osc.frequency);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.2);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.9);
    gain.gain.linearRampToValueAtTime(0.0001, now + 1.3);
    osc.connect(gain).connect(ctx.destination);
    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 1.35);
    osc.stop(now + 1.35);
  }

  function playCatHappy(level = 1) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // Two quick upward-bending chirps - a playful "mew-mew" rather than the
    // send meow's single downward slide.
    [[0, 660], [0.13, 880]].forEach(([offset, freq]) => {
      const t0 = now + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq * 0.85, t0);
      osc.frequency.exponentialRampToValueAtTime(freq, t0 + 0.09);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.22 * level, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.14);
    });
  }

  function playCatAngry() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // A hiss (filtered noise burst) followed by a sharp downward-pitched
    // growl tail, like a startled "ffft-reow".
    const bufferSize = Math.round(ctx.sampleRate * 0.18);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'highpass';
    noiseFilter.frequency.setValueAtTime(3500, now);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.25, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    noise.connect(noiseFilter).connect(noiseGain).connect(ctx.destination);
    noise.start(now);

    const t1 = now + 0.08;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(420, t1);
    osc.frequency.exponentialRampToValueAtTime(150, t1 + 0.28);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1600, t1);
    gain.gain.setValueAtTime(0.0001, t1);
    gain.gain.linearRampToValueAtTime(0.24, t1 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.32);
    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start(t1);
    osc.stop(t1 + 0.34);
  }

  function playBarkNoiseBurst(ctx, t0, velocity) {
    const bufferSize = Math.round(ctx.sampleRate * 0.03);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.setValueAtTime(1200, t0);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.3 * velocity, t0);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.04);
    noise.connect(noiseFilter).connect(noiseGain).connect(ctx.destination);
    noise.start(t0);
  }

  function playDogSound() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // Each "woof" pairs a short noise burst (the percussive attack) with a
    // sawtooth body through a lowpass filter, closer to a real bark than a
    // bare tone sweep.
    [[0, 1], [0.18, 0.85]].forEach(([offset, velocity]) => {
      const t0 = now + offset;
      playBarkNoiseBurst(ctx, t0, velocity);

      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220 * velocity, t0);
      osc.frequency.exponentialRampToValueAtTime(110 * velocity, t0 + 0.15);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.35 * velocity, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      osc.connect(filter).connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    });
  }

  function playDogWhine() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    // A whimper has a nasal wobble on top of the pitch bend - the same
    // vibrato-LFO trick used for the cat's purr, just faster and higher.
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(480, now);
    osc.frequency.linearRampToValueAtTime(620, now + 0.35);
    osc.frequency.linearRampToValueAtTime(380, now + 0.85);
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(7, now);
    lfoGain.gain.setValueAtTime(14, now);
    lfo.connect(lfoGain).connect(osc.frequency);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.12);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.6);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
    osc.connect(filter).connect(gain).connect(ctx.destination);
    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 1);
    osc.stop(now + 1);
  }

  function playDogHappy(level = 1) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // A quick double "yip-yip" - higher and snappier than the send bark,
    // with an upward pitch bend instead of downward.
    [[0, 1], [0.12, 0.8]].forEach(([offset, velocity]) => {
      const t0 = now + offset;
      playBarkNoiseBurst(ctx, t0, velocity * level);
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(340 * velocity, t0);
      osc.frequency.exponentialRampToValueAtTime(500 * velocity, t0 + 0.06);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2000, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.3 * velocity * level, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
      osc.connect(filter).connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.11);
    });
  }

  function playDogAngry() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // Same vibrato-LFO trick as the whine, pitched down and roughened with
    // a sawtooth wave for a low sustained growl.
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.linearRampToValueAtTime(85, now + 0.5);
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(11, now);
    lfoGain.gain.setValueAtTime(8, now);
    lfo.connect(lfoGain).connect(osc.frequency);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(700, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.1);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.4);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
    osc.connect(filter).connect(gain).connect(ctx.destination);
    lfo.start(now);
    osc.start(now);
    lfo.stop(now + 0.7);
    osc.stop(now + 0.7);
  }

  // Undertale-style "talking" blips: one short synthesized note per couple of
  // revealed characters while a message types out, pitch nudged by the
  // character code so a run of letters doesn't sound perfectly robotic.
  function playCatTalkBlip(charCode) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const base = 640 + (charCode % 9) * 14;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.8, now + 0.035);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.13, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  function playDogTalkBlip(charCode) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const base = 145 + (charCode % 7) * 9;
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.78, now + 0.045);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.15, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  function playTalkBlip(themeId, ch) {
    try {
      const code = ch.charCodeAt(0);
      if (themeId === 'dog') playDogTalkBlip(code);
      else playCatTalkBlip(code);
    } catch (e) {
      // Best-effort - a missed blip shouldn't interrupt the typing animation.
    }
  }

  function playUiClickSynth() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1200, now);
    osc.frequency.exponentialRampToValueAtTime(650, now + 0.05);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  function playShutterClick(ctx, t0) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(1800, t0);
    osc.frequency.exponentialRampToValueAtTime(900, t0 + 0.03);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.2, t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.05);
  }

  function playCatScreenshot() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    playShutterClick(ctx, now);
    // A tiny upward chirp flourish right after the shutter.
    const t1 = now + 0.09;
    const chirp = ctx.createOscillator();
    const chirpGain = ctx.createGain();
    chirp.type = 'triangle';
    chirp.frequency.setValueAtTime(760, t1);
    chirp.frequency.exponentialRampToValueAtTime(1000, t1 + 0.06);
    chirpGain.gain.setValueAtTime(0.0001, t1);
    chirpGain.gain.linearRampToValueAtTime(0.18, t1 + 0.015);
    chirpGain.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.1);
    chirp.connect(chirpGain).connect(ctx.destination);
    chirp.start(t1);
    chirp.stop(t1 + 0.11);
  }

  function playDogScreenshot() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    playShutterClick(ctx, now);
    // A quick low "boop" flourish right after the shutter.
    const t1 = now + 0.09;
    const boop = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const boopGain = ctx.createGain();
    boop.type = 'sawtooth';
    boop.frequency.setValueAtTime(260, t1);
    boop.frequency.exponentialRampToValueAtTime(190, t1 + 0.08);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1200, t1);
    boopGain.gain.setValueAtTime(0.0001, t1);
    boopGain.gain.linearRampToValueAtTime(0.22, t1 + 0.015);
    boopGain.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.13);
    boop.connect(filter).connect(boopGain).connect(ctx.destination);
    boop.start(t1);
    boop.stop(t1 + 0.14);
  }

  function playAchievementFanfare() {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const notes = [[0, 523.25], [0.11, 659.25], [0.22, 783.99], [0.36, 1046.5]];
    notes.forEach(([offset, freq]) => {
      const t0 = now + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.22, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.32);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.34);
    });
  }

  function playAchievementSound() {
    if (!isExtensionContextValid()) return;
    try {
      chrome.storage.sync.get({ muted: false }, ({ muted }) => {
        if (muted || !audioUnlocked()) return;
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') {
          ctx.resume().then(playAchievementFanfare).catch(() => {});
        } else {
          playAchievementFanfare();
        }
      });
    } catch (e) {
      // Extension context can go away between the guard check and this call.
    }
  }

  const SYNTH_SOUNDS = {
    meow: playCatSound,
    purr: playCatPurr,
    woof: playDogSound,
    whine: playDogWhine,
    click: playUiClickSynth,
    'cat-happy': playCatHappy,
    'cat-angry': playCatAngry,
    'dog-happy': playDogHappy,
    'dog-angry': playDogAngry,
    'cat-screenshot': playCatScreenshot,
    'dog-screenshot': playDogScreenshot
  };

  // `level` (0-1) scales the sounds that support it (the happy chirps);
  // the others ignore it.
  function playSynth(name, level = 1) {
    try {
      const ctx = getAudioContext();
      const fn = SYNTH_SOUNDS[name];
      if (!fn) return;
      const play = () => fn(level);
      if (ctx.state === 'suspended') {
        ctx.resume().then(play).catch(() => {});
      } else {
        play();
      }
    } catch (e) {
      // Audio can be blocked by the browser's autoplay policy; the visual effect still plays.
    }
  }

  // `realSound` (optional {folder, prefix, max}) is a recorded file to try
  // first, e.g. { folder: 'sounds/screenshot', prefix: 'shutter', max: 1 } -
  // still falls back to the theme's synth `${themeId}-${kind}` sound if it's
  // missing or fails to play, same as playThemeSound's other callers.
  function playThemedSfx(themeId, kind, realSound) {
    if (!isExtensionContextValid()) return;
    try {
      chrome.storage.sync.get({ muted: false }, ({ muted }) => {
        if (muted) return;
        const synthFallback = `${themeId}-${kind}`;
        if (realSound) {
          playThemeSound({ ...realSound, synthFallback });
        } else {
          playSynth(synthFallback);
        }
      });
    } catch (e) {
      // Extension context can go away between the guard check and this call.
    }
  }

  function playPooledAudio(soundConfig, attemptsLeft) {
    if (!soundConfig) return;
    if (attemptsLeft <= 0) {
      playSynth(soundConfig.synthFallback);
      return;
    }
    const idx = 1 + Math.floor(Math.random() * soundConfig.max);
    const padded = String(idx).padStart(2, '0');
    const url = chrome.runtime.getURL(`${soundConfig.folder}/${soundConfig.prefix}-${padded}.mp3`);
    const audio = new Audio(url);
    audio.volume = soundConfig.volume ?? 0.6;
    const tryNext = () => playPooledAudio(soundConfig, attemptsLeft - 1);
    audio.addEventListener('error', tryNext, { once: true });
    audio.play().catch(tryNext);
  }

  function playThemeSound(soundConfig) {
    if (!soundConfig || !audioUnlocked()) return;
    // No recorded files for this action - skip straight to the synth instead
    // of burning a few doomed fetch attempts first.
    if (!soundConfig.folder) {
      playSynth(soundConfig.synthFallback);
      return;
    }
    playPooledAudio(soundConfig, 4);
  }

  // A setTimeout that can be paused/resumed - used so hovering a popup (the
  // send/schedule celebration card, the achievement toast) keeps it on screen
  // instead of letting it vanish out from under the cursor mid-read.
  function createPausableTimeout(callback, delay) {
    let remaining = delay;
    let timerId = null;
    let startedAt = null;

    function start() {
      startedAt = Date.now();
      timerId = setTimeout(callback, remaining);
    }
    start();

    return {
      pause() {
        if (timerId === null) return;
        clearTimeout(timerId);
        timerId = null;
        remaining -= Date.now() - startedAt;
      },
      resume() {
        if (timerId !== null || remaining <= 0) return;
        start();
      }
    };
  }

  const ACHV_TOAST_MS = 6000;
  const achievementToastQueue = [];
  let achievementToastActive = false;

  function positionAchievementToast(toast) {
    if (!mcDialogEl || mcDialogEl.style.display === 'none') return;
    const dialogRect = mcDialogEl.getBoundingClientRect();
    if (!mcRectsOverlap(toast.getBoundingClientRect(), dialogRect)) return;
    const margin = 24;
    const candidates = [
      { top: 'auto', bottom: margin + 'px', left: margin + 'px', right: 'auto' },
      { top: margin + 'px', bottom: 'auto', left: 'auto', right: margin + 'px' },
      { top: 'auto', bottom: margin + 'px', left: 'auto', right: margin + 'px' }
    ];
    for (const c of candidates) {
      toast.style.top = c.top;
      toast.style.bottom = c.bottom;
      toast.style.left = c.left;
      toast.style.right = c.right;
      if (!mcRectsOverlap(toast.getBoundingClientRect(), dialogRect)) return;
    }
  }

  function showAchievementToast(achievement) {
    const toast = document.createElement('div');
    toast.className = 'mc-achv-toast';
    toast.style.animationDuration = (ACHV_TOAST_MS / 1000) + 's';
    toast.innerHTML = `
      <div class="mc-achv-toast-icon"><img src="${chrome.runtime.getURL(achievement.icon)}" alt=""></div>
      <div class="mc-achv-toast-body">
        <div class="mc-achv-toast-label">Achievement Unlocked</div>
        <div class="mc-achv-toast-name"></div>
        <div class="mc-achv-toast-desc"></div>
      </div>
    `;
    toast.querySelector('.mc-achv-toast-name').textContent = achievement.name;
    toast.querySelector('.mc-achv-toast-desc').textContent = achievement.description;
    document.documentElement.appendChild(toast);
    positionAchievementToast(toast);
    playAchievementSound();

    const timer = createPausableTimeout(() => {
      toast.remove();
      achievementToastActive = false;
      processAchievementToastQueue();
    }, ACHV_TOAST_MS);
    toast.addEventListener('mouseenter', () => timer.pause());
    toast.addEventListener('mouseleave', () => timer.resume());
  }

  function processAchievementToastQueue() {
    if (achievementToastActive) return;
    const next = achievementToastQueue.shift();
    if (!next) return;
    achievementToastActive = true;
    showAchievementToast(next);
  }

  function queueAchievementToast(id) {
    const achievement = ACHIEVEMENTS.find((a) => a.id === id);
    if (!achievement) return;
    achievementToastQueue.push(achievement);
    processAchievementToastQueue();
  }

  function pickMessage(list, historyKey) {
    const history = messageHistory.get(historyKey) || [];
    const avoidCount = Math.min(history.length, Math.max(0, list.length - 1));
    const recentlyShown = history.slice(-avoidCount);
    let idx;
    do {
      idx = Math.floor(Math.random() * list.length);
    } while (avoidCount > 0 && recentlyShown.includes(idx));
    const cap = Math.min(10, Math.max(0, list.length - 1));
    messageHistory.set(historyKey, [...history, idx].slice(-cap));
    return { text: list[idx], index: idx };
  }

  const TYPE_CHAR_DELAY_MS = 40;
  const TYPE_START_DELAY_MS = 450;
  const TYPE_READ_AFTER_MS = 1800;
  const EXTRA_DWELL_MS = 1500;

  function typeMessage(el, text, charDelay, startDelay, themeId) {
    el.textContent = '';
    const cursor = document.createElement('span');
    cursor.className = 'send-fx-cursor';
    el.appendChild(cursor);

    let talkEnabled = false;
    if (themeId && isExtensionContextValid()) {
      chrome.storage.sync.get({ muted: false }, ({ muted }) => { talkEnabled = !muted && audioUnlocked(); });
      try {
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      } catch (e) {
        // Autoplay policy may still block the first sound - the typing itself isn't affected.
      }
    }

    let i = 0;
    function typeNext() {
      if (i < text.length) {
        const ch = text[i];
        cursor.insertAdjacentText('beforebegin', ch);
        if (talkEnabled && i % 2 === 0 && /\S/.test(ch)) playTalkBlip(themeId, ch);
        i++;
        setTimeout(typeNext, charDelay);
      }
    }
    setTimeout(typeNext, startDelay);
  }

  // Self-contained pixel-art confetti burst (canvas 2D, no external script -
  // this repo has no build step/bundler to pull a third-party library
  // through, and Gmail's page CSP wouldn't allow an arbitrary remote
  // <script> anyway). Only the "burst" style is implemented since that's
  // all that's used.
  function pixelConfetti(opts = {}) {
    const { count = 120, pixel = 6, duration = 2200, colors, originX, originY, container } = opts;

    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.className = 'mc-confetti-canvas';
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    canvas.style.width = window.innerWidth + 'px';
    canvas.style.height = window.innerHeight + 'px';
    // Inserted as the first child (rather than appended) so plain DOM paint
    // order - not a z-index guess - is what keeps it behind the card: no
    // explicit z-index on the canvas means it stacks below any positioned
    // sibling that comes after it, like the card.
    const target = container || document.documentElement;
    if (target.firstChild) target.insertBefore(canvas, target.firstChild);
    else target.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    const palette = colors && colors.length ? colors : ['#F5B3FF', '#B3E5FF', '#FFE28A', '#8BE28A', '#FF8A8A', '#F4F0E1'];
    const cx = originX ?? window.innerWidth / 2;
    const cy = originY ?? window.innerHeight / 2;

    const pieces = Array.from({ length: count }, () => {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3 + Math.random() * 8;
      return {
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        rotation: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.5,
        size: pixel * (0.75 + Math.random() * 0.75),
        color: palette[Math.floor(Math.random() * palette.length)]
      };
    });

    const start = performance.now();
    const gravity = 0.15;

    function frame(now) {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / duration);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (const p of pieces) {
        p.vy += gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.vr;
        ctx.save();
        ctx.globalAlpha = 1 - t;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      }
      if (elapsed < duration) {
        requestAnimationFrame(frame);
      } else {
        canvas.remove();
      }
    }
    requestAnimationFrame(frame);
  }

  function playEffect(theme, actionKey, muted, source, savedSplashPos) {
    if (document.getElementById('send-fx-overlay')) return;
    const action = theme.actions[actionKey];
    if (!action) return;

    const picked = pickMessage(action.messages, `${theme.id}:${actionKey}`);
    const messageText = picked.text;
    const typingMs = TYPE_START_DELAY_MS + messageText.length * TYPE_CHAR_DELAY_MS + TYPE_READ_AFTER_MS;
    const totalMs = Math.max(action.effectMs, typingMs) + EXTRA_DWELL_MS;

    if (source === 'real') {
      achvRecordMessageSeen(theme.id, source, actionKey, picked.index)
        .then((ids) => ids.forEach(queueAchievementToast))
        .catch(() => {});
    }
    if (source === 'real' && actionKey === 'send') {
      achvRecordSendEvent()
        .then((ids) => ids.forEach(queueAchievementToast))
        .catch(() => {});
    }

    const overlay = document.createElement('div');
    overlay.id = 'send-fx-overlay';
    overlay.className = 'send-fx-overlay';

    const card = document.createElement('div');
    card.className = 'send-fx-card';
    card.style.animationDuration = (totalMs / 1000) + 's';

    const nameplate = document.createElement('div');
    nameplate.className = 'send-fx-nameplate';
    nameplate.style.background = theme.accentColor;
    nameplate.style.color = getContrastTextColor(theme.accentColor);
    nameplate.textContent = theme.characterName;
    card.appendChild(nameplate);

    const splash = document.createElement('div');
    splash.className = 'send-fx-peek-window';
    splash.innerHTML = buildSplashMarkup(theme, { set: 'splash' });
    card.appendChild(splash);
    const spriteController = initSpriteBehavior(splash);

    const message = document.createElement('div');
    message.className = 'send-fx-message';
    card.appendChild(message);
    typeMessage(message, messageText, TYPE_CHAR_DELAY_MS, TYPE_START_DELAY_MS, theme.id);

    if (spriteController) {
      setTimeout(() => spriteController.setTalking(true), TYPE_START_DELAY_MS);
      setTimeout(() => spriteController.setTalking(false), TYPE_START_DELAY_MS + messageText.length * TYPE_CHAR_DELAY_MS);
    }

    overlay.appendChild(card);

    document.documentElement.appendChild(overlay);
    if (!muted) playThemeSound(action.sound);

    // The card is normally centered via the CSS pop animation's own baked-in
    // translate(-50%,-50%) (against top:50%/left:50%). To place it at a
    // remembered spot instead without touching that animation at all, this
    // feeds the translate the CENTER point of the desired box - so it still
    // shifts back by exactly half the box's own (just-measured) size.
    if (mcDragEnabled && savedSplashPos) {
      const clamped = clampToViewport(savedSplashPos.left, savedSplashPos.top, card.offsetWidth, card.offsetHeight);
      card.style.left = (clamped.left + card.offsetWidth / 2) + 'px';
      card.style.top = (clamped.top + card.offsetHeight / 2) + 'px';
    }
    makeSplashCardDraggable(card);

    const cardRect = card.getBoundingClientRect();
    pixelConfetti({
      style: 'burst',
      count: 160,
      pixel: 6,
      duration: 3000,
      colors: [theme.accentColor, lightenColor(theme.accentColor, 0.4), '#FFE28A', '#8BE28A', '#FF8A8A'],
      originX: cardRect.left + cardRect.width / 2,
      originY: cardRect.top + cardRect.height / 2,
      container: overlay
    });

    // Once the mini-game offer appears it decides when the card closes, so
    // the normal timer (and its hover pause/resume) stands down.
    let gameTookOver = false;
    const timer = createPausableTimeout(() => {
      if (gameTookOver) return;
      if (spriteController) spriteController.destroy();
      overlay.remove();
    }, totalMs);
    card.addEventListener('mouseenter', () => timer.pause());
    card.addEventListener('mouseleave', () => { if (!gameTookOver) timer.resume(); });

    if (source === 'real' && actionKey === 'send') {
      shouldOfferMiniGame().then((ok) => {
        if (!ok) return;
        const offerAt = TYPE_START_DELAY_MS + messageText.length * TYPE_CHAR_DELAY_MS + 500;
        setTimeout(() => {
          if (!overlay.isConnected) return;
          gameTookOver = true;
          timer.pause();
          offerMiniGame({ theme, muted, overlay, card, message, spriteController });
        }, offerAt);
      }).catch(() => {});
    }
  }

  // --- Mini game after sending ------------------------------------------
  // Now and then (setting `miniGames`, at most once per MC_GAME_OFFER_EVERY_MS
  // per device) the send card asks whether you'd like a quick typing game:
  // type three lines against a timer, three hearts, a wrong Enter or running
  // out of time costs one. Then the results (speed, accuracy, best) and the
  // pet sends you back to work. Stats live in chrome.storage.sync.
  const MC_GAME_LAST_OFFER_KEY = 'mc_game_last_offer';  // local: when we last asked
  const MC_GAME_STATS_KEY = 'mc_game_stats';            // sync: { plays, wins, bestWpm, lastWpm, lastAccuracy }
  const MC_GAME_OFFER_EVERY_MS = 3 * 60 * 60 * 1000;
  const MC_GAME_OFFER_WAIT_MS = 12000;                  // unanswered offer closes after this
  const MC_GAME_HP = 3;
  // One line from each tier per game, in order: easy (short, lowercase,
  // no punctuation), moderate (capitals and punctuation), difficult (numbers,
  // symbols, quotes).
  const MC_GAME_LINES = [
    [
      'thanks so much',
      'see you soon',
      'talk to you later',
      'happy to help',
      'coffee first',
      'no rush at all',
      'sounds good to me',
      'have a nice day',
      'all done for today',
      'let me check'
    ],
    [
      'Sorry for the slow reply!',
      'Just circling back on this one.',
      "Let's find a time next week.",
      'Could you confirm the details?',
      'Hope you had a lovely weekend.',
      'Looping in the right person here.',
      'This could have been an email.',
      'Inbox zero is just a dream.',
      'Please find my notes below.',
      'Great news, the plan is approved!'
    ],
    [
      'Per my email of 12/03, the total is $1,250.',
      'Meeting moved to Thu @ 9:30, room B2 (3rd floor).',
      'Invoice #4471 is attached, due in 14 days.',
      'Re: Q3 budget - can we cut 15% by Friday?',
      'Please reply to ops-team@example.com by 5pm.',
      'Who scheduled a 7:45am call on a Monday?!',
      'Fwd: Fwd: Re: the "final" final_v2.pdf',
      "It's 2 for $30, or 3 for $40 - you're welcome!"
    ]
  ];
  const MC_GAME_TEXT = {
    cat: {
      ask: 'Psst... got a minute? Quick typing game?',
      intro: 'Type each line, then Enter. Three lives!',
      win: "Purrfect typing! Now back to work - that inbox won't answer itself.",
      lose: 'Ouch! Shake it off... and back to work, okay?',
      quit: 'Fine, fine. Back to work then!'
    },
    dog: {
      ask: 'Ooh! Wanna play a quick typing game? Just one!',
      intro: 'Type each line, then Enter. Three lives!',
      win: "Good typing! Good human! Now back to work - fetch those emails!",
      lose: 'Aww, so close! Back to work now, okay?',
      quit: 'Okay! Back to work, buddy!'
    }
  };

  async function shouldOfferMiniGame() {
    if (!mcSettings.miniGames || mcAutoJob || !isExtensionContextValid()) return false;
    const { [MC_GAME_LAST_OFFER_KEY]: last = 0 } = await chrome.storage.local.get(MC_GAME_LAST_OFFER_KEY);
    return Date.now() - last >= MC_GAME_OFFER_EVERY_MS;
  }

  // Stops the card's pop/fade animation where it stands (fully visible), so
  // it stays up for as long as the offer or game needs.
  function freezeSplashCard(card) {
    if (card.style.animation === 'none') return; // already frozen (or dragged)
    card.style.animation = 'none';
    card.style.opacity = '1';
    card.style.transform = 'translate(-50%, -50%)';
  }

  function closeSplashCard({ overlay, card, spriteController }) {
    if (!overlay.isConnected || card.dataset.closing) return;
    card.dataset.closing = '1';
    card.style.animation = 'send-fx-card-out 0.3s ease forwards';
    setTimeout(() => {
      if (spriteController) spriteController.destroy();
      overlay.remove();
    }, 320);
  }

  function petSay(ctx, text) {
    const { message, spriteController, theme } = ctx;
    typeMessage(message, text, TYPE_CHAR_DELAY_MS, 150, theme.id);
    if (spriteController) {
      spriteController.setTalking(true);
      setTimeout(() => spriteController.setTalking(false), 150 + text.length * TYPE_CHAR_DELAY_MS);
    }
    return 150 + text.length * TYPE_CHAR_DELAY_MS;
  }

  function offerMiniGame(ctx) {
    const { theme, card } = ctx;
    const text = MC_GAME_TEXT[theme.id] || MC_GAME_TEXT.cat;
    freezeSplashCard(card);
    chrome.storage.local.set({ [MC_GAME_LAST_OFFER_KEY]: Date.now() }).catch(() => {});

    const offer = document.createElement('div');
    offer.className = 'send-fx-game-offer';
    offer.innerHTML = `
      <p class="send-fx-game-ask"></p>
      <div class="send-fx-game-actions">
        <button type="button" class="send-fx-game-btn send-fx-game-yes">Let's play</button>
        <button type="button" class="send-fx-game-btn send-fx-game-no">Not now</button>
      </div>`;
    offer.querySelector('.send-fx-game-ask').textContent = text.ask;
    card.appendChild(offer);

    // Unanswered, the offer closes by itself - but never while the pointer
    // is on the card.
    let open = true;
    let waitId = setTimeout(() => closeSplashCard(ctx), MC_GAME_OFFER_WAIT_MS);
    card.addEventListener('mouseenter', () => { if (open) clearTimeout(waitId); });
    card.addEventListener('mouseleave', () => {
      if (!open) return;
      clearTimeout(waitId);
      waitId = setTimeout(() => closeSplashCard(ctx), MC_GAME_OFFER_WAIT_MS);
    });
    const done = () => { open = false; clearTimeout(waitId); };
    offer.querySelector('.send-fx-game-no').addEventListener('click', () => { done(); closeSplashCard(ctx); });
    offer.querySelector('.send-fx-game-yes').addEventListener('click', () => {
      done();
      offer.remove();
      startTypingGame(ctx);
    });
  }

  function pickGameLines() {
    return MC_GAME_LINES.map((tier) => tier[Math.floor(Math.random() * tier.length)]);
  }

  // A short retro beep for the countdown: a plain tick for 3-2-1, a higher
  // two-step chirp for "Go!".
  function playCountdownBeep(go) {
    try {
      const ac = getAudioContext();
      const play = () => {
        const now = ac.currentTime;
        const len = go ? 0.32 : 0.12;
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(go ? 880 : 523, now);
        if (go) osc.frequency.setValueAtTime(1175, now + 0.1);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.08, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + len);
        osc.connect(gain).connect(ac.destination);
        osc.start(now);
        osc.stop(now + len + 0.02);
      };
      if (ac.state === 'suspended') ac.resume().then(play).catch(() => {});
      else play();
    } catch (e) {
      // Audio blocked - the countdown still shows.
    }
  }

  // "Let's play": 3... 2... 1... Go! (with a beep each) while the pet
  // explains the rules, then the game - its timer only starts at Go.
  function startTypingGame(ctx) {
    const { theme, card, muted } = ctx;
    const text = MC_GAME_TEXT[theme.id] || MC_GAME_TEXT.cat;
    card.classList.add('send-fx-card-game');
    petSay(ctx, text.intro);
    const box = document.createElement('div');
    box.className = 'send-fx-game send-fx-game-countdown';
    box.setAttribute('aria-live', 'assertive');
    card.appendChild(box);
    const steps = ['3', '2', '1', 'Go!'];
    let i = 0;
    const tick = () => {
      if (!box.isConnected) return; // card closed meanwhile
      if (i >= steps.length) {
        box.remove();
        startTypingGameNow(ctx);
        return;
      }
      const go = i === steps.length - 1;
      box.innerHTML = `<span class="send-fx-count${go ? ' is-go' : ''}">${steps[i]}</span>`;
      if (!muted) playCountdownBeep(go);
      i++;
      setTimeout(tick, go ? 550 : 700);
    };
    tick();
  }

  function startTypingGameNow(ctx) {
    const { theme, card, muted, spriteController } = ctx;
    const text = MC_GAME_TEXT[theme.id] || MC_GAME_TEXT.cat;
    const lines = pickGameLines();

    const game = document.createElement('div');
    game.className = 'send-fx-game';
    game.innerHTML = `
      <div class="send-fx-game-top">
        <span class="send-fx-game-hp" aria-label="Lives"></span>
        <span class="send-fx-game-progress"></span>
      </div>
      <ol class="send-fx-game-rows"></ol>
      <div class="send-fx-game-timer"><span></span></div>
      <input class="send-fx-game-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Type the highlighted line">
      <p class="send-fx-game-hint">Enter to submit &middot; Esc to quit</p>`;
    card.appendChild(game);
    const hpEl = game.querySelector('.send-fx-game-hp');
    const progressEl = game.querySelector('.send-fx-game-progress');
    const rowsEl = game.querySelector('.send-fx-game-rows');
    const barEl = game.querySelector('.send-fx-game-timer span');
    const input = game.querySelector('.send-fx-game-input');

    let hp = MC_GAME_HP;
    let idx = 0;
    let rowShownAt = 0;
    let rowLimit = 0;
    let activeMs = 0;      // time spent on the lines finished so far
    let doneChars = 0;
    let keys = 0;          // characters typed
    let wrongKeys = 0;     // ...that didn't match the line at that spot
    let prevLen = 0;
    let rafId = 0;
    let over = false;

    const rowLimitFor = (line) => 4000 + line.length * 450;

    function renderHp() {
      hpEl.innerHTML = Array.from({ length: MC_GAME_HP }, (_, i) => pixelIcon(i < hp ? 'heart' : 'heartEmpty', 18)).join('');
    }

    function renderRows() {
      progressEl.textContent = `${Math.min(idx + 1, lines.length)} / ${lines.length}`;
      rowsEl.textContent = '';
      lines.forEach((line, i) => {
        const li = document.createElement('li');
        li.className = i < idx ? 'is-done' : i === idx ? 'is-current' : 'is-locked';
        if (i > idx) {
          // Later lines stay hidden until the one before is done.
          li.innerHTML = `${pixelIcon('lock', 12)}<span>${['Easy', 'Moderate', 'Difficult'][i] || 'Next'} - locked</span>`;
        } else if (i < idx) {
          li.textContent = line;
        } else {
          const typed = input.value;
          for (let c = 0; c < line.length; c++) {
            const span = document.createElement('span');
            span.textContent = line[c];
            if (c < typed.length) span.className = typed[c] === line[c] ? 'mcg-ok' : 'mcg-bad';
            else if (c === typed.length) span.className = 'mcg-next';
            li.appendChild(span);
          }
          if (typed.length > line.length) {
            const extra = document.createElement('span');
            extra.className = 'mcg-bad';
            extra.textContent = typed.slice(line.length);
            li.appendChild(extra);
          }
        }
        rowsEl.appendChild(li);
      });
    }

    function startRow() {
      input.value = '';
      prevLen = 0;
      rowShownAt = performance.now();
      rowLimit = rowLimitFor(lines[idx]);
      renderRows();
    }

    function tick() {
      if (over) return;
      const left = rowLimit - (performance.now() - rowShownAt);
      barEl.style.width = `${Math.max(0, left / rowLimit) * 100}%`;
      game.classList.toggle('is-hurry', left < 3000);
      if (left <= 0) {
        hurt();
        if (over) return;
        rowShownAt = performance.now(); // a fresh go at the same line
      }
      rafId = requestAnimationFrame(tick);
    }

    function hurt() {
      hp--;
      renderHp();
      game.classList.remove('is-hit');
      void game.offsetWidth; // restart the shake
      game.classList.add('is-hit');
      if (spriteController) spriteController.playReaction('angry');
      if (!muted) playSynth(`${theme.id}-angry`);
      if (hp <= 0) finish('lose');
    }

    function submit() {
      const line = lines[idx];
      if (input.value === line) {
        activeMs += performance.now() - rowShownAt;
        doneChars += line.length;
        if (spriteController) spriteController.playReaction('love');
        if (!muted) playSynth(`${theme.id}-happy`, 0.35);
        idx++;
        if (idx >= lines.length) finish('win');
        else startRow();
      } else {
        hurt();
      }
    }

    input.addEventListener('input', () => {
      const v = input.value;
      const line = lines[idx] || '';
      for (let p = prevLen; p < v.length; p++) {
        keys++;
        if (v[p] !== line[p]) wrongKeys++;
      }
      prevLen = v.length;
      renderRows();
    });
    // Keep every key to ourselves so Gmail's keyboard shortcuts never fire.
    ['keydown', 'keypress', 'keyup'].forEach((type) => input.addEventListener(type, (e) => {
      e.stopPropagation();
      if (type !== 'keydown' || over) return;
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); finish('quit'); }
    }));
    game.addEventListener('click', () => { if (!over) input.focus(); });

    async function finish(result) {
      if (over) return;
      over = true;
      cancelAnimationFrame(rafId);
      input.disabled = true;
      const wpm = activeMs > 0 ? Math.round((doneChars / 5) / (activeMs / 60000)) : 0;
      const accuracy = keys ? Math.round(((keys - wrongKeys) / keys) * 100) : 0;

      let stats = {};
      let newBest = false;
      try {
        ({ [MC_GAME_STATS_KEY]: stats = {} } = await chrome.storage.sync.get(MC_GAME_STATS_KEY));
        newBest = result === 'win' && wpm > (stats.bestWpm || 0);
        stats = {
          plays: (stats.plays || 0) + 1,
          wins: (stats.wins || 0) + (result === 'win' ? 1 : 0),
          bestWpm: newBest ? wpm : (stats.bestWpm || 0),
          lastWpm: wpm,
          lastAccuracy: accuracy
        };
        await chrome.storage.sync.set({ [MC_GAME_STATS_KEY]: stats });
      } catch (e) {
        // Extension reloaded mid-game - the results still show.
      }

      if (result !== 'quit') achvToast(achvUnlockMilestone('game-first'));
      if (result === 'win' && hp === MC_GAME_HP) achvToast(achvUnlockMilestone('game-flawless'));
      if (result === 'win' && wpm >= 60) achvToast(achvUnlockMilestone('game-speed'));

      const stat = (label, value) => `<div class="send-fx-game-stat"><span>${label}</span><b>${value}</b></div>`;
      game.innerHTML = `
        <p class="send-fx-game-result">${result === 'win' ? 'All done!' : result === 'lose' ? 'Out of lives!' : 'Game over'}</p>
        <div class="send-fx-game-stats">
          ${stat('Speed', doneChars ? `${wpm} WPM` : '-')}
          ${stat('Accuracy', keys ? `${accuracy}%` : '-')}
          ${stat('Best', stats.bestWpm ? `${stats.bestWpm} WPM` : '-')}
          ${stat('Games', stats.plays || 1)}
        </div>
        ${newBest ? '<p class="send-fx-game-best">New best!</p>' : ''}
        <div class="send-fx-game-actions"><button type="button" class="send-fx-game-btn send-fx-game-yes">Back to work</button></div>`;
      if (result === 'win') {
        const r = card.getBoundingClientRect();
        pixelConfetti({ style: 'burst', count: 90, pixel: 6, duration: 2200, colors: [theme.accentColor, '#FFE28A', '#8BE28A'], originX: r.left + r.width / 2, originY: r.top + r.height / 2, container: ctx.overlay });
      }
      const sayMs = petSay(ctx, text[result]);
      game.querySelector('.send-fx-game-yes').addEventListener('click', () => closeSplashCard(ctx));
      // Closes by itself a while after the pet finishes talking, unless the
      // pointer is on the card.
      const closer = createPausableTimeout(() => closeSplashCard(ctx), sayMs + 6000);
      card.addEventListener('mouseenter', () => closer.pause());
      card.addEventListener('mouseleave', () => closer.resume());
    }

    renderHp();
    startRow();
    rafId = requestAnimationFrame(tick);
    input.focus();
  }

  async function triggerEffect(themeIdOverride, actionKey, source) {
    if (!isExtensionContextValid()) return;
    const stored = await chrome.storage.sync.get({
      theme: SEND_FX_DEFAULT_THEME,
      muted: false,
      [MC_ACCENT_OVERRIDES_KEY]: {}
    });
    const { [MC_SPLASH_POS_KEY]: savedSplashPos } = await chrome.storage.local.get({ [MC_SPLASH_POS_KEY]: null });
    const themeId = themeIdOverride || stored.theme;
    const baseTheme = SEND_FX_THEMES[themeId] || SEND_FX_THEMES[SEND_FX_DEFAULT_THEME];
    const theme = applyAccentOverride(baseTheme, stored[MC_ACCENT_OVERRIDES_KEY]);
    playEffect(theme, actionKey || 'send', stored.muted, source || 'real', savedSplashPos);
  }

  function matchToastText(el, pattern) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    // Cheap pre-check first: textContent needs no layout, and nearly every
    // node Gmail adds fails it. Only then read innerText (which forces a
    // layout) on the node and its descendants.
    if (!pattern.test((el.textContent || '').replace(/\s+/g, ' '))) return false;
    const text = (el.innerText || el.textContent || '').trim();
    if (text.length > 0 && text.length < 150 && pattern.test(text)) return true;
    if (el.querySelectorAll) {
      for (const child of el.querySelectorAll('*')) {
        const childText = (child.innerText || child.textContent || '').trim();
        if (childText.length > 0 && childText.length < 150 && pattern.test(childText)) return true;
      }
    }
    return false;
  }

  let mcScheduleAdScan = null;   // set by initAdHider while "Hide Gmail's ads" is on
  const SCHEDULE_PATTERN = /send scheduled for/i;
  const SENT_PATTERN = /message sent/i;

  let mcRepositionScheduled = false;
  function scheduleDialogReposition() {
    if (!mcDialogEl || mcDialogEl.style.display === 'none') return;
    if (mcRepositionScheduled) return;
    mcRepositionScheduled = true;
    requestAnimationFrame(() => {
      mcRepositionScheduled = false;
      positionDialogForOpen();
    });
  }

  const observer = new MutationObserver((mutations) => {
    if (!isExtensionContextValid()) {
      observer.disconnect();
      return;
    }
    // Compose windows are added/removed from the DOM as the user opens or
    // closes them - re-check whether the open dialog still needs to dodge
    // one every time the page mutates, so it snaps back once compose closes.
    scheduleDialogReposition();
    mcScheduleContextCard();
    mcScheduleWritingCoach();
    scheduleNoiseScan();
    if (mcScheduleAdScan) mcScheduleAdScan();
    for (const mutation of mutations) {
      // A sweep in progress finishes on Gmail's own "N conversations
      // archived / moved to Bin" toast.
      if (mcSweep) {
        for (const node of mutation.addedNodes) {
          if (handlePossibleSweepToast(node)) break;
        }
      }
      if (mcAutoJob && mcAutoJob.committed) {
        handleAutoJobToast(mutation.target, false);
        mutation.addedNodes.forEach((node) => handleAutoJobToast(node.nodeType === 1 ? node : node.parentElement, node.nodeType === 1));
      }
      // Gmail's toast re-renders the same container repeatedly (e.g. the
      // undo countdown); once we've reacted to a container, ignore it.
      if (seenToastTargets.has(mutation.target)) continue;
      for (const node of mutation.addedNodes) {
        if (DEBUG && node.nodeType === Node.ELEMENT_NODE) {
          const t = (node.innerText || node.textContent || '').trim();
          if (t) console.log('[SendFX] added node:', node.tagName, JSON.stringify(t.slice(0, 160)));
        }
        if (matchToastText(node, SCHEDULE_PATTERN)) {
          seenToastTargets.add(mutation.target);
          if (DEBUG) console.log('[SendFX] triggered: schedule');
          triggerEffect(undefined, 'schedule');
          break;
        }
        if (matchToastText(node, SENT_PATTERN)) {
          seenToastTargets.add(mutation.target);
          if (DEBUG) console.log('[SendFX] triggered: send');
          triggerEffect(undefined, 'send');
          crmHandleMessageSent().catch(() => {});
          break;
        }
      }
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((message) => {
    if (!isExtensionContextValid()) return;
    if (message && message.type === 'SEND_FX_PREVIEW') {
      triggerEffect(message.themeId, message.action || 'send', 'preview');
    }
    if (message && message.type === 'MC_ADD_SELECTION_AS_NOTE') {
      handleAddSelectionAsNote(message.text);
    }
  });

  // ---------------------------------------------------------------------
  // Companion button + help dialog
  // ---------------------------------------------------------------------

  async function getCurrentTheme() {
    if (!isExtensionContextValid()) return SEND_FX_THEMES[SEND_FX_DEFAULT_THEME];
    const { theme: themeId, [MC_ACCENT_OVERRIDES_KEY]: overrides } = await chrome.storage.sync.get({
      theme: SEND_FX_DEFAULT_THEME,
      [MC_ACCENT_OVERRIDES_KEY]: {}
    });
    const theme = SEND_FX_THEMES[themeId] || SEND_FX_THEMES[SEND_FX_DEFAULT_THEME];
    return applyAccentOverride(theme, overrides);
  }

  function checkGrammar(text) {
    return safeSendMessage({ type: 'MC_CHECK_GRAMMAR', text });
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const UI_CLICK_SOUND = { folder: 'sounds/ui', prefix: 'click', max: 1, synthFallback: 'click', volume: 0.35 };

  function playUiClick() {
    if (!isExtensionContextValid()) return;
    chrome.storage.sync.get({ muted: false }, ({ muted }) => {
      if (muted) return;
      playPooledAudio(UI_CLICK_SOUND, 2);
    });
  }

  function openGmailCompose() {
    const composeBtn = document.querySelector('div[gh="cm"]');
    if (composeBtn) {
      composeBtn.click();
      return true;
    }
    return false;
  }

  function findComposeFields() {
    const bodyEl = document.querySelector(
      'div[aria-label="Message Body"][contenteditable="true"], ' +
      'div[aria-label="Message body"][contenteditable="true"], ' +
      'div[g_editable="true"][role="textbox"]'
    );
    if (!bodyEl) return null;
    const subjectEl = document.querySelector('input[name="subjectbox"]');
    const text = (bodyEl.innerText || bodyEl.textContent || '').trim();
    return { subject: subjectEl ? subjectEl.value : '', body: text, subjectEl, bodyEl };
  }

  const MENU_GREETINGS = [
    'What do we need help with?',
    'What can I do for you?',
    'How can I help today?',
    'What are we working on?',
    'Need a paw with something?'
  ];

  // Same "▶ bobbing arrow" hover/focus treatment used by the main menu's
  // options, reused for the back/view-all-notes links so they feel like part
  // of the same choice list instead of a plain text link.
  function applyChoiceHover(item) {
    // innerHTML (not textContent) so a leading pixelIcon() <svg> survives.
    const label = item.innerHTML;
    item.innerHTML = `<span class="mc-choice-arrow">▶</span><span class="mc-choice-label">${label}</span>`;
    item.addEventListener('mouseenter', () => item.focus());
  }

  function renderChoiceList(container) {
    const items = Array.from(container.querySelectorAll('.mc-option-btn'));
    items.forEach(applyChoiceHover);
    if (items.length) items[0].focus();
    container.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      e.stopPropagation();
      const current = items.indexOf(document.activeElement);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const next = (current + delta + items.length) % items.length;
      items[next].focus();
    });
  }

  // Bumped on every menu render so a slow storage read from an earlier
  // render can't fill in a menu the user has already navigated away from.
  let mcMenuRenderSeq = 0;

  function renderMenuView(body, theme) {
    hideComposeSpotlight();
    setDialogWide(false);
    const seq = ++mcMenuRenderSeq;
    body.innerHTML = '<p class="mc-greeting"></p><div class="mc-options"></div>';

    // The CRM is read first so a due follow-up can replace the usual
    // greeting with the pet nudging you about it (plus a shortcut to that
    // contact) - it's a local storage read, so the menu still appears at
    // once.
    Promise.all([getCrmData(), getContactsData(), getNoiseData(), getTidyStats()])
      .catch(() => [{}, {}, {}, { lastTidyAt: 0 }])
      .then(([crm, contacts, noise, tidyStats]) => {
      if (seq !== mcMenuRenderSeq || !body.querySelector('.mc-options')) return;
      const due = crmDueEntries(crm);
      // Weekly tidy-up nudge - only when there's actually something to tidy,
      // and follow-ups (people) always take priority over inbox chores.
      const noisyCount = noisySenders(noise, crm).length;
      const lastTidy = Math.max(tidyStats.lastTidyAt || 0, tidyStats.lastVisitAt || 0);
      const tidyNudge = mcSettings.tidyNudge && mcSettings.noiseTracker
        && !due.length && noisyCount > 0 && Date.now() - lastTidy > TIDY_NUDGE_AFTER_DAYS * 86400000;
      const first = due[0];
      const firstName = first ? ((contacts[first.email] && contacts[first.email].name) || first.email).split(/\s+/)[0] : '';

      const optionsEl = body.querySelector('.mc-options');
      optionsEl.innerHTML = `
        ${first ? `<button class="mc-option-btn mc-option-followup" type="button" data-action="followup">${pixelIcon('bell')}Follow up with ${escapeHtml(firstName)}</button>` : ''}
        ${tidyNudge ? `<button class="mc-option-btn mc-option-followup" type="button" data-action="tidy-noise">${pixelIcon('broom')}Quiet ${noisyCount} noisy sender${noisyCount === 1 ? '' : 's'}</button>` : ''}
        <button class="mc-option-btn" type="button" data-action="crm">${pixelIcon('notebook')}Notebook</button>
        <button class="mc-option-btn" type="button" data-action="tidy">${pixelIcon('broom')}Tidy up my inbox</button>
        <button class="mc-option-btn" type="button" data-action="screenshot">${pixelIcon('camera')}Take a screenshot</button>
        <button class="mc-option-btn" type="button" data-action="achievements">${pixelIcon('trophy')}View achievements</button>
        ${mcStartWalk && mcSettings.wanderingPet && !reduceMotion() ? `<button class="mc-option-btn" type="button" data-action="walk">${pixelIcon('paw')}Go for a walk</button>` : ''}
        <button class="mc-option-btn" type="button" data-action="tour">${pixelIcon('clipboard')}Take the tour</button>
      `;

      let greetingText;
      if (first) {
        const overdueDays = -crmDaysUntil(first.rem.followUp);
        const when = overdueDays <= 0 ? 'today' : overdueDays === 1 ? 'yesterday' : `${overdueDays} days ago`;
        const reason = (first.rem.followUpReason || '').trim();
        greetingText = `Psst! You wanted to follow up with ${firstName} ${when}${reason ? ` - "${reason}"` : ''}.`;
        if (due.length > 1) greetingText += ` (${due.length - 1} more waiting)`;
      } else if (tidyNudge) {
        greetingText = `Your inbox could use a tidy - I spotted ${noisyCount} sender${noisyCount === 1 ? '' : 's'} you never open.`;
      } else {
        greetingText = pickMessage(MENU_GREETINGS, 'menu-greeting').text;
      }
      typeMessage(body.querySelector('.mc-greeting'), greetingText, 30, 150, theme.id);

      renderChoiceList(optionsEl);
      optionsEl.querySelectorAll('.mc-option-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          playUiClick();
          const action = btn.getAttribute('data-action');
          if (action === 'followup') renderNotebookView(body, theme, due.length > 1 ? ':reminders' : first.email);
          else if (action === 'crm') renderNotebookView(body, theme);
          else if (action === 'tidy') renderTidyView(body, theme);
          else if (action === 'tidy-noise') renderTidyView(body, theme, 'noise');
          else if (action === 'screenshot') renderScreenshotView(body, theme);
          else if (action === 'walk') mcStartWalk();
          else if (action === 'tour') renderTourView(body, theme);
          else renderAchievementsView(body, theme);
        });
      });

      // Little red count of follow-ups due today/overdue on the CRM option.
      const crmLabel = optionsEl.querySelector('.mc-option-btn[data-action="crm"] .mc-choice-label');
      if (due.length && crmLabel) crmLabel.insertAdjacentHTML('beforeend', `<span class="mc-crm-due-badge" title="Follow-ups due">${due.length}</span>`);
    });
  }

  // --- Tour ----------------------------------------------------------------
  // The pet introduces what it can do, one screen at a time: a talking
  // sprite, a pixel icon, Back/Next and a "try it" shortcut where there's
  // something to open. Shown once automatically on first run (initCompanion,
  // MC_TOUR_SEEN_KEY in sync storage) and any time from the menu.
  const MC_TOUR_SEEN_KEY = 'mc_tour_seen';
  let mcTourSprite = null;

  function tourSteps(theme) {
    const name = theme.characterName.split(',')[0];
    return [
      { text: `Hi, I'm ${name}! I live here in your Gmail. Want a quick tour of what I can do? It only takes a minute.`, first: true },
      { icon: 'paw', spot: true, text: 'This is my bubble, down in the corner. Click it for this menu, drag it anywhere you like, and stroke it back and forth to pet me.' },
      { icon: 'mail', text: "Every email you send or schedule gets a little celebration. Now and then I'll ask if you have a minute for a quick typing game." },
      { icon: 'notebook', try: 'crm', tryLabel: 'Open Notebook', text: "My Notebook keeps notes, files and reminders for the people you email. I'll nudge you when a follow-up is due." },
      { icon: 'pencil', text: 'When you write an email, look for my little pill at the top of the compose window. It catches slips and reminds you what you promised.' },
      { icon: 'broom', try: 'tidy', tryLabel: 'Tidy up', text: 'I tidy up too: I spot senders you never open, and help you unsubscribe, sweep old mail and set up filters.' },
      { icon: 'camera', text: 'Plus: screenshots of a whole email, hiding the ads in Gmail, and "Add as note" when you right-click some selected text.' },
      { icon: 'paw', try: 'walk', tryLabel: 'Go for a walk', text: "Sometimes I go for a walk along the bottom. Wiggle your mouse near me and I'll try to catch it!" },
      { swap: true, text: `Rather have ${theme.id === 'dog' ? 'Mia the cat' : 'Annie the dog'}? Click my icon in Chrome's toolbar (the pink envelope) to switch between us, and use the colour dot on each of our cards to pick the colour you like.` },
      { icon: 'trophy', last: true, text: "That's it! Switch things on or off from my icon in Chrome's toolbar, and replay this tour from my menu any time. Have fun!" }
    ];
  }

  // The pulsing ring around the bubble on the "this is my bubble" step.
  function setTourSpot(on) {
    const bubble = document.getElementById('mc-companion-btn');
    if (bubble) bubble.classList.toggle('mc-tour-spot', on);
  }

  function endTour() {
    setTourSpot(false);
    if (mcTourSprite) { mcTourSprite.destroy(); mcTourSprite = null; }
  }

  function renderTourView(body, theme, i = 0) {
    hideComposeSpotlight();
    setDialogWide(false);
    endTour();
    const steps = tourSteps(theme);
    const step = steps[i];
    body.innerHTML = `
      <div class="mc-tour">
        <div class="mc-tour-stage">
          <div class="mc-tour-pet">${buildSplashMarkup(theme, { set: 'bubble' })}</div>
          ${step.icon ? `<div class="mc-tour-icon">${pixelIcon(step.icon, 36)}</div>` : ''}
          ${step.swap ? `<span class="mc-tour-swap" aria-hidden="true">&harr;</span><div class="mc-tour-pet mc-tour-pet-other">${buildSplashMarkup(SEND_FX_THEMES[theme.id === 'dog' ? 'cat' : 'dog'], { set: 'bubble' })}</div>` : ''}
        </div>
        <p class="mc-greeting mc-tour-text"></p>
        <div class="mc-tour-dots" aria-label="Step ${i + 1} of ${steps.length}">${steps.map((_, k) => `<span class="${k === i ? 'on' : ''}"></span>`).join('')}</div>
        <div class="mc-tour-actions">
          ${step.first
            ? '<button type="button" class="send-fx-game-btn mc-tour-skip">Maybe later</button><button type="button" class="send-fx-game-btn send-fx-game-yes mc-tour-next">Show me!</button>'
            : `<button type="button" class="send-fx-game-btn mc-tour-back">Back</button>
               ${step.try ? `<button type="button" class="send-fx-game-btn mc-tour-try">${escapeHtml(step.tryLabel)}</button>` : ''}
               <button type="button" class="send-fx-game-btn send-fx-game-yes mc-tour-next">${step.last ? 'Done' : 'Next'}</button>`}
        </div>
      </div>`;
    const petEl = body.querySelector('.mc-tour-pet');
    const sprite = initSpriteBehavior(petEl);
    const otherEl = body.querySelector('.mc-tour-pet-other');
    if (otherEl) {
      // The other pet in its own colour (the user's pick, if they changed it).
      const otherTheme = SEND_FX_THEMES[theme.id === 'dog' ? 'cat' : 'dog'];
      otherEl.style.setProperty('--mc-accent', otherTheme.accentColor);
      chrome.storage.sync.get({ [MC_ACCENT_OVERRIDES_KEY]: {} }).then((d) => {
        otherEl.style.setProperty('--mc-accent', applyAccentOverride(otherTheme, d[MC_ACCENT_OVERRIDES_KEY]).accentColor);
      }).catch(() => {});
    }
    mcTourSprite = sprite;
    typeMessage(body.querySelector('.mc-tour-text'), step.text, 22, 120, theme.id);
    if (sprite) {
      sprite.setTalking(true);
      setTimeout(() => { if (mcTourSprite === sprite) sprite.setTalking(false); }, 120 + step.text.length * 22);
    }
    setTourSpot(!!step.spot);
    // Clean up once the tour is gone (another view, or the dialog closed).
    const watch = setInterval(() => {
      if (petEl.isConnected && petEl.offsetParent) return;
      clearInterval(watch);
      if (mcTourSprite === sprite) endTour();
    }, 800);

    const go = (k) => { playUiClick(); renderTourView(body, theme, k); };
    const leave = (then) => { playUiClick(); endTour(); then(); };
    const q = (sel) => body.querySelector(sel);
    if (q('.mc-tour-skip')) q('.mc-tour-skip').addEventListener('click', () => leave(() => renderMenuView(body, theme)));
    if (q('.mc-tour-back')) q('.mc-tour-back').addEventListener('click', () => go(i - 1));
    q('.mc-tour-next').addEventListener('click', () => {
      if (!step.last) { go(i + 1); return; }
      achvToast(achvUnlockMilestone('grand-tour'));
      leave(() => renderMenuView(body, theme));
    });
    if (q('.mc-tour-try')) q('.mc-tour-try').addEventListener('click', () => leave(() => {
      if (step.try === 'crm') renderNotebookView(body, theme);
      else if (step.try === 'tidy') renderTidyView(body, theme);
      else if (step.try === 'walk' && mcStartWalk) mcStartWalk();
    }));
  }

  function renderBackButton(body, theme) {
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'mc-back-btn';
    back.textContent = 'Back';
    back.addEventListener('click', () => {
      playUiClick();
      renderMenuView(body, theme);
    });
    body.appendChild(back);
    applyChoiceHover(back);
    return back;
  }

  // Shows the toast for whatever a unlock/bump call newly unlocked.
  function achvToast(promise) {
    Promise.resolve(promise).then((ids) => (ids || []).forEach(queueAchievementToast)).catch(() => {});
  }

  const ACHV_CATEGORY_LABELS = {
    collector: 'Message Collector',
    daily: 'Daily Volume',
    weekly: 'Weekly Volume',
    total: 'Lifetime Total',
    milestone: 'Milestones'
  };

  // The typing mini game's saved stats (mc_game_stats), shown at the top of
  // the Achievements view.
  function gameStatsHtml(game) {
    const plays = game.plays || 0;
    if (!plays) {
      const hint = mcSettings.miniGames
        ? 'Not played yet - now and then, after you send an email, I\'ll offer a quick typing game.'
        : 'Not played yet - turn on "quick typing game" in the extension\'s Features to play after sending.';
      return `<div class="mc-achv-category"><h4>Typing game</h4><p class="mc-game-stats-empty">${hint}</p></div>`;
    }
    const tile = (label, value) => `<div class="mc-game-stat"><span>${label}</span><b>${value}</b></div>`;
    return `
      <div class="mc-achv-category"><h4>Typing game</h4>
        <div class="mc-game-stats">
          ${tile('Best speed', game.bestWpm ? `${game.bestWpm} WPM` : '-')}
          ${tile('Last game', game.lastWpm ? `${game.lastWpm} WPM, ${game.lastAccuracy || 0}%` : '-')}
          ${tile('Games played', plays)}
          ${tile('Wins', `${game.wins || 0} of ${plays}`)}
        </div>
      </div>`;
  }

  async function renderAchievementsView(body, theme) {
    body.innerHTML = '<p class="mc-status">Loading achievements…</p>';
    renderBackButton(body, theme);

    const data = await achvGetData();
    const { [MC_GAME_STATS_KEY]: game = {} } = await chrome.storage.sync.get(MC_GAME_STATS_KEY);
    const statusEl = body.querySelector('.mc-status');
    if (!statusEl) return; // user navigated away while loading

    const unlockedIds = new Set(Object.keys(data.achv_unlocked));
    const totalCount = ACHIEVEMENTS.length;
    const unlockedCount = ACHIEVEMENTS.filter((a) => unlockedIds.has(a.id)).length;

    const today = achvTodayKey();
    const weekStart = achvWeekStartKey();
    const dailyCount = data.achv_daily.date === today ? data.achv_daily.count : 0;
    const weeklyCount = data.achv_weekly.weekStart === weekStart ? data.achv_weekly.count : 0;
    const lifetimeCount = data.achv_total.count;

    const rowsHtml = ['collector', 'daily', 'weekly', 'total', 'milestone'].map((category) => {
      const itemsHtml = ACHIEVEMENTS.filter((a) => a.category === category).map((a) => {
        const unlocked = unlockedIds.has(a.id);
        let pct, progressText;
        if (category === 'collector') {
          const t = SEND_FX_THEMES[a.theme];
          const total = t.actions.send.messages.length + t.actions.schedule.messages.length;
          const bucket = (data.achv_seen[a.theme] && data.achv_seen[a.theme][a.source]) || {};
          const seenCount = Math.min(total, (bucket.send || []).length + (bucket.schedule || []).length);
          pct = Math.round((seenCount / total) * 100);
          progressText = `${seenCount}/${total} messages`;
        } else if (category === 'milestone') {
          if (a.kind === 'count') {
            const otherUnlockedCount = Object.keys(data.achv_unlocked).filter((id) => id !== a.id).length;
            const count = unlocked ? a.threshold : Math.min(a.threshold, otherUnlockedCount);
            pct = Math.round((count / a.threshold) * 100);
            progressText = `${count}/${a.threshold} unlocked`;
          } else if (a.counter) {
            const count = unlocked ? a.threshold : Math.min(a.threshold, (data.achv_counts || {})[a.counter] || 0);
            pct = Math.round((count / a.threshold) * 100);
            progressText = `${count}/${a.threshold}`;
          } else {
            pct = unlocked ? 100 : 0;
            progressText = unlocked ? 'Unlocked' : 'Not yet';
          }
        } else {
          const current = category === 'daily' ? dailyCount : category === 'weekly' ? weeklyCount : lifetimeCount;
          const period = category === 'daily' ? 'today' : category === 'weekly' ? 'this week' : 'total';
          const count = unlocked ? a.threshold : Math.min(a.threshold, current);
          pct = Math.round((count / a.threshold) * 100);
          progressText = `${count}/${a.threshold} ${period}`;
        }
        return `
          <div class="mc-achv-row ${unlocked ? 'unlocked' : ''}">
            <div class="mc-achv-row-icon"><img src="${chrome.runtime.getURL(a.icon)}" alt=""></div>
            <div class="mc-achv-row-body">
              <div class="mc-achv-row-name">${a.name}</div>
              <div class="mc-achv-row-desc">${a.description}</div>
              <div class="mc-achv-row-bar"><div class="mc-achv-row-fill" style="width:${pct}%"></div></div>
              <div class="mc-achv-row-progress">${progressText}</div>
            </div>
          </div>`;
      }).join('');
      return `<div class="mc-achv-category"><h4>${ACHV_CATEGORY_LABELS[category]}</h4>${itemsHtml}</div>`;
    }).join('');

    statusEl.outerHTML = `
      <div class="mc-achv-sticky-header">
        <button type="button" class="mc-back-btn mc-achv-back-top">Back</button>
        <div class="mc-achv-overall">
          <div class="mc-achv-overall-bar"><div class="mc-achv-overall-fill" style="width:${Math.round((unlockedCount / totalCount) * 100)}%"></div></div>
          <p class="mc-achv-overall-text">${unlockedCount} / ${totalCount} unlocked</p>
        </div>
      </div>
      ${gameStatsHtml(game)}
      ${rowsHtml}
    `;

    const backTop = body.querySelector('.mc-achv-back-top');
    applyChoiceHover(backTop);
    backTop.addEventListener('click', () => {
      playUiClick();
      renderMenuView(body, theme);
    });
  }

  function setBackdropDimmed(dimmed) {
    const backdrop = document.getElementById('mc-companion-backdrop');
    if (!backdrop) return;
    backdrop.style.display = dimmed ? 'block' : 'none';
  }

  function isReasonableComposeRect(rect, bodyRect) {
    return rect.width >= bodyRect.width &&
      rect.height >= bodyRect.height + 20 &&
      rect.left <= bodyRect.left + 1 &&
      rect.right >= bodyRect.right - 1;
  }

  function findComposeWindowEl(fields) {
    const bodyRect = fields.bodyEl.getBoundingClientRect();

    let dialogCandidate = null;
    let el = fields.bodyEl.parentElement;
    while (el && el !== document.body) {
      if (!dialogCandidate && el.getAttribute && el.getAttribute('role') === 'dialog') {
        dialogCandidate = el;
      }
      el = el.parentElement;
    }
    if (dialogCandidate && isReasonableComposeRect(dialogCandidate.getBoundingClientRect(), bodyRect)) {
      return dialogCandidate;
    }

    // Gmail's compose/reply editor (floating popup or inline in the thread) is
    // conventionally built inside a <table> that also wraps the toolbar/fields -
    // a more reliable "whole editor" boundary than guessing from the body alone.
    const table = fields.bodyEl.closest('table');
    if (table && isReasonableComposeRect(table.getBoundingClientRect(), bodyRect)) {
      return table;
    }

    return null;
  }

  function getComposeSpotlightRect(fields) {
    const dialogEl = findComposeWindowEl(fields);
    if (dialogEl) {
      const r = dialogEl.getBoundingClientRect();
      return { top: r.top, left: r.left, width: r.width, height: r.height };
    }
    // Fallback: approximate the compose window from the subject/body fields alone.
    const bodyRect = fields.bodyEl.getBoundingClientRect();
    const subjectRect = fields.subjectEl ? fields.subjectEl.getBoundingClientRect() : bodyRect;
    const top = Math.min(subjectRect.top, bodyRect.top) - 60;
    const left = Math.min(subjectRect.left, bodyRect.left) - 20;
    const right = Math.max(subjectRect.right, bodyRect.right) + 20;
    const bottom = bodyRect.bottom + 70;
    return { top, left, width: right - left, height: bottom - top };
  }

  let composeSpotlightResizeHandler = null;
  let composeSpotlightWatchdog = null;

  function showComposeSpotlight(fields, onClosed) {
    let spotlight = document.getElementById('mc-compose-spotlight');
    if (!spotlight) {
      spotlight = document.createElement('div');
      spotlight.id = 'mc-compose-spotlight';
      document.documentElement.appendChild(spotlight);
    }
    const reposition = () => {
      const rect = getComposeSpotlightRect(fields);
      spotlight.style.top = rect.top + 'px';
      spotlight.style.left = rect.left + 'px';
      spotlight.style.width = rect.width + 'px';
      spotlight.style.height = rect.height + 'px';
    };
    reposition();
    spotlight.style.display = 'block';
    composeSpotlightResizeHandler = reposition;
    window.addEventListener('resize', composeSpotlightResizeHandler);
    setBackdropDimmed(false);

    // The user can close the actual Gmail compose window while this view is
    // still open - watch for that so the highlight doesn't get left behind
    // pointing at nothing.
    clearInterval(composeSpotlightWatchdog);
    composeSpotlightWatchdog = setInterval(() => {
      if (!fields.bodyEl.isConnected) {
        hideComposeSpotlight();
        onClosed && onClosed();
      } else {
        reposition();
      }
    }, 400);
  }

  function hideComposeSpotlight() {
    const spotlight = document.getElementById('mc-compose-spotlight');
    if (spotlight) spotlight.style.display = 'none';
    if (composeSpotlightResizeHandler) {
      window.removeEventListener('resize', composeSpotlightResizeHandler);
      composeSpotlightResizeHandler = null;
    }
    if (composeSpotlightWatchdog) {
      clearInterval(composeSpotlightWatchdog);
      composeSpotlightWatchdog = null;
    }
    setBackdropDimmed(true);
  }

  function replaceInEditableText(root, flaggedText, replacement) {
    if (!flaggedText) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(flaggedText);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + flaggedText.length);
        range.deleteContents();
        range.insertNode(document.createTextNode(replacement));
        root.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      }
    }
    return false;
  }

  function applyGrammarReplacement(fields, bodyStartOffset, match, replacement) {
    const flagged = match.contextText.slice(match.contextOffset, match.contextOffset + match.contextLength);
    if (match.offset < bodyStartOffset) {
      if (!fields.subjectEl) return false;
      const idx = fields.subjectEl.value.indexOf(flagged);
      if (idx === -1) return false;
      fields.subjectEl.value = fields.subjectEl.value.slice(0, idx) + replacement + fields.subjectEl.value.slice(idx + flagged.length);
      fields.subjectEl.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (!fields.bodyEl) return false;
    return replaceInEditableText(fields.bodyEl, flagged, replacement);
  }

  function addRecheckButton(body, afterEl, onClick) {
    if (body.querySelector('.mc-recheck-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mc-submit-btn mc-recheck-btn';
    btn.innerHTML = `${pixelIcon('magnifier')}Check again`;
    btn.addEventListener('click', () => {
      playUiClick();
      onClick();
    });
    afterEl.insertAdjacentElement('afterend', btn);
  }

  async function renderEmailHelpView(body, theme) {
    body.innerHTML = '<p class="mc-status">Checking your email…</p>';
    renderBackButton(body, theme);

    const fields = findComposeFields();
    if (!fields) {
      body.querySelector('.mc-status').outerHTML = `
        <p class="mc-status">No compose window is open yet.</p>
        <button type="button" class="mc-submit-btn mc-compose-btn">${pixelIcon('pencil')}Compose a new email</button>
      `;
      const composeBtn = body.querySelector('.mc-compose-btn');
      composeBtn.addEventListener('click', () => {
        playUiClick();
        const opened = openGmailCompose();
        const statusEl = body.querySelector('.mc-status');
        if (!statusEl) return;
        if (!opened) {
          statusEl.textContent = "Couldn't find Gmail's Compose button — try clicking Compose yourself.";
          return;
        }
        statusEl.textContent = 'Compose window opened — write your email, then check again.';
        // The compose window is already open at this point - offering to
        // open another one is confusing, not useful, so this replaces it
        // rather than leaving it sitting there next to "Check again".
        composeBtn.hidden = true;
        setTimeout(() => {
          const freshFields = findComposeFields();
          if (freshFields) showComposeSpotlight(freshFields);
          positionDialogForOpen();
        }, 350);
        addRecheckButton(body, statusEl, () => renderEmailHelpView(body, theme));
      });
      return;
    }

    if (!fields.subject && !fields.body) {
      const statusEl2 = body.querySelector('.mc-status');
      statusEl2.textContent = 'Your draft is empty — write something, then check again.';
      showComposeSpotlight(fields, () => { if (body.contains(statusEl2)) renderEmailHelpView(body, theme); });
      addRecheckButton(body, statusEl2, () => renderEmailHelpView(body, theme));
      return;
    }

    showComposeSpotlight(fields, () => renderEmailHelpView(body, theme));

    const bodyStartOffset = fields.subject ? fields.subject.length + 2 : 0;
    const text = fields.subject ? `${fields.subject}\n\n${fields.body}` : fields.body;
    const result = await checkGrammar(text);
    const statusEl = body.querySelector('.mc-status');
    if (!statusEl) return; // user navigated away while waiting
    if (!result || !result.ok) {
      statusEl.textContent = (result && result.error) || 'Something went wrong checking your email.';
      return;
    }

    if (!result.matches.length) {
      statusEl.outerHTML = '<div class="mc-response mc-no-issues">✓ No issues found — looks good!</div>';
      addRecheckButton(body, body.querySelector('.mc-no-issues'), () => renderEmailHelpView(body, theme));
      return;
    }

    const issuesHtml = result.matches.map((m) => {
      const before = escapeHtml(m.contextText.slice(0, m.contextOffset));
      const flagged = escapeHtml(m.contextText.slice(m.contextOffset, m.contextOffset + m.contextLength));
      const after = escapeHtml(m.contextText.slice(m.contextOffset + m.contextLength));
      const chipsHtml = m.replacements.length
        ? `<div class="mc-grammar-chips">${m.replacements.map((r) => `<button type="button" class="mc-grammar-chip">${escapeHtml(r)}</button>`).join('')}</div>`
        : '';
      return `
        <div class="mc-grammar-issue">
          <div class="mc-grammar-category">${escapeHtml(m.category)}</div>
          <div class="mc-grammar-context">${before}<mark>${flagged}</mark>${after}</div>
          <div class="mc-grammar-message">${escapeHtml(m.message)}</div>
          ${chipsHtml}
        </div>`;
    }).join('');

    statusEl.outerHTML = `
      <p class="mc-grammar-summary">Found ${result.matches.length} issue${result.matches.length === 1 ? '' : 's'}:</p>
      <div class="mc-grammar-list">${issuesHtml}</div>
    `;
    addRecheckButton(body, body.querySelector('.mc-grammar-list'), () => renderEmailHelpView(body, theme));

    const issueEls = body.querySelectorAll('.mc-grammar-issue');
    issueEls.forEach((issueEl, i) => {
      const match = result.matches[i];
      issueEl.querySelectorAll('.mc-grammar-chip').forEach((chip, j) => {
        chip.addEventListener('click', () => {
          playUiClick();
          const replacement = match.replacements[j];
          const applied = applyGrammarReplacement(fields, bodyStartOffset, match, replacement);
          if (applied) {
            issueEl.classList.add('applied');
            issueEl.querySelectorAll('.mc-grammar-chip').forEach((c) => (c.disabled = true));
            const messageEl = issueEl.querySelector('.mc-grammar-message');
            if (messageEl) messageEl.textContent = `✓ Replaced with "${replacement}"`;
            achvUnlockMilestone('email-correction-applied')
              .then((ids) => ids.forEach(queueAchievementToast))
              .catch(() => {});
            // Other flagged issues can overlap this one (e.g. two different fixes
            // for the same subject/verb disagreement) - re-check the live text
            // instead of leaving now-stale matches clickable, which could stack
            // into a broken double-fix (see "This are"/"are"->"is" + "This"->"These").
            setTimeout(() => {
              if (body.contains(issueEl)) renderEmailHelpView(body, theme);
            }, 700);
          }
        });
      });
    });
  }

  // Per-account (see resolveAccountScope) - reassigned once the signed-in
  // Gmail address is known.
  let NOTES_STORAGE_KEY = 'mc_notes';

  async function getNotesData() {
    const data = await chrome.storage.local.get({ [NOTES_STORAGE_KEY]: {} });
    return data[NOTES_STORAGE_KEY];
  }

  async function addNote(email, text) {
    const notes = await getNotesData();
    const list = notes[email] || [];
    list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text, createdAt: Date.now() });
    notes[email] = list;
    await chrome.storage.local.set({ [NOTES_STORAGE_KEY]: notes });
    achvToast(achvBumpCounter('notes'));
    return list;
  }

  async function deleteNote(email, noteId) {
    const notes = await getNotesData();
    const list = (notes[email] || []).filter((n) => n.id !== noteId);
    notes[email] = list;
    await chrome.storage.local.set({ [NOTES_STORAGE_KEY]: notes });
    return list;
  }

  async function deleteAllNotes(email) {
    const notes = await getNotesData();
    if (!(email in notes)) return;
    delete notes[email];
    await chrome.storage.local.set({ [NOTES_STORAGE_KEY]: notes });
  }

  // Lets highlighting text in an OPEN message (the reading pane, not a
  // compose window), then right-clicking it and choosing "Add as note"
  // (background.js owns the actual context menu item), save it as a note
  // against whoever sent that message - a quick-capture shortcut alongside
  // the dialog's own "write a note" flow.

  // The sender's email/name for whichever open message (there's exactly one
  // per thread view) the given node lives inside, or null if it's not
  // inside an open message at all (e.g. the inbox list, our own dialog).
  function findOpenMessageSender(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const listitem = el && el.closest && el.closest('div[role="main"] [role="listitem"]');
    if (!listitem) return null;
    const senderEl = listitem.querySelector('span.gD[email]');
    if (!senderEl) return null;
    const email = (senderEl.getAttribute('email') || '').trim().toLowerCase();
    if (!email) return null;
    return { email, name: (senderEl.getAttribute('name') || '').trim() };
  }

  function showQuickToast(text) {
    const toast = document.createElement('div');
    toast.className = 'mc-note-toast';
    toast.textContent = text;
    toast.addEventListener('animationend', () => toast.remove());
    document.documentElement.appendChild(toast);
  }

  // The right-click that opens the context menu doesn't clear the page's
  // text selection, so it's still there by the time background.js's click
  // handler gets back to us with the selected text.
  async function handleAddSelectionAsNote(text) {
    await mcAccountReady;
    const trimmed = (text || '').trim();
    if (!trimmed) return;
    const sel = window.getSelection();
    const info = sel && findOpenMessageSender(sel.anchorNode);
    if (!info) {
      showQuickToast("Couldn't tell who that email is from.");
      return;
    }
    await ensureContactProfile(info.email, info.name);
    await crmAddContact(info.email);
    await addNote(info.email, trimmed);
    if (sel) sel.removeAllRanges();
    showQuickToast(`📝 Saved as a note for ${info.name || info.email}.`);
  }

  function getCurrentRecipientInfo(fields) {
    const container = (fields && findComposeWindowEl(fields)) || document;
    // Recipient chips in the To/Cc/Bcc rows carry their address in
    // data-hovercard-id, not the `email`/`name` attributes - those belong to
    // unrelated inbox list rows (sender spans), which also match a bare
    // `[email]` selector and would otherwise be picked up by mistake.
    const chip = container.querySelector('[data-hovercard-id][role="option"]');
    if (!chip) return null;
    const email = chip.getAttribute('data-hovercard-id').trim().toLowerCase();
    let name = (chip.getAttribute('data-name') || '').trim();
    if (!name) {
      const raw = (chip.getAttribute('title') || chip.textContent || '').trim();
      const match = raw.match(/^(.*?)\s*<[^>]+>$/);
      if (match && match[1].trim()) {
        name = match[1].trim();
      } else if (raw && !raw.includes('@') && raw.toLowerCase() !== email) {
        name = raw;
      }
    }
    let photoUrl = '';
    const img = chip.querySelector('img.afH, img[data-src]');
    if (img) {
      const src = img.getAttribute('data-src') || img.getAttribute('src') || '';
      if (src && !/default-user=/.test(src)) {
        photoUrl = src;
      }
    }
    return { email, name, photoUrl };
  }

  let CONTACTS_STORAGE_KEY = 'mc_contacts'; // per-account, see resolveAccountScope

  const GENERIC_EMAIL_DOMAINS = new Set([
    'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com',
    'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'protonmail.com',
    'proton.me', 'gmx.com', 'gmx.net', 'zoho.com', 'yandex.com', 'yandex.ru', 'mail.com',
    'fastmail.com', 'hey.com', 'pm.me', 'inbox.com', 'seznam.cz', 'centrum.cz', 'atlas.cz'
  ]);

  function inferCompanyFromEmail(email) {
    const domain = (email.split('@')[1] || '').toLowerCase();
    if (!domain || GENERIC_EMAIL_DOMAINS.has(domain)) return '';
    const base = domain.split('.')[0];
    if (!base) return '';
    return base.charAt(0).toUpperCase() + base.slice(1);
  }

  async function getContactsData() {
    const data = await chrome.storage.local.get({ [CONTACTS_STORAGE_KEY]: {} });
    return data[CONTACTS_STORAGE_KEY];
  }

  async function getContactProfile(email) {
    const contacts = await getContactsData();
    return contacts[email] || null;
  }

  async function saveContactProfile(email, patch) {
    const contacts = await getContactsData();
    contacts[email] = { ...(contacts[email] || {}), ...patch };
    await chrome.storage.local.set({ [CONTACTS_STORAGE_KEY]: contacts });
    return contacts[email];
  }

  // First time we see a recipient, seed their profile from whatever we can
  // detect (Gmail's chip display name, the email's domain) so there's
  // something reasonable to show before the user edits anything by hand.
  async function ensureContactProfile(email, detectedName, detectedPhotoUrl) {
    let profile = await getContactProfile(email);
    if (profile) {
      // A real photo can become available later (e.g. Gmail resolves the
      // contact on a subsequent compose) even if we didn't have one the
      // first time we saw this address - keep it for the avatar picker.
      if (detectedPhotoUrl && profile.detectedPhotoUrl !== detectedPhotoUrl) {
        profile = await saveContactProfile(email, { detectedPhotoUrl });
      }
      return profile;
    }
    profile = {
      name: detectedName || '',
      company: inferCompanyFromEmail(email),
      detectedPhotoUrl: detectedPhotoUrl || '',
      avatar: detectedPhotoUrl ? { type: 'photo', url: detectedPhotoUrl } : { type: 'initials' }
    };
    await saveContactProfile(email, profile);
    return profile;
  }

  function getInitials(name, email) {
    const trimmedName = (name || '').trim();
    if (trimmedName) {
      const parts = trimmedName.split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
      return parts[0].slice(0, 2).toUpperCase();
    }
    return (email[0] || '?').toUpperCase();
  }

  function hashColorForEmail(email) {
    let hash = 0;
    for (let i = 0; i < email.length; i++) hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
    const hue = hash % 360;
    return `hsl(${hue}, 55%, 55%)`;
  }

  function renderAvatarHtml(profile, email, sizePx) {
    const avatar = profile && profile.avatar;
    // Only a real base64 image is shown - an imported backup could carry
    // anything in this field.
    if (avatar && avatar.type === 'upload' && /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar.dataUrl || '')) {
      return `<img class="mc-avatar" src="${avatar.dataUrl}" style="width:${sizePx}px;height:${sizePx}px;">`;
    }
    if (avatar && avatar.type === 'photo' && avatar.url) {
      return `<img class="mc-avatar" src="${escapeHtml(avatar.url)}" style="width:${sizePx}px;height:${sizePx}px;">`;
    }
    if (avatar && avatar.type === 'pixel') {
      const svg = buildPersonAvatarSvg({
        skinColor: avatar.skinColor || PERSON_AVATAR_DEFAULT.skinColor,
        hairColor: avatar.hairColor || PERSON_AVATAR_DEFAULT.hairColor,
        shirtColor: avatar.shirtColor || PERSON_AVATAR_DEFAULT.shirtColor,
        hairStyle: avatar.hairStyle || PERSON_AVATAR_DEFAULT.hairStyle
      });
      return `<div class="mc-avatar mc-avatar-pixel" style="width:${sizePx}px;height:${sizePx}px;">${svg}</div>`;
    }
    const initials = getInitials(profile && profile.name, email);
    const color = hashColorForEmail(email);
    return `<div class="mc-avatar mc-avatar-initials" style="width:${sizePx}px;height:${sizePx}px;background:${color};font-size:${Math.round(sizePx * 0.4)}px;">${escapeHtml(initials)}</div>`;
  }

  function resizeImageFileToDataUrl(file, maxSize) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const QUILL_PATH_D = 'M 3,351 L 6,341 L 17,339 L 25,340 L 33,351 L 43,355 L 49,344 L 55,333 L 60,323 ' +
    'L 70,321 L 79,331 L 88,342 L 98,349 L 105,358 L 109,369 L 114,379 L 118,390 L 123,400 ' +
    'L 133,402 L 135,392 L 136,381 L 138,370 L 139,360 L 140,349 L 141,339 L 142,328 L 143,318 ' +
    'L 145,307 L 146,296 L 147,286 L 148,275 L 149,265 L 156,250 L 159,259 L 161,269 L 162,280 ' +
    'L 163,290 L 164,301 L 164,311 L 165,322 L 166,332 L 167,343 L 167,354 L 168,364 L 169,375 ' +
    'L 175,382 L 181,372 L 183,362 L 185,351 L 190,342 L 200,344 L 211,349 L 221,352 L 232,354 L 242,356';
  const QUILL_CANVAS_W = 612;
  const QUILL_CANVAS_H = 408;
  const QUILL_PAD_TOP = 120; // headroom so the quill sprite doesn't clip when the nib lifts near the top of its path
  const QUILL_BUFFER_H = QUILL_CANVAS_H + QUILL_PAD_TOP;
  const QUILL_SPRITE_W = 375;
  const QUILL_SPRITE_H = 356;
  const QUILL_TIP_LOCAL = { x: 5, y: 356 };
  const QUILL_BRUSH_RADIUS = 4;
  const QUILL_PAUSE_MS = 100;
  const QUILL_WRITE_MS = 850;
  const QUILL_FRAME_INTERVAL_MS = 1000 / 12; // deliberately choppy, low-fi frame rate

  function easeInOutQuad(t) {
    return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
  }

  function playQuillAnimation(canvas, options) {
    // loop: repeat forever; times: draw the stroke this many times.
    const { loop = false, times = 1, writeMs = QUILL_WRITE_MS } = options || {};
    let stopped = false;
    let strokes = 0;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = QUILL_CANVAS_W;
    maskCanvas.height = QUILL_BUFFER_H;
    const maskCtx = maskCanvas.getContext('2d');

    const scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = QUILL_CANVAS_W;
    scratchCanvas.height = QUILL_BUFFER_H;
    const scratchCtx = scratchCanvas.getContext('2d');

    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', QUILL_PATH_D);
    const totalLen = pathEl.getTotalLength();

    const quillImg = new Image();
    const inkImg = new Image();
    let loaded = 0;
    const whenReady = () => { loaded++; if (loaded === 2) run(); };
    quillImg.onload = whenReady;
    inkImg.onload = whenReady;
    quillImg.src = chrome.runtime.getURL('art/quill/start-quill.svg');
    inkImg.src = chrome.runtime.getURL('art/quill/ink-line.svg');

    function drawFrame(offsetX, offsetY) {
      scratchCtx.clearRect(0, 0, QUILL_CANVAS_W, QUILL_BUFFER_H);
      scratchCtx.imageSmoothingEnabled = false;
      scratchCtx.drawImage(inkImg, 0, QUILL_PAD_TOP, QUILL_CANVAS_W, QUILL_CANVAS_H);
      scratchCtx.globalCompositeOperation = 'destination-in';
      scratchCtx.drawImage(maskCanvas, 0, 0);
      scratchCtx.globalCompositeOperation = 'source-over';

      ctx.clearRect(0, 0, QUILL_CANVAS_W, QUILL_BUFFER_H);
      ctx.drawImage(scratchCanvas, 0, 0);
      ctx.drawImage(quillImg, offsetX, offsetY + QUILL_PAD_TOP, QUILL_SPRITE_W, QUILL_SPRITE_H);
    }

    function paintBrush(x, y) {
      maskCtx.beginPath();
      maskCtx.arc(x, y + QUILL_PAD_TOP, QUILL_BRUSH_RADIUS, 0, Math.PI * 2);
      maskCtx.fillStyle = '#fff';
      maskCtx.fill();
    }

    function run() {
      if (stopped) return;
      maskCtx.clearRect(0, 0, QUILL_CANVAS_W, QUILL_BUFFER_H);
      const startPoint = pathEl.getPointAtLength(0);
      drawFrame(startPoint.x - QUILL_TIP_LOCAL.x, startPoint.y - QUILL_TIP_LOCAL.y);

      const start = performance.now();
      let lastDraw = start;
      function frame(now) {
        if (stopped) return;
        const elapsed = now - start;
        if (elapsed < QUILL_PAUSE_MS) {
          requestAnimationFrame(frame);
          return;
        }
        const t = elapsed - QUILL_PAUSE_MS;
        if (t <= writeMs) {
          if (now - lastDraw >= QUILL_FRAME_INTERVAL_MS) {
            lastDraw = now;
            const f = easeInOutQuad(Math.min(t / writeMs, 1));
            const pt = pathEl.getPointAtLength(f * totalLen);
            paintBrush(pt.x, pt.y);
            drawFrame(pt.x - QUILL_TIP_LOCAL.x, pt.y - QUILL_TIP_LOCAL.y);
          }
          requestAnimationFrame(frame);
        } else if (loop || ++strokes < times) {
          run();
        }
      }
      requestAnimationFrame(frame);
    }
    run();

    return { stop: () => { stopped = true; } };
  }

  function playScribbleSoundOnce(duration) {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.6;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2800, now);
    filter.Q.value = 0.8;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    const pulseCount = Math.max(4, Math.round(duration * 8));
    for (let i = 0; i < pulseCount; i++) {
      const t0 = now + (i / pulseCount) * duration;
      gain.gain.linearRampToValueAtTime(0.16, t0 + 0.02);
      gain.gain.linearRampToValueAtTime(0.03, t0 + 0.06);
    }
    gain.gain.linearRampToValueAtTime(0.0001, now + duration);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + duration);
  }

  function playScribbleSound(duration) {
    if (!isExtensionContextValid()) return;
    try {
      chrome.storage.sync.get({ muted: false }, ({ muted }) => {
        if (muted || !audioUnlocked()) return;
        const ctx = getAudioContext();
        if (ctx.state === 'suspended') {
          ctx.resume().then(() => playScribbleSoundOnce(duration)).catch(() => {});
        } else {
          playScribbleSoundOnce(duration);
        }
      });
    } catch (e) {
      // Extension context can go away between the guard check and this call.
    }
  }

  // After a note is saved the notebook closes and a small "Writing note…"
  // box shows in the middle of the screen while the pixel quill draws
  // its ink line over and over until the scribble sound ends; then it reads
  // "Saved for <name> ✓" for a moment and closes. The note is already saved
  // before any of this - it's decoration only. With reduced motion only the
  // sound and the "saved" line show.
  const NOTE_QUILL_WRITE_MS = 700;
  const NOTE_QUILL_MS = 2400;                     // scribble sound length = writing time
  const NOTE_QUILL_SAVED_MS = 1100;

  const NOTE_QUILL_TOTAL_MS = NOTE_QUILL_MS + 150 + NOTE_QUILL_SAVED_MS + 300;

  function playNoteQuill(savedFor) {
    playScribbleSound(NOTE_QUILL_MS / 1000);
    document.querySelectorAll('.mc-quill-box').forEach((b) => b.remove());
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const box = document.createElement('div');
    box.className = 'mc-quill-box';
    box.setAttribute('role', 'status');
    box.innerHTML = `
      <p class="mc-note-taking-label">Writing note<span class="mc-note-taking-dots"><span>.</span><span>.</span><span>.</span></span></p>
      ${reduced ? '' : `<canvas class="mc-quill-canvas" width="${QUILL_CANVAS_W}" height="${QUILL_BUFFER_H}"></canvas>`}`;
    document.documentElement.appendChild(box);

    // Keeps writing for as long as the scribble sound plays.
    const anim = reduced ? null : playQuillAnimation(box.querySelector('canvas'), { loop: true, writeMs: NOTE_QUILL_WRITE_MS });
    setTimeout(() => { if (anim) anim.stop(); }, NOTE_QUILL_MS);
    setTimeout(() => {
      const label = box.querySelector('.mc-note-taking-label');
      label.textContent = `Saved for ${savedFor} ✓`;
      box.classList.add('mc-quill-box-saved');
    }, reduced ? 300 : NOTE_QUILL_MS + 150);
    setTimeout(() => box.classList.add('mc-quill-box-closing'), (reduced ? 300 : NOTE_QUILL_MS + 150) + NOTE_QUILL_SAVED_MS);
    setTimeout(() => box.remove(), (reduced ? 300 : NOTE_QUILL_MS + 150) + NOTE_QUILL_SAVED_MS + 300);
  }

  // --- "Make this a reminder?" -------------------------------------------
  // Finds the first clear time phrase in a note (English or Czech) and turns
  // it into a reminder date. Deliberately narrow: words that are usually
  // something else ("may", "march", "sun") only count next to "in" or a day
  // number, and past dates are ignored. Returns { date: 'YYYY-MM-DD',
  // phrase } or null. `now` is passed in so it can be tested.
  const REMINDER_HINT_MONTHS = [
    // [English names, Czech forms that only mean the month] - index = month
    [['january', 'jan'], ['leden', 'ledna', 'lednu']],
    [['february', 'feb'], ['únor', 'února', 'únoru']],
    [['march', 'mar'], ['březen', 'března', 'březnu']],
    [['april', 'apr'], ['duben', 'dubna', 'dubnu']],
    [['may'], ['květen', 'května', 'květnu']],
    [['june', 'jun'], ['červen', 'června', 'červnu']],
    [['july', 'jul'], ['červenec', 'července', 'červenci']],
    [['august', 'aug'], ['srpen', 'srpna', 'srpnu']],
    [['september', 'sept', 'sep'], ['září']],
    [['october', 'oct'], ['říjen', 'října', 'říjnu']],
    [['november', 'nov'], ['listopad', 'listopadu']],
    [['december', 'dec'], ['prosinec', 'prosince', 'prosinci']]
  ];
  const REMINDER_HINT_WEEKDAYS = [ // index = Date.getDay()
    ['sunday', 'neděle', 'neděli'], ['monday', 'pondělí'], ['tuesday', 'úterý'],
    ['wednesday', 'středa', 'středu'], ['thursday', 'čtvrtek'], ['friday', 'pátek'],
    ['saturday', 'sobota', 'sobotu']
  ];

  function suggestReminderFromText(text, now) {
    const src = String(text || '');
    const lower = src.toLowerCase();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const addDays = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return d; };
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const W = (body) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu');
    const alt = (list) => list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
    const monthIndex = (word) => REMINDER_HINT_MONTHS.findIndex(([en, cs]) => en.includes(word) || cs.includes(word));
    // The next date with this month/day, from tomorrow on - but only within
    // ~6 months: "met on 3.11." in December is something that happened, not
    // a plan for next November. Null if invalid or too far.
    const nextDate = (month, day) => {
      for (let y = today.getFullYear(); y <= today.getFullYear() + 1; y++) {
        const d = new Date(y, month, day);
        if (d.getMonth() !== month) return null;
        if (d > today) return (d - today) / 86400000 <= 190 ? d : null;
      }
      return null;
    };
    const candidates = [];
    const add = (re, toDate) => {
      const m = lower.match(re);
      if (!m) return;
      const d = toDate(m);
      if (d && d > today) candidates.push({ at: m.index, date: d, phrase: src.substr(m.index, m[0].length).trim() });
    };
    const nums = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, jeden: 1, jednu: 1, dva: 2, dvě: 2, tři: 3, čtyři: 4, pět: 5 };
    const num = (s) => (/^\d+$/.test(s) ? Number(s) : nums[s]);
    const enMonths = alt(REMINDER_HINT_MONTHS.flatMap(([en]) => en));
    const csMonths = alt(REMINDER_HINT_MONTHS.flatMap(([, cs]) => cs));

    add(W('day after tomorrow|pozítří'), () => addDays(2));
    add(W('tomorrow|zítra'), (m) => (/(?:day after |po)/.test(lower.slice(Math.max(0, m.index - 10), m.index)) ? null : addDays(1)));
    add(W('next week|příští týden|přístí týden'), () => addDays(((8 - today.getDay()) % 7) || 7));
    add(W('in (\\d+|a|an|one|two|three|four|five|six) (day|days|week|weeks)'), (m) => addDays(num(m[1]) * (m[2].startsWith('week') ? 7 : 1)));
    add(W('za (\\d+|jeden|jednu|dva|dvě|tři|čtyři|pět) ?(den|dny|dní|dnů|týden|týdny|týdnů)'), (m) => addDays(num(m[1]) * (m[2].startsWith('týd') ? 7 : 1)));
    add(W('za týden'), () => addDays(7));
    REMINDER_HINT_WEEKDAYS.forEach((names, dow) => {
      add(W(alt(names)), () => addDays(((dow - today.getDay() + 7) % 7) || 7));
    });
    // Month + day: "Dec 24", "24 December", "24. prosince", "24.12."
    add(W(`(${enMonths})\\.? (\\d{1,2})(?:st|nd|rd|th)?`), (m) => nextDate(monthIndex(m[1]), Number(m[2])));
    add(W(`(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${enMonths})`), (m) => nextDate(monthIndex(m[2]), Number(m[1])));
    add(W(`(\\d{1,2})\\. ?(${csMonths})`), (m) => nextDate(monthIndex(m[2]), Number(m[1])));
    add(/(?<![\d.])(\d{1,2})\. ?(\d{1,2})\.(?!\d)/, (m) => (Number(m[2]) >= 1 && Number(m[2]) <= 12 ? nextDate(Number(m[2]) - 1, Number(m[1])) : null));
    // Month on its own: "in December", "v prosinci", "do ledna". In the
    // current month that means "later this month" -> a week from now.
    const monthOnly = (idx) => {
      if (idx < 0) return null;
      if (idx === today.getMonth()) return addDays(7);
      return nextDate(idx, 1);
    };
    add(W(`(?:in|by|early|mid|late|end of) (${enMonths})`), (m) => monthOnly(monthIndex(m[1])));
    add(W(`(?:v|ve|do|začátkem|koncem|polovině|během) (${csMonths})`), (m) => monthOnly(monthIndex(m[1])));
    if (!candidates.length) return null;
    candidates.sort((a, b) => a.at - b.at || b.phrase.length - a.phrase.length);
    return { date: iso(candidates[0].date), phrase: candidates[0].phrase };
  }

  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function offerReminderFromNote(email, who, noteText, hint) {
    const day = new Date(`${hint.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    const first = String(who).split(/[\s@]+/)[0];
    showActionToast(`Remind you about ${first} on ${day}? ("${hint.phrase}" in your note)`, [
      {
        label: 'Remind me',
        onClick: async () => {
          const updated = await updateCrmEntry(email, (e) => {
            e.reminders = (e.reminders || []).concat(crmNewReminder(hint.date, noteText.trim()));
          });
          showQuickToast(updated ? `🔔 Reminder set for ${day}.` : "Couldn't set the reminder - that contact is gone.");
        }
      },
      { label: 'No thanks', onClick: () => {} }
    ], 15000);
  }

  function formatNoteDate(ts) {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  }

  const PERSON_AVATAR_DEFAULT = {
    skinColor: '#E8B48C', hairColor: '#4A3222', shirtColor: '#5B8FD9', hairStyle: 'short'
  };

  function renderContactHeader(container, email, profile, onProfileChanged, onPickerToggle) {
    container.innerHTML = `
      <div class="mc-contact-header">
        <button type="button" class="mc-contact-avatar-btn" title="Change avatar">${renderAvatarHtml(profile, email, 48)}</button>
        <div class="mc-contact-info">
          <div class="mc-contact-name-row">
            <span class="mc-contact-name">${escapeHtml(profile.name || email)}</span>
            <button type="button" class="mc-contact-edit-name" title="Edit name &amp; company">${pixelIcon('pencil', 14)}</button>
          </div>
          <div class="mc-contact-company" ${profile.company ? '' : 'hidden'}>${escapeHtml(profile.company || '')}</div>
          <div class="mc-contact-email">${escapeHtml(email)}</div>
        </div>
      </div>
    `;

    container.querySelector('.mc-contact-edit-name').addEventListener('click', () => {
      playUiClick();
      const infoEl = container.querySelector('.mc-contact-info');
      const nameRow = infoEl.querySelector('.mc-contact-name-row');
      // Name and company are edited together - company used to only ever
      // come from the email domain, with no way to fix or add it.
      infoEl.querySelector('.mc-contact-company').hidden = true;
      nameRow.classList.add('mc-contact-editing');
      nameRow.innerHTML = `
        <input type="text" class="mc-text-input mc-contact-name-input" value="${escapeHtml(profile.name || '')}" placeholder="First Last">
        <input type="text" class="mc-text-input mc-contact-company-input" value="${escapeHtml(profile.company || '')}" placeholder="Company (optional)">
        <button type="button" class="mc-submit-btn mc-contact-name-save">Save</button>
      `;
      const input = nameRow.querySelector('.mc-contact-name-input');
      const companyInput = nameRow.querySelector('.mc-contact-company-input');
      input.focus();
      input.select();
      const commit = async () => {
        playUiClick();
        const updated = await saveContactProfile(email, { name: input.value.trim(), company: companyInput.value.trim() });
        onProfileChanged(updated);
      };
      nameRow.querySelector('.mc-contact-name-save').addEventListener('click', commit);
      [input, companyInput].forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); }));
    });

    container.querySelector('.mc-contact-avatar-btn').addEventListener('click', () => {
      playUiClick();
      if (onPickerToggle) onPickerToggle(true);
      renderAvatarPicker(container, email, profile, (updated) => {
        if (onPickerToggle) onPickerToggle(false);
        onProfileChanged(updated);
      });
    });
  }

  function unlockFirstAvatarAchievement() {
    achvUnlockMilestone('first-avatar').then((ids) => ids.forEach(queueAchievementToast)).catch(() => {});
  }

  function renderAvatarPicker(container, email, profile, onProfileChanged) {
    const current = profile.avatar || { type: 'initials' };

    const hasDetectedPhoto = !!profile.detectedPhotoUrl;

    container.innerHTML = `
      <div class="mc-avatar-picker">
        <div class="mc-avatar-picker-tabs">
          ${hasDetectedPhoto ? '<button type="button" class="mc-avatar-tab" data-tab="photo">Photo</button>' : ''}
          <button type="button" class="mc-avatar-tab" data-tab="initials">Initials</button>
          <button type="button" class="mc-avatar-tab" data-tab="upload">Upload</button>
        </div>
        ${hasDetectedPhoto ? `
        <div class="mc-avatar-tab-panel" data-panel="photo" hidden>
          <div class="mc-avatar-preview">${renderAvatarHtml({ avatar: { type: 'photo', url: profile.detectedPhotoUrl } }, email, 72)}</div>
          <button type="button" class="mc-submit-btn mc-avatar-use-photo">Use this avatar</button>
        </div>` : ''}
        <div class="mc-avatar-tab-panel" data-panel="initials">
          <div class="mc-avatar-preview">${renderAvatarHtml({ name: profile.name, avatar: { type: 'initials' } }, email, 72)}</div>
          <button type="button" class="mc-submit-btn mc-avatar-use-initials">Use this avatar</button>
        </div>
        <div class="mc-avatar-tab-panel" data-panel="upload" hidden>
          <div class="mc-avatar-preview mc-avatar-upload-preview"></div>
          <input type="file" accept="image/*" class="mc-avatar-file-input">
          <button type="button" class="mc-submit-btn mc-avatar-save-upload" disabled>Save</button>
        </div>
        <button type="button" class="mc-back-btn mc-avatar-close">Back</button>
      </div>
    `;

    const tabs = container.querySelectorAll('.mc-avatar-tab');
    const panels = container.querySelectorAll('.mc-avatar-tab-panel');
    const showTab = (name) => {
      tabs.forEach((t) => t.classList.toggle('active', t.getAttribute('data-tab') === name));
      panels.forEach((p) => { p.hidden = p.getAttribute('data-panel') !== name; });
    };
    tabs.forEach((tab) => tab.addEventListener('click', () => { playUiClick(); showTab(tab.getAttribute('data-tab')); }));
    // A profile saved before the character creator was removed can still
    // have type 'pixel' - renderAvatarHtml still renders it fine, this just
    // falls back to a tab that still exists instead of showing none active.
    const initialTab = current.type === 'upload' ? 'upload'
      : current.type === 'photo' && hasDetectedPhoto ? 'photo'
      : 'initials';
    showTab(initialTab);

    container.querySelector('.mc-avatar-use-initials').addEventListener('click', async () => {
      playUiClick();
      const updated = await saveContactProfile(email, { avatar: { type: 'initials' } });
      onProfileChanged(updated);
    });

    if (hasDetectedPhoto) {
      container.querySelector('.mc-avatar-use-photo').addEventListener('click', async () => {
        playUiClick();
        const updated = await saveContactProfile(email, { avatar: { type: 'photo', url: profile.detectedPhotoUrl } });
        unlockFirstAvatarAchievement();
        onProfileChanged(updated);
      });
    }

    const uploadInput = container.querySelector('.mc-avatar-file-input');
    const uploadPreview = container.querySelector('.mc-avatar-upload-preview');
    const uploadSaveBtn = container.querySelector('.mc-avatar-save-upload');
    let pendingUploadDataUrl = null;
    uploadInput.addEventListener('change', async () => {
      const file = uploadInput.files && uploadInput.files[0];
      if (!file) return;
      pendingUploadDataUrl = await resizeImageFileToDataUrl(file, 128);
      uploadPreview.innerHTML = `<img class="mc-avatar" src="${pendingUploadDataUrl}" style="width:72px;height:72px;">`;
      uploadSaveBtn.disabled = false;
    });
    uploadSaveBtn.addEventListener('click', async () => {
      if (!pendingUploadDataUrl) return;
      playUiClick();
      const updated = await saveContactProfile(email, { avatar: { type: 'upload', dataUrl: pendingUploadDataUrl } });
      unlockFirstAvatarAchievement();
      onProfileChanged(updated);
    });

    const avatarCloseBtn = container.querySelector('.mc-avatar-close');
    applyChoiceHover(avatarCloseBtn);
    avatarCloseBtn.addEventListener('click', () => {
      playUiClick();
      onProfileChanged(profile);
    });
  }

  function renderNoteList(listEl, email, notes, theme) {
    if (!notes.length) {
      listEl.innerHTML = '<p class="mc-status">No notes yet for this person.</p>';
      return;
    }
    listEl.innerHTML = notes.map((n) => `
      <div class="mc-note-card" data-id="${escapeHtml(n.id)}">
        <p class="mc-note-text">${escapeHtml(n.text)}</p>
        <div class="mc-note-footer">
          <span class="mc-note-date">${formatNoteDate(n.createdAt)}</span>
          <button type="button" class="mc-note-delete" title="Delete note">${pixelIcon('trash', 14)}</button>
        </div>
      </div>
    `).join('');
    listEl.querySelectorAll('.mc-note-card').forEach((card) => {
      card.querySelector('.mc-note-delete').addEventListener('click', async () => {
        playUiClick();
        const updated = await deleteNote(email, card.getAttribute('data-id'));
        renderNoteList(listEl, email, updated, theme);
      });
    });
  }

  // ---------------------------------------------------------------------
  // Mini CRM
  // ---------------------------------------------------------------------
  // A deliberately barebones pipeline layered on the same per-email contact
  // profiles the notes feature uses (name/company/avatar stay in
  // CONTACTS_STORAGE_KEY, notes stay in NOTES_STORAGE_KEY). Today this is the
  // Notebook's contact registry: an entry = a contact in the notebook.
  //   mc_crm: { [email]: { folder, reminders: [reminder], addedAt,
  //                        ...older stage/activity fields, unused } }
  //   reminder: { id, followUp: 'YYYY-MM-DD', followUpTime: 'HH:MM' | '',
  //               followUpReason, announced }
  // A contact can hold several reminders. Before that there was one, stored
  // as followUp/followUpTime/followUpReason/announced on the entry itself;
  // crmNormalizeEntry moves it into the list (getCrmData does this on every
  // read, so the old fields never reach the rest of the code).
  let CRM_STORAGE_KEY = 'mc_crm'; // per-account, see resolveAccountScope
  const CRM_LEGACY_REMINDER_FIELDS = ['followUp', 'followUpTime', 'followUpReason', 'announced'];

  function crmCleanReminder(r) {
    if (!r || typeof r !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(r.followUp || '')) return null;
    return {
      id: typeof r.id === 'string' && r.id ? r.id : `r${mcNewId()}`,
      followUp: r.followUp,
      followUpTime: /^\d{2}:\d{2}$/.test(r.followUpTime || '') ? r.followUpTime : '',
      followUpReason: typeof r.followUpReason === 'string' ? r.followUpReason.slice(0, 120) : '',
      announced: typeof r.announced === 'string' ? r.announced : ''
    };
  }

  function crmNormalizeEntry(entry) {
    if (!entry || typeof entry !== 'object') return entry;
    const list = Array.isArray(entry.reminders) ? entry.reminders.slice() : [];
    // The old single reminder gets a fixed id, so two computers converting
    // the same one end up with the same reminder, not two.
    if (entry.followUp && !list.some((r) => r && r.id === `legacy-${entry.followUp}`)) {
      list.push({ id: `legacy-${entry.followUp}`, followUp: entry.followUp, followUpTime: entry.followUpTime, followUpReason: entry.followUpReason, announced: entry.announced });
    }
    entry.reminders = list.map(crmCleanReminder).filter(Boolean);
    CRM_LEGACY_REMINDER_FIELDS.forEach((k) => delete entry[k]);
    return entry;
  }

  function crmNewReminder(date, reason = '') {
    return { id: `r${mcNewId()}`, followUp: date, followUpTime: '', followUpReason: String(reason || '').slice(0, 120), announced: '' };
  }

  async function getCrmData() {
    const data = await chrome.storage.local.get({ [CRM_STORAGE_KEY]: {} });
    const crm = data[CRM_STORAGE_KEY] || {};
    Object.keys(crm).forEach((email) => crmNormalizeEntry(crm[email]));
    return crm;
  }

  async function updateCrmEntry(email, mutate) {
    const crm = await getCrmData();
    if (!crm[email]) return null;
    mutate(crm[email]);
    await chrome.storage.local.set({ [CRM_STORAGE_KEY]: crm });
    return crm[email];
  }

  async function crmAddContact(email) {
    const crm = await getCrmData();
    if (!crm[email]) {
      crm[email] = { folder: '', reminders: [], addedAt: Date.now() };
      await chrome.storage.local.set({ [CRM_STORAGE_KEY]: crm });
      achvToast(achvUnlockMilestone('first-contact'));
    }
    return crm[email];
  }

  async function crmRemoveContact(email) {
    const crm = await getCrmData();
    delete crm[email];
    await chrome.storage.local.set({ [CRM_STORAGE_KEY]: crm });
  }

  // Local-calendar dates as YYYY-MM-DD, matching what <input type="date"> uses.
  function crmIsoDate(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function crmDaysUntil(isoDate) {
    const target = new Date(`${isoDate}T00:00:00`);
    const today = new Date(`${crmIsoDate(0)}T00:00:00`);
    return Math.round((target - today) / 86400000);
  }

  // '14:30' -> "2:30 PM" / "14:30" in the user's locale.
  function crmFormatTime(hhmm) {
    if (!/^\d{2}:\d{2}$/.test(hhmm || '')) return '';
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  // When a reminder comes due, as a timestamp: its time if it has one,
  // otherwise the start of its day. (These take one reminder.)
  function crmDueAt(rem) {
    if (!rem || !rem.followUp) return Infinity;
    const time = /^\d{2}:\d{2}$/.test(rem.followUpTime || '') ? rem.followUpTime : '00:00';
    return new Date(`${rem.followUp}T${time}:00`).getTime();
  }

  function crmIsDue(rem) {
    return crmDueAt(rem) <= Date.now();
  }

  // { text, cls } describing a reminder, or null when none is given.
  function crmFollowUpInfo(rem) {
    if (!rem || !rem.followUp) return null;
    const days = crmDaysUntil(rem.followUp);
    const time = crmFormatTime(rem.followUpTime);
    if (days < 0) return { text: `Overdue ${-days}d`, cls: 'overdue' };
    if (days === 0) {
      if (time && !crmIsDue(rem)) return { text: `Today ${time}`, cls: 'today' };
      return { text: time ? 'Due now' : 'Due today', cls: 'today' };
    }
    if (days === 1) return { text: time ? `Tomorrow ${time}` : 'Tomorrow', cls: 'later' };
    return { text: `In ${days}d`, cls: 'later' };
  }

  // A contact's reminders, soonest first.
  function crmSortedReminders(entry) {
    return ((entry && entry.reminders) || []).slice().sort((a, b) => crmDueAt(a) - crmDueAt(b));
  }

  // Every reminder of every contact, soonest first: [{ email, entry, rem }].
  function crmReminderEntries(crm) {
    const out = [];
    Object.keys(crm).forEach((email) => ((crm[email] && crm[email].reminders) || []).forEach((rem) => out.push({ email, entry: crm[email], rem })));
    return out.sort((a, b) => crmDueAt(a.rem) - crmDueAt(b.rem));
  }

  // Reminders that are due (their day has come, and their time if set),
  // most overdue first.
  function crmDueEntries(crm) {
    return crmReminderEntries(crm).filter((r) => crmIsDue(r.rem));
  }

  // Updates one reminder (by id) of a contact; returns the saved entry.
  function crmUpdateReminder(email, id, mutate) {
    return updateCrmEntry(email, (e) => {
      const rem = (e.reminders || []).find((r) => r.id === id);
      if (rem) mutate(rem);
    });
  }

  function crmRemoveReminder(email, id) {
    return updateCrmEntry(email, (e) => { e.reminders = (e.reminders || []).filter((r) => r.id !== id); });
  }

  // Google Calendar's own "new event" page, filled in - the user checks it
  // and presses Save there (no Calendar API, no extra permission). A
  // reminder with a time becomes a 30-minute event, one without an all-day
  // event. authuser picks the same Google account as this Gmail tab.
  function googleCalendarUrl({ title, date, time, details }) {
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = (d, withTime) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${withTime ? `T${pad(d.getHours())}${pad(d.getMinutes())}00` : ''}`;
    let dates;
    if (/^\d{2}:\d{2}$/.test(time || '')) {
      const start = new Date(`${date}T${time}:00`);
      dates = `${stamp(start, true)}/${stamp(new Date(start.getTime() + 30 * 60000), true)}`;
    } else {
      const day = new Date(`${date}T00:00:00`);
      const next = new Date(day);
      next.setDate(next.getDate() + 1);
      dates = `${stamp(day, false)}/${stamp(next, false)}`;
    }
    const params = new URLSearchParams({ action: 'TEMPLATE', text: title, dates, details: details || '' });
    try { params.set('ctz', Intl.DateTimeFormat().resolvedOptions().timeZone); } catch (_) { /* optional */ }
    if (/@/.test(mcAccount || '')) params.set('authuser', mcAccount);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  function openReminderInCalendar(email, name, rem) {
    const first = String(name || email).split(/\s+/)[0];
    const reason = (rem.followUpReason || '').trim();
    const url = googleCalendarUrl({
      title: reason ? `${reason} (${first})` : `Follow up with ${first}`,
      date: rem.followUp,
      time: rem.followUpTime,
      details: `Reminder from Mail Animal Companion about ${name || email} (${email}).`
    });
    window.open(url, '_blank', 'noopener');
    achvToast(achvUnlockMilestone('penciled-in'));
  }

  function crmDueCount(crm) {
    return crmDueEntries(crm).length;
  }

  // Opens a Gmail compose window addressed to `email`. Gmail focuses the
  // To field of a fresh compose, so the address is typed in there; if the
  // Compose button can't be found, fall back to Gmail's full-page composer.
  function composeEmailTo(email) {
    if (!openGmailCompose()) {
      const account = (location.pathname.match(/\/mail\/u\/\d+\//) || ['/mail/u/0/'])[0];
      window.open(`${location.origin}${account}?view=cm&fs=1&to=${encodeURIComponent(email)}`, '_blank');
      return;
    }
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      const active = document.activeElement;
      if (active && active.tagName === 'INPUT' && active.name !== 'subjectbox' && findComposeRootFrom(active)) {
        clearInterval(timer);
        document.execCommand('insertText', false, `${email}, `);
      } else if (tries > 30) {
        clearInterval(timer);
      }
    }, 100);
  }

  function closeCompanionDialog() {
    const closeBtn = mcDialogEl && mcDialogEl.querySelector('.mc-dialog-close');
    if (closeBtn) closeBtn.click();
  }

  // Whoever the user is most likely dealing with right now: the open compose
  // window's recipient, else the sender of the newest message in an open
  // thread. Used to offer a one-click "Add <name>" in the CRM list.
  function findCurrentPersonInfo() {
    const fields = findComposeFields();
    if (fields) {
      const recipient = getCurrentRecipientInfo(fields);
      if (recipient) return recipient;
    }
    const senders = document.querySelectorAll('div[role="main"] [role="listitem"] span.gD[email]');
    const last = senders[senders.length - 1];
    if (last) {
      return {
        email: (last.getAttribute('email') || '').trim().toLowerCase(),
        name: (last.getAttribute('name') || '').trim(),
        photoUrl: ''
      };
    }
    return null;
  }

  // The CRM gets a much bigger, two-pane dialog (contact list | contact
  // detail) than the rest of the companion's menus. renderMenuView() turns
  // it back off, and every other view is only reachable through the menu.
  function setDialogWide(wide, crumb = 'Contacts & notes') {
    if (!mcDialogEl) return;
    mcDialogEl.querySelector('.mc-dialog-crumb').textContent = crumb;
    if (mcDialogEl.classList.contains('mc-dialog-wide') === wide) return;
    mcDialogEl.classList.toggle('mc-dialog-wide', wide);
    // In the CRM the header doubles as navigation: a back arrow to the menu
    // and a "Mia, the Cat > Contacts & notes" breadcrumb.
    mcDialogEl.querySelector('.mc-dialog-back').hidden = !wide;
    mcDialogEl.querySelector('.mc-dialog-crumb').hidden = !wide;
    positionDialogForOpen();
  }

  // Notes used to be a separate feature - anyone who has notes but no CRM
  // entry yet is folded in as a plain Contact, so every note lives under one.
  async function crmAdoptNoteContacts(crm, notesData) {
    let changed = false;
    Object.keys(notesData).forEach((email) => {
      const notes = notesData[email] || [];
      if (!notes.length || crm[email]) return;
      crm[email] = {
        folder: '',
        reminders: [],
        addedAt: Math.min(...notes.map((n) => n.createdAt))
      };
      changed = true;
    });
    if (changed) await chrome.storage.local.set({ [CRM_STORAGE_KEY]: crm });
  }

  // ---------------------------------------------------------------------
  // Notebook: folders, contacts, notes, files (+ an optional reminder)
  // ---------------------------------------------------------------------
  // The contacts area is a simple notebook. A contact is an entry in
  // CRM_STORAGE_KEY (kept for compatibility: { folder, reminders,
  // addedAt, ... } - old stage/activity fields are left
  // untouched but no longer shown). Folders and files are per account:
  //   mc_folders: [{ id, name, createdAt }]
  //   mc_files:   { [email]: [{ id, name, type, size, addedAt }] }
  //   mc_file::<account>::<id>: data URL (one key per file, so listing
  //                              files never loads their contents)
  let FOLDERS_STORAGE_KEY = 'mc_folders'; // per-account, see resolveAccountScope
  let FILES_STORAGE_KEY = 'mc_files';
  const MC_FILE_MAX_BYTES = 10 * 1024 * 1024;
  const fileBlobKey = (id) => `mc_file::${mcAccount}::${id}`;
  const mcNewId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  async function getFolders() {
    const data = await chrome.storage.local.get({ [FOLDERS_STORAGE_KEY]: [] });
    return Array.isArray(data[FOLDERS_STORAGE_KEY]) ? data[FOLDERS_STORAGE_KEY] : [];
  }

  async function saveFolders(folders) {
    await chrome.storage.local.set({ [FOLDERS_STORAGE_KEY]: folders });
  }

  async function getFilesIndex() {
    const data = await chrome.storage.local.get({ [FILES_STORAGE_KEY]: {} });
    return data[FILES_STORAGE_KEY] || {};
  }

  async function addContactFile(email, { name, type, size, dataUrl }) {
    const meta = { id: mcNewId(), name: name || 'file', type: type || 'application/octet-stream', size: size || 0, addedAt: Date.now() };
    await chrome.storage.local.set({ [fileBlobKey(meta.id)]: dataUrl });
    const index = await getFilesIndex();
    index[email] = [meta, ...(index[email] || [])];
    await chrome.storage.local.set({ [FILES_STORAGE_KEY]: index });
    return meta;
  }

  async function deleteContactFile(email, id) {
    const index = await getFilesIndex();
    index[email] = (index[email] || []).filter((f) => f.id !== id);
    if (!index[email].length) delete index[email];
    await chrome.storage.local.set({ [FILES_STORAGE_KEY]: index });
    await chrome.storage.local.remove(fileBlobKey(id));
  }

  async function deleteAllContactFiles(email) {
    const index = await getFilesIndex();
    const ids = (index[email] || []).map((f) => f.id);
    delete index[email];
    await chrome.storage.local.set({ [FILES_STORAGE_KEY]: index });
    if (ids.length) await chrome.storage.local.remove(ids.map(fileBlobKey));
  }

  async function getFileDataUrl(id) {
    const key = fileBlobKey(id);
    return (await chrome.storage.local.get(key))[key] || null;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fileIconName(type) {
    if (/^image\//.test(type)) return 'camera';
    if (/pdf|text|word|document|sheet|presentation/.test(type)) return 'document';
    return 'clipboard';
  }

  // Images open in the screenshot lightbox, PDFs in a new tab, anything
  // else downloads under its own name.
  async function openContactFile(meta) {
    const dataUrl = await getFileDataUrl(meta.id);
    if (!dataUrl) {
      showQuickToast("That file is on the computer you added it on - files don't sync. Open it there, or add it here too.");
      return;
    }
    if (/^image\//.test(meta.type)) {
      showLightbox(dataUrl);
      return;
    }
    if (meta.type === 'application/pdf') {
      // Always opened as a PDF, whatever the data claims to be: a blob made
      // here belongs to mail.google.com, so an HTML file labelled "PDF"
      // (e.g. from an imported backup) must never open as a page.
      const bytes = await (await fetch(dataUrl)).arrayBuffer();
      window.open(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })), '_blank', 'noopener');
      return;
    }
    await safeSendMessage({ type: 'MC_DOWNLOAD_IMAGE', dataUrl, filename: sanitizeFilename(meta.name) || 'file' });
  }

  async function addFilesFromPicker(email, fileList) {
    let added = 0;
    const tooBig = [];
    for (const file of Array.from(fileList || [])) {
      if (file.size > MC_FILE_MAX_BYTES) {
        tooBig.push(file.name);
        continue;
      }
      await addContactFile(email, { name: file.name, type: file.type, size: file.size, dataUrl: await readFileAsDataUrl(file) });
      added++;
    }
    if (tooBig.length) showQuickToast(`Skipped ${tooBig.join(', ')} - files can be up to ${formatBytes(MC_FILE_MAX_BYTES)}.`);
    return added;
  }

  // --- Attachments of the open email ----------------------------------------
  // Gmail marks each attachment tile with download_url="mime:name:url";
  // the url is fetched by background.js (it can follow Gmail's redirect to
  // its attachment host, which a content-script fetch can't read).
  function findOpenEmailAttachments() {
    const main = visibleMain();
    const items = main ? Array.from(main.querySelectorAll('[role="listitem"]')) : [];
    for (let i = items.length - 1; i >= 0; i--) {
      const msg = items[i];
      const tiles = Array.from(msg.querySelectorAll('[download_url]'));
      if (!tiles.length) continue;
      const senderEl = msg.querySelector('span.gD[email]');
      const attachments = tiles.map((el) => {
        const raw = el.getAttribute('download_url') || '';
        const a = raw.indexOf(':');
        const b = raw.indexOf(':', a + 1);
        if (a < 0 || b < 0) return null;
        return { type: raw.slice(0, a), name: raw.slice(a + 1, b), url: raw.slice(b + 1) };
      }).filter((x) => x && /^https:\/\/mail\.google\.com\//.test(x.url));
      if (attachments.length) {
        return { sender: senderEl ? (senderEl.getAttribute('email') || '').toLowerCase() : '', attachments };
      }
    }
    return null;
  }

  async function saveAttachmentsTo(email, attachments) {
    let saved = 0;
    const failed = [];
    for (const att of attachments) {
      const res = await safeSendMessage({ type: 'MC_FETCH_ATTACHMENT', url: att.url, maxBytes: MC_FILE_MAX_BYTES });
      if (res && res.ok) {
        await addContactFile(email, { name: att.name, type: res.type || att.type, size: res.size, dataUrl: res.dataUrl });
        saved++;
      } else {
        failed.push(att.name);
      }
    }
    return { saved, failed };
  }

  // --- The Notebook view -------------------------------------------------------
  async function renderNotebookView(body, theme, selectedEmail) {
    hideComposeSpotlight();
    setDialogWide(true, 'Notebook');
    body.innerHTML = '<p class="mc-status mc-crm-loading">Opening your notebook…</p>';

    const [crm, contacts, notesData, folders, filesIndex] = await Promise.all([getCrmData(), getContactsData(), getNotesData(), getFolders(), getFilesIndex()]);
    await crmAdoptNoteContacts(crm, notesData);
    if (!body.querySelector('.mc-crm-loading')) return;

    const current = findCurrentPersonInfo();
    const profileFor = (email) => contacts[email] || { name: '', company: '', avatar: { type: 'initials' } };
    const displayName = (email) => profileFor(email).name || email;
    const collapsed = new Set();

    body.innerHTML = `
      <div class="mc-crm-layout">
        <aside class="mc-crm-sidebar mc-nb-sidebar">
          <input type="text" class="mc-text-input mc-crm-search" placeholder="Search notebook…">
          <button type="button" class="mc-submit-btn mc-crm-current" hidden></button>
          <button type="button" class="mc-nb-folder-head mc-nb-reminders-btn" title="All your reminders in one list"></button>
          <div class="mc-nb-tree"></div>
          <div class="mc-nb-sidebar-actions">
            <button type="button" class="mc-crm-chip mc-nb-new-folder">${pixelIcon('folder', 12)} New folder</button>
            <button type="button" class="mc-crm-chip mc-crm-add-manual">+ Add contact</button>
          </div>
          <div class="mc-nb-folder-form" hidden>
            <input type="text" class="mc-text-input mc-nb-folder-input" maxlength="40" placeholder="Folder name (e.g. Family)">
            <div class="mc-note-compose-actions">
              <button type="button" class="mc-submit-btn mc-nb-folder-save">Create</button>
              <button type="button" class="mc-discard-btn mc-nb-folder-cancel">Cancel</button>
            </div>
          </div>
          <div class="mc-crm-manual" hidden>
            <input type="email" class="mc-text-input mc-crm-manual-email" placeholder="name@example.com">
            <input type="text" class="mc-text-input mc-crm-manual-name" placeholder="Name (optional)">
            <p class="mc-crm-error" hidden></p>
            <div class="mc-note-compose-actions">
              <button type="button" class="mc-submit-btn mc-crm-manual-save">Add</button>
              <button type="button" class="mc-discard-btn mc-crm-manual-cancel">Cancel</button>
            </div>
          </div>
          <div class="mc-crm-backup">
            <span class="mc-crm-backup-label">Backup</span>
            <button type="button" class="mc-crm-backup-btn" data-backup="json" title="Everything, incl. files">Export</button>
            <button type="button" class="mc-crm-backup-btn" data-backup="csv" title="Contacts as a spreadsheet">CSV</button>
            <button type="button" class="mc-crm-backup-btn" data-backup="import" title="Merge in a backup file">Import</button>
            <input type="file" class="mc-crm-import-input" accept=".json,application/json" hidden>
          </div>
          <p class="mc-crm-backup-status" hidden></p>
          <button type="button" class="mc-nb-sync-status" title="See what uses the sync space"></button>
        </aside>
        <section class="mc-crm-main"></section>
      </div>
    `;

    const searchInput = body.querySelector('.mc-crm-search');
    const currentBtn = body.querySelector('.mc-crm-current');
    const treeEl = body.querySelector('.mc-nb-tree');
    const mainEl = body.querySelector('.mc-crm-main');
    const remindersBtn = body.querySelector('.mc-nb-reminders-btn');
    // ':reminders' opens straight onto the list of all reminders.
    let showingReminders = selectedEmail === ':reminders';
    // ':sync' opens the "Sync space" page.
    let showingSync = selectedEmail === ':sync';
    if (showingReminders || showingSync) selectedEmail = null;

    const sortedEmails = () => Object.keys(crm).sort((a, b) => displayName(a).localeCompare(displayName(b), undefined, { sensitivity: 'base' }));
    const folderOf = (email) => {
      const id = crm[email] && crm[email].folder;
      return id && folders.some((f) => f.id === id) ? id : '';
    };

    let selected = (selectedEmail && crm[selectedEmail]) ? selectedEmail
      : (current && crm[current.email]) ? current.email
      : sortedEmails()[0] || null;

    async function moveToFolder(email, folderId) {
      crm[email] = await updateCrmEntry(email, (e) => { e.folder = folderId; }) || crm[email];
      renderTree();
      if (email === selected) renderPage();
    }

    function renderTree() {
      const query = searchInput.value.trim().toLowerCase();
      const matches = (email) => !query || email.includes(query)
        || displayName(email).toLowerCase().includes(query)
        || (profileFor(email).company || '').toLowerCase().includes(query)
        || (notesData[email] || []).some((n) => (n.text || '').toLowerCase().includes(query));

      if (current && current.email && current.email !== selected) {
        const who = escapeHtml(current.name || current.email);
        currentBtn.innerHTML = crm[current.email] ? `${pixelIcon('notebook', 12)}Go to ${who}` : `+ Add ${who}`;
        currentBtn.hidden = false;
      } else {
        currentBtn.hidden = true;
      }

      const groups = [...folders.slice().sort((a, b) => a.name.localeCompare(b.name)).map((f) => ({ id: f.id, name: f.name })), { id: '', name: folders.length ? 'Unfiled' : 'Contacts' }];
      const reminders = crmReminderEntries(crm);
      const dueCount = reminders.filter((r) => crmIsDue(r.rem)).length;
      remindersBtn.classList.toggle('selected', showingReminders);
      remindersBtn.innerHTML = `${pixelIcon('bell', 14)}<span class="mc-nb-folder-name">Reminders</span>${dueCount ? `<span class="mc-nb-due-count">${dueCount} due</span>` : ''}<span class="mc-nb-count">${reminders.length}</span>`;
      treeEl.innerHTML = groups.map((g) => {
        const members = sortedEmails().filter((e) => folderOf(e) === g.id);
        const shown = members.filter(matches);
        if (g.id === '' && !members.length && folders.length) return '';
        if (query && !shown.length) return '';
        const open = !collapsed.has(g.id) || !!query;
        return `
          <div class="mc-nb-folder" data-folder="${escapeHtml(g.id)}">
            <div class="mc-nb-folder-head" data-folder="${escapeHtml(g.id)}">
              <button type="button" class="mc-nb-caret" title="${open ? 'Collapse' : 'Expand'}">${open ? '▾' : '▸'}</button>
              ${pixelIcon('folder', 14)}
              <span class="mc-nb-folder-name">${escapeHtml(g.name)}</span>
              <span class="mc-nb-count">${members.length}</span>
              ${g.id ? `<span class="mc-nb-folder-tools">
                <button type="button" class="mc-nb-tool" data-tool="rename" title="Rename">${pixelIcon('pencil', 12)}</button>
                <button type="button" class="mc-nb-tool" data-tool="delete" title="Delete folder">${pixelIcon('trash', 12)}</button>
              </span>` : ''}
            </div>
            <div class="mc-nb-items" ${open ? '' : 'hidden'}>
              ${shown.map((email) => {
                const rems = crm[email].reminders || [];
                const due = rems.some(crmIsDue);
                return `
                <button type="button" class="mc-nb-contact ${email === selected && !showingReminders && !showingSync ? 'selected' : ''}" data-email="${escapeHtml(email)}" draggable="true" title="Drag onto a folder to move">
                  ${renderAvatarHtml(profileFor(email), email, 22)}
                  <span class="mc-nb-contact-name">${escapeHtml(displayName(email))}</span>
                  ${rems.length ? `<span class="mc-nb-bell ${due ? 'due' : ''}" title="${due ? 'Reminder due' : 'Reminder set'}">${pixelIcon('bell', 12)}</span>` : ''}
                </button>`;
              }).join('') || '<p class="mc-nb-empty-folder">Empty - drag a contact here</p>'}
            </div>
          </div>`;
      }).join('') || '<p class="mc-status">Nothing matches.</p>';

      treeEl.querySelectorAll('.mc-nb-contact').forEach((row) => {
        row.addEventListener('click', () => { playUiClick(); select(row.getAttribute('data-email')); });
        row.addEventListener('dragstart', (e) => {
          e.dataTransfer.setData('text/x-mc-contact', row.getAttribute('data-email'));
          e.dataTransfer.effectAllowed = 'move';
        });
      });
      treeEl.querySelectorAll('.mc-nb-folder-head').forEach((head) => {
        const id = head.getAttribute('data-folder');
        head.querySelector('.mc-nb-caret').addEventListener('click', () => {
          if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
          renderTree();
        });
        head.addEventListener('dragover', (e) => {
          if (!Array.from(e.dataTransfer.types).includes('text/x-mc-contact')) return;
          e.preventDefault();
          head.classList.add('drop');
        });
        head.addEventListener('dragleave', () => head.classList.remove('drop'));
        head.addEventListener('drop', (e) => {
          e.preventDefault();
          head.classList.remove('drop');
          const email = e.dataTransfer.getData('text/x-mc-contact');
          if (email && crm[email]) {
            playUiClick();
            moveToFolder(email, id);
          }
        });
        const renameBtn = head.querySelector('[data-tool="rename"]');
        if (renameBtn) {
          renameBtn.addEventListener('click', () => {
            const nameEl = head.querySelector('.mc-nb-folder-name');
            const input = document.createElement('input');
            input.className = 'mc-text-input mc-nb-rename';
            input.value = nameEl.textContent;
            input.maxLength = 40;
            nameEl.replaceWith(input);
            input.focus();
            input.select();
            const commit = async () => {
              const name = input.value.trim();
              const f = folders.find((x) => x.id === id);
              if (f && name) {
                f.name = name;
                await saveFolders(folders);
              }
              renderTree();
              renderPage();
            };
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') renderTree(); });
            input.addEventListener('blur', commit);
          });
        }
        const deleteBtn = head.querySelector('[data-tool="delete"]');
        if (deleteBtn) {
          let armed = false;
          deleteBtn.addEventListener('click', async () => {
            playUiClick();
            if (!armed) {
              armed = true;
              deleteBtn.classList.add('armed');
              deleteBtn.title = 'Click again to delete (contacts move to Unfiled)';
              setTimeout(() => { armed = false; deleteBtn.classList.remove('armed'); }, 3000);
              return;
            }
            const idx = folders.findIndex((x) => x.id === id);
            if (idx >= 0) folders.splice(idx, 1);
            await saveFolders(folders);
            renderTree();
            renderPage();
          });
        }
      });
    }

    function renderRemindersPage() {
      const reminders = crmReminderEntries(crm);
      const due = reminders.filter((r) => crmIsDue(r.rem));
      const upcoming = reminders.filter((r) => !crmIsDue(r.rem));
      const dateText = (rem) => {
        const date = new Date(`${rem.followUp}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        const time = crmFormatTime(rem.followUpTime);
        return time ? `${date}, ${time}` : date;
      };
      const row = ({ email, rem }) => {
        const info = crmFollowUpInfo(rem);
        const reason = (rem.followUpReason || '').trim();
        return `
          <div class="mc-nb-rem-row" data-email="${escapeHtml(email)}" data-rem="${escapeHtml(rem.id)}">
            <button type="button" class="mc-nb-rem-open" title="Open ${escapeHtml(displayName(email))}">
              ${renderAvatarHtml(profileFor(email), email, 28)}
              <span class="mc-nb-rem-who">
                <span class="mc-nb-rem-name">${escapeHtml(displayName(email))}</span>
                <span class="mc-nb-rem-reason">${reason ? escapeHtml(reason) : '<span class="mc-nb-muted">No note</span>'}</span>
              </span>
              <span class="mc-nb-rem-when">
                <span class="mc-crm-follow-${info.cls}">${escapeHtml(info.text)}</span>
                <span class="mc-nb-muted">${escapeHtml(dateText(rem))}</span>
              </span>
            </button>
            <button type="button" class="mc-nb-tool mc-nb-cal-btn" title="Add to Google Calendar">${pixelIcon('calendar', 14)}</button>
            <button type="button" class="mc-crm-chip mc-crm-done-btn" title="Mark as done">✓ Done</button>
          </div>`;
      };
      mainEl.innerHTML = `
        <div class="mc-nb-rem-page">
          <h3 class="mc-nb-rem-title">${pixelIcon('bell', 16)}Reminders</h3>
          ${reminders.length ? `
            ${due.length ? `<h4 class="mc-crm-section-title">Due now</h4><div class="mc-nb-rem-list">${due.map(row).join('')}</div>` : ''}
            ${upcoming.length ? `<h4 class="mc-crm-section-title">Coming up</h4><div class="mc-nb-rem-list">${upcoming.map(row).join('')}</div>` : ''}
          ` : `
            <div class="mc-crm-empty">
              ${pixelIcon('bell', 48)}
              <p>No reminders yet.</p>
              <p class="mc-crm-empty-hint">Open someone and press "+ Add reminder" - with a time, I'll pop up when it's due.</p>
            </div>`}
        </div>`;
      mainEl.querySelectorAll('.mc-nb-rem-row').forEach((rowEl) => {
        const email = rowEl.getAttribute('data-email');
        rowEl.querySelector('.mc-nb-rem-open').addEventListener('click', () => { playUiClick(); select(email); });
        const remId = rowEl.getAttribute('data-rem');
        rowEl.querySelector('.mc-nb-cal-btn').addEventListener('click', () => {
          playUiClick();
          const rem = ((crm[email] && crm[email].reminders) || []).find((r) => r.id === remId);
          if (rem) openReminderInCalendar(email, displayName(email), rem);
        });
        rowEl.querySelector('.mc-crm-done-btn').addEventListener('click', async () => {
          playUiClick();
          const updated = await crmRemoveReminder(email, remId);
          if (updated) crm[email] = updated;
          achvToast(achvBumpCounter('remindersDone'));
          renderTree();
          renderRemindersPage();
        });
      });
    }

    async function renderSyncSpacePage() {
      mainEl.innerHTML = '<p class="mc-status">Measuring sync space…</p>';
      const u = await nbSyncUsage().catch(() => null);
      if (!showingSync) return;
      if (!u) { mainEl.innerHTML = '<p class="mc-status">Couldn\'t read the sync space.</p>'; return; }
      const pct = (b) => {
        const v = (b / u.quota) * 100;
        return v >= 10 ? `${Math.round(v)}%` : v >= 0.1 ? `${v.toFixed(1)}%` : '<0.1%';
      };
      const usedPct = Math.min(100, Math.round((u.used / u.quota) * 100));
      const synced = new Set(u.perContact.map((c) => c.email));
      const localOnly = sortedEmails().filter((e) => crm[e].localOnly);
      const waiting = sortedEmails().filter((e) => !crm[e].localOnly && !synced.has(e));
      const big = u.perContact.filter((c) => crm[c.email]).slice(0, 20);
      const who = (email) => `
        ${renderAvatarHtml(profileFor(email), email, 28)}
        <span class="mc-nb-rem-who">
          <span class="mc-nb-rem-name">${escapeHtml(displayName(email))}</span>
          <span class="mc-nb-rem-reason">${escapeHtml(email)}</span>
        </span>`;
      mainEl.innerHTML = `
        <div class="mc-nb-rem-page mc-nb-space-page">
          <h3 class="mc-nb-rem-title">${pixelIcon('monitor', 16)}Sync space</h3>
          <p class="mc-nb-space-intro">Chrome gives me about 100 KB to sync your notebook between computers. Notes, reminders and contact details use it; files don't.</p>
          <div class="mc-nb-space-bar ${usedPct >= 85 ? 'warn' : ''}"><span style="width:${usedPct}%"></span></div>
          <p class="mc-nb-space-total"><b>${usedPct}% used</b> · settings, achievements and other Gmail accounts use ${pct(u.outside)}</p>
          ${big.length ? `
            <h4 class="mc-crm-section-title">Biggest contacts</h4>
            <div class="mc-nb-rem-list">${big.map((c) => `
              <div class="mc-nb-rem-row" data-email="${escapeHtml(c.email)}">
                <button type="button" class="mc-nb-rem-open" title="Open - delete old notes there to free space">
                  ${who(c.email)}
                  <span class="mc-nb-rem-when"><b>${pct(c.bytes)}</b><span class="mc-nb-muted">${c.notes} note${c.notes === 1 ? '' : 's'}</span></span>
                </button>
                <button type="button" class="mc-crm-chip mc-nb-space-local" title="Stops syncing this contact - nothing is deleted">Keep on this computer only</button>
              </div>`).join('')}</div>` : '<p class="mc-status">Nothing from this notebook is synced yet.</p>'}
          ${waiting.length ? `
            <h4 class="mc-crm-section-title">Waiting for space (${waiting.length})</h4>
            <p class="mc-nb-space-intro">These are safe on this computer and sync as soon as there's room.</p>` : ''}
          ${localOnly.length ? `
            <h4 class="mc-crm-section-title">Kept on this computer only</h4>
            <div class="mc-nb-rem-list">${localOnly.map((email) => `
              <div class="mc-nb-rem-row" data-email="${escapeHtml(email)}">
                <button type="button" class="mc-nb-rem-open" title="Open">${who(email)}</button>
                <button type="button" class="mc-crm-chip mc-nb-space-sync">Sync again</button>
              </div>`).join('')}</div>` : ''}
        </div>`;
      const setLocalOnly = async (email, on, btn) => {
        playUiClick();
        btn.disabled = true;
        const updated = await updateCrmEntry(email, (e) => { if (on) e.localOnly = true; else delete e.localOnly; });
        if (updated) crm[email] = updated;
        await runNotebookSync().catch(() => {});
        renderSyncSpacePage();
        refreshSyncStatus();
      };
      mainEl.querySelectorAll('.mc-nb-rem-row').forEach((rowEl) => {
        const email = rowEl.getAttribute('data-email');
        rowEl.querySelector('.mc-nb-rem-open').addEventListener('click', () => { playUiClick(); select(email); });
        const localBtn = rowEl.querySelector('.mc-nb-space-local');
        if (localBtn) localBtn.addEventListener('click', () => setLocalOnly(email, true, localBtn));
        const syncBtn = rowEl.querySelector('.mc-nb-space-sync');
        if (syncBtn) syncBtn.addEventListener('click', () => setLocalOnly(email, false, syncBtn));
      });
    }

    function renderPage() {
      if (showingSync) {
        renderSyncSpacePage();
        return;
      }
      if (showingReminders) {
        renderRemindersPage();
        return;
      }
      if (!selected || !crm[selected]) {
        mainEl.innerHTML = `
          <div class="mc-crm-empty">
            ${pixelIcon('notebook', 48)}
            <p>Your notebook is empty.</p>
            <p class="mc-crm-empty-hint">Open an email or a compose window and add that person - or "+ Add contact" on the left. Make folders to keep them tidy.</p>
          </div>`;
        return;
      }
      renderNotebookContact(mainEl, theme, selected, {
        entry: crm[selected],
        profile: profileFor(selected),
        notes: notesData[selected] || [],
        files: filesIndex[selected] || [],
        folders,
        onEntryChanged(entry) { crm[selected] = entry; renderTree(); },
        onProfileChanged(profile) { contacts[selected] = profile; renderTree(); },
        onNotesChanged(notes) { notesData[selected] = notes; },
        onFilesChanged(files) { filesIndex[selected] = files; },
        onMove(folderId) { moveToFolder(selected, folderId); },
        onRemoved() {
          delete crm[selected];
          selected = sortedEmails()[0] || null;
          renderTree();
          renderPage();
        }
      });
    }

    function select(email) {
      selected = email;
      showingReminders = false;
      showingSync = false;
      renderTree();
      renderPage();
      mainEl.scrollTop = 0;
    }

    async function addAndSelect(email, name, photoUrl) {
      const profile = await ensureContactProfile(email, name, photoUrl);
      if (name && !profile.name) contacts[email] = await saveContactProfile(email, { name });
      else contacts[email] = profile;
      crm[email] = await crmAddContact(email);
      select(email);
    }

    currentBtn.addEventListener('click', async () => {
      playUiClick();
      if (crm[current.email]) select(current.email);
      else await addAndSelect(current.email, current.name, current.photoUrl);
    });
    searchInput.addEventListener('input', renderTree);
    remindersBtn.addEventListener('click', () => {
      playUiClick();
      showingReminders = true;
      showingSync = false;
      renderTree();
      renderPage();
      mainEl.scrollTop = 0;
    });

    // New folder
    const folderForm = body.querySelector('.mc-nb-folder-form');
    const folderName = body.querySelector('.mc-nb-folder-input');
    const closeFolderForm = () => { folderName.value = ''; folderForm.hidden = true; };
    body.querySelector('.mc-nb-new-folder').addEventListener('click', () => {
      playUiClick();
      folderForm.hidden = false;
      folderName.focus();
    });
    body.querySelector('.mc-nb-folder-cancel').addEventListener('click', () => { playUiClick(); closeFolderForm(); });
    const createFolder = async () => {
      const name = folderName.value.trim();
      if (!name) return;
      playUiClick();
      folders.push({ id: mcNewId(), name, createdAt: Date.now() });
      await saveFolders(folders);
      closeFolderForm();
      renderTree();
      renderPage();
    };
    body.querySelector('.mc-nb-folder-save').addEventListener('click', createFolder);
    folderName.addEventListener('keydown', (e) => { if (e.key === 'Enter') createFolder(); });

    // Add contact by email
    const manualBtn = body.querySelector('.mc-crm-add-manual');
    const manualEl = body.querySelector('.mc-crm-manual');
    const manualEmail = body.querySelector('.mc-crm-manual-email');
    const manualName = body.querySelector('.mc-crm-manual-name');
    const manualError = body.querySelector('.mc-crm-error');
    const closeManual = () => {
      manualEmail.value = '';
      manualName.value = '';
      manualError.hidden = true;
      manualEl.hidden = true;
    };
    manualBtn.addEventListener('click', () => {
      playUiClick();
      manualEl.hidden = false;
      manualEmail.focus();
    });
    body.querySelector('.mc-crm-manual-cancel').addEventListener('click', () => { playUiClick(); closeManual(); });
    const commitManual = async () => {
      const email = manualEmail.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        manualError.textContent = "That doesn't look like an email address.";
        manualError.hidden = false;
        return;
      }
      playUiClick();
      const name = manualName.value.trim();
      closeManual();
      await addAndSelect(email, name, '');
    };
    body.querySelector('.mc-crm-manual-save').addEventListener('click', commitManual);
    [manualEmail, manualName].forEach((input) => input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitManual(); }));

    // Backup / restore
    const backupStatus = body.querySelector('.mc-crm-backup-status');
    const importInput = body.querySelector('.mc-crm-import-input');
    const showBackupStatus = (text, isError) => {
      backupStatus.textContent = text;
      backupStatus.classList.toggle('mc-crm-error', !!isError);
      backupStatus.hidden = false;
    };
    body.querySelectorAll('.mc-crm-backup-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        playUiClick();
        const kind = btn.getAttribute('data-backup');
        if (kind === 'import') {
          importInput.click();
          return;
        }
        const result = kind === 'json' ? await exportCrmJson() : await exportCrmCsv();
        showBackupStatus(result && result.ok ? 'Saved to your Downloads folder.' : (result && result.error) || 'Could not save the file.', !(result && result.ok));
      });
    });
    importInput.addEventListener('change', async () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = '';
      if (!file) return;
      try {
        const { added, merged } = await importCrmBackup(await file.text());
        await renderNotebookView(body, theme, selected);
        const status = body.querySelector('.mc-crm-backup-status');
        if (status) {
          status.textContent = `Imported: ${added} new contact${added === 1 ? '' : 's'}, ${merged} merged.`;
          status.hidden = false;
        }
      } catch (e) {
        showBackupStatus(e.message || 'Import failed.', true);
      }
    });

    const syncStatusEl = body.querySelector('.mc-nb-sync-status');
    function refreshSyncStatus() {
      nbSyncStatusText().then(({ text, warn }) => {
        syncStatusEl.textContent = text;
        syncStatusEl.classList.toggle('mc-nb-sync-warn', warn);
      }).catch(() => {});
    }
    refreshSyncStatus();
    syncStatusEl.addEventListener('click', () => {
      playUiClick();
      showingSync = true;
      showingReminders = false;
      renderTree();
      renderPage();
      mainEl.scrollTop = 0;
    });

    renderTree();
    renderPage();
  }

  // One contact's page: header, folder, Email, reminder, notes, files.
  function renderNotebookContact(mainEl, theme, email, ctx) {
    let entry = ctx.entry;
    let files = ctx.files.slice();

    mainEl.innerHTML = `
      <div class="mc-contact-header-slot"></div>
      <div class="mc-crm-detail mc-nb-page">
        <div class="mc-nb-meta">
          <label class="mc-nb-folder-pick" title="Folder">${pixelIcon('folder', 14)}
            <select class="mc-notes-sort mc-nb-folder-select">
              <option value="">Unfiled</option>
              ${ctx.folders.slice().sort((a, b) => a.name.localeCompare(b.name)).map((f) => `<option value="${escapeHtml(f.id)}" ${entry.folder === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
            </select>
          </label>
          <button type="button" class="mc-crm-action mc-nb-email">${pixelIcon('mail', 14)}Email</button>
        </div>

        <div class="mc-nb-reminder"></div>

        <section class="mc-nb-section">
          <h4 class="mc-crm-section-title">${pixelIcon('note', 14)}Notes</h4>
          <div class="mc-nb-compose">
            <textarea class="mc-text-input mc-note-input mc-nb-note-input" rows="2" placeholder="Write a note…"></textarea>
            <div class="mc-note-compose-actions" hidden>
              <button type="button" class="mc-submit-btn mc-note-save-btn">Save note</button>
              <button type="button" class="mc-discard-btn mc-note-cancel-btn">Cancel</button>
            </div>
          </div>
          <div class="mc-note-list mc-crm-note-list"></div>
        </section>

        <section class="mc-nb-section mc-nb-files">
          <div class="mc-crm-section-head">
            <h4 class="mc-crm-section-title">${pixelIcon('document', 14)}Files</h4>
            <span class="mc-nb-file-actions">
              <button type="button" class="mc-crm-section-add mc-nb-from-email" hidden></button>
              <button type="button" class="mc-crm-section-add mc-nb-add-file">+ Add file</button>
            </span>
          </div>
          <input type="file" class="mc-nb-file-input" multiple hidden>
          <div class="mc-nb-file-list"></div>
          <p class="mc-nb-drop-hint">…or drop files here (up to ${formatBytes(MC_FILE_MAX_BYTES)} each).</p>
          <p class="mc-nb-file-sync-note">Files stay on the computer you add them on. Notes and reminders sync to your other computers; files don't.</p>
        </section>

        <div class="mc-crm-footer">
          <span class="mc-nb-localonly">
            <span class="mc-nb-localonly-text"></span>
            <button type="button" class="mc-crm-chip mc-nb-localonly-btn"></button>
          </span>
          <button type="button" class="mc-crm-remove-btn">Delete contact</button>
        </div>
      </div>
    `;

    const detailEl = mainEl.querySelector('.mc-nb-page');
    const headerSlot = mainEl.querySelector('.mc-contact-header-slot');
    const setDetailHidden = (hidden) => { detailEl.hidden = hidden; };
    const showHeader = (p) => {
      ctx.onProfileChanged(p);
      renderContactHeader(headerSlot, email, p, showHeader, setDetailHidden);
    };
    renderContactHeader(headerSlot, email, ctx.profile, showHeader, setDetailHidden);

    mainEl.querySelector('.mc-nb-folder-select').addEventListener('change', (e) => {
      playUiClick();
      ctx.onMove(e.target.value);
    });
    mainEl.querySelector('.mc-nb-email').addEventListener('click', () => {
      playUiClick();
      closeCompanionDialog();
      composeEmailTo(email);
    });

    // --- Reminders (optional, as many as you like; they feed the badge,
    //     the pet's nudge and the writing check's "you planned to…") ---
    const reminderEl = mainEl.querySelector('.mc-nb-reminder');
    const formatDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const firstName = escapeHtml(((ctx.profile && ctx.profile.name) || 'them').split(/\s+/)[0]);
    let adding = false;
    let focusReasonOf = null; // a just-added reminder's id: focus its "about what?"
    const saveEntry = async (mutate) => {
      const updated = await updateCrmEntry(email, mutate);
      if (updated) {
        entry = updated;
        ctx.onEntryChanged(updated);
      }
      renderReminder();
    };
    const dateChips = (current) => `
      <button type="button" class="mc-crm-chip" data-days="1">Tomorrow</button>
      <button type="button" class="mc-crm-chip" data-days="3">+3 days</button>
      <button type="button" class="mc-crm-chip" data-days="7">+1 week</button>
      <label class="mc-crm-chip mc-crm-pick-date">Pick a date…<input type="date" class="mc-crm-followup" min="${crmIsoDate(0)}" aria-label="Pick a date" value="${escapeHtml(current || '')}"></label>`;
    // Wires the quick-date chips and the date picker inside `scope`.
    // 'change' also fires while the year is half-typed (0002, 0020, 0202…),
    // so only take a real date from today on. The date input lies invisibly
    // over its chip, so a click opens Chrome's own calendar directly.
    const wireDateChips = (scope, onDate) => {
      scope.querySelectorAll('[data-days]').forEach((chip) => chip.addEventListener('click', () => { playUiClick(); onDate(crmIsoDate(Number(chip.getAttribute('data-days')))); }));
      const dateInput = scope.querySelector('.mc-crm-followup');
      dateInput.addEventListener('click', () => playUiClick());
      dateInput.addEventListener('change', () => {
        if (dateInput.value && dateInput.value >= crmIsoDate(0)) onDate(dateInput.value);
      });
    };

    function renderReminder() {
      const rems = crmSortedReminders(entry);
      reminderEl.className = `mc-nb-reminder${rems.length || adding ? ' open' : ''}`;
      reminderEl.innerHTML = `
        ${rems.map((rem) => {
          const info = crmFollowUpInfo(rem);
          return `
          <div class="mc-nb-reminder-item" data-rem="${escapeHtml(rem.id)}">
            <div class="mc-nb-reminder-row">
              ${pixelIcon('bell', 14)}
              <span class="mc-nb-reminder-when"><span class="mc-crm-follow-${info.cls}">${info.text}</span> · </span>
              <label class="mc-nb-reminder-date" title="Change the date">${formatDate(rem.followUp)}<input type="date" class="mc-crm-followup" min="${crmIsoDate(0)}" aria-label="Change the date" value="${escapeHtml(rem.followUp)}"></label>
              <label class="mc-nb-time" title="Optional - I'll pop up at this time">at <input type="time" class="mc-nb-time-input" value="${escapeHtml(rem.followUpTime || '')}"></label>
              <span class="mc-nb-reminder-tools">
                <button type="button" class="mc-nb-tool mc-nb-cal-btn" title="Add to Google Calendar">${pixelIcon('calendar', 14)}</button>
                <button type="button" class="mc-crm-chip mc-crm-done-btn">✓ Done</button>
                <button type="button" class="mc-nb-tool mc-nb-reminder-clear" title="Remove reminder">×</button>
              </span>
            </div>
            <input type="text" class="mc-text-input mc-crm-reason" maxlength="120" placeholder="About what? (e.g. send the photos)" value="${escapeHtml(rem.followUpReason || '')}">
          </div>`;
        }).join('')}
        ${adding ? `
          <div class="mc-nb-reminder-new">
            <div class="mc-nb-reminder-row">${pixelIcon('bell', 14)}<span class="mc-nb-muted">New reminder - when?</span>
              <span class="mc-nb-reminder-tools"><button type="button" class="mc-nb-tool mc-nb-reminder-cancel" title="Cancel">×</button></span>
            </div>
            <div class="mc-crm-quick-dates">${dateChips('')}</div>
          </div>` : `
          <button type="button" class="mc-crm-chip mc-nb-remind-btn">${pixelIcon('bell', 12)}${rems.length ? '+ Add reminder' : `Remind me about ${firstName}…`}</button>`}
      `;

      const addBtn = reminderEl.querySelector('.mc-nb-remind-btn');
      if (addBtn) addBtn.addEventListener('click', () => { playUiClick(); adding = true; renderReminder(); });
      const newEl = reminderEl.querySelector('.mc-nb-reminder-new');
      if (newEl) {
        newEl.querySelector('.mc-nb-reminder-cancel').addEventListener('click', () => { playUiClick(); adding = false; renderReminder(); });
        wireDateChips(newEl, (iso) => {
          adding = false;
          const rem = crmNewReminder(iso);
          focusReasonOf = rem.id;
          saveEntry((e) => { e.reminders = (e.reminders || []).concat(rem); });
        });
      }

      reminderEl.querySelectorAll('.mc-nb-reminder-item').forEach((itemEl) => {
        const id = itemEl.getAttribute('data-rem');
        const current = () => (entry.reminders || []).find((r) => r.id === id) || {};
        const dateInput = itemEl.querySelector('.mc-crm-followup');
        dateInput.addEventListener('click', () => playUiClick());
        dateInput.addEventListener('change', () => {
          if (!dateInput.value || dateInput.value < crmIsoDate(0)) return;
          saveEntry((e) => { const r = (e.reminders || []).find((x) => x.id === id); if (r) { r.followUp = dateInput.value; r.announced = ''; } });
        });
        // Time is optional. Saved without re-rendering, so typing "14:30"
        // (which fires 'change' at 14:03 first) never loses the focus.
        const timeInput = itemEl.querySelector('.mc-nb-time-input');
        let tt = null;
        const saveTime = () => {
          clearTimeout(tt);
          const value = /^\d{2}:\d{2}$/.test(timeInput.value) ? timeInput.value : '';
          if (value === (current().followUpTime || '')) return;
          crmUpdateReminder(email, id, (r) => { r.followUpTime = value; r.announced = ''; }).then((u) => {
            if (!u) return;
            entry = u;
            ctx.onEntryChanged(u);
            const whenEl = itemEl.querySelector('.mc-nb-reminder-when');
            const fresh = crmFollowUpInfo(current());
            if (whenEl && fresh) whenEl.innerHTML = `<span class="mc-crm-follow-${fresh.cls}">${fresh.text}</span> · `;
          });
        };
        timeInput.addEventListener('change', () => { clearTimeout(tt); tt = setTimeout(saveTime, 700); });
        timeInput.addEventListener('blur', saveTime);
        timeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') timeInput.blur(); });

        const reason = itemEl.querySelector('.mc-crm-reason');
        let t = null;
        const commit = () => {
          clearTimeout(t);
          const value = reason.value.trim();
          if (value === (current().followUpReason || '')) return;
          crmUpdateReminder(email, id, (r) => { r.followUpReason = value; }).then((u) => { if (u) { entry = u; ctx.onEntryChanged(u); } });
        };
        reason.addEventListener('input', () => { clearTimeout(t); t = setTimeout(commit, 500); });
        reason.addEventListener('blur', commit);
        reason.addEventListener('keydown', (e) => { if (e.key === 'Enter') reason.blur(); });
        if (focusReasonOf === id) { focusReasonOf = null; reason.focus(); }

        itemEl.querySelector('.mc-nb-cal-btn').addEventListener('click', () => {
          playUiClick();
          commit();
          openReminderInCalendar(email, (ctx.profile && ctx.profile.name) || email, { ...current(), followUpReason: reason.value.trim() });
        });
        const remove = () => { playUiClick(); clearTimeout(t); saveEntry((e) => { e.reminders = (e.reminders || []).filter((r) => r.id !== id); }); };
        itemEl.querySelector('.mc-crm-done-btn').addEventListener('click', () => { remove(); achvToast(achvBumpCounter('remindersDone')); });
        itemEl.querySelector('.mc-nb-reminder-clear').addEventListener('click', remove);
      });
    }
    renderReminder();

    // --- Notes ---
    const noteListEl = mainEl.querySelector('.mc-crm-note-list');
    const noteInput = mainEl.querySelector('.mc-nb-note-input');
    const noteActions = mainEl.querySelector('.mc-nb-compose .mc-note-compose-actions');
    renderNoteList(noteListEl, email, ctx.notes, theme);
    noteInput.addEventListener('focus', () => { noteActions.hidden = false; });
    noteInput.addEventListener('input', () => {
      noteInput.style.height = 'auto';
      noteInput.style.height = `${Math.min(noteInput.scrollHeight, 220)}px`;
    });
    mainEl.querySelector('.mc-note-cancel-btn').addEventListener('click', () => {
      playUiClick();
      noteInput.value = '';
      noteInput.style.height = '';
      noteActions.hidden = true;
    });
    const saveNote = async () => {
      const text = noteInput.value.trim();
      if (!text) return;
      playUiClick();
      const updated = await addNote(email, text);
      ctx.onNotesChanged(updated);
      noteInput.value = '';
      noteInput.style.height = '';
      noteActions.hidden = true;
      // The notebook closes right away; the quill finishes writing in a
      // small box above the bubble (playNoteQuill).
      renderNoteList(noteListEl, email, updated, theme);
      if (mcCloseDialogQuietly) mcCloseDialogQuietly(); else closeCompanionDialog();
      const who = ctx.profile && ctx.profile.name ? ctx.profile.name : email;
      playNoteQuill(who);
      // The note mentions a time ("next week", "v pátek") with no reminder
      // on that day yet: once the quill is done, offer to make it one.
      const hint = suggestReminderFromText(text, new Date());
      if (hint && entry && (entry.reminders || []).some((r) => r.followUp === hint.date)) return;
      if (hint) setTimeout(() => offerReminderFromNote(email, who, text, hint), reduceMotion() ? 600 : NOTE_QUILL_TOTAL_MS);
    };
    mainEl.querySelector('.mc-note-save-btn').addEventListener('click', saveNote);
    noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveNote(); });

    // --- Files ---
    const fileListEl = mainEl.querySelector('.mc-nb-file-list');
    const fileInput = mainEl.querySelector('.mc-nb-file-input');
    const fromEmailBtn = mainEl.querySelector('.mc-nb-from-email');
    function renderFiles() {
      fileListEl.innerHTML = files.length ? files.map((f) => `
        <div class="mc-nb-file" data-id="${escapeHtml(f.id)}">
          <button type="button" class="mc-nb-file-open" title="Open">
            ${pixelIcon(fileIconName(f.type), 16)}
            <span class="mc-nb-file-name">${escapeHtml(f.name)}</span>
            <span class="mc-nb-file-meta">${formatBytes(f.size)} · ${new Date(f.addedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
          </button>
          <button type="button" class="mc-note-delete" title="Delete file">${pixelIcon('trash', 14)}</button>
        </div>`).join('') : '<p class="mc-status">No files yet.</p>';
      fileListEl.querySelectorAll('.mc-nb-file').forEach((row) => {
        const meta = files.find((f) => f.id === row.getAttribute('data-id'));
        row.querySelector('.mc-nb-file-open').addEventListener('click', () => { playUiClick(); openContactFile(meta); });
        row.querySelector('.mc-note-delete').addEventListener('click', async () => {
          playUiClick();
          await deleteContactFile(email, meta.id);
          files = files.filter((f) => f.id !== meta.id);
          ctx.onFilesChanged(files);
          renderFiles();
        });
      });
      markFilesElsewhere();
    }
    // Files synced in from another computer have a name but no contents here.
    async function markFilesElsewhere() {
      const here = await nbLocalFileIds().catch(() => null);
      if (!here) return;
      fileListEl.querySelectorAll('.mc-nb-file').forEach((row) => {
        if (here.has(row.getAttribute('data-id'))) return;
        row.classList.add('mc-nb-file-elsewhere');
        row.querySelector('.mc-nb-file-meta').textContent = 'On your other computer';
        row.querySelector('.mc-nb-file-open').title = "Files don't sync - open it on the computer you added it on";
      });
    }
    const refreshFiles = async () => {
      files = (await getFilesIndex())[email] || [];
      ctx.onFilesChanged(files);
      renderFiles();
    };
    renderFiles();
    mainEl.querySelector('.mc-nb-add-file').addEventListener('click', () => { playUiClick(); fileInput.click(); });
    fileInput.addEventListener('change', async () => {
      const added = await addFilesFromPicker(email, fileInput.files);
      fileInput.value = '';
      if (added) await refreshFiles();
    });
    detailEl.addEventListener('dragover', (e) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      detailEl.classList.add('mc-nb-dropping');
    });
    detailEl.addEventListener('dragleave', (e) => { if (!detailEl.contains(e.relatedTarget)) detailEl.classList.remove('mc-nb-dropping'); });
    detailEl.addEventListener('drop', async (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      detailEl.classList.remove('mc-nb-dropping');
      const added = await addFilesFromPicker(email, e.dataTransfer.files);
      if (added) await refreshFiles();
    });
    // Attachments of the email that's open behind the dialog, if it's from them.
    const open = findOpenEmailAttachments();
    if (open && open.sender === email) {
      fromEmailBtn.hidden = false;
      fromEmailBtn.textContent = `+ From the open email (${open.attachments.length})`;
      fromEmailBtn.addEventListener('click', async () => {
        playUiClick();
        fromEmailBtn.disabled = true;
        fromEmailBtn.textContent = 'Saving…';
        const { saved, failed } = await saveAttachmentsTo(email, open.attachments);
        fromEmailBtn.hidden = true;
        await refreshFiles();
        if (failed.length) showQuickToast(`Couldn't save ${failed.join(', ')} - download it and use "+ Add file".`);
        else if (saved) showQuickToast(`Saved ${saved} file${saved === 1 ? '' : 's'}.`);
      });
    }

    // --- Delete (two-step; notes and files go with the contact) ---
    // Keep on this computer only <-> sync (see "Notebook sync").
    const localOnlyText = mainEl.querySelector('.mc-nb-localonly-text');
    const localOnlyBtn = mainEl.querySelector('.mc-nb-localonly-btn');
    const renderLocalOnly = () => {
      const on = !!(entry && entry.localOnly);
      localOnlyText.textContent = on ? 'Only on this computer' : '';
      localOnlyText.hidden = !on;
      localOnlyBtn.textContent = on ? 'Sync again' : 'Keep on this computer only';
      localOnlyBtn.title = on ? 'Sync this contact to your other computers again' : "Stop syncing this contact - frees sync space, nothing is deleted";
    };
    renderLocalOnly();
    localOnlyBtn.addEventListener('click', async () => {
      playUiClick();
      const on = !(entry && entry.localOnly);
      const updated = await updateCrmEntry(email, (e) => { if (on) e.localOnly = true; else delete e.localOnly; });
      if (updated) { entry = updated; ctx.onEntryChanged(updated); }
      renderLocalOnly();
      runNotebookSync().catch(() => {});
    });

    const removeBtn = mainEl.querySelector('.mc-crm-remove-btn');
    let armed = false;
    removeBtn.addEventListener('click', async () => {
      playUiClick();
      if (!armed) {
        armed = true;
        const noteCount = ((await getNotesData())[email] || []).length;
        const parts = [noteCount && `${noteCount} note${noteCount === 1 ? '' : 's'}`, files.length && `${files.length} file${files.length === 1 ? '' : 's'}`].filter(Boolean);
        removeBtn.textContent = parts.length ? `Click again - also deletes ${parts.join(' and ')}` : 'Click again to delete';
        removeBtn.classList.add('armed');
        setTimeout(() => {
          armed = false;
          removeBtn.textContent = 'Delete contact';
          removeBtn.classList.remove('armed');
        }, 4000);
        return;
      }
      await crmRemoveContact(email);
      await deleteAllNotes(email);
      await deleteAllContactFiles(email);
      ctx.onNotesChanged([]);
      ctx.onRemoved();
    });
  }

  // ---------------------------------------------------------------------
  // CRM backup: export (JSON for restoring, CSV for spreadsheets) + import
  // ---------------------------------------------------------------------
  // Notes, contacts and reminders also sync between computers (see
  // "Notebook sync"), but file contents don't, so this is still the way to
  // move files or keep a copy outside Chrome. Files are saved through
  // background.js's existing download handler.
  const CRM_BACKUP_FORMAT = 'mail-companion-crm-backup';

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  function downloadTextFile(text, mime, filename) {
    return safeSendMessage({ type: 'MC_DOWNLOAD_IMAGE', dataUrl: `data:${mime};base64,${utf8ToBase64(text)}`, filename });
  }

  async function exportCrmJson() {
    const [crm, contacts, notes, folders, files] = await Promise.all([getCrmData(), getContactsData(), getNotesData(), getFolders(), getFilesIndex()]);
    // File contents are stored one key per file; include them so a backup
    // restores everything.
    const ids = Object.values(files).flat().map((f) => f.id);
    const blobs = ids.length ? await chrome.storage.local.get(ids.map(fileBlobKey)) : {};
    const fileData = Object.fromEntries(ids.map((id) => [id, blobs[fileBlobKey(id)] || null]));
    const backup = { format: CRM_BACKUP_FORMAT, version: 2, exportedAt: new Date().toISOString(), account: mcAccount, crm, contacts, notes, folders, files, fileData };
    return downloadTextFile(JSON.stringify(backup, null, 2), 'application/json', `mail-animal-companion-backup-${crmIsoDate(0)}.json`);
  }

  // Quotes per RFC 4180, and neutralises cells a spreadsheet would treat as a
  // formula (=, +, -, @) so an imported note can't run as one.
  function csvCell(value) {
    let s = value == null ? '' : String(value);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  async function exportCrmCsv() {
    const [crm, contacts, notes, folders, files] = await Promise.all([getCrmData(), getContactsData(), getNotesData(), getFolders(), getFilesIndex()]);
    const folderName = (id) => (folders.find((f) => f.id === id) || {}).name || '';
    const header = ['Email', 'Name', 'Company', 'Folder', 'Reminder', 'Reminder time', 'Reminder note', 'Notes', 'Files'];
    const rows = Object.keys(crm).sort().map((email) => {
      const e = crm[email];
      const p = contacts[email] || {};
      return [
        email,
        p.name || '',
        p.company || '',
        folderName(e.folder),
        crmSortedReminders(e).map((r) => r.followUp).join(' | '),
        crmSortedReminders(e).map((r) => r.followUpTime || '-').join(' | '),
        crmSortedReminders(e).map((r) => r.followUpReason || '-').join(' | '),
        (notes[email] || []).map((n) => n.text).join(' | '),
        (files[email] || []).map((f) => f.name).join(' | ')
      ];
    });
    const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    // BOM so Excel opens accented names (Lukáš) as UTF-8.
    return downloadTextFile('﻿' + csv, 'text/csv', `mail-animal-companion-contacts-${crmIsoDate(0)}.csv`);
  }

  function mergeListById(existing, incoming, timeKey) {
    const list = Array.isArray(existing) ? existing.slice() : [];
    const ids = new Set(list.map((x) => x.id));
    (Array.isArray(incoming) ? incoming : []).forEach((x) => {
      if (x && x.id && !ids.has(x.id)) {
        list.push(x);
        ids.add(x.id);
      }
    });
    return list.sort((a, b) => (b[timeKey] || 0) - (a[timeKey] || 0));
  }

  // Merges a backup into what's already here rather than replacing it:
  // new contacts are added, and for existing ones notes/conversations are
  // unioned by id while anything already set locally (stage, follow-up,
  // name, avatar...) wins over the backup's copy.
  async function importCrmBackup(text) {
    let backup;
    try { backup = JSON.parse(text); } catch (_) { throw new Error("That file isn't valid JSON."); }
    if (!backup || backup.format !== CRM_BACKUP_FORMAT || typeof backup.crm !== 'object') {
      throw new Error("That isn't a Mail Animal Companion backup file.");
    }
    const isEmail = (k) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k);
    const [crm, contacts, notes] = await Promise.all([getCrmData(), getContactsData(), getNotesData()]);
    let added = 0;
    let merged = 0;

    Object.keys(backup.crm || {}).forEach((rawEmail) => {
      const email = rawEmail.toLowerCase();
      const incoming = backup.crm[rawEmail];
      if (!isEmail(email) || !incoming || typeof incoming !== 'object') return;
      if (!crm[email]) {
        crm[email] = {
          folder: typeof incoming.folder === 'string' ? incoming.folder : '',
          reminders: [],
          addedAt: incoming.addedAt || Date.now()
        };
        added++;
      } else {
        merged++;
      }
      const entry = crm[email];
      if (incoming.activities) entry.activities = mergeListById(entry.activities, incoming.activities, 'at');
      if (!entry.folder && typeof incoming.folder === 'string') entry.folder = incoming.folder;
      // Reminders: the backup's (old single-reminder backups included) are
      // added unless one with the same id is already here.
      const incomingReminders = crmNormalizeEntry({
        reminders: incoming.reminders,
        followUp: typeof incoming.followUp === 'string' ? incoming.followUp : '',
        followUpTime: incoming.followUpTime,
        followUpReason: incoming.followUpReason
      }).reminders;
      const haveIds = new Set((entry.reminders || []).map((r) => r.id));
      entry.reminders = (entry.reminders || []).concat(incomingReminders.filter((r) => !haveIds.has(r.id)));
    });

    Object.keys(backup.contacts || {}).forEach((rawEmail) => {
      const email = rawEmail.toLowerCase();
      const incoming = backup.contacts[rawEmail];
      if (!isEmail(email) || !incoming || typeof incoming !== 'object') return;
      const local = contacts[email] || {};
      const localAvatarIsDefault = !local.avatar || local.avatar.type === 'initials';
      contacts[email] = {
        ...incoming,
        ...Object.fromEntries(Object.entries(local).filter(([, v]) => v !== '' && v != null)),
        ...(localAvatarIsDefault && incoming.avatar ? { avatar: incoming.avatar } : {})
      };
    });

    Object.keys(backup.notes || {}).forEach((rawEmail) => {
      const email = rawEmail.toLowerCase();
      if (!isEmail(email)) return;
      notes[email] = mergeListById(notes[email], backup.notes[rawEmail], 'createdAt');
    });

    // Folders merge by id (local names win); files by id, with contents.
    const folders = await getFolders();
    (Array.isArray(backup.folders) ? backup.folders : []).forEach((f) => {
      if (f && f.id && f.name && !folders.some((x) => x.id === f.id)) folders.push({ id: String(f.id), name: String(f.name).slice(0, 40), createdAt: f.createdAt || Date.now() });
    });
    const files = await getFilesIndex();
    const blobWrites = {};
    Object.keys(backup.files || {}).forEach((rawEmail) => {
      const email = rawEmail.toLowerCase();
      if (!isEmail(email) || !Array.isArray(backup.files[rawEmail])) return;
      const have = new Set((files[email] || []).map((f) => f.id));
      backup.files[rawEmail].forEach((f) => {
        const data = backup.fileData && backup.fileData[f.id];
        if (!f || !f.id || have.has(f.id) || typeof data !== 'string' || !data.startsWith('data:')) return;
        files[email] = [...(files[email] || []), { id: String(f.id), name: String(f.name || 'file'), type: String(f.type || ''), size: Number(f.size) || 0, addedAt: f.addedAt || Date.now() }];
        blobWrites[fileBlobKey(f.id)] = data;
      });
    });
    if (Object.keys(blobWrites).length) await chrome.storage.local.set(blobWrites);
    await chrome.storage.local.set({ [CRM_STORAGE_KEY]: crm, [CONTACTS_STORAGE_KEY]: contacts, [NOTES_STORAGE_KEY]: notes, [FOLDERS_STORAGE_KEY]: folders, [FILES_STORAGE_KEY]: files });
    return { added, merged };
  }

  // A toast with buttons (showQuickToast is display-only and fades on its
  // own). Stays up longer, pauses while hovered, and closes once an action
  // is picked.
  function showActionToast(text, actions, durationMs = 10000) {
    document.querySelectorAll('.mc-action-toast').forEach((t) => t.remove());
    const toast = document.createElement('div');
    toast.className = 'mc-action-toast';
    toast.innerHTML = `
      <p class="mc-action-toast-text">${escapeHtml(text)}</p>
      <div class="mc-action-toast-actions">
        ${actions.map((a, i) => `<button type="button" class="mc-crm-chip" data-i="${i}">${escapeHtml(a.label)}</button>`).join('')}
      </div>
      <button type="button" class="mc-action-toast-close" title="Dismiss">×</button>
    `;
    const close = () => toast.remove();
    toast.querySelectorAll('[data-i]').forEach((btn) => {
      btn.addEventListener('click', () => {
        playUiClick();
        close();
        actions[Number(btn.getAttribute('data-i'))].onClick();
      });
    });
    toast.querySelector('.mc-action-toast-close').addEventListener('click', close);
    let timer = setTimeout(close, durationMs);
    toast.addEventListener('mouseenter', () => clearTimeout(timer));
    toast.addEventListener('mouseleave', () => { timer = setTimeout(close, 4000); });
    document.documentElement.appendChild(toast);
  }

  // ---------------------------------------------------------------------
  // Contact card: CRM context shown next to what you're writing/reading
  // ---------------------------------------------------------------------
  // When an open compose/reply is addressed to someone in the CRM (or an
  // open thread is from them), a small card shows their follow-up, latest
  // note and last conversation right there - without opening the CRM.
  // The page-wide MutationObserver calls mcScheduleContextCard(); it's a
  // no-op until initContextCard() (run from initCompanion) replaces it.
  let mcScheduleContextCard = () => {};

  function initContextCard({ getTheme, openCrm, isDialogOpen }) {
    const card = document.createElement('div');
    card.className = 'mc-ctx-card';
    card.hidden = true;
    document.documentElement.appendChild(card);

    let cache = { crm: {}, contacts: {}, notes: {} };
    let cacheVersion = 0;
    let shownKey = '';
    let throttleTimer = null;
    const dismissed = new Set(); // hidden for the rest of this page load

    async function reload() {
      if (!isExtensionContextValid()) return;
      const [crm, contacts, notes] = await Promise.all([getCrmData(), getContactsData(), getNotesData()]);
      cache = { crm, contacts, notes };
      cacheVersion++;
      update();
    }

    const isKnown = (email) => !!(cache.crm[email] || (cache.notes[email] || []).length);

    function findTarget() {
      // Every open compose window - a reading-mode card must not cover one.
      const composeRects = [];
      // 1) An open compose window / inline reply with a known recipient.
      for (const subject of document.querySelectorAll('input[name="subjectbox"]')) {
        const root = findComposeRootFrom(subject);
        const bodyEl = root && root.querySelector('[contenteditable="true"]');
        if (!bodyEl) continue;
        const win = findComposeWindowEl({ bodyEl }) || root;
        const rect = win.getBoundingClientRect();
        if (rect.width < 50 || rect.height < 50) continue;
        composeRects.push(rect);
        const emails = Array.from(new Set(Array.from(root.querySelectorAll('[data-hovercard-id][role="option"]'))
          .map((chip) => (chip.getAttribute('data-hovercard-id') || '').trim().toLowerCase())
          .filter(Boolean)));
        const known = emails.filter((e) => isKnown(e) && !dismissed.has(e));
        if (known.length) return { email: known[0], more: known.length - 1, rect, mode: 'compose' };
      }
      // 2) An open thread whose latest message is from a known sender.
      const main = document.querySelector('div[role="main"]');
      if (main) {
        const senders = main.querySelectorAll('[role="listitem"] span.gD[email]');
        const last = senders[senders.length - 1];
        const email = last && (last.getAttribute('email') || '').trim().toLowerCase();
        if (email && isKnown(email) && !dismissed.has(email)) {
          return { email, more: 0, rect: main.getBoundingClientRect(), mode: 'thread', avoid: composeRects };
        }
      }
      return null;
    }

    function render(email, more, target) {
      const entry = cache.crm[email] || null;
      const profile = cache.contacts[email] || {};
      const notes = cache.notes[email] || [];
      const rems = crmSortedReminders(entry);
      const follow = crmFollowUpInfo(rems[0]);
      const attach = target.mode === 'thread' ? findOpenEmailAttachments() : null;
      const attachments = attach && attach.sender === email ? attach.attachments : [];
      const reason = rems[0] ? (rems[0].followUpReason || '').trim() : '';
      card.innerHTML = `
        <div class="mc-ctx-head">
          ${renderAvatarHtml(profile, email, 28)}
          <div class="mc-ctx-who">
            <span class="mc-ctx-name">${escapeHtml(profile.name || email)}</span>
            ${profile.company ? `<span class="mc-ctx-company">${escapeHtml(profile.company)}</span>` : ''}
          </div>
          <button type="button" class="mc-ctx-close" title="Hide for this contact">×</button>
        </div>
        ${follow ? `<div class="mc-ctx-line">${pixelIcon('bell', 12)}<span><span class="mc-crm-follow-${follow.cls}">Reminder: ${follow.text}</span>${reason ? ` · ${escapeHtml(reason)}` : ''}${rems.length > 1 ? ` <span class="mc-ctx-more">+${rems.length - 1}</span>` : ''}</span></div>` : ''}
        ${notes.length ? `<div class="mc-ctx-line">${pixelIcon('note', 12)}<span class="mc-ctx-note">${escapeHtml(notes[0].text)}</span>${notes.length > 1 ? `<span class="mc-ctx-more">+${notes.length - 1}</span>` : ''}</div>` : ''}
        ${more ? `<div class="mc-ctx-line mc-ctx-muted">+${more} more recipient${more === 1 ? '' : 's'} in your notebook</div>` : ''}
        ${attachments.length ? `<button type="button" class="mc-crm-chip mc-ctx-attach">${pixelIcon('document', 12)} Save ${attachments.length} attachment${attachments.length === 1 ? '' : 's'} to notebook</button>` : ''}
        <button type="button" class="mc-ctx-open">Open notebook ›</button>
      `;
      const attachBtn = card.querySelector('.mc-ctx-attach');
      if (attachBtn) {
        attachBtn.addEventListener('click', async () => {
          playUiClick();
          attachBtn.disabled = true;
          attachBtn.textContent = 'Saving…';
          const { saved, failed } = await saveAttachmentsTo(email, attachments);
          attachBtn.textContent = failed.length ? `Saved ${saved}, ${failed.length} failed` : `Saved ${saved} ✓`;
          if (failed.length) showQuickToast(`Couldn't save ${failed.join(', ')} - download it and use "+ Add file" in the notebook.`);
        });
      }
      card.querySelector('.mc-ctx-close').addEventListener('click', () => {
        playUiClick();
        dismissed.add(email);
        update();
      });
      card.querySelector('.mc-ctx-open').addEventListener('click', () => {
        playUiClick();
        openCrm(email);
      });
    }

    function place(target) {
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 10;
      const r = target.rect;
      let left;
      let top;
      if (target.mode === 'compose') {
        // Prefer sitting just above the compose window, right-aligned with
        // it; else to its left; else pinned to the top of the viewport.
        left = r.right - w;
        top = r.top - h - gap;
        if (top < 8) {
          left = r.left - w - gap;
          top = r.bottom - h;
        }
        if (left < 8) {
          left = r.right - w;
          top = 8;
        }
      } else {
        // Reading a thread: bottom-right of the message area, kept clear of
        // the companion bubble's default corner.
        left = r.right - w - 24;
        top = vh - h - 104;
        // Step aside from any open compose window (usually bottom-right too).
        (target.avoid || []).forEach((a) => {
          const overlaps = left < a.right && left + w > a.left && top < a.bottom && top + h > a.top;
          if (overlaps) left = a.left - w - gap;
        });
      }
      card.style.left = Math.max(8, Math.min(vw - w - 8, left)) + 'px';
      card.style.top = Math.max(8, Math.min(vh - h - 8, top)) + 'px';
    }

    function update() {
      if (!isExtensionContextValid()) {
        card.remove();
        return;
      }
      const target = (!mcSettings.contactCard || isDialogOpen()) ? null : findTarget();
      if (!target) {
        card.hidden = true;
        return;
      }
      const attachInfo = target.mode === 'thread' ? findOpenEmailAttachments() : null;
      const key = `${target.email}|${target.more}|${cacheVersion}|${attachInfo ? attachInfo.attachments.length : 0}`;
      if (key !== shownKey) {
        render(target.email, target.more, target);
        shownKey = key;
      }
      const theme = getTheme();
      if (theme) {
        card.style.setProperty('--mc-accent', theme.accentColor);
        card.style.setProperty('--mc-accent-text', getContrastTextColor(theme.accentColor));
      }
      card.hidden = false;
      place(target);
    }

    // Throttled rather than debounced: Gmail mutates the DOM almost
    // constantly, so a trailing debounce might never get to run.
    function schedule() {
      if (throttleTimer) return;
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        update();
      }, 250);
    }

    mcScheduleContextCard = schedule;
    mcSettingsListeners.push(schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    reload().catch(() => {});
    return { reload, update: schedule };
  }

  // ---------------------------------------------------------------------
  // Tidy up: noise tracker, unsubscribe help, guided sweeps, organizer
  // ---------------------------------------------------------------------
  // Works entirely through Gmail's own UI - no Gmail API/OAuth. The
  // extension never deletes or archives anything itself: sweeps run a
  // Gmail search and then point at Gmail's own select-all and Archive/
  // Delete buttons, unsubscribing clicks Gmail's own "Unsubscribe" link
  // (which asks for confirmation), and the organizer produces a filters
  // file you import in Gmail's settings.
  //
  //   mc_noise:      { [senderEmail]: { name, threads: { [threadId]: { at, opened } },
  //                                     keep?, unsubscribedAt? } }
  //   mc_tidy_stats: { cleared, sweeps, unsubscribed, trackingSince, lastTidyAt }
  let NOISE_STORAGE_KEY = 'mc_noise'; // per-account, see resolveAccountScope
  let TIDY_STATS_KEY = 'mc_tidy_stats';
  const NOISE_WINDOW_DAYS = 30;
  const NOISE_MIN_THREADS = 4;
  const NOISE_MAX_OPEN_RATE = 0.2;
  const NOISE_KEEP_DAYS = 60;
  const NOISE_MAX_THREADS_PER_SENDER = 80;
  const TIDY_NUDGE_AFTER_DAYS = 7;
  const SWEEP_CRM_EXCLUDE_MAX = 40;

  let noiseCache = null;
  let noiseDirty = false;
  let noiseSaveTimer = null;
  let noiseScanTimer = null;

  async function getNoiseData() {
    const data = await chrome.storage.local.get({ [NOISE_STORAGE_KEY]: {} });
    return data[NOISE_STORAGE_KEY];
  }

  async function getTidyStats() {
    const data = await chrome.storage.local.get({ [TIDY_STATS_KEY]: {} });
    return { cleared: 0, sweeps: 0, unsubscribed: 0, trackingSince: 0, lastTidyAt: 0, ...data[TIDY_STATS_KEY] };
  }

  async function updateTidyStats(mutate) {
    const stats = await getTidyStats();
    mutate(stats);
    await chrome.storage.local.set({ [TIDY_STATS_KEY]: stats });
    return stats;
  }

  // Union of two noise snapshots - several Gmail tabs each keep their own
  // in-memory copy, so every save merges into what's in storage instead of
  // overwriting another tab's observations.
  function mergeNoise(base, extra) {
    const out = { ...base };
    Object.keys(extra || {}).forEach((email) => {
      const a = out[email] || { name: '', threads: {} };
      const b = extra[email];
      const threads = { ...(a.threads || {}) };
      Object.keys(b.threads || {}).forEach((id) => {
        const t = b.threads[id];
        threads[id] = threads[id]
          ? { at: Math.min(threads[id].at, t.at), opened: threads[id].opened || t.opened }
          : t;
      });
      out[email] = {
        ...a,
        ...b,
        name: b.name || a.name || '',
        threads,
        keep: !!(a.keep || b.keep),
        unsubscribedAt: Math.max(a.unsubscribedAt || 0, b.unsubscribedAt || 0) || undefined
      };
    });
    return out;
  }

  function pruneNoise(noise) {
    const cutoff = Date.now() - NOISE_KEEP_DAYS * 86400000;
    Object.keys(noise).forEach((email) => {
      const s = noise[email];
      const ids = Object.keys(s.threads || {})
        .filter((id) => s.threads[id].at >= cutoff)
        .sort((x, y) => s.threads[y].at - s.threads[x].at)
        .slice(0, NOISE_MAX_THREADS_PER_SENDER);
      s.threads = Object.fromEntries(ids.map((id) => [id, s.threads[id]]));
      if (!ids.length && !s.keep && !s.unsubscribedAt) delete noise[email];
    });
    return noise;
  }

  async function saveNoiseNow() {
    if (!isExtensionContextValid() || !noiseCache) return;
    noiseDirty = false;
    const merged = pruneNoise(mergeNoise(await getNoiseData(), noiseCache));
    noiseCache = merged;
    await chrome.storage.local.set({ [NOISE_STORAGE_KEY]: merged });
  }

  function scheduleNoiseSave() {
    clearTimeout(noiseSaveTimer);
    noiseSaveTimer = setTimeout(() => { if (noiseDirty) saveNoiseNow().catch(() => {}); }, 4000);
  }

  async function updateNoiseSender(email, patch) {
    if (!noiseCache) noiseCache = await getNoiseData();
    noiseCache[email] = { name: '', threads: {}, ...(noiseCache[email] || {}), ...patch };
    await saveNoiseNow();
  }

  // The signed-in address, from Gmail's tab title ("Inbox (3) - me@x.com - Gmail").
  function getOwnEmail() {
    const m = document.title.match(/([^\s()]+@[^\s()]+)\s+-\s+[^-]*$/);
    return m ? m[1].toLowerCase() : '';
  }

  function isInboxListView() {
    const h = location.hash;
    return h === '' || h === '#inbox' || /^#(inbox|category\/[a-z]+)(\/p\d+)?$/.test(h);
  }

  // Watches the inbox list as it renders: one record per thread per sender,
  // marked opened once its row shows as read. A thread archived/deleted
  // without ever being opened stays "unopened" - which is the signal.
  function scanInboxRows() {
    if (!mcSettings.noiseTracker || !isExtensionContextValid() || !noiseCache || !isInboxListView()) return;
    const own = getOwnEmail();
    const now = Date.now();
    document.querySelectorAll('div[role="main"] tr.zA').forEach((row) => {
      const senderEl = row.querySelector('span[email]');
      const email = senderEl && (senderEl.getAttribute('email') || '').trim().toLowerCase();
      if (!email || email === own) return;
      const idEl = row.querySelector('[data-legacy-thread-id], [data-thread-id]');
      const id = idEl && (idEl.getAttribute('data-legacy-thread-id') || idEl.getAttribute('data-thread-id'));
      if (!id) return;
      const unread = row.classList.contains('zE');
      const sender = noiseCache[email] || (noiseCache[email] = { name: senderEl.getAttribute('name') || '', threads: {} });
      if (!sender.name && senderEl.getAttribute('name')) sender.name = senderEl.getAttribute('name');
      const t = sender.threads[id];
      if (!t) {
        sender.threads[id] = { at: now, opened: !unread };
        noiseDirty = true;
      } else if (!t.opened && !unread) {
        t.opened = true;
        noiseDirty = true;
      }
    });
    if (noiseDirty) scheduleNoiseSave();
  }

  function scheduleNoiseScan() {
    if (noiseScanTimer) return;
    noiseScanTimer = setTimeout(() => {
      noiseScanTimer = null;
      scanInboxRows();
      checkOpenThreadForNoise().catch(() => {});
    }, 1500);
  }

  async function initNoiseTracker() {
    noiseCache = await getNoiseData();
    const stats = await getTidyStats();
    if (!stats.trackingSince) await updateTidyStats((s) => { s.trackingSince = Date.now(); });
    scheduleNoiseScan();
  }

  function senderStats(noise, crm) {
    const cutoff = Date.now() - NOISE_WINDOW_DAYS * 86400000;
    return Object.keys(noise).map((email) => {
      const s = noise[email];
      const recent = Object.values(s.threads || {}).filter((t) => t.at >= cutoff);
      const opened = recent.filter((t) => t.opened).length;
      return {
        email,
        name: s.name || '',
        count: recent.length,
        opened,
        rate: recent.length ? opened / recent.length : 1,
        keep: !!s.keep,
        unsubscribedAt: s.unsubscribedAt || 0,
        isContact: !!crm[email]
      };
    });
  }

  function isNoisy(stat) {
    return stat && !stat.keep && !stat.unsubscribedAt && !stat.isContact
      && stat.count >= NOISE_MIN_THREADS && stat.rate <= NOISE_MAX_OPEN_RATE;
  }

  function noisySenders(noise, crm) {
    return senderStats(noise, crm).filter(isNoisy).sort((a, b) => b.count - a.count || a.rate - b.rate);
  }

  // --- Unsubscribe while reading -------------------------------------
  let mcLastThreadKey = '';
  const mcOfferedUnsubscribe = new Set();

  // Gmail's header link wording per UI language (en, cs, sk, de, fr, es,
  // it, nl, pl, pt, sv, da, nb, fi, hu, ro, tr, ru, uk).
  const UNSUB_LABEL_RE = /^(unsubscribe|odhlásit|odhlásit odběr|odhlásit se|odhlásiť|odhlásiť odber|abbestellen|abmelden|se désabonner|se désinscrire|darse de baja|cancelar suscripción|anular suscripción|annulla iscrizione|disiscriviti|afmelden|uitschrijven|wypisz się|anuluj subskrypcję|cancelar inscrição|cancelar subscrição|avsluta prenumeration|avregistrera|afmeld|meld av|peruuta tilaus|leiratkozás|dezabonare|dezabonează-te|abonelikten çık|отписаться|відписатися)$/i;
  const UNSUB_LINK_RE = /unsubscribe|odhl[aá]sit|abmeld|d[ée]sabonn|darse de baja|opt.?out|email.?preferences/i;

  // Prefers Gmail's own header "Unsubscribe" link (shown for bulk mail that
  // declares List-Unsubscribe - it opens Gmail's confirm dialog), then an
  // unsubscribe link in the message body (opened in a new tab).
  function findUnsubscribeTarget(messageEl) {
    for (const el of messageEl.querySelectorAll('span, a, [role="link"], [role="button"]')) {
      if (el.closest('.a3s')) continue;
      const text = (el.textContent || '').trim();
      if (text.length < 30 && UNSUB_LABEL_RE.test(text) && el.getBoundingClientRect().width) return { kind: 'gmail', el };
    }
    for (const a of messageEl.querySelectorAll('.a3s a[href]')) {
      if (!/^https?:/i.test(a.href)) continue;
      if (UNSUB_LINK_RE.test(a.textContent || '') || UNSUB_LINK_RE.test(a.getAttribute('href') || '')) return { kind: 'link', href: a.href };
    }
    return null;
  }

  async function checkOpenThreadForNoise() {
    if (mcAutoJob || !mcSettings.noiseTracker) return;
    const main = document.querySelector('div[role="main"]');
    const items = main ? main.querySelectorAll('[role="listitem"]') : [];
    if (!items.length) {
      mcLastThreadKey = '';
      return;
    }
    const messageEl = items[items.length - 1];
    const senderEl = messageEl.querySelector('span.gD[email]');
    const email = senderEl && (senderEl.getAttribute('email') || '').trim().toLowerCase();
    if (!email) return;
    const key = `${location.hash}|${email}`;
    if (key === mcLastThreadKey) return;
    mcLastThreadKey = key;

    if (mcOfferedUnsubscribe.has(email)) return;
    const [noise, crm] = await Promise.all([getNoiseData(), getCrmData()]);
    const stat = senderStats(noise, crm).find((s) => s.email === email);
    if (!isNoisy(stat)) return;
    mcOfferedUnsubscribe.add(email);
    const name = (stat && stat.name) || senderEl.getAttribute('name') || email;
    // Give Gmail a moment to render the header's own unsubscribe link.
    setTimeout(() => offerUnsubscribe(email, name, stat, messageEl), 700);
  }

  function offerUnsubscribe(email, name, stat, messageEl) {
    const text = stat && stat.count
      ? `${name} sent you ${stat.count} emails lately - you opened ${stat.opened}. Unsubscribe?`
      : `Unsubscribe from ${name}?`;
    showActionToast(text, [
      {
        label: 'Unsubscribe',
        onClick: async () => {
          const target = document.contains(messageEl) ? findUnsubscribeTarget(messageEl) : null;
          if (!target) {
            showQuickToast("I couldn't find an unsubscribe link in this email.");
            return;
          }
          if (target.kind === 'gmail') {
            // Press Gmail's link, then its "Unsubscribe?" confirmation if one
            // appears (the user is watching here, so no box isn't treated as
            // failure - Gmail may have gone straight ahead).
            if (await pressAndVerify(target.el, findDialogConfirm, 2500)) {
              const confirmBtn = findDialogConfirm();
              await pressAndVerify(confirmBtn, () => !mcIsVisible(confirmBtn), 2500);
            }
          } else {
            window.open(target.href, '_blank', 'noopener');
          }
          await markUnsubscribed(email);
          setTimeout(() => {
            showActionToast(`Clear out the old emails from ${name} too?`, [
              { label: 'Sweep them', onClick: () => startSweep({ label: `Everything from ${name}`, query: `from:${email}` }) }
            ]);
          }, 1500);
        }
      },
      { label: 'Keep them', onClick: () => updateNoiseSender(email, { keep: true }).catch(() => {}) },
      { label: 'Not now', onClick: () => {} }
    ], 14000);
  }

  async function markUnsubscribed(email) {
    await updateNoiseSender(email, { unsubscribedAt: Date.now() });
    await updateTidyStats((s) => { s.unsubscribed++; s.lastTidyAt = Date.now(); });
    achvUnlockMilestone('first-unsubscribe').then((ids) => ids.forEach(queueAchievementToast)).catch(() => {});
  }

  // --- Guided sweeps ----------------------------------------------------
  const SWEEP_PRESETS = [
    { id: 'promos', label: 'Old promotions', desc: 'Promotions tab, older than 30 days', query: 'category:promotions older_than:30d' },
    { id: 'social', label: 'Old social updates', desc: 'Social tab, older than 30 days', query: 'category:social older_than:30d' },
    { id: 'newsletters', label: 'Unread newsletters', desc: 'Never opened, older than 2 weeks', query: 'unsubscribe is:unread older_than:14d' },
    { id: 'notifications', label: 'Automated notifications', desc: 'noreply / notification senders, older than 60 days', query: 'from:(noreply OR no-reply OR donotreply OR notifications OR notification) older_than:60d' },
    { id: 'big', label: 'Huge emails', desc: 'Over 10 MB and older than a year', query: 'larger:10M older_than:1y' }
  ];

  const SWEEP_DONE_RE = /(moved to (the )?(bin|trash)|archived|přesunut[aoy]? do koše|archivován)/i;

  let mcSweep = null; // { label, timer, guideEl, highlightEls }

  // Every sweep skips starred + important mail and (up to a limit) everyone
  // in the CRM, so a cleanup can never take out someone you care about.
  async function sweepProtectionSuffix() {
    const crm = await getCrmData();
    const emails = Object.keys(crm).slice(0, SWEEP_CRM_EXCLUDE_MAX);
    return { suffix: ` -is:starred -is:important${emails.length ? ` -from:(${emails.join(' OR ')})` : ''}`, protectedCount: emails.length, total: Object.keys(crm).length };
  }

  function findSelectAllCheckbox() {
    const candidates = document.querySelectorAll('[gh="mtb"] [role="checkbox"], div[role="checkbox"][aria-label]');
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.top < 220) return el;
    }
    return null;
  }

  const SELECT_ALL_MATCHING_RE = /^(select all .*conversations.*|vybrat všechny .*konverzace.*)$/i;
  function findSelectAllMatchingLink() {
    for (const el of document.querySelectorAll('div[role="main"] span, div[role="main"] [role="link"]')) {
      if (el.children.length > 1) continue;
      const text = (el.textContent || '').trim();
      if (text.length < 90 && SELECT_ALL_MATCHING_RE.test(text) && el.getBoundingClientRect().width) return el;
    }
    return null;
  }

  function findToolbarButton(act, labelRe) {
    const byAct = document.querySelector(`[gh="mtb"] [act="${act}"]`);
    if (byAct && byAct.getBoundingClientRect().width) return byAct;
    for (const el of document.querySelectorAll('[gh="mtb"] [aria-label], [gh="tm"] [aria-label]')) {
      if (labelRe.test(el.getAttribute('aria-label') || '') && el.getBoundingClientRect().width) return el;
    }
    return null;
  }

  function placeHighlights(els) {
    mcSweep.highlightEls.forEach((h, i) => {
      const target = els[i];
      if (!target) {
        h.hidden = true;
        return;
      }
      const r = target.getBoundingClientRect();
      h.style.left = (r.left - 5) + 'px';
      h.style.top = (r.top - 5) + 'px';
      h.style.width = (r.width + 10) + 'px';
      h.style.height = (r.height + 10) + 'px';
      h.hidden = false;
    });
  }

  function updateSweepGuide() {
    if (!mcSweep) return;
    const checkbox = findSelectAllCheckbox();
    const checked = checkbox && checkbox.getAttribute('aria-checked') === 'true';
    const matchingLink = checked ? findSelectAllMatchingLink() : null;
    const step = !checked ? 1 : matchingLink ? 2 : 3;
    mcSweep.guideEl.querySelectorAll('.mc-sweep-step').forEach((li) => {
      const n = Number(li.getAttribute('data-step'));
      li.classList.toggle('done', n < step);
      li.classList.toggle('current', n === step);
    });
    if (step === 1) placeHighlights([checkbox]);
    else if (step === 2) placeHighlights([matchingLink]);
    else placeHighlights([findToolbarButton(7, /^archive|^archivovat/i), findToolbarButton(10, /^delete|^smazat|^odstranit/i)]);
  }

  // `query: null` keeps the current search (used when "Do it for me" hands
  // over mid-way); `note` explains why the guide is showing.
  async function startSweep({ label, query, note }) {
    closeCompanionDialog();
    endSweep();
    const { suffix, protectedCount, total } = await sweepProtectionSuffix();
    if (query) location.hash = `#search/${encodeURIComponent(query + suffix)}`;

    const guideEl = document.createElement('div');
    guideEl.className = 'mc-sweep-guide';
    guideEl.innerHTML = `
      <div class="mc-sweep-head">${pixelIcon('broom')}<span>Sweeping: ${escapeHtml(label)}</span></div>
      ${note ? `<p class="mc-auto-warn">${escapeHtml(note)}</p>` : ''}
      <ol class="mc-sweep-steps">
        <li class="mc-sweep-step" data-step="1">Tick the <b>select-all</b> box at the top</li>
        <li class="mc-sweep-step" data-step="2">If Gmail offers it, click <b>"Select all conversations that match this search"</b></li>
        <li class="mc-sweep-step" data-step="3">Press <b>Archive</b> - or <b>Delete</b> if you won't need them (Bin keeps them 30 days)</li>
      </ol>
      <p class="mc-sweep-protect">Protected: starred, important${total ? ` and ${protectedCount === total ? 'all' : `${protectedCount} of`} ${total} notebook contact${total === 1 ? '' : 's'}` : ''}.</p>
      <div class="mc-sweep-actions">
        <button type="button" class="mc-crm-chip mc-sweep-done">I'm done</button>
        <button type="button" class="mc-crm-chip mc-sweep-cancel">Cancel</button>
      </div>
    `;
    document.documentElement.appendChild(guideEl);
    const highlightEls = [0, 1].map(() => {
      const h = document.createElement('div');
      h.className = 'mc-sweep-hl';
      h.hidden = true;
      document.documentElement.appendChild(h);
      return h;
    });
    mcSweep = { label, guideEl, highlightEls, timer: setInterval(updateSweepGuide, 400) };
    guideEl.querySelector('.mc-sweep-done').addEventListener('click', () => { playUiClick(); finishSweep(null); });
    guideEl.querySelector('.mc-sweep-cancel').addEventListener('click', () => { playUiClick(); endSweep(); });
    updateSweepGuide();
  }

  function endSweep() {
    if (!mcSweep) return;
    clearInterval(mcSweep.timer);
    mcSweep.guideEl.remove();
    mcSweep.highlightEls.forEach((h) => h.remove());
    mcSweep = null;
  }

  // Called with Gmail's own "N conversations archived / moved to Bin"
  // toast count, or null when the user just says they're done.
  async function finishSweep(count) {
    if (!mcSweep) return;
    endSweep();
    const stats = await updateTidyStats((s) => {
      s.sweeps++;
      s.cleared += count || 0;
      s.lastTidyAt = Date.now();
    });
    pixelConfetti({ count: 90 });
    playAchievementSound();
    showQuickToast(count ? `Swept away ${count.toLocaleString()} conversation${count === 1 ? '' : 's'}! ✨` : 'Nice and tidy! ✨');
    const unlocks = [achvUnlockMilestone('first-sweep')];
    if (stats.cleared >= 500) unlocks.push(achvUnlockMilestone('declutter-500'));
    Promise.all(unlocks).then((lists) => lists.flat().forEach(queueAchievementToast)).catch(() => {});
  }

  function handlePossibleSweepToast(node) {
    if (!mcSweep || !matchToastText(node, SWEEP_DONE_RE)) return false;
    const text = (node.innerText || node.textContent || '').replace(/\s+/g, ' ');
    const m = text.match(/(\d[\d,.\s]*)\s*(conversations?|messages?|konverzac)/i);
    const count = m ? parseInt(m[1].replace(/[^\d]/g, ''), 10) : 1;
    finishSweep(count || 1);
    return true;
  }

  // --- Organizer: a Gmail filters file to import --------------------------
  const ORGANIZER_CATEGORIES = [
    { id: 'newsletters', icon: 'mail', label: 'Newsletters', desc: 'Anything with an unsubscribe link', labelName: 'Newsletters', skipDefault: true,
      props: { hasTheWord: 'unsubscribe OR "odhlásit odběr" OR "view in browser"' } },
    { id: 'receipts', icon: 'document', label: 'Receipts & orders', desc: 'Invoices, receipts, order confirmations', labelName: 'Receipts', skipDefault: false,
      props: { subject: 'receipt OR invoice OR "order confirmation" OR "your order" OR faktura OR účtenka OR objednávka OR "potvrzení objednávky"' } },
    // Not archived by default: noreply@ senders include sign-in codes, bank
    // alerts and deliveries, and archived mail never triggers a notification.
    { id: 'notifications', icon: 'monitor', label: 'Notifications', desc: 'noreply@, notifications@ and similar', labelName: 'Notifications', skipDefault: false,
      props: { from: 'noreply OR no-reply OR donotreply OR do-not-reply OR notifications OR notification' } },
    { id: 'travel', icon: 'clipboard', label: 'Travel', desc: 'Bookings, itineraries, boarding passes', labelName: 'Travel', skipDefault: false,
      props: { subject: 'booking OR reservation OR itinerary OR "boarding pass" OR flight OR rezervace OR letenka OR ubytování' } },
    { id: 'social', icon: 'camera', label: 'Social networks', desc: 'Facebook, LinkedIn, Instagram, X, TikTok', labelName: 'Social', skipDefault: true,
      props: { from: 'facebookmail.com OR linkedin.com OR instagram.com OR x.com OR twitter.com OR tiktok.com' } },
    { id: 'people', icon: 'notebook', label: 'People in your notebook', desc: 'Star them and always mark them important', special: 'crm' }
  ];

  // Subjects that should never skip the inbox, whatever the category.
  const ORGANIZER_KEEP_IN_INBOX = 'subject:(code OR verification OR verify OR security OR password OR "sign-in" OR "sign in" OR login OR alert OR payment OR delivery OR delivered OR kód OR ověření OR heslo OR přihlášení OR platba OR doručení OR zásilka)';

  function xmlAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Gmail's filter export/import format (Settings > Filters > Import filters).
  function buildFiltersXml(entries) {
    const now = new Date().toISOString();
    const body = entries.map((props, i) => `
  <entry>
    <category term="filter"></category>
    <title>Mail Filter</title>
    <id>tag:mail.google.com,2008:filter:mc${Date.now()}${i}</id>
    <updated>${now}</updated>
    <content></content>
${Object.entries(props).map(([k, v]) => `    <apps:property name="${xmlAttr(k)}" value="${xmlAttr(v)}"/>`).join('\n')}
  </entry>`).join('');
    return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:apps="http://schemas.google.com/apps/2006">
  <title>Mail Filters</title>
  <id>tag:mail.google.com,2008:filters:mail-companion</id>
  <updated>${now}</updated>${body}
</feed>
`;
  }

  async function buildOrganizerFilters(selection) {
    const crmEmails = Object.keys(await getCrmData()).slice(0, SWEEP_CRM_EXCLUDE_MAX);
    const crmExclude = crmEmails.length ? `from:(${crmEmails.join(' OR ')})` : '';
    const entries = [];
    ORGANIZER_CATEGORIES.forEach((cat) => {
      const sel = selection[cat.id];
      if (!sel || !sel.on) return;
      if (cat.special === 'crm') {
        if (!crmEmails.length) return;
        entries.push({ from: crmEmails.join(' OR '), shouldStar: 'true', shouldAlwaysMarkAsImportant: 'true', shouldNeverSpam: 'true' });
        return;
      }
      // Never file away mail from people in the notebook.
      const labelProps = { ...cat.props, label: cat.labelName };
      if (crmExclude) labelProps.doesNotHaveTheWord = crmExclude;
      entries.push(labelProps);
      // Skipping the inbox is a separate filter so urgent mail (codes,
      // security, payments, deliveries) still gets the label but stays in
      // the inbox - archived mail never notifies. Gmail ORs the terms of a
      // "Doesn't have" field, so either exclusion keeps the mail in place.
      if (sel.skipInbox) {
        entries.push({ ...cat.props, shouldArchive: 'true', doesNotHaveTheWord: [crmExclude, ORGANIZER_KEEP_IN_INBOX].filter(Boolean).join(' ') });
      }
    });
    return entries;
  }

  // --- "Do it for me": the companion drives Gmail's own buttons ----------
  // Same Gmail buttons a person would press, pressed for them: select all,
  // "select all conversations that match", Archive/Delete, and the bulk-
  // action confirm. Every click is verified before the next one; if a step
  // can't be found or doesn't take effect, the job stops and hands over to
  // the manual guide at that step instead of guessing. Elements are found
  // by Gmail's structural markers (act="7"/"10", role, name="ok", .ts
  // counters) rather than by their wording, so this works whatever language
  // Gmail is in - text patterns are only a fallback.
  const AUTO_STEP_TIMEOUT_MS = 6000;
  const AUTO_BIG_JOB = 5000;

  class AutoStopped extends Error {}
  class AutoStuck extends Error {
    constructor(step, message) {
      super(message);
      this.step = step;
    }
  }

  let mcAutoJob = null; // { stopped, committed, cardEl, toastSeen, toastCount }

  const mcSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function autoWaitFor(fn, timeout = AUTO_STEP_TIMEOUT_MS, interval = 150) {
    const end = Date.now() + timeout;
    for (;;) {
      if (mcAutoJob && mcAutoJob.stopped && !mcAutoJob.committed) throw new AutoStopped();
      const value = fn();
      if (value) return value;
      if (Date.now() >= end) return null;
      await mcSleep(interval);
    }
  }

  function mcIsVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function visibleMain() {
    return Array.from(document.querySelectorAll('div[role="main"]')).find(mcIsVisible) || null;
  }

  function visibleRows() {
    const main = visibleMain();
    return main ? Array.from(main.querySelectorAll('tr.zA')).filter(mcIsVisible) : [];
  }

  // Gmail's own buttons mostly act on mousedown/mouseup rather than click,
  // so that sequence is tried first; a plain click() is the fallback. Each
  // attempt is followed by a check that it actually took effect.
  function gmailPress(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
  }

  async function pressAndVerify(el, verify, timeout = 1500) {
    flashHighlight(el);
    // Real form controls (Gmail's settings pages use them) just need click(),
    // and so does Gmail's own select-all checkbox (verified in real Gmail:
    // it ignores the mousedown/mouseup sequence).
    if (/^(INPUT|BUTTON)$/.test(el.tagName) || el.getAttribute('role') === 'checkbox') {
      el.click();
      return !!(await autoWaitFor(verify, timeout));
    }
    gmailPress(el);
    if (await autoWaitFor(verify, timeout)) return true;
    if (!el.isConnected) return !!verify();
    el.click();
    return !!(await autoWaitFor(verify, timeout));
  }

  function flashHighlight(el) {
    const r = el.getBoundingClientRect();
    const h = document.createElement('div');
    h.className = 'mc-sweep-hl mc-sweep-hl-flash';
    h.style.left = (r.left - 5) + 'px';
    h.style.top = (r.top - 5) + 'px';
    h.style.width = (r.width + 10) + 'px';
    h.style.height = (r.height + 10) + 'px';
    document.documentElement.appendChild(h);
    setTimeout(() => h.remove(), 900);
  }

  // "1-50 of 1,284" - three .ts numbers when Gmail knows the total, fewer
  // (e.g. "of many") when it doesn't.
  function readResultTotal() {
    const nums = Array.from(document.querySelectorAll('.Dj .ts')).filter(mcIsVisible);
    if (nums.length < 3) return null;
    const n = parseInt(nums[nums.length - 1].textContent.replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) ? n : null;
  }

  function previewSenders(rows) {
    const counts = new Map();
    rows.forEach((row) => {
      const s = row.querySelector('span[email]');
      const name = s && (s.getAttribute('name') || s.getAttribute('email'));
      if (name) counts.set(name, (counts.get(name) || 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${n} (${c})`).join(', ');
  }

  function clickableCandidates() {
    return Array.from(document.querySelectorAll('[role="link"], span[tabindex], a[href="#"]')).filter((el) =>
      mcIsVisible(el) && !el.closest('tr.zA') && !el.closest('[role="navigation"]') && !el.closest('[class*="mc-"]'));
  }

  const SELECT_ALL_MATCHING_TEXT_RE = /(select all|vybrat všechny|vybrať všetky|alle .*auswählen|sélectionner|seleccionar|seleziona|selecteer|zaznacz|selecionar|välj alla|vælg alle|velg alle|valitse kaikki|összes .*kijelölése|selectați)/i;

  // The "Select all conversations that match this search" banner link: a
  // clickable that only appeared after ticking select-all. Its wording is
  // localized, so known phrasings are preferred but not required.
  function findNewSelectAllLink(before) {
    const fresh = clickableCandidates().filter((el) => !before.has(el));
    return fresh.find((el) => SELECT_ALL_MATCHING_TEXT_RE.test(el.textContent || '')) || (fresh.length === 1 ? fresh[0] : null);
  }

  function findDialogConfirm() {
    const dialogs = Array.from(document.querySelectorAll('[role="alertdialog"], [role="dialog"]')).filter((d) => mcIsVisible(d) && !d.closest('[class*="mc-"]') && !d.querySelector('[contenteditable="true"]'));
    for (const d of dialogs) {
      const ok = d.querySelector('button[name="ok"]');
      if (mcIsVisible(ok)) return ok;
      const buttons = Array.from(d.querySelectorAll('button')).filter((b) => mcIsVisible(b) && b.getAttribute('name') !== 'cancel');
      if (buttons.length) return buttons[buttons.length - 1];
    }
    return null;
  }

  // Gmail's result notice after a bulk action ("1,284 conversations
  // archived."). Detected by role/aria-live + a number rather than words;
  // the existing English/Czech pattern is kept as a fallback.
  // `isNew`: the node was just added (so a notice region inside it is new
  // too). For a mutation target only its own enclosing region counts.
  function handleAutoJobToast(node, isNew) {
    if (!mcAutoJob || !mcAutoJob.committed || mcAutoJob.toastSeen || !node || node.nodeType !== 1) return;
    const region = node.closest('[role="alert"], [aria-live]') || (isNew ? node.querySelector('[role="alert"], [aria-live]') : null);
    const text = ((region || node).innerText || (region || node).textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 200) return;
    // A notice still showing from before this action (e.g. the previous
    // sweep in a Full tidy) isn't this action's result.
    if (mcAutoJob.staleNotices && mcAutoJob.staleNotices.has(text)) return;
    if (!(region || SWEEP_DONE_RE.test(text))) return;
    const m = text.match(/\d[\d,.\s ]*/);
    mcAutoJob.toastSeen = true;
    mcAutoJob.toastCount = m ? parseInt(m[0].replace(/[^\d]/g, ''), 10) || null : null;
  }

  // --- The floating job card ---
  function showAutoCard({ title, body, danger, buttons }) {
    let card = mcAutoJob && mcAutoJob.cardEl;
    if (!card) {
      card = document.createElement('div');
      card.className = 'mc-sweep-guide mc-auto-card';
      document.documentElement.appendChild(card);
      if (mcAutoJob) mcAutoJob.cardEl = card;
    }
    card.classList.toggle('mc-auto-danger', !!danger);
    card.innerHTML = `
      <div class="mc-sweep-head">${pixelIcon('broom')}<span>${escapeHtml(title)}</span></div>
      <div class="mc-auto-body">${body}</div>
      ${buttons && buttons.length ? `<div class="mc-sweep-actions">${buttons.map((b, i) => `<button type="button" class="mc-crm-chip ${b.primary ? 'mc-auto-primary' : ''}" data-i="${i}">${escapeHtml(b.label)}</button>`).join('')}</div>` : ''}
    `;
    (buttons || []).forEach((b, i) => {
      card.querySelector(`[data-i="${i}"]`).addEventListener('click', () => { playUiClick(); b.onClick(); });
    });
    return card;
  }

  function stopButton() {
    return { label: 'Stop', onClick: () => { if (mcAutoJob) mcAutoJob.stopped = true; } };
  }

  function beginAutoJob() {
    endSweep();
    if (mcAutoJob && mcAutoJob.cardEl) mcAutoJob.cardEl.remove();
    mcAutoJob = { stopped: false, committed: false, cardEl: null, toastSeen: false, toastCount: null };
    return mcAutoJob;
  }

  function endAutoJob() {
    if (mcAutoJob && mcAutoJob.cardEl) mcAutoJob.cardEl.remove();
    mcAutoJob = null;
  }

  // A short, stoppable countdown - or, for very big jobs, an explicit yes.
  function confirmToStart({ title, body, danger, big, prompt }) {
    return new Promise((resolve) => {
      if (big) {
        showAutoCard({ title, body: `${body}<p class="mc-auto-warn">${prompt || "That's a big one - press Go ahead to start."}</p>`, danger, buttons: [
          { label: 'Go ahead', primary: true, onClick: () => resolve(true) },
          { label: 'Cancel', onClick: () => resolve(false) }
        ] });
        return;
      }
      let left = autoCountdownSeconds();
      const tick = () => {
        if (!mcAutoJob || mcAutoJob.stopped) {
          resolve(false);
          return;
        }
        if (left === 0) {
          resolve(true);
          return;
        }
        showAutoCard({ title, body: `${body}<p class="mc-auto-countdown">Starting in <b>${left}</b>…</p>`, danger, buttons: [stopButton()] });
        left--;
        setTimeout(tick, 1000);
      };
      tick();
    });
  }

  const ACTION_WORDS = {
    archive: { verb: 'Archiving', done: 'archived', note: 'Archived mail leaves the inbox but stays searchable in All Mail.' },
    trash: { verb: 'Deleting', done: 'moved to Bin', note: 'Deleted mail goes to Bin - recoverable there for 30 days.' }
  };

  // One sweep, start to finish. Resolves to
  //   { status: 'done' | 'empty' | 'stopped' | 'stuck', count, step? }
  async function runAutoSweep({ label, query, action, skipConfirm }) {
    const words = ACTION_WORDS[action];
    const { suffix } = await sweepProtectionSuffix();
    showAutoCard({ title: label, body: '<p>Searching Gmail…</p>', buttons: [stopButton()] });

    const firstBefore = visibleRows()[0] || null;
    location.hash = `#search/${encodeURIComponent(query + suffix)}`;
    await autoWaitFor(() => { const first = visibleRows()[0] || null; return first !== firstBefore || (firstBefore && !firstBefore.isConnected); }, 8000);
    await mcSleep(800);
    let rows = visibleRows();
    if (!rows.length) {
      await mcSleep(1200);
      rows = visibleRows();
    }
    if (!rows.length) return { status: 'empty', count: 0 };

    const knownTotal = readResultTotal();
    const total = knownTotal || rows.length;
    const senders = previewSenders(rows);
    if (!skipConfirm) {
      const go = await confirmToStart({
        title: `${words.verb}: ${label}`,
        body: `<p>${knownTotal ? `<b>${total.toLocaleString()}</b> conversations` : `<b>${rows.length}+</b> conversations`}${senders ? `, mostly from ${escapeHtml(senders)}` : ''}.</p><p class="mc-auto-note">${words.note}</p>`,
        danger: action === 'trash',
        big: total > AUTO_BIG_JOB
      });
      if (!go) return { status: 'stopped', count: 0 };
    }
    showAutoCard({ title: `${words.verb}: ${label}`, body: '<p>Selecting everything…</p>', danger: action === 'trash', buttons: [stopButton()] });

    // 1. Select-all checkbox
    const before = new Set(clickableCandidates());
    const checkbox = findSelectAllCheckbox();
    if (!checkbox) throw new AutoStuck(1, "I couldn't find Gmail's select-all box.");
    if (!(await pressAndVerify(checkbox, () => checkbox.getAttribute('aria-checked') === 'true'))) {
      throw new AutoStuck(1, "Gmail's select-all box didn't respond.");
    }

    // 2. "Select all conversations that match this search" (only when the
    //    results span more than the visible page).
    const needsAllMatching = knownTotal ? knownTotal > visibleRows().length : true;
    if (needsAllMatching) {
      const link = await autoWaitFor(() => findNewSelectAllLink(before), 2500);
      if (link) {
        const linkText = link.textContent;
        if (!(await pressAndVerify(link, () => !link.isConnected || !mcIsVisible(link) || link.textContent !== linkText))) {
          throw new AutoStuck(2, 'Gmail\'s "select all conversations" link didn\'t respond.');
        }
      } else if (knownTotal) {
        throw new AutoStuck(2, 'Gmail didn\'t offer "Select all conversations that match this search".');
      }
    }

    // 3. Archive / Delete - from here on Stop can no longer take it back.
    const button = action === 'trash'
      ? findToolbarButton(10, /^(delete|smazat|odstranit|löschen|supprimer|eliminar|elimina|verwijderen|usuń|excluir)/i)
      : findToolbarButton(7, /^(archive|archivovat|archivieren|archiver|archivar|archivia|archiveren|archiwizuj|arquivar)/i);
    if (!button) throw new AutoStuck(3, `I couldn't find Gmail's ${action === 'trash' ? 'Delete' : 'Archive'} button.`);
    mcAutoJob.staleNotices = new Set(Array.from(document.querySelectorAll('[role="alert"], [aria-live]'))
      .map((r) => (r.innerText || r.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean));
    mcAutoJob.committed = true;
    const firstRow = visibleRows()[0];
    showAutoCard({ title: `${words.verb}: ${label}`, body: `<p>${words.verb}…</p>`, danger: action === 'trash' });
    if (!(await pressAndVerify(button, () => findDialogConfirm() || mcAutoJob.toastSeen || !firstRow || !firstRow.isConnected || !visibleRows().length, 2500))) {
      throw new AutoStuck(3, `Gmail's ${action === 'trash' ? 'Delete' : 'Archive'} button didn't respond.`);
    }

    // 4. Gmail's "Confirm bulk action" box, if it appears.
    const confirmBtn = await autoWaitFor(findDialogConfirm, 2000);
    if (confirmBtn) await pressAndVerify(confirmBtn, () => !mcIsVisible(confirmBtn), 2500);

    // 5. Done once Gmail reports it (or the list empties). Very large bulk
    //    actions can take Gmail a while.
    showAutoCard({ title: `${words.verb}: ${label}`, body: '<p>Gmail is working on it…</p>', danger: action === 'trash' });
    await autoWaitFor(() => mcAutoJob.toastSeen || !visibleRows().length, 90000, 300);
    return { status: 'done', count: mcAutoJob.toastCount || total };
  }

  async function recordSweep(count) {
    const stats = await updateTidyStats((s) => {
      s.sweeps++;
      s.cleared += count || 0;
      s.lastTidyAt = Date.now();
    });
    const unlocks = [achvUnlockMilestone('first-sweep')];
    if (stats.cleared >= 500) unlocks.push(achvUnlockMilestone('declutter-500'));
    Promise.all(unlocks).then((lists) => lists.flat().forEach(queueAchievementToast)).catch(() => {});
  }

  function celebrateTidy(text) {
    pixelConfetti({ count: 100 });
    playAchievementSound();
    showAutoCard({ title: 'All tidy!', body: `<p>${text}</p>`, buttons: [{ label: 'Nice!', primary: true, onClick: endAutoJob }] });
    // Auto-dismiss only this job's card - never a newer job started since.
    const job = mcAutoJob;
    setTimeout(() => { if (mcAutoJob === job) endAutoJob(); }, 9000);
  }

  // Falls back to the manual guide (at the step it got to) - never guesses.
  function handOverToGuide(label, err) {
    endAutoJob();
    startSweep({ label, query: null, note: `${err.message} Can you take it from here?` });
  }

  async function doSweepForMe(preset, action) {
    closeCompanionDialog();
    beginAutoJob();
    try {
      const result = await runAutoSweep({ label: preset.label, query: preset.query, action });
      if (result.status === 'empty') {
        showAutoCard({ title: preset.label, body: '<p>Nothing to sweep here - already tidy!</p>', buttons: [{ label: 'OK', primary: true, onClick: endAutoJob }] });
        return;
      }
      if (result.status === 'stopped') {
        endAutoJob();
        showQuickToast('Stopped - nothing was changed.');
        return;
      }
      await recordSweep(result.count);
      celebrateTidy(`${result.count.toLocaleString()} conversation${result.count === 1 ? '' : 's'} ${ACTION_WORDS[action].done}. ${action === 'archive' ? 'They\'re still in All Mail if you need them.' : 'Bin keeps them for 30 days.'}`);
    } catch (err) {
      if (err instanceof AutoStopped) {
        endAutoJob();
        showQuickToast('Stopped - nothing was changed.');
      } else if (err instanceof AutoStuck) {
        handOverToGuide(preset.label, err);
      } else {
        endAutoJob();
        showQuickToast('Something went wrong - nothing more was changed.');
      }
    }
  }

  // Every preset back to back, one confirmation up front, empty ones skipped.
  async function doFullTidy(action) {
    closeCompanionDialog();
    beginAutoJob();
    const words = ACTION_WORDS[action];
    const { protectedCount, total: crmTotal } = await sweepProtectionSuffix();
    const go = await confirmToStart({
      title: `Full tidy: ${action === 'trash' ? 'delete' : 'archive'}`,
      body: `<p>I'll run ${SWEEP_PRESETS.length} sweeps: ${SWEEP_PRESETS.map((p) => escapeHtml(p.label.toLowerCase())).join(', ')}.</p><p class="mc-auto-note">Skipping starred, important${crmTotal ? ` and ${protectedCount} CRM contact${protectedCount === 1 ? '' : 's'}` : ''}. ${words.note}</p>`,
      danger: action === 'trash'
    });
    if (!go) {
      endAutoJob();
      showQuickToast('Stopped - nothing was changed.');
      return;
    }
    let cleared = 0;
    let ran = 0;
    for (const preset of SWEEP_PRESETS) {
      try {
        mcAutoJob.committed = false;
        mcAutoJob.toastSeen = false;
        mcAutoJob.toastCount = null;
        const result = await runAutoSweep({ label: preset.label, query: preset.query, action, skipConfirm: true });
        if (result.status === 'done') {
          cleared += result.count;
          ran++;
          await mcSleep(1500); // let Gmail settle before the next search
        }
      } catch (err) {
        if (cleared) await recordSweep(cleared);
        if (err instanceof AutoStuck) {
          handOverToGuide(preset.label, err);
        } else {
          endAutoJob();
          showQuickToast(cleared ? `Stopped after ${cleared.toLocaleString()} conversations.` : 'Stopped - nothing was changed.');
        }
        return;
      }
    }
    location.hash = '#inbox';
    if (!ran) {
      showAutoCard({ title: 'Full tidy', body: '<p>Nothing to sweep - your inbox is already tidy!</p>', buttons: [{ label: 'OK', primary: true, onClick: endAutoJob }] });
      return;
    }
    await recordSweep(cleared);
    celebrateTidy(`${cleared.toLocaleString()} conversations ${words.done} across ${ran} sweep${ran === 1 ? '' : 's'}.`);
  }

  // --- Unsubscribing for you ---
  // Opens the sender's newest email, presses Gmail's own Unsubscribe link
  // and its confirmation. Senders with only a link in the email body come
  // back as 'link' - those web pages are left for the user to finish.
  async function autoUnsubscribeOne(email) {
    mcLastThreadKey = '';
    location.hash = `#search/${encodeURIComponent(`from:${email}`)}`;
    const row = await autoWaitFor(() => visibleRows().find((r) => {
      const s = r.querySelector('span[email]');
      return s && s.getAttribute('email').toLowerCase() === email;
    }), 8000);
    if (!row) return { status: 'none' };
    const opener = row.querySelector('.y6, .bog, td.xY:not(.oZ-x3)') || row;
    const openedMessage = () => {
      const items = visibleMain() ? visibleMain().querySelectorAll('[role="listitem"]') : [];
      const last = items[items.length - 1];
      const s = last && last.querySelector('span.gD[email]');
      return s && s.getAttribute('email').toLowerCase() === email ? last : null;
    };
    if (!(await pressAndVerify(opener, openedMessage, 3000))) return { status: 'none' };
    const messageEl = openedMessage();
    const target = await autoWaitFor(() => findUnsubscribeTarget(messageEl), 2500);
    if (!target) return { status: 'none' };
    if (target.kind === 'link') return { status: 'link', href: target.href };
    if (!(await pressAndVerify(target.el, findDialogConfirm, 2500))) return { status: 'none' };
    const confirmBtn = findDialogConfirm();
    if (!(await pressAndVerify(confirmBtn, () => !mcIsVisible(confirmBtn), 2500))) return { status: 'none' };
    await markUnsubscribed(email);
    return { status: 'done' };
  }

  async function doUnsubscribeForMe(senders) {
    closeCompanionDialog();
    beginAutoJob();
    const done = [];
    const needYou = [];
    const failed = [];
    for (let i = 0; i < senders.length; i++) {
      const s = senders[i];
      const name = s.name || s.email;
      showAutoCard({ title: 'Unsubscribing', body: `<p>${i + 1} of ${senders.length}: <b>${escapeHtml(name)}</b></p><div class="mc-auto-progress"><span style="width:${Math.round((i / senders.length) * 100)}%"></span></div>`, buttons: [stopButton()] });
      try {
        const result = await autoUnsubscribeOne(s.email);
        if (result.status === 'done') done.push(s);
        else if (result.status === 'link') needYou.push({ ...s, href: result.href });
        else failed.push(s);
      } catch (err) {
        if (err instanceof AutoStopped) break;
        failed.push(s);
      }
    }
    location.hash = '#inbox';
    const names = (list) => list.map((s) => escapeHtml(s.name || s.email)).join(', ');
    const buttons = [];
    if (needYou.length) {
      buttons.push({
        label: `Open ${needYou.length} page${needYou.length === 1 ? '' : 's'}`,
        onClick: () => {
          needYou.forEach((s) => { window.open(s.href, '_blank', 'noopener'); markUnsubscribed(s.email).catch(() => {}); });
          endAutoJob();
        }
      });
    }
    const cleared = [...done, ...needYou];
    if (cleared.length) {
      buttons.push({
        label: 'Archive their old mail',
        primary: true,
        onClick: () => doSweepForMe({ label: 'Mail from unsubscribed senders', query: `from:(${cleared.map((s) => s.email).join(' OR ')})` }, 'archive')
      });
    }
    buttons.push({ label: 'Close', onClick: endAutoJob });
    if (done.length) {
      pixelConfetti({ count: 70 });
      playAchievementSound();
    }
    showAutoCard({
      title: done.length ? 'Peace and quiet' : 'Unsubscribing',
      body: `
        ${done.length ? `<p>Unsubscribed from <b>${done.length}</b>: ${names(done)}.</p>` : ''}
        ${needYou.length ? `<p>${names(needYou)} only ${needYou.length === 1 ? 'has' : 'have'} a web page to unsubscribe - open ${needYou.length === 1 ? 'it' : 'them'} to finish.</p>` : ''}
        ${failed.length ? `<p class="mc-auto-note">No unsubscribe option found for ${names(failed)}.</p>` : ''}
        ${!done.length && !needYou.length && !failed.length ? '<p>Stopped.</p>' : ''}`,
      buttons
    });
  }

  // --- Organizer "Set it up for me" ---------------------------------------
  // Imports the same filters file the Download button makes, by driving
  // Gmail's Settings > Filters > Import filters screen: the file is handed
  // to Gmail's upload box directly (DataTransfer), then "Open file",
  // "Apply new filters to existing email" and "Create filters" are pressed.
  // Same rules as sweeps - every step verified, hand over if stuck.
  const IMPORT_FILTERS_TEXT_RE = /^(import filters|importovat filtry|importovať filtre|filter importieren|importer des filtres|importar filtros|importa filtri|filters importeren|importuj filtry|importera filter|importer filtre|importér filtre|tuo suodattimia|szűrők importálása|importă filtre|filtreleri içe aktar|импортировать фильтры|імпортувати фільтри)$/i;

  function settingsRoot() {
    return visibleMain() || document.body;
  }

  function findImportFiltersLink() {
    for (const el of settingsRoot().querySelectorAll('[role="link"], a, span[tabindex], button')) {
      if (el.closest('[class*="mc-"]')) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length < 40 && IMPORT_FILTERS_TEXT_RE.test(text) && mcIsVisible(el)) return el;
    }
    return null;
  }

  function isCheckboxChecked(el) {
    return el.tagName === 'INPUT' ? el.checked : el.getAttribute('aria-checked') === 'true';
  }

  function settingsCheckboxes() {
    return Array.from(settingsRoot().querySelectorAll('input[type="checkbox"], [role="checkbox"]'))
      .filter((el) => !el.closest('[class*="mc-"]') && (mcIsVisible(el) || (el.tagName === 'INPUT' && mcIsVisible(el.parentElement))));
  }

  // The first visible button that comes after `anchor` in the page.
  function buttonAfter(anchor) {
    const candidates = Array.from(settingsRoot().querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"]'))
      .filter((b) => mcIsVisible(b) && !b.closest('[class*="mc-"]'));
    return candidates.find((b) => anchor.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) || null;
  }

  async function runOrganizerImport(xml, filterCount, applyExisting) {
    showAutoCard({ title: 'Setting up filters', body: '<p>Opening Settings → Filters…</p>' });
    location.hash = '#settings/filters';

    // 1. "Import filters"
    const importLink = await autoWaitFor(findImportFiltersLink, 12000);
    if (!importLink) throw new AutoStuck(1, 'I couldn\'t find "Import filters" on the Filters page.');
    const fileInput = await (async () => {
      if (!(await pressAndVerify(importLink, () => settingsRoot().querySelector('input[type="file"]'), 2500))) return null;
      return settingsRoot().querySelector('input[type="file"]');
    })();
    if (!fileInput) throw new AutoStuck(1, 'Gmail\'s "Import filters" didn\'t open.');

    // 2. Hand Gmail the file and press "Open file".
    showAutoCard({ title: 'Setting up filters', body: '<p>Giving Gmail the filters…</p>' });
    const dt = new DataTransfer();
    dt.items.add(new File([xml], 'mailFilters.xml', { type: 'text/xml' }));
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('input', { bubbles: true }));
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    if (!fileInput.files || fileInput.files.length !== 1) throw new AutoStuck(2, 'Gmail didn\'t accept the filters file.');
    const openBtn = buttonAfter(fileInput);
    if (!openBtn) throw new AutoStuck(2, 'I couldn\'t find Gmail\'s "Open file" button.');
    // Only checkboxes that appear after "Open file" count - Gmail may swap
    // the existing filter list (with its own checkboxes) for the import list.
    const boxesBefore = new Set(settingsCheckboxes());
    const freshBoxes = () => settingsCheckboxes().filter((b) => !boxesBefore.has(b));
    if (!(await pressAndVerify(openBtn, () => freshBoxes().length >= filterCount, 6000))) {
      throw new AutoStuck(2, 'Gmail didn\'t show the filters from the file.');
    }

    // 3. "Apply new filters to existing email" - the last new checkbox,
    //    after the list of filters being imported.
    const boxes = freshBoxes();
    const applyBox = boxes[boxes.length - 1];
    if (isCheckboxChecked(applyBox) !== applyExisting) {
      if (!(await pressAndVerify(applyBox, () => isCheckboxChecked(applyBox) === applyExisting))) {
        throw new AutoStuck(3, 'The "Apply new filters to existing email" box didn\'t respond.');
      }
    }

    // 4. "Create filters" - from here it's done.
    const createBtn = buttonAfter(applyBox);
    if (!createBtn) throw new AutoStuck(4, 'I couldn\'t find Gmail\'s "Create filters" button.');
    mcAutoJob.committed = true;
    showAutoCard({ title: 'Setting up filters', body: '<p>Creating filters…</p>' });
    if (!(await pressAndVerify(createBtn, () => !applyBox.isConnected || !mcIsVisible(applyBox), 10000))) {
      throw new AutoStuck(4, 'Gmail didn\'t confirm creating the filters.');
    }
  }

  async function doOrganizerForMe(entries, summary, applyExisting) {
    closeCompanionDialog();
    beginAutoJob();
    const go = await confirmToStart({
      title: 'Set up the organizer',
      body: `<p>I'll add <b>${entries.length} Gmail filter${entries.length === 1 ? '' : 's'}</b>:</p>
        <ul class="mc-auto-list">${summary.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
        <p class="mc-auto-note">${applyExisting ? 'Your existing mail gets sorted too - anything marked "skip inbox" leaves the inbox now. Nothing is deleted.' : 'Only new mail is sorted; existing mail stays where it is.'} Filters keep working until you remove them in Settings → Filters.</p>`,
      big: true,
      prompt: 'This changes your Gmail settings - press Go ahead to start.'
    });
    if (!go) {
      endAutoJob();
      showQuickToast('Stopped - nothing was changed.');
      return;
    }
    try {
      await runOrganizerImport(buildFiltersXml(entries), entries.length, applyExisting);
      await updateTidyStats((s) => { s.organizerSetupAt = Date.now(); s.lastTidyAt = Date.now(); });
      achvUnlockMilestone('organizer-filters').then((ids) => ids.forEach(queueAchievementToast)).catch(() => {});
      celebrateTidy(`${entries.length} filter${entries.length === 1 ? '' : 's'} created. Gmail sorts your mail from now on - even with me switched off.`);
    } catch (err) {
      if (err instanceof AutoStopped) {
        endAutoJob();
        showQuickToast('Stopped - nothing was changed.');
        return;
      }
      if (mcAutoJob && mcAutoJob.committed) {
        // "Create filters" was pressed - importing again could duplicate them.
        showAutoCard({
          title: 'Please double-check',
          body: `<p>I pressed <b>Create filters</b> but couldn't confirm it worked.</p><p class="mc-auto-note">Check the list on this page before importing again, so you don't end up with duplicates.</p>`,
          buttons: [{ label: 'OK', primary: true, onClick: endAutoJob }]
        });
        return;
      }
      // Hand over: the manual route needs the file, so offer it right here.
      showAutoCard({
        title: 'Can you finish this one?',
        body: `<p class="mc-auto-warn">${escapeHtml(err.message || 'Something went wrong.')}</p>
          <ol class="mc-auto-list">
            <li>Download the filters file (button below)</li>
            <li>On this page click <b>Import filters</b> and choose <b>mailFilters.xml</b></li>
            <li>Click <b>Open file</b>${applyExisting ? ', tick <b>Apply new filters to existing email</b>' : ''}</li>
            <li>Click <b>Create filters</b></li>
          </ol>`,
        buttons: [
          {
            label: 'Download the file',
            primary: true,
            onClick: async () => {
              const result = await downloadTextFile(buildFiltersXml(entries), 'application/xml', 'mailFilters.xml');
              showQuickToast(result && result.ok ? 'Saved mailFilters.xml to Downloads.' : 'Could not save the file.');
            }
          },
          { label: 'Close', onClick: endAutoJob }
        ]
      });
    }
  }

  // --- The "Tidy up" view --------------------------------------------------
  async function renderTidyView(body, theme, initialTab) {
    hideComposeSpotlight();
    setDialogWide(true, 'Tidy up');
    body.innerHTML = '<p class="mc-status mc-tidy-loading">Looking around your inbox…</p>';
    if (noiseCache && noiseDirty) await saveNoiseNow().catch(() => {});
    const [noise, crm, stats] = await Promise.all([getNoiseData(), getCrmData(), updateTidyStats((s) => { s.lastVisitAt = Date.now(); })]);
    if (!body.querySelector('.mc-tidy-loading')) return;

    const noisy = noisySenders(noise, crm);
    const trackingDays = stats.trackingSince ? Math.max(0, Math.floor((Date.now() - stats.trackingSince) / 86400000)) : 0;
    let tab = initialTab || (noisy.length ? 'noise' : 'sweeps');

    body.innerHTML = `
      <div class="mc-tidy">
        <div class="mc-tidy-top">
          <div class="mc-tidy-tabs">
            <button type="button" class="mc-crm-chip" data-tab="sweeps">${pixelIcon('broom', 14)}Sweeps</button>
            <button type="button" class="mc-crm-chip" data-tab="noise">${pixelIcon('trash', 14)}Noisy senders${noisy.length ? ` <span class="mc-crm-due-badge">${noisy.length}</span>` : ''}</button>
            <button type="button" class="mc-crm-chip" data-tab="organizer">${pixelIcon('clipboard', 14)}Organizer</button>
          </div>
          <p class="mc-tidy-stats">${stats.cleared.toLocaleString()} cleared · ${stats.unsubscribed} unsubscribed · ${stats.sweeps} sweep${stats.sweeps === 1 ? '' : 's'}</p>
        </div>
        <div class="mc-tidy-panel"></div>
      </div>
    `;
    const panel = body.querySelector('.mc-tidy-panel');

    const showTab = (name) => {
      tab = name;
      body.querySelectorAll('.mc-tidy-tabs .mc-crm-chip').forEach((c) => c.classList.toggle('active', c.getAttribute('data-tab') === name));
      if (name === 'sweeps') renderSweepsPanel(panel, crm);
      else if (name === 'noise') renderNoisePanel(panel, noise, crm, trackingDays, () => renderTidyView(body, theme, 'noise'));
      else renderOrganizerPanel(panel, crm, stats);
      panel.scrollTop = 0;
    };
    body.querySelectorAll('.mc-tidy-tabs .mc-crm-chip').forEach((c) => {
      c.addEventListener('click', () => { playUiClick(); showTab(c.getAttribute('data-tab')); });
    });
    showTab(tab);
  }

  function renderSweepsPanel(panel, crm) {
    const crmCount = Object.keys(crm).length;
    panel.innerHTML = `
      <p class="mc-tidy-intro">Pick a sweep and I'll do the clicking in Gmail for you - you get a ${autoCountdownSeconds()}-second countdown with a Stop button first. Prefer to press the buttons yourself? Use <b>Guide me</b>.</p>
      <p class="mc-tidy-protect">${pixelIcon('crm', 14)}Every sweep skips starred and important mail${crmCount ? ` and your ${crmCount} notebook contact${crmCount === 1 ? '' : 's'}` : ''}.</p>
      <div class="mc-fulltidy">
        <div class="mc-fulltidy-text">
          <div class="mc-sweep-card-title">${pixelIcon('broom', 16)}Full tidy</div>
          <div class="mc-sweep-card-desc">All ${SWEEP_PRESETS.length} sweeps below in one go - about a minute.</div>
        </div>
        <div class="mc-fulltidy-actions">
          <button type="button" class="mc-submit-btn mc-full-archive">Archive all for me</button>
          <button type="button" class="mc-sweep-link mc-sweep-danger mc-full-delete">or delete all</button>
        </div>
      </div>
      <div class="mc-sweep-grid">
        ${SWEEP_PRESETS.map((p) => `
          <div class="mc-sweep-card">
            <div class="mc-sweep-card-title">${escapeHtml(p.label)}</div>
            <div class="mc-sweep-card-desc">${escapeHtml(p.desc)}</div>
            <code class="mc-sweep-card-query">${escapeHtml(p.query)}</code>
            <button type="button" class="mc-submit-btn mc-sweep-go" data-id="${p.id}" data-act="archive">${pixelIcon('broom', 14)}Archive for me</button>
            <div class="mc-sweep-more">
              <button type="button" class="mc-sweep-link mc-sweep-danger" data-id="${p.id}" data-act="trash">Delete for me</button>
              <span>·</span>
              <button type="button" class="mc-sweep-link" data-id="${p.id}" data-act="guide">Guide me</button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    panel.querySelector('.mc-full-archive').addEventListener('click', () => { playUiClick(); doFullTidy('archive'); });
    panel.querySelector('.mc-full-delete').addEventListener('click', () => { playUiClick(); doFullTidy('trash'); });
    panel.querySelectorAll('.mc-sweep-card [data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        playUiClick();
        const preset = SWEEP_PRESETS.find((p) => p.id === btn.getAttribute('data-id'));
        const act = btn.getAttribute('data-act');
        if (act === 'guide') startSweep({ label: preset.label, query: preset.query });
        else doSweepForMe(preset, act);
      });
    });
  }

  function renderNoisePanel(panel, noise, crm, trackingDays, rerender) {
    if (!mcSettings.noiseTracker) {
      panel.innerHTML = `<div class="mc-crm-empty mc-tidy-empty">${pixelIcon('broom', 48)}<p>Noise tracking is switched off.</p>
        <p class="mc-crm-empty-hint">Turn on "Learn which senders I never open" in the extension's popup (Features) and I'll start spotting senders you ignore.</p></div>`;
      return;
    }
    const noisy = noisySenders(noise, crm);
    const tracked = Object.keys(noise).length;
    const learning = trackingDays < 7;
    const learningNote = learning
      ? `<p class="mc-tidy-intro">I'm still learning which senders you ignore - I've been watching your inbox for ${trackingDays === 0 ? 'less than a day' : `${trackingDays} day${trackingDays === 1 ? '' : 's'}`} (${tracked} sender${tracked === 1 ? '' : 's'} so far). It gets sharper after a week or two.</p>`
      : `<p class="mc-tidy-intro">Senders who emailed you ${NOISE_MIN_THREADS}+ times in the last ${NOISE_WINDOW_DAYS} days that you almost never open. People in your CRM are never listed.</p>`;

    if (!noisy.length) {
      panel.innerHTML = `${learningNote}
        <div class="mc-crm-empty mc-tidy-empty">${pixelIcon('broom', 48)}<p>No noisy senders${learning ? ' yet' : ''}.</p>
        <p class="mc-crm-empty-hint">${learning ? 'Keep using Gmail as normal - I only look at the inbox list, and everything stays in this browser.' : 'Your inbox is pleasantly quiet.'}</p></div>`;
      return;
    }

    panel.innerHTML = `${learningNote}
      <div class="mc-noise-bulk">
        <button type="button" class="mc-submit-btn mc-unsub-all">${pixelIcon('broom', 14)}Unsubscribe from ${noisy.length === 1 ? 'it' : `all ${noisy.length}`} for me</button>
        <span class="mc-noise-bulk-note">I'll open one email from each and press Gmail's own Unsubscribe - about 5 seconds each.</span>
      </div>
      <div class="mc-noise-list">
        ${noisy.map((s) => `
          <div class="mc-noise-row" data-email="${escapeHtml(s.email)}">
            ${renderAvatarHtml({ name: s.name, avatar: { type: 'initials' } }, s.email, 32)}
            <div class="mc-noise-who">
              <span class="mc-note-contact-name">${escapeHtml(s.name || s.email)}</span>
              <span class="mc-noise-email">${escapeHtml(s.email)}</span>
              <span class="mc-noise-meter"><span style="width:${Math.round(s.rate * 100)}%"></span></span>
              <span class="mc-noise-numbers">${s.count} emails · opened ${s.opened} (${Math.round(s.rate * 100)}%)</span>
            </div>
            <div class="mc-noise-actions">
              <button type="button" class="mc-crm-action" data-act="unsub">${pixelIcon('trash', 14)}Unsubscribe</button>
              <button type="button" class="mc-crm-chip" data-act="sweep">Sweep all</button>
              <button type="button" class="mc-crm-chip" data-act="keep">Keep</button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    panel.querySelector('.mc-unsub-all').addEventListener('click', () => {
      playUiClick();
      doUnsubscribeForMe(noisy);
    });
    panel.querySelectorAll('.mc-noise-row').forEach((row) => {
      const email = row.getAttribute('data-email');
      const s = noisy.find((x) => x.email === email);
      row.querySelector('[data-act="unsub"]').addEventListener('click', () => {
        playUiClick();
        doUnsubscribeForMe([s]);
      });
      row.querySelector('[data-act="sweep"]').addEventListener('click', () => {
        playUiClick();
        startSweep({ label: `Everything from ${s.name || email}`, query: `from:${email}` });
      });
      row.querySelector('[data-act="keep"]').addEventListener('click', async () => {
        playUiClick();
        await updateNoiseSender(email, { keep: true });
        rerender();
      });
    });
  }

  function renderOrganizerPanel(panel, crm, stats) {
    const crmCount = Object.keys(crm).length;
    const setupDate = stats && stats.organizerSetupAt
      ? new Date(stats.organizerSetupAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
      : '';
    panel.innerHTML = `
      <p class="mc-tidy-intro">Choose how Gmail should sort your mail. I'll add the filters to Gmail for you - after that Gmail keeps sorting on its own, even on your phone and even with me switched off.</p>
      <div class="mc-org-list">
        ${ORGANIZER_CATEGORIES.map((c) => {
          const disabled = c.special === 'crm' && !crmCount;
          return `
          <label class="mc-org-row ${disabled ? 'disabled' : ''}">
            <input type="checkbox" class="mc-org-on" data-id="${c.id}" ${disabled ? 'disabled' : 'checked'}>
            ${pixelIcon(c.icon, 16)}
            <span class="mc-org-text">
              <span class="mc-org-label">${escapeHtml(c.label)}${c.labelName ? ` <span class="mc-org-tag">→ ${escapeHtml(c.labelName)}</span>` : ''}</span>
              <span class="mc-org-desc">${escapeHtml(disabled ? 'Add people to your notebook first' : c.desc)}</span>
            </span>
            ${c.special ? '' : `<span class="mc-org-skip"><input type="checkbox" class="mc-org-skipinbox" data-id="${c.id}" ${c.skipDefault ? 'checked' : ''}> Skip inbox</span>`}
          </label>`;
        }).join('')}
      </div>
      <p class="mc-tidy-protect">${pixelIcon('bell', 14)}"Skip inbox" mail goes straight to its label and won't notify you. Codes, security, payment and delivery emails always stay in your inbox.</p>
      ${crmCount ? `<p class="mc-tidy-protect">${pixelIcon('crm', 14)}Mail from your ${crmCount} notebook contact${crmCount === 1 ? '' : 's'} is never filed away.</p>` : ''}
      <label class="mc-org-existing"><input type="checkbox" class="mc-org-apply" checked> Also sort the mail already in my inbox</label>
      ${setupDate ? `<p class="mc-auto-warn mc-org-dup">You set this up on ${escapeHtml(setupDate)}. Running it again adds duplicate filters - remove the old ones in <button type="button" class="mc-sweep-link mc-org-open-settings">Settings → Filters</button> first.</p>` : ''}
      <div class="mc-org-actions">
        <button type="button" class="mc-submit-btn mc-org-auto">${pixelIcon('broom', 14)}${setupDate ? 'Set it up again for me' : 'Set it up for me'}</button>
        <button type="button" class="mc-sweep-link mc-org-download">or download the file and import it yourself</button>
      </div>
      <div class="mc-org-steps" hidden>
        <h4 class="mc-crm-section-title">Now import it into Gmail</h4>
        <ol>
          <li>Open <b>Settings → Filters and Blocked Addresses</b> (button below)</li>
          <li>At the bottom, click <b>Import filters</b> and choose <b>mailFilters.xml</b> from Downloads</li>
          <li>Click <b>Open file</b>, tick <b>Apply new filters to existing email</b> to sort your old mail too</li>
          <li>Click <b>Create filters</b> - done!</li>
        </ol>
        <button type="button" class="mc-crm-action mc-org-open-settings">${pixelIcon('monitor', 14)}Open filter settings</button>
      </div>
      <p class="mc-crm-backup-status mc-org-status" hidden></p>
    `;
    panel.querySelectorAll('.mc-org-on').forEach((cb) => {
      cb.addEventListener('change', () => {
        const skip = panel.querySelector(`.mc-org-skipinbox[data-id="${cb.getAttribute('data-id')}"]`);
        if (skip) skip.disabled = !cb.checked;
      });
    });
    const status = panel.querySelector('.mc-org-status');
    const showStatus = (text, isError) => {
      status.textContent = text;
      status.classList.toggle('mc-crm-error', !!isError);
      status.hidden = false;
    };

    // What's ticked -> filter entries + a readable summary for the preview.
    const readSelection = async () => {
      const selection = {};
      const summary = [];
      panel.querySelectorAll('.mc-org-on').forEach((cb) => {
        const id = cb.getAttribute('data-id');
        const skip = panel.querySelector(`.mc-org-skipinbox[data-id="${id}"]`);
        selection[id] = { on: cb.checked, skipInbox: !!(skip && skip.checked) };
        if (!cb.checked) return;
        const cat = ORGANIZER_CATEGORIES.find((c) => c.id === id);
        summary.push(cat.special === 'crm'
          ? 'People in your notebook → starred + important'
          : `${cat.label} → "${cat.labelName}"${selection[id].skipInbox ? ' (skip inbox)' : ''}`);
      });
      return { entries: await buildOrganizerFilters(selection), summary };
    };

    panel.querySelector('.mc-org-auto').addEventListener('click', async () => {
      playUiClick();
      const { entries, summary } = await readSelection();
      if (!entries.length) {
        showStatus('Pick at least one category first.', true);
        return;
      }
      doOrganizerForMe(entries, summary, panel.querySelector('.mc-org-apply').checked);
    });

    panel.querySelector('.mc-org-download').addEventListener('click', async () => {
      playUiClick();
      const { entries } = await readSelection();
      if (!entries.length) {
        showStatus('Pick at least one category first.', true);
        return;
      }
      const result = await downloadTextFile(buildFiltersXml(entries), 'application/xml', 'mailFilters.xml');
      showStatus(result && result.ok ? `Saved mailFilters.xml (${entries.length} filter${entries.length === 1 ? '' : 's'}) to Downloads.` : (result && result.error) || 'Could not save the file.', !(result && result.ok));
      if (result && result.ok) {
        panel.querySelector('.mc-org-steps').hidden = false;
        updateTidyStats((s) => { s.lastTidyAt = Date.now(); }).catch(() => {});
        achvUnlockMilestone('organizer-filters').then((ids) => ids.forEach(queueAchievementToast)).catch(() => {});
      }
    });
    panel.querySelectorAll('.mc-org-open-settings').forEach((btn) => {
      btn.addEventListener('click', () => {
        playUiClick();
        closeCompanionDialog();
        location.hash = '#settings/filters';
      });
    });
  }

  // Auto-log sent emails for people already in the CRM. By the time Gmail's
  // "Message sent" toast shows up the compose window is gone, so the
  // recipients + subject are captured when Send is pressed (button click or
  // Ctrl/Cmd+Enter) and consumed by crmHandleMessageSent() from the toast
  // observer. Undoing the send in Gmail doesn't un-log it - it can be
  // deleted from the contact's conversation list.
  const CRM_PENDING_SEND_MAX_AGE_MS = 30000;
  let crmPendingSend = null;

  function findComposeRootFrom(node) {
    let el = node && (node.nodeType === 1 ? node : node.parentElement);
    while (el && el !== document.body) {
      if (el.querySelector && el.querySelector('input[name="subjectbox"]') && el.querySelector('[contenteditable="true"]')) return el;
      el = el.parentElement;
    }
    return null;
  }

  function captureComposeForCrm(composeRoot) {
    if (!composeRoot) return;
    const emails = Array.from(composeRoot.querySelectorAll('[data-hovercard-id][role="option"]'))
      .map((chip) => (chip.getAttribute('data-hovercard-id') || '').trim().toLowerCase())
      .filter(Boolean);
    if (!emails.length) return;
    const subjectEl = composeRoot.querySelector('input[name="subjectbox"]');
    crmPendingSend = { emails: Array.from(new Set(emails)), subject: subjectEl ? subjectEl.value.trim() : '', at: Date.now() };
  }

  function isGmailSendButton(el) {
    const btn = el && el.closest && el.closest('[role="button"]');
    if (!btn) return false;
    if (btn.classList.contains('aoO')) return true;
    const label = btn.getAttribute('data-tooltip') || btn.getAttribute('aria-label') || '';
    return /^send\b/i.test(label.replace(/[‪-‮]/g, '').trim());
  }

  document.addEventListener('click', (e) => {
    try {
      if (isGmailSendButton(e.target)) captureComposeForCrm(findComposeRootFrom(e.target));
    } catch (_) { /* never interfere with Gmail's own send */ }
  }, true);

  document.addEventListener('keydown', (e) => {
    try {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) captureComposeForCrm(findComposeRootFrom(e.target));
    } catch (_) { /* never interfere with Gmail's own send */ }
  }, true);

  async function crmHandleMessageSent() {
    await mcAccountReady;
    const pending = crmPendingSend;
    crmPendingSend = null;
    if (!pending || Date.now() - pending.at > CRM_PENDING_SEND_MAX_AGE_MS) return;
    if (!isExtensionContextValid()) return;
    const crm = await getCrmData();
    const contacts = await getContactsData();
    const followedUp = [];
    for (const email of pending.emails) {
      if (!crm[email]) continue;
      // Emailing someone counts as doing the reminders for them that are
      // due - not the later ones (a birthday next month isn't done yet).
      const doneNow = (crm[email].reminders || []).filter(crmIsDue);
      if (doneNow.length) {
        const ids = new Set(doneNow.map((r) => r.id));
        await updateCrmEntry(email, (e) => { e.reminders = (e.reminders || []).filter((r) => !ids.has(r.id)); });
        followedUp.push({ email, name: (contacts[email] && contacts[email].name) || email, reasons: doneNow.map((r) => (r.followUpReason || '').trim()) });
        achvToast(achvBumpCounter('remindersDone', doneNow.length));
      }
    }
    if (followedUp.length) {
      // Offer to keep the thread going rather than letting it silently drop
      // off the radar now that the follow-up is cleared.
      const names = followedUp.map((f) => f.name.split(/\s+/)[0]).join(', ');
      const again = (days) => async () => {
        const date = crmIsoDate(days);
        for (const f of followedUp) {
          await updateCrmEntry(f.email, (e) => { e.reminders = (e.reminders || []).concat(f.reasons.map((reason) => crmNewReminder(date, reason))); });
        }
        showQuickToast(`Next follow-up with ${names}: ${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}.`);
      };
      showActionToast(`Follow-up with ${names} done! Follow up again?`, [
        { label: 'In 3 days', onClick: again(3) },
        { label: 'In 1 week', onClick: again(7) },
        { label: 'In 2 weeks', onClick: again(14) }
      ]);
    }
  }

  // Gmail scrolls the message view inside its own inner container, not the
  // window/document - window.scrollTo is a no-op there. Walk up from the
  // message to find whichever ancestor actually owns the scrolling, so
  // captureFullMessage can scroll the right thing.
  function findScrollableAncestor(el) {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
        return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function getOpenMessageDocBounds() {
    const mainEl = document.querySelector('div[role="main"]');
    const items = Array.from(document.querySelectorAll('div[role="main"] [role="listitem"]'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    if (!items.length || !mainEl) return null;
    // Use role="main"'s own rect for the horizontal crop, not the union of the
    // listitem rows - a row can stretch full-bleed under Gmail's left sidebar
    // even though its visible text is padded away from it, which let the
    // sidebar/toolbar chrome bleed into the capture when cropped to the rows
    // instead of to the actual content landmark.
    const mainRect = mainEl.getBoundingClientRect();
    return { items, x: mainRect.left, width: mainRect.width, scrollEl: findScrollableAncestor(items[0]) };
  }

  // Some emails' HTML reserves a lot of empty space below the visible content
  // (collapsed quoted history, hidden footers, tracking spacers) - the message
  // container's own DOM height includes that even though there's nothing to
  // see there. Scan up from the bottom and drop trailing rows that are all
  // one flat color, so the screenshot ends where real content actually does.
  function trimTrailingBlankRows(ctx, width, height) {
    let data;
    try {
      data = ctx.getImageData(0, 0, width, height).data;
    } catch (e) {
      return height; // if pixel data can't be read, ship the untrimmed capture
    }
    const rowStride = width * 4;
    let lastContentRow = height - 1;
    for (let y = height - 1; y >= 0; y--) {
      const offset = y * rowStride;
      const r0 = data[offset], g0 = data[offset + 1], b0 = data[offset + 2];
      let uniform = true;
      for (let x = 0; x < width; x += 5) {
        const o = offset + x * 4;
        if (Math.abs(data[o] - r0) > 8 || Math.abs(data[o + 1] - g0) > 8 || Math.abs(data[o + 2] - b0) > 8) {
          uniform = false;
          break;
        }
      }
      if (!uniform) {
        lastContentRow = y;
        break;
      }
    }
    return Math.min(height, lastContentRow + 24); // small margin below the last real content
  }

  function stitchSegments(segments, cssX, cssWidth, cssTotalHeight) {
    return new Promise((resolve, reject) => {
      if (!segments.length) {
        reject(new Error('Nothing was captured'));
        return;
      }
      let remaining = segments.length;
      const images = new Array(segments.length);
      segments.forEach((seg, i) => {
        const img = new Image();
        img.onload = () => {
          images[i] = img;
          remaining--;
          if (remaining > 0) return;
          const scale = images[0].width / window.innerWidth;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(cssWidth * scale));
          canvas.height = Math.max(1, Math.round(cssTotalHeight * scale));
          const ctx = canvas.getContext('2d');
          // Round each segment's destination edges independently (not its
          // start position plus a separately-rounded height) so adjacent
          // segments' rounded boundaries always meet exactly - otherwise
          // sub-pixel gaps between two separately-rounded draws can leave a
          // thin unfilled (transparent) seam between segments.
          segments.forEach((s, idx) => {
            const destYStart = Math.round(s.destY * scale);
            const destYEnd = Math.round((s.destY + s.sliceHeight) * scale);
            const destHeight = destYEnd - destYStart;
            if (destHeight <= 0) return;
            ctx.drawImage(
              images[idx],
              cssX * scale, s.srcY * scale, cssWidth * scale, s.sliceHeight * scale,
              0, destYStart, cssWidth * scale, destHeight
            );
          });

          const trimmedHeight = trimTrailingBlankRows(ctx, canvas.width, canvas.height);
          if (trimmedHeight >= canvas.height) {
            resolve(canvas.toDataURL('image/png'));
            return;
          }
          const trimmed = document.createElement('canvas');
          trimmed.width = canvas.width;
          trimmed.height = trimmedHeight;
          trimmed.getContext('2d').drawImage(canvas, 0, 0);
          resolve(trimmed.toDataURL('image/png'));
        };
        img.onerror = reject;
        img.src = seg.dataUrl;
      });
    });
  }

  // Scrolls through the whole message and stitches per-viewport captures
  // together, since captureVisibleTab can only ever grab what's currently
  // on screen - a message taller than one screen needs multiple passes.
  // Re-measures the message's own viewport rect after every scroll (rather
  // than trusting a single pre-computed document-space box) since Gmail
  // scrolls the message inside its own inner pane, not the window - the
  // scrollable element found by getOpenMessageDocBounds is what actually
  // moves the content, and window.scrollY may never change at all.
  async function captureFullMessage(bounds, onProgress) {
    const { items, x, width, scrollEl } = bounds;
    const isWindowScroll = scrollEl === document.scrollingElement || scrollEl === document.documentElement;
    const viewportH = window.innerHeight;
    const originalScrollX = window.scrollX;
    const originalScrollY = window.scrollY;
    const originalInnerScrollTop = isWindowScroll ? null : scrollEl.scrollTop;

    const measure = () => {
      let top = Infinity, bottom = -Infinity;
      items.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.height === 0) return;
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      });
      return { top, bottom };
    };

    const restoreScroll = () => {
      window.scrollTo(originalScrollX, originalScrollY);
      if (!isWindowScroll) scrollEl.scrollTop = originalInnerScrollTop;
    };

    const initialRect = measure();
    // Gmail's top search bar/toolbar sits above the message and stays
    // rendered there even after scrolling the inner pane (it's sticky/fixed),
    // so it would otherwise bleed into every capture pass after the first -
    // the gap it occupies before any scrolling is a reliable stand-in for
    // its height, since nothing else lives in that space.
    const safeTop = Math.max(0, initialRect.top);
    const estimatedSegments = Math.max(1, Math.ceil((initialRect.bottom - initialRect.top) / viewportH));

    const segments = [];
    let guard = 0;
    let prevTop = null;

    while (guard < 30) {
      guard++;
      // Wait for an actual paint after scrolling, not just a fixed delay -
      // a sticky-positioned element (like Gmail's Reply/Forward bar) can
      // still be mid-repaint when captureVisibleTab fires, baking a brief
      // rendering glitch into that frame. Two rAFs guarantee at least one
      // full paint has completed; the extra setTimeout is a small buffer
      // on top of that.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise((resolve) => setTimeout(resolve, 150));
      // A message's own layout can still be settling right after a scroll
      // (a late-decoding image resizing into place, etc.), which would
      // silently shift where content actually is between this measurement
      // and the capture a moment later. Re-measure until two consecutive
      // reads agree before trusting it.
      let { top, bottom } = measure();
      for (let stabilizeTries = 0; stabilizeTries < 6; stabilizeTries++) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const next = measure();
        if (Math.abs(next.top - top) < 1 && Math.abs(next.bottom - bottom) < 1) {
          top = next.top;
          bottom = next.bottom;
          break;
        }
        top = next.top;
        bottom = next.bottom;
      }

      const visibleTop = Math.max(safeTop, top);
      const visibleBottom = Math.min(viewportH, bottom);
      if (visibleBottom <= visibleTop) break;

      const result = await safeSendMessage({ type: 'MC_CAPTURE_SCREENSHOT' });
      if (!result || !result.ok) {
        restoreScroll();
        return { ok: false, needsPermission: !!(result && result.needsPermission), error: (result && result.error) || 'Could not capture a screenshot.' };
      }

      const sliceHeight = visibleBottom - visibleTop;
      // destY is derived fresh from this pass's own measurement (distance from
      // the message's true top, `top`, to what we're capturing) rather than a
      // running sum of requested scroll amounts - the scrollable container can
      // clamp a scroll request once it's near its own limit, so the actual
      // distance moved doesn't always match what was asked for. Anchoring to
      // the live measurement keeps segments correctly tiled either way.
      const destY = visibleTop - top;
      segments.push({ dataUrl: result.dataUrl, srcY: visibleTop, destY, sliceHeight });

      onProgress && onProgress(segments.length, estimatedSegments);

      if (bottom <= viewportH) break; // the message's bottom edge is now on screen - done

      // Scroll by slightly less than this pass actually captured (not a
      // flat viewport height, and not the exact slice height either) - a
      // deliberate overlap margin. Scrolling by the exact slice height
      // means whatever content lands precisely on the safeTop boundary in
      // the next frame has no safety net: it can end up too thin a sliver
      // to render (or coincide with a transient layout hiccup right at
      // that line) and vanish from both segments. Since destY is derived
      // fresh each pass, a deliberate overlap just means the next segment
      // re-captures - and then correctly overwrites - a bit of what this
      // one already got, at no cost beyond one extra safe margin of pixels.
      const OVERLAP_MARGIN_PX = 120;
      const scrollAmount = Math.max(20, sliceHeight - OVERLAP_MARGIN_PX);
      if (isWindowScroll) {
        window.scrollTo(originalScrollX, window.scrollY + scrollAmount);
      } else {
        scrollEl.scrollTop += scrollAmount;
      }
      await new Promise((resolve) => setTimeout(resolve, 550)); // captureVisibleTab is rate-limited

      const { top: newTop } = measure();
      if (prevTop !== null && Math.abs(newTop - prevTop) < 2) break; // scrolling had no effect - stop rather than loop
      prevTop = top;
    }

    restoreScroll();

    const totalHeight = segments.length ? Math.max(...segments.map((s) => s.destY + s.sliceHeight)) : 0;
    try {
      const dataUrl = await stitchSegments(segments, x, width, totalHeight);
      return { ok: true, dataUrl };
    } catch (e) {
      return { ok: false, error: 'Could not stitch screenshot: ' + e.message };
    }
  }

  function lightenColor(hex, amount) {
    const num = parseInt(hex.replace('#', ''), 16);
    const r = (num >> 16) & 0xff;
    const g = (num >> 8) & 0xff;
    const b = num & 0xff;
    const mix = (channel) => Math.min(255, Math.round(channel + (255 - channel) * amount));
    return `#${((1 << 24) + (mix(r) << 16) + (mix(g) << 8) + mix(b)).toString(16).slice(1)}`;
  }

  function sanitizeFilename(name) {
    const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim();
    return cleaned || `mail-animal-companion-${Date.now()}`;
  }

  // Lets a corner handle (or the rect body) resize/move the crop selection
  // via pointer drag, clamped to stay within the displayed image's bounds.
  function wireCropInteractions(stage, rectEl) {
    const MIN_SIZE = 24;
    let mode = null; // 'move' | 'nw' | 'ne' | 'sw' | 'se'
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let startW = 0;
    let startH = 0;
    let stageW = 0;
    let stageH = 0;

    function beginDrag(e, dragMode) {
      mode = dragMode;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = parseFloat(rectEl.style.left) || 0;
      startTop = parseFloat(rectEl.style.top) || 0;
      startW = parseFloat(rectEl.style.width) || 0;
      startH = parseFloat(rectEl.style.height) || 0;
      const stageRect = stage.getBoundingClientRect();
      stageW = stageRect.width;
      stageH = stageRect.height;
      e.target.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    }

    rectEl.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('mc-crop-handle')) return;
      beginDrag(e, 'move');
    });
    rectEl.querySelectorAll('.mc-crop-handle').forEach((handle) => {
      const corner = handle.getAttribute('data-corner');
      handle.addEventListener('pointerdown', (e) => beginDrag(e, corner));
    });

    stage.addEventListener('pointermove', (e) => {
      if (!mode) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      let left = startLeft;
      let top = startTop;
      let width = startW;
      let height = startH;

      if (mode === 'move') {
        left = Math.max(0, Math.min(stageW - width, startLeft + dx));
        top = Math.max(0, Math.min(stageH - height, startTop + dy));
      } else {
        let right = startLeft + startW;
        let bottom = startTop + startH;
        if (mode.includes('w')) left = Math.min(right - MIN_SIZE, Math.max(0, startLeft + dx));
        if (mode.includes('e')) right = Math.max(startLeft + MIN_SIZE, Math.min(stageW, right + dx));
        if (mode.includes('n')) top = Math.min(bottom - MIN_SIZE, Math.max(0, startTop + dy));
        if (mode.includes('s')) bottom = Math.max(startTop + MIN_SIZE, Math.min(stageH, bottom + dy));
        width = right - left;
        height = bottom - top;
      }

      rectEl.style.left = left + 'px';
      rectEl.style.top = top + 'px';
      rectEl.style.width = width + 'px';
      rectEl.style.height = height + 'px';
    });
    const endDrag = () => { mode = null; };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  }

  function initCropRect(img, rectEl) {
    const w = img.clientWidth;
    const h = img.clientHeight;
    const rw = w * 0.8;
    const rh = h * 0.8;
    rectEl.style.left = ((w - rw) / 2) + 'px';
    rectEl.style.top = ((h - rh) / 2) + 'px';
    rectEl.style.width = rw + 'px';
    rectEl.style.height = rh + 'px';
  }

  function renderCroppedDataUrl(img, rectEl) {
    const scaleX = img.naturalWidth / img.clientWidth;
    const scaleY = img.naturalHeight / img.clientHeight;
    const sx = Math.round((parseFloat(rectEl.style.left) || 0) * scaleX);
    const sy = Math.round((parseFloat(rectEl.style.top) || 0) * scaleY);
    const sw = Math.round((parseFloat(rectEl.style.width) || 0) * scaleX);
    const sh = Math.round((parseFloat(rectEl.style.height) || 0) * scaleY);

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, sw);
    canvas.height = Math.max(1, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  }

  function ensureLightbox() {
    let lightbox = document.getElementById('mc-lightbox');
    if (lightbox) return lightbox;

    lightbox = document.createElement('div');
    lightbox.id = 'mc-lightbox';
    lightbox.className = 'mc-companion-dialog mc-lightbox';
    lightbox.style.display = 'none';
    lightbox.innerHTML = `
      <div class="mc-dialog-header">
        <span class="mc-dialog-name">Screenshot</span>
        <button type="button" class="mc-dialog-close">×</button>
      </div>
      <div class="mc-dialog-body mc-lightbox-body">
        <div class="mc-crop-stage">
          <img class="mc-lightbox-img" alt="Screenshot full size">
          <div class="mc-crop-overlay" hidden>
            <div class="mc-crop-rect">
              <div class="mc-crop-handle" data-corner="nw"></div>
              <div class="mc-crop-handle" data-corner="ne"></div>
              <div class="mc-crop-handle" data-corner="sw"></div>
              <div class="mc-crop-handle" data-corner="se"></div>
            </div>
          </div>
        </div>
      </div>
      <div class="mc-crop-actions" hidden>
        <button type="button" class="mc-submit-btn mc-crop-apply-btn">✓ Apply Crop</button>
        <button type="button" class="mc-discard-btn mc-crop-cancel-btn">Cancel</button>
      </div>
    `;
    document.documentElement.appendChild(lightbox);
    lightbox.querySelector('.mc-dialog-close').addEventListener('click', () => {
      playUiClick();
      lightbox.style.display = 'none';
    });
    wireCropInteractions(lightbox.querySelector('.mc-crop-stage'), lightbox.querySelector('.mc-crop-rect'));
    return lightbox;
  }

  function showLightbox(dataUrl) {
    const lightbox = ensureLightbox();
    lightbox.querySelector('.mc-crop-overlay').hidden = true;
    lightbox.querySelector('.mc-crop-actions').hidden = true;
    lightbox.querySelector('.mc-lightbox-img').src = dataUrl;
    lightbox.style.display = 'flex';
  }

  // Opens the same lightbox with a draggable/resizable crop selection over
  // the image; calls onApply(croppedDataUrl) if the user confirms the crop.
  function openCropTool(dataUrl, onApply) {
    const lightbox = ensureLightbox();
    const img = lightbox.querySelector('.mc-lightbox-img');
    const overlay = lightbox.querySelector('.mc-crop-overlay');
    const rectEl = lightbox.querySelector('.mc-crop-rect');
    const actions = lightbox.querySelector('.mc-crop-actions');

    lightbox.querySelector('.mc-dialog-name').textContent = 'Crop screenshot';
    img.src = dataUrl;
    lightbox.style.display = 'flex';
    overlay.hidden = false;
    actions.hidden = false;

    img.onload = () => {
      requestAnimationFrame(() => initCropRect(img, rectEl));
    };

    function cleanup() {
      overlay.hidden = true;
      actions.hidden = true;
      lightbox.style.display = 'none';
      lightbox.querySelector('.mc-dialog-name').textContent = 'Screenshot';
    }

    actions.querySelector('.mc-crop-apply-btn').onclick = () => {
      playUiClick();
      const croppedDataUrl = renderCroppedDataUrl(img, rectEl);
      cleanup();
      onApply(croppedDataUrl);
    };
    actions.querySelector('.mc-crop-cancel-btn').onclick = () => {
      playUiClick();
      cleanup();
    };
  }

  async function captureScreenshot(body, theme, mode) {
    let docBounds = null;
    if (mode === 'message') {
      docBounds = getOpenMessageDocBounds();
      if (!docBounds) {
        body.innerHTML = '<p class="mc-status">Open an email first, then try again.</p>';
        renderBackButton(body, theme);
        return;
      }
    }

    body.innerHTML = '<p class="mc-status">Capturing…</p>';
    renderBackButton(body, theme);
    playThemedSfx(theme.id, 'screenshot', { folder: 'sounds/screenshot', prefix: 'shutter', max: 1 });

    const dialog = body.closest('.mc-companion-dialog');
    const btn = document.getElementById('mc-companion-btn');
    const backdrop = document.getElementById('mc-companion-backdrop');
    dialog.style.display = 'none';
    btn.style.display = 'none';
    if (backdrop) backdrop.style.display = 'none';

    // A floating compose/reply popup sits on top of the page and would
    // otherwise get captured instead of (or on top of) the email underneath -
    // hide it for the duration of the capture and put it right back after.
    const composeFieldsForCapture = findComposeFields();
    const composeWindowEl = composeFieldsForCapture ? findComposeWindowEl(composeFieldsForCapture) : null;
    const prevComposeDisplay = composeWindowEl ? composeWindowEl.style.display : null;
    if (composeWindowEl) composeWindowEl.style.display = 'none';

    await new Promise((resolve) => setTimeout(resolve, 60));

    let finalResult;
    if (mode === 'message') {
      finalResult = await captureFullMessage(docBounds, (done, total) => {
        const statusEl = body.querySelector('.mc-status');
        if (statusEl && total > 1) statusEl.textContent = `Capturing… (${done}/${total})`;
      });
    } else {
      finalResult = await safeSendMessage({ type: 'MC_CAPTURE_SCREENSHOT' });
    }

    if (composeWindowEl) composeWindowEl.style.display = prevComposeDisplay;

    dialog.style.display = 'flex';
    btn.style.display = '';
    if (backdrop) backdrop.style.display = 'block';

    const statusEl = body.querySelector('.mc-status');
    if (!statusEl) return;
    if (finalResult && finalResult.needsPermission) {
      renderScreenshotPermissionView(body, theme, mode);
      return;
    }
    if (!finalResult || !finalResult.ok) {
      statusEl.textContent = (finalResult && finalResult.error) || 'Could not capture a screenshot.';
      return;
    }

    let finalDataUrl = finalResult.dataUrl;
    const defaultName = `mail-animal-companion-${Date.now()}`;

    statusEl.outerHTML = `
      <img class="mc-screenshot-preview" src="${finalDataUrl}" alt="Screenshot preview" title="Click to view full size">
      <div class="mc-save-row">
        <input type="text" class="mc-text-input mc-filename-input" value="${defaultName}" spellcheck="false">
        <span class="mc-filename-ext">.png</span>
      </div>
      <div class="mc-save-actions">
        <button type="button" class="mc-submit-btn mc-download-btn">${pixelIcon('floppy')}Save</button>
        <button type="button" class="mc-crop-btn">${pixelIcon('scissors')}Crop</button>
        <button type="button" class="mc-discard-btn">${pixelIcon('trash')}Discard</button>
      </div>
      <p class="mc-download-status"></p>
    `;
    const previewImg = body.querySelector('.mc-screenshot-preview');
    previewImg.addEventListener('click', () => {
      playUiClick();
      showLightbox(finalDataUrl);
    });
    body.querySelector('.mc-crop-btn').addEventListener('click', () => {
      playUiClick();
      openCropTool(finalDataUrl, (croppedDataUrl) => {
        finalDataUrl = croppedDataUrl;
        previewImg.src = croppedDataUrl;
      });
    });
    body.querySelector('.mc-download-btn').addEventListener('click', async () => {
      playUiClick();
      const downloadStatusEl = body.querySelector('.mc-download-status');
      const nameInput = body.querySelector('.mc-filename-input');
      const filename = sanitizeFilename(nameInput ? nameInput.value : defaultName) + '.png';
      const downloadResult = await safeSendMessage({
        type: 'MC_DOWNLOAD_IMAGE',
        dataUrl: finalDataUrl,
        filename
      });
      if (downloadResult && downloadResult.ok) achvToast(achvUnlockMilestone('say-cheese'));
      if (!downloadStatusEl) return;
      downloadStatusEl.textContent = downloadResult && downloadResult.ok
        ? `Saved as ${filename}`
        : (downloadResult && downloadResult.error) || 'Could not save the file.';
    });
    body.querySelector('.mc-discard-btn').addEventListener('click', () => {
      playUiClick();
      renderMenuView(body, theme);
    });
  }

  function renderScreenshotView(body, theme) {
    body.innerHTML = `
      <p class="mc-greeting">What should I capture?</p>
      <div class="mc-options">
        <button class="mc-option-btn" type="button" data-mode="message">${pixelIcon('document')}Just this email</button>
        <button class="mc-option-btn" type="button" data-mode="tab">${pixelIcon('monitor')}Whole tab</button>
      </div>
    `;
    renderBackButton(body, theme);
    renderChoiceList(body.querySelector('.mc-options'));
    body.querySelectorAll('.mc-option-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        playUiClick();
        const mode = btn.getAttribute('data-mode');
        const access = await safeSendMessage({ type: 'MC_HAS_SCREENSHOT_ACCESS' });
        if (access && access.ok && !access.granted) {
          renderScreenshotPermissionView(body, theme, mode);
          return;
        }
        captureScreenshot(body, theme, mode);
      });
    });
  }

  // Chrome only allows tab capture with all-sites access, which the extension
  // doesn't request at install. A content script can't ask for it itself, so
  // this opens the extension's permissions.html, where one click asks Chrome.
  function renderScreenshotPermissionView(body, theme, mode) {
    body.innerHTML = `
      <p class="mc-greeting">To take screenshots, Chrome needs to let me capture this tab. You only have to allow it once.</p>
      <div class="mc-options">
        <button class="mc-option-btn" type="button" data-act="allow">${pixelIcon('monitor')}Allow screenshots</button>
        <button class="mc-option-btn" type="button" data-act="retry">${pixelIcon('document')}I've allowed it, try again</button>
      </div>
      <p class="mc-status" hidden></p>
    `;
    renderBackButton(body, theme);
    renderChoiceList(body.querySelector('.mc-options'));
    const statusEl = body.querySelector('.mc-status');
    body.querySelector('[data-act="allow"]').addEventListener('click', async () => {
      playUiClick();
      const res = await safeSendMessage({ type: 'MC_OPEN_PERMISSION_PAGE' });
      statusEl.hidden = false;
      statusEl.textContent = res && res.ok
        ? 'A new tab opened. Click "Allow" there, then come back here.'
        : (res && res.error) || 'Could not open the permission page.';
    });
    body.querySelector('[data-act="retry"]').addEventListener('click', async () => {
      playUiClick();
      const access = await safeSendMessage({ type: 'MC_HAS_SCREENSHOT_ACCESS' });
      if (access && access.ok && access.granted) {
        captureScreenshot(body, theme, mode);
      } else {
        statusEl.hidden = false;
        statusEl.textContent = 'Not allowed yet. Click "Allow screenshots" first.';
      }
    });
  }

  const MC_BTN_POS_KEY = 'mc_btn_pos';
  // Saved as the dialog's centre { cx, cy }. The old key held a top-left
  // corner, which put the two dialog sizes in different places; it's
  // dropped on load so everyone starts from the default centre.
  const MC_DIALOG_POS_KEY = 'mc_dialog_center';
  const MC_DIALOG_OLD_POS_KEY = 'mc_dialog_pos';
  const MC_SPLASH_POS_KEY = 'mc_splash_pos';
  // Bumped to _v2 to force every existing install (including ones with a
  // stale/bad baseline from earlier dev builds) to recapture a fresh
  // baseline on next load, without needing the user to clear storage by hand.
  const MC_ZOOM_DPR_KEY = 'mc_btn_zoom_dpr_v2';
  const DRAG_THRESHOLD_PX = 5;

  // Clamps a saved/dragged {left, top} to the CURRENT viewport size. A
  // position saved at one browser zoom level (or window size) is a raw
  // pixel value - the same coordinates can land off-screen once the CSS
  // viewport changes size, leaving the button impossible to click.
  function clampToViewport(left, top, elWidth, elHeight) {
    const maxLeft = window.innerWidth - elWidth - 4;
    const maxTop = window.innerHeight - elHeight - 4;
    return {
      left: Math.max(4, Math.min(maxLeft, left)),
      top: Math.max(4, Math.min(maxTop, top))
    };
  }

  // Makes `el` draggable via pointer events. Calls onClick() if the pointer
  // barely moved (a real click), or onDragEnd(left, top) if it was dragged.
  function makeDraggable(el, onClick, onDragEnd) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    // A real <img> (the sprite frames) is natively draggable, which can
    // kick off the browser's own image drag-and-drop and swallow the
    // pointermove events this custom drag relies on - belt-and-suspenders
    // on top of the img's own draggable="false".
    el.addEventListener('dragstart', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      const rect = el.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;
      el.setPointerCapture(e.pointerId);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging || !mcDragEnabled) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) moved = true;
      if (!moved) return;
      const { left, top } = clampToViewport(origLeft + dx, origTop + dy, el.offsetWidth, el.offsetHeight);
      el.style.left = left + 'px';
      el.style.top = top + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      if (moved) {
        const rect = el.getBoundingClientRect();
        onDragEnd && onDragEnd(rect.left, rect.top);
      } else {
        onClick && onClick();
      }
    }

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  // The send/schedule celebration card isn't positioned via plain left/top -
  // it's centered by its own CSS pop animation (translate(-50%,-50%) baked
  // into every keyframe, running for the card's whole lifetime). Dragging it
  // has to fully detach it from that animation first (freezing its current
  // on-screen position via measured left/top, since the animation's transform
  // otherwise keeps overriding any inline transform/position at a higher
  // cascade priority than authored styles). That detach only happens once
  // real drag motion crosses the threshold - a plain click/hover leaves the
  // animation (and its fade-out timing) untouched.
  function makeSplashCardDraggable(card) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    card.addEventListener('pointerdown', (e) => {
      // Buttons and the mini game need their own clicks (pointer capture
      // would send the click to the card instead).
      if (e.target.closest && e.target.closest('button, input, .send-fx-game')) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      card.setPointerCapture(e.pointerId);
    });

    card.addEventListener('pointermove', (e) => {
      if (!dragging || !mcDragEnabled) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        moved = true;
        const rect = card.getBoundingClientRect();
        card.style.animation = 'none';
        card.style.opacity = '1';
        card.style.transform = 'none';
        origLeft = rect.left;
        origTop = rect.top;
      }
      const { left, top } = clampToViewport(origLeft + dx, origTop + dy, card.offsetWidth, card.offsetHeight);
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      if (moved && isExtensionContextValid()) {
        const rect = card.getBoundingClientRect();
        chrome.storage.local.set({ [MC_SPLASH_POS_KEY]: { left: rect.left, top: rect.top } });
      }
    }
    card.addEventListener('pointerup', endDrag);
    card.addEventListener('pointercancel', endDrag);
  }

  function makeDialogDraggable(dialog, handle, onDragEnd) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.mc-dialog-close, .mc-dialog-back') || !mcDragEnabled) return;
      dragging = true;
      // Measure the dialog's on-screen position BEFORE touching its
      // transform - the default centered layout (top/left: 50% plus a
      // translate(-50%,-50%) transform) renders differently from the
      // absolute left/top this switches to, so swapping the transform
      // first (as this used to) snapped the dialog down-right by half its
      // own size the instant you clicked the header, even just to open a
      // menu option, never mind actually dragging.
      const rect = dialog.getBoundingClientRect();
      origLeft = rect.left;
      origTop = rect.top;
      dialog.style.left = origLeft + 'px';
      dialog.style.top = origTop + 'px';
      dialog.style.transform = 'scale(var(--mc-zoom-fix, 1))';
      startX = e.clientX;
      startY = e.clientY;
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('mc-dragging');
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging || !mcDragEnabled) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const maxLeft = window.innerWidth - dialog.offsetWidth - 4;
      const maxTop = window.innerHeight - dialog.offsetHeight - 4;
      dialog.style.left = Math.max(4, Math.min(maxLeft, origLeft + dx)) + 'px';
      dialog.style.top = Math.max(4, Math.min(maxTop, origTop + dy)) + 'px';
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('mc-dragging');
      const left = parseFloat(dialog.style.left);
      const top = parseFloat(dialog.style.top);
      const center = { cx: left + dialog.offsetWidth / 2, cy: top + dialog.offsetHeight / 2 };
      if (isExtensionContextValid()) {
        chrome.storage.local.set({ [MC_DIALOG_POS_KEY]: center });
      }
      onDragEnd && onDragEnd(center);
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }

  // ---------------------------------------------------------------------
  // Writing coach (layer 1: companion checks - no AI, nothing leaves)
  // ---------------------------------------------------------------------
  // A mini pet chip sits in the corner of every open compose window and
  // reacts to what you've written: rule-based checks that work on any
  // computer and in any language, plus CRM-aware ones nothing else can do
  // ("you planned to send pricing - it's not mentioned yet"). Only the
  // user's own text is read: quoted replies and signatures are excluded.
  // Layer 2 (on-device AI) and layer 3 (opt-in cloud grammar) build on top.

  // Text you wrote in this compose: the editor minus quoted thread/signature.
  function ownComposeText(bodyEl) {
    const clone = bodyEl.cloneNode(true);
    clone.querySelectorAll('.gmail_quote, .gmail_signature, [data-smartmail="gmail_signature"], blockquote, .gmail_extra').forEach((el) => el.remove());
    return (clone.innerText || clone.textContent || '').replace(/ /g, ' ').trim();
  }

  const COACH_STOPWORDS = new Set(['send', 'sending', 'sent', 'email', 'mail', 'reply', 'follow', 'followup', 'check', 'about', 'with', 'that', 'this', 'from', 'have', 'will', 'your', 'them', 'they', 'their', 'some', 'more', 'again', 'call', 'back', 'update', 'want', 'need', 'them', 'into', 'over', 'what', 'when']);
  const COACH_SHARP_PHRASES = ['per my last email', 'as i said', 'as i already said', 'as previously stated', 'as stated before', 'obviously', 'you always', 'you never', 'asap', 'immediately', 'no offense', 'with all due respect', 'calm down', "i don't care", 'whatever'];
  const COACH_GREETING_RE = /^(hi|hello|hey|dear|good (morning|afternoon|evening)|greetings|hiya|ahoj|dobr[ýy] den|čau|hallo|hola|bonjour|ciao)\b/i;
  const COACH_PLACEHOLDER_RE = /\[(name|first name|last name|company|date|x+|insert[^\]]*|your name)\]|\{\{[^}]+\}\}|\bXXX+\b|\bTODO\b|\bTBD\b/i;

  const coachStem = (w) => w.slice(0, Math.max(4, w.length - 3));
  const coachSnippet = (s, words = 8) => {
    const parts = s.trim().split(/\s+/);
    return parts.slice(0, words).join(' ') + (parts.length > words ? '…' : '');
  };

  // --- Local English grammar & spelling rules (still layer 1: no AI) ------
  // High-confidence patterns with a one-click fix. Deliberately narrow:
  // each rule is something that's almost always wrong, so the pet never
  // nags about correct writing. Proper grammar checking is stage 2/3.
  const COACH_CONTRACTIONS = {
    dont: "don't", doesnt: "doesn't", didnt: "didn't", cant: "can't", couldnt: "couldn't",
    shouldnt: "shouldn't", wouldnt: "wouldn't", isnt: "isn't", wasnt: "wasn't", arent: "aren't",
    werent: "weren't", havent: "haven't", hasnt: "hasn't", hadnt: "hadn't", wont: "won't",
    im: "I'm", ive: "I've", youre: "you're", theyre: "they're", thats: "that's", whats: "what's",
    theres: "there's", heres: "here's", youve: "you've", theyve: "they've", weve: "we've"
  };
  const COACH_AN_EXCEPTIONS = /^(one|once|eu|uni|use|usu|ur|ub)/i;      // "a one-off", "a university"
  const COACH_A_EXCEPTIONS = /^(hour|honest|honou?r|heir)/i;            // "an hour"

  // Keep the original's capitalisation ("Dont" -> "Don't").
  function coachMatchCase(original, replacement) {
    if (/^I\b/.test(replacement)) return replacement;
    return /^[A-Z]/.test(original) ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
  }

  const COACH_GRAMMAR_RULES = [
    {
      re: new RegExp(`(?<![\\p{L}'’])(${Object.keys(COACH_CONTRACTIONS).join('|')})(?![\\p{L}'’])`, 'giu'),
      fix: (m) => coachMatchCase(m[1], COACH_CONTRACTIONS[m[1].toLowerCase()]),
      why: 'Missing apostrophe.'
    },
    { re: /(?<![\p{L}.'’])i(?=['’](m|ve|ll|d)\b|\s|[,.!?;:]|$)/gu, fix: () => 'I', why: '"I" is always capitalised.' },
    { re: /\b(is|are)\s+I\b/giu, fix: (m) => coachMatchCase(m[1], 'am') + ' I', why: 'With "I", use "am".' },
    { re: /\bI\s+(is|are)\b/gu, fix: () => 'I am', why: 'With "I", use "am".' },
    { re: /\bI\s+has\b/gu, fix: () => 'I have', why: 'With "I", use "have".' },
    { re: /\b(he|she|it)\s+don['’]?t\b/giu, fix: (m) => `${m[1]} doesn't`, why: 'With he/she/it, use "doesn\'t".' },
    { re: /\b(they|we|you)\s+was\b/giu, fix: (m) => `${m[1]} were`, why: `Use "were" here.` },
    { re: /\b(they|we)\s+is\b/giu, fix: (m) => `${m[1]} are`, why: 'Use "are" here.' },
    { re: /\b(could|should|would|must|might)\s+of\b/giu, fix: (m) => `${m[1]} have`, why: '"…of" here should be "…have".' },
    { re: /\balot\b/giu, fix: (m) => coachMatchCase(m[0], 'a lot'), why: '"a lot" is two words.' },
    { re: /\byour\s+welcome\b/giu, fix: (m) => coachMatchCase(m[0], "you're welcome"), why: '"you\'re" = "you are".' },
    { re: /\b(more|less|better|worse|rather|other|bigger|smaller|faster|later|earlier)\s+then\b/giu, fix: (m) => `${m[1]} than`, why: 'Comparisons use "than".' },
    {
      re: /\b(a)\s+([aeio][\p{L}]*)/giu,
      test: (m) => !COACH_AN_EXCEPTIONS.test(m[2]) && m[2] !== m[2].toUpperCase(),
      fix: (m) => `${coachMatchCase(m[1], 'an')} ${m[2]}`,
      why: 'Use "an" before a vowel sound.'
    },
    {
      re: /\b(an)\s+([bcdfgjklmnpqrstvwxz][\p{L}]*|h[\p{L}]*)/giu,
      test: (m) => !COACH_A_EXCEPTIONS.test(m[2]) && m[2] !== m[2].toUpperCase(),
      fix: (m) => `${coachMatchCase(m[1], 'a')} ${m[2]}`,
      why: 'Use "a" before a consonant sound.'
    }
  ];

  // Specific rules (e.g. "He dont" -> "He doesn't") run before the generic
  // ones (contractions, lowercase i), and any match overlapping text that's
  // already flagged is skipped, so one spot never gets two competing fixes.
  const COACH_RULE_ORDER = COACH_GRAMMAR_RULES.map((r, i) => i).sort((a, b) => (a < 2) - (b < 2) || a - b);

  function grammarFindings(text) {
    const out = [];
    const seen = new Set();
    const taken = [];
    COACH_RULE_ORDER.forEach((i) => {
      const rule = COACH_GRAMMAR_RULES[i];
      for (const m of text.matchAll(rule.re)) {
        if (rule.test && !rule.test(m)) continue;
        const start = m.index;
        const end = start + m[0].length;
        if (taken.some(([s, e]) => start < e && end > s)) continue;
        const find = m[0];
        const replacement = rule.fix(m);
        if (!replacement || replacement === find || seen.has(`${find}@${start}`)) continue;
        seen.add(`${find}@${start}`);
        taken.push([start, end]);
        // Which occurrence of this exact text it is, so Fix changes the
        // right one when the same word appears more than once.
        const nth = coachCountWord(text.slice(0, start), find);
        out.push({ id: `g${i}-${find.toLowerCase()}-${nth}`, kind: 'warn', title: `"${find}" → "${replacement}"`, detail: rule.why, fix: { find, replacement, nth } });
        if (out.length >= 8) return;
      }
    });
    // Back in reading order for the list.
    return out.sort((x, y) => text.indexOf(x.fix.find) - text.indexOf(y.fix.find));
  }

  function coachWordRe(find, flags) {
    const esc = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}'’])${esc}(?![\\p{L}'’])`, flags);
  }

  function coachCountWord(text, find) {
    return (text.match(coachWordRe(find, 'gu')) || []).length;
  }

  // Replaces the `nth` (0-based) whole-word occurrence of `find` in the
  // user's own text (never inside the quoted thread or signature).
  function replaceWordInEditable(root, find, replacement, nth = 0) {
    const re = coachWordRe(find, 'gu');
    let skip = nth;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.gmail_quote, .gmail_signature, [data-smartmail="gmail_signature"], blockquote')) continue;
      const matches = Array.from(node.nodeValue.matchAll(re));
      if (skip >= matches.length) {
        skip -= matches.length;
        continue;
      }
      const m = matches[skip];
      const range = document.createRange();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + find.length);
      range.deleteContents();
      range.insertNode(document.createTextNode(replacement));
      root.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  }

  // Returns [{ id, kind: 'warn' | 'tip' | 'good', title, detail }].
  function analyzeDraft({ text, subject, recipients, crm, contacts }) {
    const findings = [];
    const lower = `${subject}\n${text}`.toLowerCase();
    const words = text.split(/\s+/).filter(Boolean);

    // CRM-aware: planned follow-ups and stage heads-ups.
    recipients.forEach((email) => {
      const entry = crm[email];
      if (!entry) return;
      const name = ((contacts[email] && contacts[email].name) || email).split(/\s+/)[0];
      crmSortedReminders(entry).forEach((rem) => {
        const reason = (rem.followUpReason || '').trim();
        if (!reason) return;
        const keys = (reason.toLowerCase().match(/[\p{L}\d]{4,}/gu) || []).filter((k) => !COACH_STOPWORDS.has(k));
        if (keys.length) {
          const covered = keys.some((k) => lower.includes(coachStem(k)));
          findings.push(covered
            ? { id: `crm-covered-${email}-${rem.id}`, kind: 'good', title: `Covers your follow-up with ${name}`, detail: `"${reason}"` }
            : { id: `crm-missing-${email}-${rem.id}`, kind: 'warn', title: `You planned to: "${reason}"`, detail: `That's not mentioned yet in this email to ${name}.` });
        }
      });
    });

    if (!words.length) return findings;

    findings.push(...grammarFindings(text));

    const placeholder = text.match(COACH_PLACEHOLDER_RE) || subject.match(COACH_PLACEHOLDER_RE);
    if (placeholder) {
      findings.push({ id: 'placeholder', kind: 'warn', title: `Leftover placeholder: "${placeholder[0]}"`, detail: 'Fill it in or remove it before sending.' });
    }

    const repeated = text.match(/\b([\p{L}]{2,})\s+\1\b/iu);
    if (repeated) {
      findings.push({ id: `repeat-${repeated[0].toLowerCase()}`, kind: 'warn', title: `Repeated word: "${repeated[0]}"`, detail: 'Probably a typo.' });
    }

    const sharp = COACH_SHARP_PHRASES.find((p) => new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text));
    if (sharp) {
      findings.push({ id: `sharp-${sharp}`, kind: 'warn', title: `May sound sharp: "${sharp}"`, detail: 'Fine with friends - with others, a softer phrasing lands better.' });
    }
    const caps = words.filter((w) => /^[A-Z]{4,}[!?.,]*$/.test(w) && w.replace(/[!?.,]/g, '') !== 'ASAP');
    if (caps.length >= 2) {
      findings.push({ id: 'caps', kind: 'warn', title: 'Lots of CAPITALS', detail: `"${caps.slice(0, 3).join(' ')}" can read as shouting.` });
    }
    if (/!{2,}/.test(text)) {
      findings.push({ id: 'bangs', kind: 'tip', title: 'Several "!!" in a row', detail: 'One is usually enough.' });
    }

    const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
    const longest = sentences.reduce((a, s) => (s.split(/\s+/).length > (a ? a.split(/\s+/).length : 0) ? s : a), '');
    const longestCount = longest ? longest.split(/\s+/).length : 0;
    if (longestCount > 35) {
      findings.push({ id: 'long-sentence', kind: 'tip', title: `A ${longestCount}-word sentence`, detail: `"${coachSnippet(longest)}" - splitting it makes it easier to read.` });
    }

    const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
    if (words.length > 25 && !/^(re|aw|odp|fwd?):/i.test(subject.trim()) && !COACH_GREETING_RE.test(firstLine)) {
      findings.push({ id: 'greeting', kind: 'tip', title: 'No greeting', detail: 'A quick "Hi …," makes a new email feel friendlier.' });
    }
    if (words.length > 250) {
      findings.push({ id: 'length', kind: 'tip', title: `Long email (${words.length} words)`, detail: 'A one-line summary at the top helps busy readers.' });
    }
    return findings;
  }

  // --- On-device AI availability (for layer 2) ---------------------------
  // Only *asks* Chrome whether its built-in models are usable here; never
  // triggers a download (that needs create() + a user gesture). Each probe
  // names the language it would use (English) - Chrome warns otherwise.
  async function getOnDeviceAiStatus() {
    const probe = async (name, options) => {
      const api = globalThis[name];
      if (!api || typeof api.availability !== 'function') return 'missing';
      try { return await api.availability(options); } catch (_) { return 'error'; }
    };
    return {
      prompt: await probe('LanguageModel', { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }),
      proofreader: await probe('Proofreader', { expectedInputLanguages: ['en'] }),
      rewriter: await probe('Rewriter', { expectedInputLanguages: ['en'], outputLanguage: 'en' })
    };
  }

  function describeAiStatus(status) {
    const best = ['available', 'downloadable', 'downloading'].find((s) => Object.values(status).includes(s));
    if (best === 'available') return { ok: true, text: 'On-device AI is ready on this computer - smarter grammar and tone checks can run privately here.' };
    if (best === 'downloadable' || best === 'downloading') return { ok: true, text: 'On-device AI is supported here; Chrome would download its model (a few GB) the first time it\'s used.' };
    if (Object.values(status).every((s) => s === 'missing')) return { ok: false, text: 'This Chrome doesn\'t offer on-device AI to extensions - companion checks still work.' };
    return { ok: false, text: 'On-device AI isn\'t available on this computer - companion checks still work.' };
  }

  // --- The chip + popover -------------------------------------------------
  let mcScheduleWritingCoach = () => {};

  // The coach is a *tool*, not a second pet: a pixel pill ("✎ 2 fixes ▾")
  // in each compose window's title bar that drops down the breakdown. The
  // one pet stays the bubble - onComposeRects lets it step to the left of
  // compose windows instead of covering their toolbar, and onCelebrate
  // lets it react when a draft covers a planned follow-up.
  function initWritingCoach({ getTheme, isDialogOpen, openWritingView, onComposeRects, onCelebrate }) {
    const coaches = new Map(); // compose root -> { chip, bodyEl, findings, dismissed, timer, key }
    let cache = { crm: {}, contacts: {} };
    let openFor = null;
    const popover = document.createElement('div');
    popover.className = 'mc-coach-popover';
    popover.hidden = true;
    document.documentElement.appendChild(popover);

    async function reload() {
      if (!isExtensionContextValid()) return;
      const [crm, contacts] = await Promise.all([getCrmData(), getContactsData()]);
      cache = { crm, contacts };
      coaches.forEach((c, root) => analyze(root));
    }

    function visibleFindings(c) {
      return c.findings.filter((f) => !c.dismissed.has(f.id));
    }

    function paintChip(c) {
      const shown = visibleFindings(c);
      const warns = shown.filter((f) => f.kind === 'warn').length;
      const tips = shown.filter((f) => f.kind === 'tip').length;
      const goods = shown.filter((f) => f.kind === 'good').length;
      const count = warns + tips;
      c.chip.dataset.level = warns ? 'warn' : tips ? 'tip' : 'ok';
      const label = warns ? `${warns} fix${warns === 1 ? '' : 'es'}` : tips ? `${tips} tip${tips === 1 ? '' : 's'}` : '✓';
      c.chip.title = count ? `Writing check: ${count} thing${count === 1 ? '' : 's'} to look at` : 'Writing check: nothing flagged';
      c.chip.innerHTML = `${pixelIcon('pencil', 12)}<span class="mc-coach-label">${label}</span><span class="mc-coach-caret">▾</span>`;
      // The pet (bubble) reacts once when a draft newly covers a promise.
      if (goods > (c.lastGoods || 0)) onCelebrate();
      c.lastGoods = goods;
      if (openFor === c) renderPopover(c);
    }

    function renderPopover(c) {
      const shown = visibleFindings(c);
      const order = { warn: 0, tip: 1, good: 2 };
      shown.sort((a, b) => order[a.kind] - order[b.kind]);
      popover.innerHTML = `
        <div class="mc-coach-head">${pixelIcon('pencil', 14)}<span>Writing check</span><button type="button" class="mc-coach-close" title="Close">×</button></div>
        ${shown.length ? `<ul class="mc-coach-list">${shown.map((f) => `
          <li class="mc-coach-item mc-coach-${f.kind}" data-id="${escapeHtml(f.id)}">
            <span class="mc-coach-dot"></span>
            <span class="mc-coach-text"><b>${escapeHtml(f.title)}</b><span>${escapeHtml(f.detail)}</span></span>
            <span class="mc-coach-actions">
              ${f.fix ? '<button type="button" class="mc-coach-fix">Fix</button>' : ''}
              ${f.kind === 'good' ? '' : '<button type="button" class="mc-coach-ignore" title="Ignore">Ignore</button>'}
            </span>
          </li>`).join('')}</ul>`
          : '<p class="mc-coach-empty">Looking good - nothing to flag.</p>'}
        <div class="mc-coach-foot">
          <button type="button" class="mc-sweep-link mc-coach-more">More checks…</button>
        </div>
      `;
      popover.querySelector('.mc-coach-close').addEventListener('click', closePopover);
      popover.querySelectorAll('.mc-coach-ignore').forEach((btn) => {
        btn.addEventListener('click', () => {
          playUiClick();
          c.dismissed.add(btn.closest('.mc-coach-item').getAttribute('data-id'));
          paintChip(c);
        });
      });
      popover.querySelectorAll('.mc-coach-fix').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.closest('.mc-coach-item').getAttribute('data-id');
          const f = c.findings.find((x) => x.id === id);
          if (!f || !f.fix) return;
          playUiClick();
          if (!replaceWordInEditable(c.bodyEl, f.fix.find, f.fix.replacement, f.fix.nth)) c.dismissed.add(id);
          clearTimeout(c.timer);
          analyze(c.root);
        });
      });
      popover.querySelector('.mc-coach-more').addEventListener('click', () => {
        playUiClick();
        closePopover();
        openWritingView();
      });
      placePopover(c);
    }

    function placePopover(c) {
      if (popover.hidden) return;
      const r = c.chip.getBoundingClientRect();
      const w = popover.offsetWidth;
      const h = popover.offsetHeight;
      popover.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
      // Drop down below the pill; flip above only if there's no room.
      const below = r.bottom + 6;
      popover.style.top = (below + h <= window.innerHeight - 8 ? below : Math.max(8, r.top - h - 6)) + 'px';
    }

    function closePopover() {
      popover.hidden = true;
      openFor = null;
    }

    function analyze(root) {
      const c = coaches.get(root);
      if (!c || !c.bodyEl.isConnected) return;
      const subjectEl = root.querySelector('input[name="subjectbox"]');
      const recipients = Array.from(new Set(Array.from(root.querySelectorAll('[data-hovercard-id][role="option"]'))
        .map((chip) => (chip.getAttribute('data-hovercard-id') || '').trim().toLowerCase()).filter(Boolean)));
      c.findings = analyzeDraft({ text: ownComposeText(c.bodyEl), subject: subjectEl ? subjectEl.value : '', recipients, crm: cache.crm, contacts: cache.contacts });
      c.recipientsKey = recipients.join(',');
      paintChip(c);
    }

    function attach(root, bodyEl) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'mc-coach-chip';
      document.documentElement.appendChild(chip);
      const c = { root, chip, bodyEl, findings: [], dismissed: new Set(), timer: null, recipientsKey: '' };
      coaches.set(root, c);
      const debounced = () => {
        clearTimeout(c.timer);
        c.timer = setTimeout(() => analyze(root), 700);
      };
      bodyEl.addEventListener('input', debounced);
      const subjectEl = root.querySelector('input[name="subjectbox"]');
      if (subjectEl) subjectEl.addEventListener('input', debounced);
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        playUiClick();
        if (openFor === c) {
          closePopover();
          return;
        }
        openFor = c;
        popover.hidden = false;
        renderPopover(c);
      });
      analyze(root);
    }

    function update() {
      if (!isExtensionContextValid()) return;
      const enabled = mcSettings.writingCoach && !isDialogOpen();
      const live = new Set();
      if (enabled) {
        document.querySelectorAll('input[name="subjectbox"]').forEach((subject) => {
          const root = findComposeRootFrom(subject);
          const bodyEl = root && (root.querySelector('[contenteditable="true"][role="textbox"], [g_editable="true"]') || root.querySelector('[contenteditable="true"]'));
          if (!root || !bodyEl) return;
          live.add(root);
          if (!coaches.has(root)) attach(root, bodyEl);
        });
      }
      coaches.forEach((c, root) => {
        if (!live.has(root) || !c.bodyEl.isConnected) {
          clearTimeout(c.timer);
          c.chip.remove();
          if (openFor === c) closePopover();
          coaches.delete(root);
          return;
        }
        // Recipients changed (chips added/removed) -> re-check.
        const key = Array.from(new Set(Array.from(root.querySelectorAll('[data-hovercard-id][role="option"]'))
          .map((chip) => (chip.getAttribute('data-hovercard-id') || '').trim().toLowerCase()).filter(Boolean))).join(',');
        if (key !== c.recipientsKey) analyze(root);
        const r = c.bodyEl.getBoundingClientRect();
        const editorVisible = r.width > 60 && r.height > 30;
        c.chip.hidden = !editorVisible;
        if (!editorVisible) return;
        // Anchored by its right edge, so when the label grows ("✓" ->
        // "2 fixes") the pill extends leftwards, never into Gmail's icons.
        const ph = c.chip.offsetHeight || 22;
        const bar = composeTitleBar(c.bodyEl);
        const rightEdge = bar ? bar.iconsLeft - 10 : Math.min(r.right, window.innerWidth) - 8;
        c.chip.style.left = 'auto';
        c.chip.style.right = (document.documentElement.clientWidth - rightEdge) + 'px';
        c.chip.style.top = (bar ? bar.rect.top + (bar.rect.height - ph) / 2 : Math.max(r.top, 0) + 6) + 'px';
        if (openFor === c) placePopover(c);
      });
      // Every popup compose window, so the bubble can step out of their way.
      const rects = [];
      document.querySelectorAll('input[name="subjectbox"]').forEach((subject) => {
        const root = findComposeRootFrom(subject);
        const bodyEl = root && root.querySelector('[contenteditable="true"]');
        const win = bodyEl && findComposeWindowEl({ bodyEl });
        if (win && win.getAttribute('role') === 'dialog') {
          const wr = win.getBoundingClientRect();
          if (wr.width > 50 && wr.height > 30) rects.push(wr);
        }
      });
      onComposeRects(rects);
    }

    // A popup compose window's title bar ("New Message" + minimise/expand/
    // close), found by shape - the full-width strip at the window's top -
    // so it works in any Gmail language. Returns the bar's rect and where
    // Gmail's own icons start, or null (inline replies have no title bar).
    function composeTitleBar(bodyEl) {
      const win = findComposeWindowEl({ bodyEl });
      if (!win || win.getAttribute('role') !== 'dialog') return null;
      const wr = win.getBoundingClientRect();
      let el = document.elementsFromPoint(wr.left + 24, wr.top + 12).find((x) => win.contains(x) && !x.closest('[class*="mc-"]'));
      if (!el) return null;
      while (el.parentElement && win.contains(el.parentElement) && el.parentElement.getBoundingClientRect().height <= 60) el = el.parentElement;
      const rect = el.getBoundingClientRect();
      if (rect.height < 24 || rect.height > 60 || rect.width < wr.width * 0.7 || Math.abs(rect.top - wr.top) > 6) return null;
      const icons = Array.from(el.querySelectorAll('img, button, [role="button"]'))
        .map((x) => x.getBoundingClientRect())
        .filter((ir) => ir.width > 0 && ir.left > rect.left + rect.width / 2);
      return { rect, iconsLeft: icons.length ? Math.min(...icons.map((ir) => ir.left)) : rect.right - 110 };
    }

    let throttle = null;
    function schedule() {
      if (throttle) return;
      throttle = setTimeout(() => {
        throttle = null;
        update();
      }, 300);
    }

    document.addEventListener('mousedown', (e) => {
      if (!popover.hidden && !popover.contains(e.target) && !(openFor && openFor.chip.contains(e.target))) closePopover();
    }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !popover.hidden) closePopover(); });
    window.addEventListener('resize', schedule);
    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    mcScheduleWritingCoach = schedule;
    mcSettingsListeners.push(schedule);
    reload().catch(() => {});
    schedule();
    return { reload, update: schedule, analyzeFirstCompose: () => {
      const [root] = coaches.keys();
      if (!root) return null;
      analyze(root);
      return visibleFindings(coaches.get(root));
    } };
  }

  // --- "Writing check" view in the companion dialog -------------------------
  // Same companion checks for the open compose, what this computer can do
  // with on-device AI, and the opt-in cloud grammar check (LanguageTool):
  // the old feature, now behind an explicit consent because it sends the
  // email text to LanguageTool's servers.
  async function renderWritingView(body, theme) {
    hideComposeSpotlight();
    setDialogWide(false);
    body.innerHTML = '<p class="mc-status">Reading your draft…</p>';
    renderBackButton(body, theme);
    const statusEl = body.querySelector('.mc-status');

    const fields = findComposeFields();
    let findings = null;
    if (fields) {
      const root = findComposeRootFrom(fields.bodyEl);
      const recipients = root ? Array.from(new Set(Array.from(root.querySelectorAll('[data-hovercard-id][role="option"]'))
        .map((chip) => (chip.getAttribute('data-hovercard-id') || '').trim().toLowerCase()).filter(Boolean))) : [];
      const [crm, contacts] = await Promise.all([getCrmData(), getContactsData()]);
      findings = analyzeDraft({ text: ownComposeText(fields.bodyEl), subject: fields.subject || '', recipients, crm, contacts });
    }
    const ai = describeAiStatus(await getOnDeviceAiStatus());
    const { [MC_SETTINGS_KEY]: saved } = await chrome.storage.sync.get({ [MC_SETTINGS_KEY]: {} });
    const consented = !!(saved && saved.cloudGrammarConsent);
    if (!body.contains(statusEl)) return;

    const order = { warn: 0, tip: 1, good: 2 };
    statusEl.outerHTML = `
      <div class="mc-writing">
        ${!fields
          ? '<p class="mc-status">Open a compose window and I\'ll check your draft as you write - look for me in its corner.</p>'
          : findings.length
            ? `<ul class="mc-coach-list">${findings.sort((a, b) => order[a.kind] - order[b.kind]).map((f) => `
                <li class="mc-coach-item mc-coach-${f.kind}"><span class="mc-coach-dot"></span><span class="mc-coach-text"><b>${escapeHtml(f.title)}</b><span>${escapeHtml(f.detail)}</span></span></li>`).join('')}</ul>`
            : '<p class="mc-coach-empty">Your draft looks good - nothing to flag.</p>'}
        <p class="mc-writing-ai ${ai.ok ? 'ok' : ''}">${pixelIcon('monitor', 14)}${escapeHtml(ai.text)}</p>
        <div class="mc-writing-cloud">
          <button type="button" class="mc-crm-action mc-writing-lt">${pixelIcon('magnifier', 14)}Full grammar check (LanguageTool)</button>
          <div class="mc-writing-consent" hidden>
            <p><b>This sends your email's text to LanguageTool's servers</b> to check it. Your recipients and CRM data are not sent. Fine for personal mail - avoid it for confidential or work email.</p>
            <div class="mc-note-compose-actions">
              <button type="button" class="mc-submit-btn mc-writing-allow">Allow and check</button>
              <button type="button" class="mc-discard-btn mc-writing-deny">Cancel</button>
            </div>
          </div>
        </div>
      </div>
    `;
    const consentEl = body.querySelector('.mc-writing-consent');
    body.querySelector('.mc-writing-lt').addEventListener('click', () => {
      playUiClick();
      if (consented) renderEmailHelpView(body, theme);
      else consentEl.hidden = false;
    });
    body.querySelector('.mc-writing-deny').addEventListener('click', () => { playUiClick(); consentEl.hidden = true; });
    body.querySelector('.mc-writing-allow').addEventListener('click', async () => {
      playUiClick();
      const { [MC_SETTINGS_KEY]: current } = await chrome.storage.sync.get({ [MC_SETTINGS_KEY]: {} });
      await chrome.storage.sync.set({ [MC_SETTINGS_KEY]: { ...MC_SETTINGS_DEFAULTS, ...current, cloudGrammarConsent: true } });
      renderEmailHelpView(body, theme);
    });
  }

  // ---------------------------------------------------------------------
  // Per-account data
  // ---------------------------------------------------------------------
  // Several Gmail accounts can be open in one browser (/mail/u/0, /mail/u/1)
  // and chrome.storage is shared by all of them, so the CRM, notes, noise
  // tracker and tidy stats are stored under keys suffixed with the
  // signed-in address ("mc_crm::me@gmail.com"). Settings, positions, theme
  // and achievements stay shared - they belong to the person, not the inbox.
  const MC_ACCOUNT_SCOPED_BASES = ['mc_notes', 'mc_contacts', 'mc_crm', 'mc_noise', 'mc_tidy_stats'];
  let mcAccount = '';
  // Anything that can fire before initCompanion() has resolved the account
  // (a right-click note, a send toast) awaits this first.
  let mcAccountReadyResolve;
  const mcAccountReady = new Promise((resolve) => { mcAccountReadyResolve = resolve; });

  function detectAccountEmail() {
    const fromTitle = getOwnEmail();
    if (fromTitle) return fromTitle;
    // Fallback: the account button in Gmail's top bar ("Google Account: Name (me@x.com)").
    for (const el of document.querySelectorAll('a[aria-label*="@"], [role="button"][aria-label*="@"]')) {
      const m = (el.getAttribute('aria-label') || '').match(/[^\s()<>]+@[^\s()<>]+\.[a-z]{2,}/i);
      if (m) return m[0].toLowerCase();
    }
    return '';
  }

  async function resolveAccountScope() {
    for (let i = 0; i < 40 && !mcAccount; i++) {
      mcAccount = detectAccountEmail();
      if (!mcAccount) await new Promise((r) => setTimeout(r, 250));
    }
    if (!mcAccount) mcAccount = 'unknown';
    const scoped = (base) => `${base}::${mcAccount}`;
    NOTES_STORAGE_KEY = scoped('mc_notes');
    CONTACTS_STORAGE_KEY = scoped('mc_contacts');
    CRM_STORAGE_KEY = scoped('mc_crm');
    FOLDERS_STORAGE_KEY = scoped('mc_folders');
    FILES_STORAGE_KEY = scoped('mc_files');
    NOISE_STORAGE_KEY = scoped('mc_noise');
    TIDY_STATS_KEY = scoped('mc_tidy_stats');
    await migrateUnscopedData(scoped).catch(() => {});
    mcAccountReadyResolve();
  }

  // Data saved before accounts were separated has no owner recorded. It's
  // handed to the default account (/mail/u/0) - the one it almost always
  // came from - the first time that account loads, without overwriting
  // anything already scoped to it.
  async function migrateUnscopedData(scoped) {
    const index = (location.pathname.match(/\/mail\/u\/(\d+)\//) || [null, '0'])[1];
    if (index !== '0') return;
    // Only keys with real values count (never trust key presence alone), and
    // the old copies are removed only after the new ones are written.
    const legacy = await chrome.storage.local.get(MC_ACCOUNT_SCOPED_BASES);
    const present = Object.keys(legacy).filter((base) => legacy[base] !== undefined && legacy[base] !== null);
    if (!present.length) return;
    const already = await chrome.storage.local.get(present.map(scoped));
    const moves = {};
    present.forEach((base) => {
      if (already[scoped(base)] === undefined || already[scoped(base)] === null) moves[scoped(base)] = legacy[base];
    });
    if (Object.keys(moves).length) await chrome.storage.local.set(moves);
    await chrome.storage.local.remove(present);
  }

  async function initCompanion() {
    await resolveAccountScope();
    initNotebookSync();
    const btn = document.createElement('div');
    btn.id = 'mc-companion-btn';
    btn.className = 'mc-companion-btn';
    btn.innerHTML = '<div class="mc-companion-btn-inner"></div><span class="mc-zzz">💤</span><span class="mc-reaction"></span><span class="mc-btn-badge" hidden></span>';
    const btnInner = btn.querySelector('.mc-companion-btn-inner');
    const reactionEl = btn.querySelector('.mc-reaction');
    reactionEl.addEventListener('animationend', () => reactionEl.classList.remove('mc-reaction-show'));

    const backdrop = document.createElement('div');
    backdrop.id = 'mc-companion-backdrop';
    backdrop.className = 'mc-companion-backdrop';
    backdrop.style.display = 'none';

    const dialog = document.createElement('div');
    dialog.id = 'mc-companion-dialog';
    dialog.className = 'mc-companion-dialog';
    dialog.style.display = 'none';
    dialog.innerHTML = `
      <div class="mc-dialog-header">
        <div class="mc-dialog-title">
          <button type="button" class="mc-dialog-back" title="Back to menu" hidden>◀</button>
          <span class="mc-dialog-name"></span>
          <span class="mc-dialog-crumb" hidden>Contacts &amp; notes</span>
        </div>
        <button type="button" class="mc-dialog-close">×</button>
      </div>
      <div class="mc-dialog-body"></div>
    `;

    document.documentElement.appendChild(backdrop);
    document.documentElement.appendChild(btn);
    document.documentElement.appendChild(dialog);

    mcDialogEl = dialog;
    makeDialogDraggable(dialog, dialog.querySelector('.mc-dialog-header'), (center) => {
      mcDialogPos = center;
      positionDialogForOpen(); // back to centre-anchored at the same spot
    });

    const { [MC_BTN_POS_KEY]: savedPos } = await chrome.storage.local.get({ [MC_BTN_POS_KEY]: null });
    if (mcDragEnabled && savedPos) {
      const { left, top } = clampToViewport(savedPos.left, savedPos.top, btn.offsetWidth || 56, btn.offsetHeight || 56);
      btn.style.left = left + 'px';
      btn.style.top = top + 'px';
      btn.style.right = 'auto';
      btn.style.bottom = 'auto';
    }

    // Cached (rather than re-read from storage on every open) so opening the
    // dialog can position it synchronously - an async read there would let
    // the dialog paint once at the default centered spot before jumping to
    // the saved one.
    const { [MC_DIALOG_POS_KEY]: savedDialogPos } = await chrome.storage.local.get({ [MC_DIALOG_POS_KEY]: null });
    mcDialogPos = savedDialogPos && Number.isFinite(savedDialogPos.cx) && Number.isFinite(savedDialogPos.cy) ? savedDialogPos : null;
    chrome.storage.local.remove(MC_DIALOG_OLD_POS_KEY).catch(() => {});

    // Chrome's page zoom scales devicePixelRatio right along with
    // everything else on the page, which otherwise makes the bubble (and
    // its dialog) grow or shrink whenever the user zooms in or out. The
    // devicePixelRatio seen the first time the bubble ever loads is stored
    // as a baseline; --mc-zoom-fix then counters any later deviation from
    // it so both keep a constant physical size. It's set on the <html>
    // element rather than on btn/dialog directly so both inherit the same
    // value (consumed by the idle/sleep keyframes and the dialog's own
    // transform in content.css, since a CSS animation's own transform
    // would otherwise clobber a scale set directly on the element).
    let baselineDpr = window.devicePixelRatio;
    const { [MC_ZOOM_DPR_KEY]: storedDpr } = await chrome.storage.local.get({ [MC_ZOOM_DPR_KEY]: null });
    if (storedDpr) {
      baselineDpr = storedDpr;
    } else {
      chrome.storage.local.set({ [MC_ZOOM_DPR_KEY]: baselineDpr });
    }
    function applyZoomFix() {
      document.documentElement.style.setProperty('--mc-zoom-fix', baselineDpr / window.devicePixelRatio);
    }
    applyZoomFix();

    // Re-clamp on zoom/resize too, not just on load - the button can already
    // be positioned when the viewport changes size, not only stale from a
    // previous session.
    window.addEventListener('resize', () => {
      applyZoomFix();
      if (btn.style.right === 'auto') {
        const { left, top } = clampToViewport(
          parseFloat(btn.style.left) || 0,
          parseFloat(btn.style.top) || 0,
          btn.offsetWidth,
          btn.offsetHeight
        );
        btn.style.left = left + 'px';
        btn.style.top = top + 'px';
      }
    });

    let spriteController = null;
    let wanderer = null; // set by initWanderingPet below

    async function refreshTheme() {
      const theme = await getCurrentTheme();
      if (wanderer) wanderer.abort();
      if (spriteController) spriteController.destroy();
      btn.dataset.theme = theme.id;
      btnInner.innerHTML = buildSplashMarkup(theme, { set: 'bubble' });
      spriteController = initSpriteBehavior(btnInner);
      if (spriteController && btn.classList.contains('sleeping')) spriteController.setSleeping(true);
      btn.style.setProperty('--mc-btn-color-a', theme.accentColor);
      btn.style.setProperty('--mc-btn-color-b', lightenColor(theme.accentColor, 0.45));
      dialog.style.setProperty('--mc-accent', theme.accentColor);
      dialog.style.setProperty('--mc-accent-text', getContrastTextColor(theme.accentColor));
      dialog.querySelector('.mc-dialog-name').textContent = theme.characterName;
      return theme;
    }

    let currentTheme = await refreshTheme();

    function openCrmFor(email) {
      if (wanderer) wanderer.abort();
      if (dialog.style.display === 'none') {
        wakeUp();
        dialog.style.display = 'flex';
        backdrop.style.display = 'block';
      }
      renderNotebookView(dialog.querySelector('.mc-dialog-body'), currentTheme, email);
      positionDialogForOpen();
      contextCard.update();
    }
    mcOpenNotebook = openCrmFor;
    mcCloseDialogQuietly = closeDialog;

    initNoiseTracker().catch(() => {});

    const contextCard = initContextCard({
      getTheme: () => currentTheme,
      openCrm: (email) => openCrmFor(email),
      isDialogOpen: () => dialog.style.display !== 'none'
    });

    const writingCoach = initWritingCoach({
      getTheme: () => currentTheme,
      isDialogOpen: () => dialog.style.display !== 'none',
      // Step left of any compose window the bubble would otherwise cover
      // (it docks bottom-right, right where Gmail's compose toolbar is).
      onComposeRects: (rects) => {
        if (wanderer) wanderer.setComposeOpen(rects.length > 0);
        const prev = parseFloat(btn.style.getPropertyValue('--mc-dodge-x')) || 0;
        const r = btn.getBoundingClientRect();
        const natural = { left: r.left - prev, right: r.right - prev, top: r.top, bottom: r.bottom };
        const hits = rects.filter((a) => natural.left < a.right && natural.right > a.left && natural.top < a.bottom && natural.bottom > a.top);
        let dodge = 0;
        if (hits.length) {
          dodge = Math.min(...hits.map((a) => a.left)) - 16 - natural.right;
          if (natural.left + dodge < 8) dodge = 0; // e.g. full-screen compose: nowhere to go
        }
        if (Math.abs(dodge - prev) > 1) btn.style.setProperty('--mc-dodge-x', `${dodge}px`);
      },
      onCelebrate: () => { if (spriteController && spriteController.playReaction) spriteController.playReaction('love'); },
      openWritingView: () => {
        if (wanderer) wanderer.abort();
        if (dialog.style.display === 'none') {
          wakeUp();
          dialog.style.display = 'flex';
          backdrop.style.display = 'block';
        }
        renderWritingView(dialog.querySelector('.mc-dialog-body'), currentTheme);
        positionDialogForOpen();
        contextCard.update();
        writingCoach.update();
      }
    });

    dialog.querySelector('.mc-dialog-back').addEventListener('click', () => {
      playUiClick();
      renderMenuView(dialog.querySelector('.mc-dialog-body'), currentTheme);
    });

    // Red count of due follow-ups on the bubble itself, so reminders reach
    // you without opening the companion. Refreshed whenever the CRM changes,
    // and periodically so it rolls over at midnight.
    const btnBadge = btn.querySelector('.mc-btn-badge');
    async function refreshFollowUpBadge() {
      if (!isExtensionContextValid()) return;
      const crm = await getCrmData();
      const due = crmDueCount(crm);
      announceTimedReminders(crm).catch(() => {});
      btnBadge.textContent = due > 9 ? '9+' : String(due);
      btnBadge.title = `${due} follow-up${due === 1 ? '' : 's'} due`;
      btnBadge.hidden = !due || !mcSettings.followUpBadge;
    }
    refreshFollowUpBadge().catch(() => {});
    mcSettingsListeners.push(() => refreshFollowUpBadge().catch(() => {}));
    // Every minute, so a reminder with a time pops up on time.
    setInterval(() => refreshFollowUpBadge().catch(() => {}), 60 * 1000);

    // A reminder with a time gets a pop-up when it comes due (once - the
    // entry remembers it was announced, so other Gmail tabs and reloads
    // stay quiet). Only for the last 12 hours, so opening Gmail days later
    // doesn't dump old ones on you - those are in the badge and the list.
    async function announceTimedReminders(crm) {
      const now = Date.now();
      const ready = crmDueEntries(crm).filter(({ rem }) => rem.followUpTime
        && now - crmDueAt(rem) < 12 * 3600 * 1000
        && rem.announced !== `${rem.followUp} ${rem.followUpTime}`);
      if (!ready.length) return;
      const contacts = await getContactsData();
      for (const { email, rem } of ready) {
        await crmUpdateReminder(email, rem.id, (r) => { r.announced = `${rem.followUp} ${rem.followUpTime}`; });
      }
      const { email, rem } = ready[0];
      const name = ((contacts[email] && contacts[email].name) || email).split(/\s+/)[0];
      const reason = (rem.followUpReason || '').trim();
      const more = ready.length > 1 ? ` (+${ready.length - 1} more)` : '';
      wakeUp();
      if (spriteController && spriteController.playReaction) spriteController.playReaction('love');
      showActionToast(`Reminder: ${name}${reason ? ` - ${reason}` : ''}${more}`, [
        { label: 'Open', onClick: () => openCrmFor(ready.length > 1 ? ':reminders' : email) },
        { label: 'Email', onClick: () => composeEmailTo(email) }
      ], 60000);
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (!isExtensionContextValid()) return;
      if (area === 'sync' && (changes.theme || changes[MC_ACCENT_OVERRIDES_KEY])) {
        refreshTheme().then((t) => (currentTheme = t));
      }
      if (area === 'local' && changes[CRM_STORAGE_KEY]) {
        refreshFollowUpBadge().catch(() => {});
      }
      if (area === 'local' && (changes[CRM_STORAGE_KEY] || changes[CONTACTS_STORAGE_KEY] || changes[NOTES_STORAGE_KEY])) {
        contextCard.reload().catch(() => {});
        writingCoach.reload().catch(() => {});
      }
    });

    function closeDialog() {
      hideComposeSpotlight();
      endTour();
      dialog.style.display = 'none';
      backdrop.style.display = 'none';
      contextCard.update();
      writingCoach.update();
      // Position (saved or default-centered) intentionally persists across
      // close/reopen now - only the compose-avoidance nudge is re-evaluated
      // fresh each time, in positionDialogForOpen().
    }

    function toggleDialog() {
      wakeUp();
      playUiClick();
      const opening = dialog.style.display === 'none';
      if (opening) {
        if (wanderer) wanderer.abort();
        dialog.style.display = 'flex';
        backdrop.style.display = 'block';
        renderMenuView(dialog.querySelector('.mc-dialog-body'), currentTheme);
        positionDialogForOpen();
        // The dialog lives on <html>, outside the body MutationObserver's
        // reach, so the contact card and coach have to be told explicitly.
        contextCard.update();
        writingCoach.update();
      } else {
        closeDialog();
      }
    }

    // The companion dozes off after a while with nothing happening, and
    // wakes up again the moment you touch or hover it.
    const SLEEP_DELAY_MIN_MS = 25000;
    const SLEEP_DELAY_MAX_MS = 55000;
    let sleepTimer = null;

    function scheduleSleep() {
      clearTimeout(sleepTimer);
      const delay = SLEEP_DELAY_MIN_MS + Math.random() * (SLEEP_DELAY_MAX_MS - SLEEP_DELAY_MIN_MS);
      sleepTimer = setTimeout(() => {
        btn.classList.add('sleeping');
        if (spriteController) spriteController.setSleeping(true);
      }, delay);
    }

    // Alternates each time so back-to-back wake-ups don't repeat the same
    // reaction - the pixel-art icon and the sprite's own expression (see
    // playReaction() in themes.js) change together, so an angry wake-up
    // shows a grumpy face and a fond one shows a smitten face.
    const WAKE_REACTIONS = [
      { icon: 'sprites/reaction-angry.svg', sprite: 'angry', sound: 'angry' },
      { icon: 'sprites/reaction-love.svg', sprite: 'love', sound: 'happy' }
    ];
    let lastWakeReaction = 0;

    function wakeUp() {
      const wasSleeping = btn.classList.contains('sleeping');
      btn.classList.remove('sleeping');
      if (spriteController) spriteController.setSleeping(false);
      scheduleSleep();
      if (wasSleeping && isExtensionContextValid()) {
        lastWakeReaction = (lastWakeReaction + 1) % WAKE_REACTIONS.length;
        const reaction = WAKE_REACTIONS[lastWakeReaction];
        reactionEl.innerHTML = `<img src="${chrome.runtime.getURL(reaction.icon)}" alt="">`;
        reactionEl.classList.remove('mc-reaction-show');
        void reactionEl.offsetWidth;
        reactionEl.classList.add('mc-reaction-show');
        if (spriteController) spriteController.playReaction(reaction.sprite);
        playThemedSfx(currentTheme.id, reaction.sound);
      }
    }

    btn.addEventListener('pointerenter', wakeUp);
    btn.addEventListener('pointerdown', wakeUp);
    scheduleSleep();
    initPetting();
    wanderer = initWanderingPet();
    // "Go for a walk" in the menu: close the dialog, then out it hops.
    mcStartWalk = () => {
      closeDialog();
      setTimeout(() => wanderer.walkNow(), 250);
    };

    // First run: the pet introduces itself with the tour - once per person
    // (synced), and not while you're in the middle of writing an email.
    function openTour() {
      if (wanderer) wanderer.abort();
      wakeUp();
      dialog.style.display = 'flex';
      backdrop.style.display = 'block';
      renderTourView(dialog.querySelector('.mc-dialog-body'), currentTheme);
      positionDialogForOpen();
      contextCard.update();
      writingCoach.update();
    }
    chrome.storage.sync.get(MC_TOUR_SEEN_KEY).then((data) => {
      if (data[MC_TOUR_SEEN_KEY]) return;
      setTimeout(() => {
        if (!isExtensionContextValid() || dialog.style.display !== 'none') return;
        if (document.querySelector('[role="dialog"] [g_editable="true"], [role="dialog"] [contenteditable="true"]')) return; // next time
        chrome.storage.sync.set({ [MC_TOUR_SEEN_KEY]: Date.now() }).catch(() => {});
        openTour();
      }, 4000);
    }).catch(() => {});

    // Out for a walk: now and then (setting `wanderingPet`) the pet hops out
    // of the bubble and wanders along the bubble's baseline - walks off,
    // sits, lies down for a nap or wanders on, then walks back and hops in.
    // While it's out the bubble shows paw prints, so there's still only one
    // pet on screen. Clicking it: a happy sound, then it runs home. Never
    // while the dialog, a compose window or the send card is up, in a hidden
    // tab, or with reduced motion; opening the dialog sends it home at once.
    // Frames: sprites/walk/{mia,annie}.png (tools/make_walk_sprites.py) -
    // rows walk x5, run x5, poses (stand, sit, lie, sleep, extra), each
    // WALK_FRAME_W x WALK_FRAME_H, drawn at 2px per pixel, facing right.
    function initWanderingPet() {
      const FW = 47, FH = 34, PX = 2;
      const W = FW * PX, H = FH * PX;
      const POSE = { stand: 0, sit: 1, lie: 2, sleep: 3, extra: 4 };
      // Step order per pet, and a small body lift (px) on the steps where
      // the legs pass under the body, so the walk has a bounce instead of a
      // glide. Mia's drawn cycle has two near-identical legs-together frames
      // (0, 1) and two wide strides (2, 4): played in order her legs stall,
      // then snap shut - so her walk runs stride, mid, pass, stride, mid,
      // pass, reusing the in-between frame (3) as the missing sixth step.
      const GAIT = {
        cat: { walk: [2, 3, 0, 4, 3, 1], lift: { 0: 2, 1: 2 } },
        dog: { walk: [0, 1, 2, 3, 4], lift: { 1: 2, 4: 1 } }
      };
      const HOP_OFFSET = 56;   // how far from the bubble's centre it lands
      const FIRST_MS = [90000, 180000];
      const EVERY_MS = [6 * 60000, 14 * 60000];
      const rand = (a, b) => a + Math.random() * (b - a);
      let el = null;
      let job = null;
      let nextTimer = null;
      let composeOpen = false;
      const pointer = { x: -1, y: -1, at: 0 };
      const CHASES_PER_WALK = 2;

      const away = document.createElement('span');
      away.className = 'mc-btn-away';
      away.innerHTML = pixelIcon('paw', 24);
      btn.appendChild(away);

      function schedule(range) {
        clearTimeout(nextTimer);
        nextTimer = setTimeout(tryStart, rand(range[0], range[1]));
      }

      function canWalk() {
        return isExtensionContextValid() && mcSettings.wanderingPet && !reduceMotion()
          && document.visibilityState === 'visible' && dialog.style.display === 'none'
          && !composeOpen && btn.style.display !== 'none' && !document.getElementById('send-fx-overlay');
      }

      const btnRect = () => btn.getBoundingClientRect();
      const homeX = () => { const r = btnRect(); return r.left + r.width / 2 - W / 2; };
      const centerY = () => btn.offsetTop + btn.offsetHeight / 2 - H / 2;
      // The bubble's resting bottom edge (offsetTop ignores its idle bounce,
      // so the pet doesn't bob along with it). Measured at most twice a
      // second - reading layout every animation frame would force Gmail's
      // page to re-lay out each frame.
      let groundCache = { at: 0, y: 0 };
      const groundY = () => {
        const now = performance.now();
        if (now - groundCache.at > 500) groundCache = { at: now, y: Math.min(window.innerHeight - H - 4, btn.offsetTop + btn.offsetHeight - H) };
        return groundCache.y;
      };
      function place(j) { el.style.translate = `${Math.round(j.x)}px ${Math.round(j.y - (j.lift || 0))}px`; }
      function frame(row, col) { el.style.backgroundPosition = `-${col * W}px -${row * H}px`; }
      function face(j, dir) {
        if (dir) j.dir = dir;
        const sz = j.size || 1;
        el.style.scale = `${(j.dir || 1) * sz} ${sz}`;
      }

      // A hop in an arc from where it is to (x, y), growing/shrinking and
      // fading on the way - out of the bubble, or back into it.
      function hop(j, x, y, ms, { size = [1, 1], fade = [1, 1], height = 28 } = {}) {
        return new Promise((resolve) => {
          const x0 = j.x;
          const y0 = j.y;
          const t0 = performance.now();
          j.pending = resolve;
          j.lift = 0;
          j.hopping = true;
          frame(1, 2); // mid-leap frame of the run
          const step = (now) => {
            if (j.stopped) return;
            const t = Math.min(1, (now - t0) / ms);
            const e = 1 - (1 - t) * (1 - t);
            j.x = x0 + (x - x0) * e;
            j.y = y0 + (y - y0) * e - height * 4 * t * (1 - t);
            j.size = size[0] + (size[1] - size[0]) * t;
            el.style.opacity = String(fade[0] + (fade[1] - fade[0]) * t);
            face(j);
            place(j);
            if (t >= 1) { j.pending = null; j.hopping = false; resolve(true); return; }
            j.raf = requestAnimationFrame(step);
          };
          j.raf = requestAnimationFrame(step);
        });
      }

      function land() {
        el.classList.remove('mc-walker-land');
        void el.offsetWidth;
        el.classList.add('mc-walker-land');
      }
      function zzz(on) { el.classList.toggle('mc-walker-sleeping', on); }

      function halt(j) {
        j.stopped = true;
        cancelAnimationFrame(j.raf);
        clearTimeout(j.timer);
        if (j.pending) j.pending(false);
      }

      function wait(j, ms) {
        return new Promise((resolve) => {
          j.pending = resolve;
          j.timer = setTimeout(() => { j.pending = null; resolve(!j.stopped); }, ms);
        });
      }

      function moveTo(j, x, mode) {
        return new Promise((resolve) => {
          const speed = mode === 'run' ? 230 : 66;   // px per second
          const frameMs = mode === 'run' ? 70 : 125;
          const row = mode === 'run' ? 1 : 0;
          const gait = GAIT[currentTheme.id === 'dog' ? 'dog' : 'cat'];
          const seq = mode === 'run' ? [0, 1, 2, 3, 4] : gait.walk;
          const lift = mode === 'run' ? {} : gait.lift;
          let last = performance.now();
          let acc = 0;
          let f = 0;
          const show = () => { frame(row, seq[f]); j.lift = lift[seq[f]] || 0; };
          j.pending = resolve;
          face(j, x < j.x ? -1 : 1);
          show();
          const step = (now) => {
            if (j.stopped) return;
            const dt = Math.min(64, now - last);
            last = now;
            const dir = Math.sign(x - j.x);
            j.x += dir * speed * dt / 1000;
            j.y = groundY();
            if (!dir || (dir > 0 && j.x >= x) || (dir < 0 && j.x <= x)) {
              j.x = x;
              j.lift = 0;
              place(j);
              j.pending = null;
              resolve(true);
              return;
            }
            acc += dt;
            if (acc >= frameMs) { acc -= frameMs; f = (f + 1) % seq.length; show(); }
            place(j);
            j.raf = requestAnimationFrame(step);
          };
          j.raf = requestAnimationFrame(step);
        });
      }

      // A spot to stroll to: to the left of the bubble (it lives bottom-
      // right), or to the right when there's no room on the left.
      function pickSpot(from) {
        const maxX = window.innerWidth - W - 16;
        if (from > 260) return Math.max(16, from - rand(160, Math.min(520, from - 16)));
        return Math.min(maxX, from + rand(160, 360));
      }

      // Back to a spot beside the bubble, then a hop up into it.
      async function goHome(j, mode) {
        const side = Math.sign(j.x - homeX()) || -1;
        if (!await moveTo(j, homeX() + side * HOP_OFFSET, mode)) return false;
        face(j, -side);
        // The bubble pet starts fading back in halfway through the hop, so
        // the hand-over overlaps instead of leaving an empty bubble.
        j.timer = setTimeout(() => { if (!j.stopped) btn.classList.remove('mc-pet-out'); }, 190);
        return hop(j, homeX(), centerY(), 380, { size: [1, 0.55], fade: [1, 0], height: 30 });
      }

      async function stroll(j, target) {
        // Out of the bubble: a hop down to the ground on the side it's heading.
        if (!await hop(j, homeX() + j.dir * HOP_OFFSET, groundY(), 420, { size: [0.55, 1], fade: [0, 1], height: 26 })) return false;
        land();
        frame(2, POSE.stand);
        if (!await wait(j, 350)) return false;
        if (!await moveTo(j, target, 'walk')) return false;
        const plan = Math.random();
        if (plan < 0.4) {
          frame(2, POSE.sit);
          if (!await wait(j, rand(3000, 5000))) return false;
        } else if (plan < 0.8) {
          frame(2, POSE.lie);
          if (!await wait(j, 1500)) return false;
          frame(2, POSE.sleep);
          zzz(true);
          j.sleeping = true; // a napping pet ignores the mouse
          if (!await wait(j, rand(6000, 10000))) return false;
          j.sleeping = false;
          zzz(false);
          frame(2, POSE.extra); // Mia yawns, Annie sits up happy
          if (!await wait(j, 1400)) return false;
        } else {
          frame(2, POSE.stand);
          if (!await wait(j, 1500)) return false;
          if (!await moveTo(j, pickSpot(j.x), 'walk')) return false;
          frame(2, POSE.sit);
          if (!await wait(j, 2500)) return false;
        }
        return goHome(j, 'walk');
      }

      // --- Catch the mouse ---
      // While it's out and awake, a mouse moving close by gets chased along
      // the ground: run when it's far, walk when it's near, stand and watch
      // right under it - and pounce when it's just above. Landing on it is a
      // catch (happy sound, hearts). Ends after CHASE_MS, when the mouse
      // rests or leaves upwards; at most CHASES_PER_WALK per walk, then it
      // carries on home.
      const CHASE_MS = 9000;

      function pointerNear(j) {
        if (performance.now() - pointer.at > 1200) return false;
        return Math.abs(pointer.x - (j.x + W / 2)) < 260 && pointer.y > groundY() - 220;
      }

      function onPointerMove(e) {
        pointer.x = e.clientX;
        pointer.y = e.clientY;
        pointer.at = performance.now();
        const j = job;
        if (!j || j.stopped || j.goingHome || j.chasing || j.sleeping || j.hopping || (j.chases || 0) >= CHASES_PER_WALK) return;
        if (pointerNear(j)) chase(j);
      }

      function hearts() {
        const heartUrl = chrome.runtime.getURL('sprites/reaction-love.svg');
        [0, 1, 2].forEach((i) => {
          const heart = document.createElement('span');
          heart.className = 'mc-pet-heart';
          heart.style.setProperty('--mc-heart-x', `${(i - 1) * 16}px`);
          heart.style.animationDelay = `${i * 140}ms`;
          heart.innerHTML = `<img src="${heartUrl}" alt="">`;
          heart.addEventListener('animationend', () => heart.remove());
          el.appendChild(heart);
        });
      }

      async function pounce(j) {
        const g = groundY();
        const tx = Math.max(0, Math.min(window.innerWidth - W, pointer.x - W / 2));
        const ty = Math.max(g - 130, Math.min(g, pointer.y - H * 0.6));
        if (!await hop(j, tx, ty, 260, { height: 16 })) return false;
        const caught = Math.hypot(pointer.x - (j.x + W / 2), pointer.y - (j.y + H / 2)) < 48;
        if (!await hop(j, j.x, g, 220, { height: 4 })) return false;
        land();
        if (caught) {
          achvToast(achvUnlockMilestone('gotcha'));
          playThemedSfx(currentTheme.id, 'happy');
          hearts();
          frame(2, POSE.extra);
          if (!await wait(j, 900)) return false;
        }
        return true;
      }

      function runChase(j) {
        return new Promise((resolve) => {
          const t0 = performance.now();
          const gait = GAIT[currentTheme.id === 'dog' ? 'dog' : 'cat'];
          let last = t0;
          let acc = 0;
          let f = 0;
          let mode = '';
          let pounceAt = t0 + 500;
          const show = () => {
            if (mode === 'stand') { frame(2, POSE.stand); j.lift = 0; return; }
            const seq = mode === 'run' ? [0, 1, 2, 3, 4] : gait.walk;
            frame(mode === 'run' ? 1 : 0, seq[f % seq.length]);
            j.lift = mode === 'run' ? 0 : (gait.lift[seq[f % seq.length]] || 0);
          };
          const step = async (now) => {
            if (j.stopped) return;
            const dt = Math.min(64, now - last);
            last = now;
            const g = groundY();
            j.y = g;
            const dx = pointer.x - (j.x + W / 2);
            if (now - t0 > CHASE_MS || now - pointer.at > 2500 || pointer.y < g - 320) {
              j.pending = null;
              j.lift = 0;
              resolve(true);
              return;
            }
            if (Math.abs(dx) < 26 && pointer.y > g - 150 && pointer.y < g + H && now > pounceAt) {
              j.pending = null;
              if (!await pounce(j)) return;
              j.pending = resolve;
              pounceAt = performance.now() + 1400;
              last = performance.now();
              mode = '';
              j.raf = requestAnimationFrame(step);
              return;
            }
            const dist = Math.abs(dx);
            const want = dist > 90 ? 'run' : dist > 24 ? 'walk' : 'stand';
            if (want !== 'stand') face(j, Math.sign(dx));
            if (want !== mode) { mode = want; f = 0; acc = 0; show(); }
            if (mode !== 'stand') {
              const speed = mode === 'run' ? 230 : 66;
              j.x += Math.sign(dx) * Math.min(speed * dt / 1000, dist);
              j.x = Math.max(0, Math.min(window.innerWidth - W, j.x));
              acc += dt;
              if (acc >= (mode === 'run' ? 70 : 125)) { acc = 0; f++; show(); }
            }
            place(j);
            j.raf = requestAnimationFrame(step);
          };
          j.pending = resolve;
          j.raf = requestAnimationFrame(step);
        });
      }

      function chase(old) {
        halt(old);
        zzz(false);
        const j = { x: old.x, y: old.y, dir: old.dir, size: 1, stopped: false, chasing: true, chases: (old.chases || 0) + 1 };
        job = j;
        el.style.opacity = '1';
        runChase(j)
          .then((ok) => { if (ok) j.chasing = false; return ok && goHome(j, 'walk'); })
          .then((ok) => { if (ok) finish(j, true); });
      }

      function start() {
        const theme = currentTheme;
        el = document.createElement('div');
        el.className = 'mc-walker';
        el.style.backgroundImage = `url("${chrome.runtime.getURL(`sprites/walk/${theme.id === 'dog' ? 'annie' : 'mia'}.png`)}")`;
        el.title = `${theme.characterName.split(',')[0]} is out for a walk - click to send them home`;
        el.innerHTML = '<span class="mc-walker-zzz">z</span>';
        document.documentElement.appendChild(el);
        const target = pickSpot(homeX());
        // Starts small and hidden behind the bubble's middle, then hops out.
        const j = { x: homeX(), y: centerY(), dir: Math.sign(target - homeX()) || -1, size: 0.55, stopped: false };
        job = j;
        el.style.opacity = '0';
        face(j);
        place(j);
        btn.classList.add('mc-pet-out');
        btn.title = `${theme.characterName.split(',')[0]} is out for a walk`;
        el.addEventListener('click', () => callHome(true));
        document.addEventListener('pointermove', onPointerMove, { passive: true });
        stroll(j, target).then((ok) => { if (ok) finish(j, true); });
      }

      function finish(j, happy) {
        if (job !== j) return;
        halt(j);
        document.removeEventListener('pointermove', onPointerMove);
        if (el) el.remove();
        el = null;
        job = null;
        btn.classList.remove('mc-pet-out');
        btn.removeAttribute('title');
        if (happy) {
          // The bubble pet pops back up as the walker hops in.
          btn.classList.remove('mc-pet-back');
          void btn.offsetWidth;
          btn.classList.add('mc-pet-back');
          setTimeout(() => btn.classList.remove('mc-pet-back'), 500);
          if (spriteController && spriteController.playReaction) spriteController.playReaction('love');
        }
        schedule(EVERY_MS);
      }

      // Clicked: a happy sound, a little hop, then it runs home.
      function callHome(fromClick) {
        if (!job || job.goingHome) return;
        const old = job;
        halt(old);
        const j = { x: old.x, y: old.y, dir: old.dir, size: old.size, stopped: false, goingHome: true, chases: CHASES_PER_WALK };
        job = j;
        zzz(false);
        if (fromClick) {
          playThemedSfx(currentTheme.id, 'happy');
          el.classList.remove('mc-walker-hop');
          void el.offsetWidth;
          el.classList.add('mc-walker-hop');
        }
        frame(2, POSE.extra);
        wait(j, fromClick ? 500 : 0)
          .then((ok) => ok && goHome(j, 'run'))
          .then((ok) => { if (ok) finish(j, true); });
      }

      function tryStart() {
        if (job) return;
        if (canWalk()) start();
        else schedule([60000, 120000]);
      }

      function abort() {
        if (job) finish(job, false);
      }

      btn.addEventListener('pointerdown', abort);
      mcSettingsListeners.push(() => {
        if (!mcSettings.wanderingPet) { abort(); clearTimeout(nextTimer); } else if (!job) schedule(FIRST_MS);
      });
      document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') abort(); });
      window.addEventListener('resize', () => { if (job) callHome(false); });
      chrome.runtime.onMessage.addListener((message) => {
        // Used to try it out (from an extension page) without waiting.
        if (message && message.type === 'MC_WALK_NOW' && !job && canWalk()) { clearTimeout(nextTimer); start(); }
      });
      schedule(FIRST_MS);

      return {
        abort,
        walkNow() {
          if (job || !canWalk()) return;
          clearTimeout(nextTimer);
          start();
        },
        setComposeOpen(open) {
          composeOpen = open;
          if (open && job) abort();
        }
      };
    }

    // Petting: stroking back and forth over the bubble (no button held, so
    // it never fights dragging) makes the pet happy - love face, a purr or
    // a yip, and a few floating hearts. A stroke = a change of direction
    // after at least PET_MIN_STROKE_PX of travel along one axis; enough
    // strokes within PET_WINDOW_MS counts as petting.
    function initPetting() {
      const PET_MIN_STROKE_PX = 10;
      const PET_STROKES_NEEDED = 4;
      const PET_WINDOW_MS = 1800;
      const PET_COOLDOWN_MS = 4000;
      const axes = { x: { last: null, dir: 0, travel: 0 }, y: { last: null, dir: 0, travel: 0 } };
      let strokes = [];
      let lastPetAt = 0;

      function track(axis, pos, now) {
        const a = axes[axis];
        if (a.last === null) { a.last = pos; return; }
        const delta = pos - a.last;
        a.last = pos;
        if (!delta) return;
        const dir = Math.sign(delta);
        if (dir === a.dir) {
          a.travel += Math.abs(delta);
          return;
        }
        if (a.dir !== 0 && a.travel >= PET_MIN_STROKE_PX) strokes.push(now);
        a.dir = dir;
        a.travel = Math.abs(delta);
      }

      btn.addEventListener('pointermove', (e) => {
        if (e.buttons !== 0 || e.pointerType === 'touch') return;
        const now = performance.now();
        track('x', e.clientX, now);
        track('y', e.clientY, now);
        strokes = strokes.filter((t) => now - t <= PET_WINDOW_MS);
        if (strokes.length >= PET_STROKES_NEEDED && now - lastPetAt > PET_COOLDOWN_MS) {
          lastPetAt = now;
          strokes = [];
          onPetted();
        }
      });
      btn.addEventListener('pointerleave', () => {
        axes.x.last = axes.y.last = null;
        axes.x.dir = axes.y.dir = 0;
      });
    }

    function onPetted() {
      if (!isExtensionContextValid()) return;
      achvToast(achvBumpCounter('pets'));
      wakeUp();
      if (spriteController) spriteController.playReaction('love');
      const heartUrl = chrome.runtime.getURL('sprites/reaction-love.svg');
      [0, 1, 2].forEach((i) => {
        const heart = document.createElement('span');
        heart.className = 'mc-pet-heart';
        heart.style.setProperty('--mc-heart-x', `${(i - 1) * 18 + Math.round(Math.random() * 8 - 4)}px`);
        heart.style.animationDelay = `${i * 160}ms`;
        heart.innerHTML = `<img src="${heartUrl}" alt="">`;
        heart.addEventListener('animationend', () => heart.remove());
        btn.appendChild(heart);
      });
      // A clear happy chirp first (mew-mew / yip-yip) - the recorded purr on
      // its own is a low rumble laptop speakers barely play - then a purr
      // for the cat. Like every page sound, this only plays once the user
      // has clicked or typed in the Gmail tab (Chrome's autoplay rule);
      // hovering alone doesn't count.
      // Kept soft on purpose - petting happens a lot.
      const themeId = currentTheme.id;
      chrome.storage.sync.get({ muted: false }, ({ muted }) => {
        if (muted) return;
        playSynth(`${themeId}-happy`, 0.45);
        if (themeId === 'cat') {
          setTimeout(() => {
            if (isExtensionContextValid()) playThemeSound({ folder: 'sounds/cat/schedule', prefix: 'purr', max: 4, volume: 0.3, synthFallback: 'purr' });
          }, 300);
        }
      });
    }

    makeDraggable(
      btn,
      toggleDialog,
      (left, top) => {
        if (!isExtensionContextValid()) return;
        chrome.storage.local.set({ [MC_BTN_POS_KEY]: { left, top } });
      }
    );

    dialog.querySelector('.mc-dialog-close').addEventListener('click', () => {
      playUiClick();
      closeDialog();
    });

    backdrop.addEventListener('click', () => {
      playUiClick();
      closeDialog();
    });
  }

  // --- Notebook sync (chrome.storage.sync) --------------------------------
  // The notebook's working copy stays in chrome.storage.local - everything
  // above reads and writes it unchanged. This mirrors its text parts
  // (contacts, folders, notes, reminders, file *names*) into
  // chrome.storage.sync, so they follow the user to every computer signed
  // into the same Chrome profile with sync on. File contents and uploaded
  // avatar photos stay on the device: sync holds ~100 KB per user.
  //
  //   nb1.<acct>.c.<emailHash>  a contact: { t, h, v } | { t, del: 1, e }, or
  //                             { t, h, n } + "<key>#1".."<key>#n" string
  //                             chunks when it's over ~7 KB
  //   nb1.<acct>.f              folders: { t, h, v: [{ id, name, createdAt }] }
  //   { t, detached: 1, e }     marker: the contact was set to "keep on this
  //                             computer only" - every computer keeps its copy
  //                             but stops syncing it (crm entry .localOnly)
  //   mc_nbsync::<account>      (local) last synced state, per contact
  //                             { h, ids (note ids), fids (file ids) }
  //   mc_nbsync_status::<account> (local) { used, quota, full } for the UI
  //
  // Every run is a three-way compare of local / remote / last-synced. Only
  // one side changed -> copy it over. Both changed (or first meeting) ->
  // notes and files union by id, minus anything deleted on either side;
  // other fields prefer the remote copy when it has a value. Deletions
  // travel as tombstones (pruned after 120 days). A missing remote record is
  // never read as a deletion - the local copy is pushed again instead, so
  // an emptied sync area can't wipe anyone's notebook.
  const NB_SYNC_PREFIX = 'nb1';
  const NB_SYNC_ITEM_LIMIT = 7600;          // bytes per sync item (Chrome allows 8192)
  const NB_SYNC_RESERVE = 6 * 1024;         // left free for settings + achievements
  const NB_SYNC_TOMBSTONE_MS = 120 * 86400000;
  const NB_CRM_FIELDS = ['folder', 'reminders', 'addedAt'];
  const nbTabToken = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let nbSyncTimer = null;
  let mcOpenNotebook = null;   // set by initCompanion: (selection) => opens the notebook dialog
  let mcStartWalk = null;      // set by initCompanion: closes the dialog and sends the pet for a walk
  let mcCloseDialogQuietly = null; // set by initCompanion: closes the dialog without the click sound
  let nbSyncRunning = false;
  let nbSyncAgain = false;

  function nbHash(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }
  const nbJsonBytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
  const nbAcct = () => nbHash(mcAccount) + nbHash(mcAccount, 0x2f1b3c4d);
  const nbPrefix = () => `${NB_SYNC_PREFIX}.${nbAcct()}.`;
  const nbContactKey = (email) => `${nbPrefix()}c.${nbHash(email)}${nbHash(email, 0x5bd1e995)}`;
  const nbFoldersKey = () => `${nbPrefix()}f`;
  const nbStateKey = () => `mc_nbsync::${mcAccount}`;
  const nbStatusKey = () => `mc_nbsync_status::${mcAccount}`;

  // Uploaded photos are data URLs - too big to sync. They travel as
  // 'elsewhere' (rendered as initials) and a local upload is never
  // overwritten by that placeholder.
  function nbSyncAvatar(avatar) {
    if (!avatar || typeof avatar !== 'object') return { type: 'initials' };
    if (avatar.type === 'upload') return { type: 'elsewhere' };
    return avatar;
  }

  // The synced form of one contact, built the same way on every computer so
  // equal content always hashes equally.
  function nbBuildContact(email, crm, contacts, notes, files) {
    const entry = crm[email] || {};
    const c = {};
    NB_CRM_FIELDS.forEach((k) => { if (entry[k] !== undefined && entry[k] !== null && entry[k] !== '') c[k] = entry[k]; });
    if (Array.isArray(c.reminders)) {
      if (c.reminders.length) c.reminders = c.reminders.map((r) => ({ ...r })).sort((a, b) => (a.id < b.id ? -1 : 1));
      else delete c.reminders;
    }
    const profile = contacts[email] || {};
    const p = { avatar: nbSyncAvatar(profile.avatar) };
    if (profile.name) p.name = profile.name;
    if (profile.company) p.company = profile.company;
    const n = (notes[email] || [])
      .filter((x) => x && x.id)
      .map((x) => ({ id: x.id, text: x.text || '', createdAt: x.createdAt || 0 }))
      .sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1));
    const f = (files[email] || [])
      .filter((x) => x && x.id)
      .map((x) => ({ id: x.id, name: x.name || 'file', type: x.type || '', size: x.size || 0, addedAt: x.addedAt || 0 }))
      .sort((a, b) => (b.addedAt - a.addedAt) || (a.id < b.id ? -1 : 1));
    return { e: email, c, p, n, f };
  }

  const nbReminderIds = (v) => crmNormalizeEntry({ ...((v && v.c) || {}) }).reminders.map((r) => r.id);

  const nbContentHash = (v) => nbHash(JSON.stringify(v)) + nbHash(JSON.stringify(v), 0x2f1b3c4d);

  function nbNormalizeFolders(folders) {
    return (folders || [])
      .filter((x) => x && x.id)
      .map((x) => ({ id: String(x.id), name: String(x.name || ''), createdAt: x.createdAt || 0 }))
      .sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : 1));
  }

  // Splits an envelope into sync items no bigger than NB_SYNC_ITEM_LIMIT.
  function nbEncode(key, env) {
    if (env.del || env.detached || new TextEncoder().encode(key).length + nbJsonBytes(env) <= NB_SYNC_ITEM_LIMIT) return { [key]: env };
    const text = JSON.stringify(env.v);
    const items = {};
    let rest = text;
    let i = 0;
    while (rest.length) {
      let len = rest.length;
      let bytes = nbJsonBytes(rest.slice(0, len));
      while (bytes > NB_SYNC_ITEM_LIMIT - 64) {
        len = Math.max(1, Math.floor(len * (NB_SYNC_ITEM_LIMIT - 64) / bytes * 0.97));
        bytes = nbJsonBytes(rest.slice(0, len));
      }
      const code = rest.charCodeAt(len - 1);
      if (len < rest.length && code >= 0xd800 && code <= 0xdbff) len--; // keep surrogate pairs whole
      items[`${key}#${++i}`] = rest.slice(0, len);
      rest = rest.slice(len);
    }
    items[key] = { t: env.t, h: env.h, n: i };
    return items;
  }

  // Reads every record of this account from the sync area, joining chunks.
  // A record whose chunks are incomplete (mid-write on another computer)
  // is skipped this round.
  function nbDecode(all) {
    const prefix = nbPrefix();
    const out = { contacts: {}, folders: null };
    Object.keys(all).forEach((key) => {
      if (!key.startsWith(prefix) || key.includes('#')) return;
      const env = all[key];
      if (!env || typeof env !== 'object') return;
      let full = env;
      if (env.n) {
        let text = '';
        for (let i = 1; i <= env.n; i++) {
          const part = all[`${key}#${i}`];
          if (typeof part !== 'string') return;
          text += part;
        }
        try { full = { t: env.t, h: env.h, v: JSON.parse(text) }; } catch (_) { return; }
        if (nbContentHash(full.v) !== env.h) return;
      }
      if (key === `${prefix}f`) out.folders = full;
      else if (full.del || full.detached) out.contacts[key] = full;
      else if (full.v && full.v.e) out.contacts[key] = full;
    });
    return out;
  }

  // Ids of files whose contents are on this computer (null = can't tell).
  async function nbLocalFileIds() {
    if (typeof chrome.storage.local.getKeys !== 'function') return null;
    const prefix = `mc_file::${mcAccount}::`;
    const keys = await chrome.storage.local.getKeys();
    return new Set(keys.filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
  }

  // One tab per computer syncs at a time; the others wait their turn.
  async function nbTakeLock() {
    const key = `mc_nbsync_lock::${mcAccount}`;
    const held = (await chrome.storage.local.get(key))[key];
    if (held && held.id !== nbTabToken && Date.now() - held.at < 20000) return false;
    await chrome.storage.local.set({ [key]: { id: nbTabToken, at: Date.now() } });
    await new Promise((r) => setTimeout(r, 60));
    const now = (await chrome.storage.local.get(key))[key];
    return !!now && now.id === nbTabToken;
  }

  async function nbReleaseLock() {
    const key = `mc_nbsync_lock::${mcAccount}`;
    const held = (await chrome.storage.local.get(key))[key];
    if (held && held.id === nbTabToken) await chrome.storage.local.remove(key);
  }

  function scheduleNotebookSync(delayMs = 3000) {
    if (!mcAccount || mcAccount === 'unknown') return;
    clearTimeout(nbSyncTimer);
    nbSyncTimer = setTimeout(() => {
      runNotebookSync().catch((e) => console.warn('[Mail Animal Companion] notebook sync:', e && e.message));
    }, delayMs);
  }

  async function runNotebookSync() {
    if (!isExtensionContextValid()) return;
    if (nbSyncRunning) { nbSyncAgain = true; return; }
    nbSyncRunning = true;
    try {
      if (!(await nbTakeLock())) { scheduleNotebookSync(5000); return; }
      try {
        await nbSyncOnce();
      } finally {
        await nbReleaseLock();
      }
    } finally {
      nbSyncRunning = false;
      if (nbSyncAgain) { nbSyncAgain = false; scheduleNotebookSync(1000); }
    }
  }

  async function nbSyncOnce() {
    const [crm, contacts, notes, folders, files, stored, all] = await Promise.all([
      getCrmData(), getContactsData(), getNotesData(), getFolders(), getFilesIndex(),
      chrome.storage.local.get({ [nbStateKey()]: { c: {}, f: null } }),
      chrome.storage.sync.get(null)
    ]);
    const state = stored[nbStateKey()] || { c: {}, f: null };
    state.c = state.c || {};
    const prevState = JSON.parse(JSON.stringify(state));
    const remote = nbDecode(all);
    const now = Date.now();
    const writes = {};          // sync key -> envelope (before chunking)
    const removeSync = [];      // sync keys to delete
    let localChanged = false;
    const touched = new Set();   // contacts this run changed locally
    const blobsToRemove = [];

    // --- contacts ---
    const remoteByEmail = {};
    Object.entries(remote.contacts).forEach(([key, env]) => {
      if (env.del || env.detached) {
        if (!env.e || now - (env.t || 0) > NB_SYNC_TOMBSTONE_MS) removeSync.push(key);
        else remoteByEmail[env.e] = { key, env };
        return;
      }
      remoteByEmail[env.v.e] = { key, env };
    });
    const emails = new Set([
      ...Object.keys(crm),
      ...Object.keys(notes).filter((e) => (notes[e] || []).length),
      ...Object.keys(remoteByEmail),
      ...Object.keys(state.c)
    ]);

    const applyContact = (email, v) => {
      const legacy = crm[email] || {};
      crm[email] = { ...legacy, folder: '', reminders: [] };
      CRM_LEGACY_REMINDER_FIELDS.forEach((k) => delete crm[email][k]);
      Object.assign(crm[email], v.c);
      crmNormalizeEntry(crm[email]); // an older version's record may carry followUp fields
      if (!crm[email].addedAt) crm[email].addedAt = legacy.addedAt || Date.now();
      const local = contacts[email] || {};
      const keepUpload = v.p.avatar && v.p.avatar.type === 'elsewhere' && local.avatar && local.avatar.type === 'upload';
      contacts[email] = { ...local, name: v.p.name || '', company: v.p.company || '', avatar: keepUpload ? local.avatar : v.p.avatar };
      if (v.n.length) notes[email] = v.n.map((x) => ({ ...x })); else delete notes[email];
      const keepIds = new Set(v.f.map((x) => x.id));
      (files[email] || []).forEach((x) => { if (!keepIds.has(x.id)) blobsToRemove.push(x.id); });
      if (v.f.length) files[email] = v.f.map((x) => ({ ...x })); else delete files[email];
      localChanged = true;
      touched.add(email);
    };
    const removeContactLocally = (email) => {
      delete crm[email];
      delete notes[email];
      (files[email] || []).forEach((x) => blobsToRemove.push(x.id));
      delete files[email];
      localChanged = true;
      touched.add(email);
    };
    const remember = (email, v, h) => {
      state.c[email] = { h, ids: v.n.map((x) => x.id), fids: v.f.map((x) => x.id), rids: nbReminderIds(v) };
    };

    emails.forEach((email) => {
      const exists = !!crm[email] || !!(notes[email] || []).length;
      const L = exists ? nbBuildContact(email, crm, contacts, notes, files) : null;
      const Lh = L ? nbContentHash(L) : null;
      const R = remoteByEmail[email] || null;
      const S = state.c[email] || null;
      const key = nbContactKey(email);

      if (crm[email] && crm[email].localOnly) {
        // Kept on this computer only: replace the synced copy with a marker
        // once, which frees its space and tells other computers to keep
        // their copy but stop syncing it too.
        if (S && R && !R.env.detached) writes[key] = { t: now, detached: 1, e: email };
        delete state.c[email];
        return;
      }
      if (R && R.env.detached) {
        if (L && S) {                             // synced before: follow the other computer
          crm[email] = { folder: '', reminders: [], addedAt: Date.now(), ...(crm[email] || {}), localOnly: true };
          localChanged = true;
          touched.add(email);
          delete state.c[email];
        } else if (L) {                           // our own, never-synced contact: publish it
          writes[key] = { t: now, h: Lh, v: L }; remember(email, L, Lh);
        } else {
          delete state.c[email];
        }
        return;
      }

      if (!R) {                                   // nothing remote: (re)publish
        if (L) { writes[key] = { t: now, h: Lh, v: L }; remember(email, L, Lh); } else delete state.c[email];
        return;
      }
      if (R.env.del) {
        if (!L) { delete state.c[email]; return; }
        if (S && Lh === S.h) { removeContactLocally(email); delete state.c[email]; return; }
        writes[key] = { t: now, h: Lh, v: L }; remember(email, L, Lh);   // edited here since: keep it
        return;
      }
      const Rv = R.env.v;
      const Rh = R.env.h;
      if (!L) {
        if (S && Rh === S.h) {                    // deleted here, untouched there
          writes[key] = { t: now, del: 1, e: email };
          delete state.c[email];
        } else {
          applyContact(email, Rv); remember(email, Rv, Rh);
        }
        return;
      }
      if (Lh === Rh) { remember(email, L, Lh); return; }
      if (S && Lh === S.h) { applyContact(email, Rv); remember(email, Rv, Rh); return; }
      if (S && Rh === S.h) { writes[key] = { t: now, h: Lh, v: L }; remember(email, L, Lh); return; }

      // Both changed, or first meeting: merge.
      const goneHere = new Set(S ? S.ids.filter((id) => !L.n.some((x) => x.id === id)) : []);
      const goneThere = new Set(S ? S.ids.filter((id) => !Rv.n.some((x) => x.id === id)) : []);
      const fGoneHere = new Set(S ? (S.fids || []).filter((id) => !L.f.some((x) => x.id === id)) : []);
      const fGoneThere = new Set(S ? (S.fids || []).filter((id) => !Rv.f.some((x) => x.id === id)) : []);
      const union = (a, b, gone1, gone2) => {
        const map = new Map();
        [...b, ...a].forEach((x) => { if (!gone1.has(x.id) && !gone2.has(x.id)) map.set(x.id, x); });
        return [...map.values()];
      };
      const c = { ...L.c };
      Object.keys(Rv.c).forEach((k) => { c[k] = Rv.c[k]; });
      // Reminders union by id like notes, minus any done/removed on either
      // side since the last sync (an older version's followUp fields count
      // as a reminder too).
      const Lr = crmNormalizeEntry({ ...L.c }).reminders;
      const Rr = crmNormalizeEntry({ ...Rv.c }).reminders;
      const rGoneHere = new Set(S ? (S.rids || []).filter((id) => !Lr.some((x) => x.id === id)) : []);
      const rGoneThere = new Set(S ? (S.rids || []).filter((id) => !Rr.some((x) => x.id === id)) : []);
      CRM_LEGACY_REMINDER_FIELDS.forEach((k) => delete c[k]);
      c.reminders = union(Lr, Rr, rGoneHere, rGoneThere);
      const p = {
        avatar: Rv.p.avatar && Rv.p.avatar.type !== 'initials' ? Rv.p.avatar : L.p.avatar,
        ...(Rv.p.name || L.p.name ? { name: Rv.p.name || L.p.name } : {}),
        ...(Rv.p.company || L.p.company ? { company: Rv.p.company || L.p.company } : {})
      };
      const merged = {
        e: email, c, p,
        n: union(L.n, Rv.n, goneHere, goneThere).sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1)),
        f: union(L.f, Rv.f, fGoneHere, fGoneThere).sort((a, b) => (b.addedAt - a.addedAt) || (a.id < b.id ? -1 : 1))
      };
      applyContact(email, merged);
      const after = nbBuildContact(email, crm, contacts, notes, files);
      const ah = nbContentHash(after);
      writes[key] = { t: now, h: ah, v: after };
      remember(email, after, ah);
    });

    // --- folders ---
    const Lf = nbNormalizeFolders(folders);
    const Lfh = nbContentHash(Lf);
    const Rf = remote.folders;
    const Sf = state.f;
    let finalFolders = null;
    if (!Rf) {
      if (Lf.length || Sf) writes[nbFoldersKey()] = { t: now, h: Lfh, v: Lf };
      state.f = { h: Lfh, ids: Lf.map((x) => x.id) };
    } else if (Rf.h === Lfh) {
      state.f = { h: Lfh, ids: Lf.map((x) => x.id) };
    } else if (Sf && Sf.h === Lfh) {
      finalFolders = Rf.v;
    } else if (Sf && Sf.h === Rf.h) {
      writes[nbFoldersKey()] = { t: now, h: Lfh, v: Lf };
      state.f = { h: Lfh, ids: Lf.map((x) => x.id) };
    } else {
      const goneHere = new Set(Sf ? Sf.ids.filter((id) => !Lf.some((x) => x.id === id)) : []);
      const goneThere = new Set(Sf ? Sf.ids.filter((id) => !Rf.v.some((x) => x.id === id)) : []);
      const map = new Map();
      [...Lf, ...Rf.v].forEach((x) => { if (!goneHere.has(x.id) && !goneThere.has(x.id)) map.set(x.id, x); });
      finalFolders = nbNormalizeFolders([...map.values()]);
      const fh = nbContentHash(finalFolders);
      writes[nbFoldersKey()] = { t: now, h: fh, v: finalFolders };
    }
    if (finalFolders) {
      const keepOrder = folders.filter((x) => finalFolders.some((y) => y.id === x.id)).map((x) => ({ ...x, ...finalFolders.find((y) => y.id === x.id) }));
      const added = finalFolders.filter((y) => !folders.some((x) => x.id === y.id));
      const next = [...keepOrder, ...added];
      const nh = nbContentHash(nbNormalizeFolders(next));
      state.f = { h: nh, ids: next.map((x) => x.id) };
      folders.length = 0;
      next.forEach((x) => folders.push(x));
      localChanged = true;
    }

    // --- write local first, then publish ---
    if (localChanged) {
      // Re-read just before writing and copy over only what this run
      // changed, so an edit made while sync was working (a reminder set a
      // moment ago, a note just saved) is never overwritten by our older copy.
      const [fCrm, fContacts, fNotes, fFiles] = await Promise.all([getCrmData(), getContactsData(), getNotesData(), getFilesIndex()]);
      const copy = (src, dst, email) => { if (email in src) dst[email] = src[email]; else delete dst[email]; };
      touched.forEach((email) => {
        copy(crm, fCrm, email); copy(contacts, fContacts, email); copy(notes, fNotes, email); copy(files, fFiles, email);
      });
      const localWrites = { [CRM_STORAGE_KEY]: fCrm, [CONTACTS_STORAGE_KEY]: fContacts, [NOTES_STORAGE_KEY]: fNotes, [FILES_STORAGE_KEY]: fFiles };
      if (finalFolders) localWrites[FOLDERS_STORAGE_KEY] = folders;
      await chrome.storage.local.set(localWrites);
      if (blobsToRemove.length) await chrome.storage.local.remove(blobsToRemove.map(fileBlobKey));
    }

    // --- publish what fits ---
    // A record that isn't published keeps its previous last-synced state,
    // so the next run still sees it as "changed here" and never mistakes a
    // note deleted here for one that is new on the other side.
    const unpublish = (key) => {
      if (key === nbFoldersKey()) { state.f = prevState.f; return; }
      const env = writes[key];
      const email = env.e || (env.v && env.v.e);
      if (!email) return;
      if (prevState.c[email]) state.c[email] = prevState.c[email]; else delete state.c[email];
    };
    const quota = chrome.storage.sync.QUOTA_BYTES || 102400;
    const maxItems = (chrome.storage.sync.MAX_ITEMS || 512) - 16;
    const enc = new TextEncoder();
    const itemBytes = (k, v) => enc.encode(k).length + nbJsonBytes(v);
    const usedBefore = await chrome.storage.sync.getBytesInUse(null).catch(() => 0);
    let room = quota - NB_SYNC_RESERVE - usedBefore;
    let itemRoom = maxItems - Object.keys(all).length;
    const planned = Object.entries(writes).map(([key, env]) => {
      const items = nbEncode(key, env);
      const oldKeys = Object.keys(all).filter((k) => k === key || k.startsWith(`${key}#`));
      const size = Object.entries(items).reduce((s, [k, v]) => s + itemBytes(k, v), 0);
      const old = oldKeys.reduce((s, k) => s + itemBytes(k, all[k]), 0);
      return { key, env, items, oldKeys, delta: size - old, itemDelta: Object.keys(items).length - oldKeys.length };
    }).sort((a, b) => ((b.env.e ? 1 : 0) - (a.env.e ? 1 : 0)) || (a.delta - b.delta)); // deletions/markers, then smallest growth

    const toSet = {};
    let full = false;
    planned.forEach((w) => {
      if (!w.env.e && (w.delta > room || w.itemDelta > itemRoom)) {
        full = true;
        unpublish(w.key);
        return;
      }
      Object.assign(toSet, w.items);
      room -= w.delta;
      itemRoom -= w.itemDelta;
      w.oldKeys.forEach((k) => { if (!(k in w.items)) removeSync.push(k); });  // chunks no longer needed
    });

    if (Object.keys(toSet).length) {
      try {
        await chrome.storage.sync.set(toSet);
      } catch (e) {
        planned.forEach((w) => unpublish(w.key));
        removeSync.length = 0;
        if (/WRITE_OPERATIONS/i.test(String(e && e.message))) {
          scheduleNotebookSync(60000);       // Chrome's per-minute write limit
        } else if (/quota|MAX_ITEMS/i.test(String(e && e.message))) {
          full = true;
        } else {
          throw e;
        }
      }
    }
    if (removeSync.length) await chrome.storage.sync.remove(removeSync).catch(() => {});

    const used = await chrome.storage.sync.getBytesInUse(null).catch(() => 0);
    const prevStatus = (await chrome.storage.local.get(nbStatusKey()))[nbStatusKey()] || {};
    if (!full && used > quota - NB_SYNC_RESERVE) full = true;
    await chrome.storage.local.set({ [nbStateKey()]: state, [nbStatusKey()]: { used, quota, full, at: Date.now() } });
    if (full && !prevStatus.full) {
      showActionToast("Your notebook is too big to sync to your other computers - new changes stay on this one for now. I can show you what's using the space.", [
        { label: 'Show me', onClick: () => { if (mcOpenNotebook) mcOpenNotebook(':sync'); } },
        { label: 'Later', onClick: () => {} }
      ], 15000);
    }
  }

  function initNotebookSync() {
    if (!mcAccount || mcAccount === 'unknown' || !chrome.storage.sync) return;
    const localKeys = () => [CRM_STORAGE_KEY, CONTACTS_STORAGE_KEY, NOTES_STORAGE_KEY, FOLDERS_STORAGE_KEY, FILES_STORAGE_KEY];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!isExtensionContextValid()) return;
      if (area === 'local' && localKeys().some((k) => changes[k])) scheduleNotebookSync(3000);
      if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith(nbPrefix()))) scheduleNotebookSync(800);
    });
    scheduleNotebookSync(1500);
  }

  // Sidebar line: "Synced with your other computers · 12% of sync space".
  async function nbSyncStatusText() {
    const status = (await chrome.storage.local.get(nbStatusKey()))[nbStatusKey()];
    if (!status) return { text: 'Syncs to your other computers through Chrome sync.', warn: false };
    const pct = Math.min(100, Math.round((status.used / status.quota) * 100));
    if (status.full) return { text: `Sync space is full (${pct}%) - new changes stay on this computer. Shorten or delete old notes, or Export a backup.`, warn: true };
    if (pct >= 85) return { text: `Sync space almost full (${pct}%) - very long notes may stop syncing soon.`, warn: true };
    return { text: `Syncs to your other computers through Chrome sync · ${pct}% of space used.`, warn: false };
  }

  // What uses the sync space: this account's contacts (biggest first),
  // its folders/markers, and everything else sharing Chrome's 100 KB
  // (settings, achievements, other Gmail accounts' notebooks).
  async function nbSyncUsage() {
    const all = await chrome.storage.sync.get(null);
    const quota = chrome.storage.sync.QUOTA_BYTES || 102400;
    const enc = new TextEncoder();
    const size = (k) => enc.encode(k).length + nbJsonBytes(all[k]);
    const sum = (keys) => keys.reduce((n, k) => n + size(k), 0);
    const keys = Object.keys(all);
    const mine = keys.filter((k) => k.startsWith(nbPrefix()));
    const perContact = [];
    Object.entries(nbDecode(all).contacts).forEach(([key, env]) => {
      if (env.del || env.detached) return;
      perContact.push({ email: env.v.e, notes: env.v.n.length, bytes: sum(keys.filter((k) => k === key || k.startsWith(`${key}#`))) });
    });
    perContact.sort((a, b) => b.bytes - a.bytes);
    const contactBytes = perContact.reduce((n, c) => n + c.bytes, 0);
    const used = sum(keys);
    return { quota, used, perContact, notebookOther: sum(mine) - contactBytes, outside: used - sum(mine) };
  }

  // --- Hide Gmail's ads ---------------------------------------------------
  // Gmail shows a sponsored entry above the list in the Promotions/Social
  // tabs: a role="region" whose aria-label ("Ad") matches the small badge
  // inside it. That pairing works in any UI language; known ad words are
  // the fallback. The ad's wrapper is marked data-mc-ad and hidden by CSS
  // while html.mc-hide-ads is set. Never hides anything containing a real
  // email row, so a Gmail redesign can at worst show ads again.
  const AD_LABEL_RE = /^(ad|ads|sponsored|reklama|sponzorováno|sponzorované|anuncio|patrocinado|annonce|sponsorisé|anzeige|werbung|gesponsert|annuncio|sponsorizzato|advertentie|gesponsord|reklam|sponsrad|mainos|sponsoroitu|реклама|广告|広告|광고)$/i;

  function isGmailAdRegion(region) {
    if (region.querySelector('tr.zA, [data-legacy-thread-id], [role="row"], [contenteditable]')) return false;
    const label = (region.getAttribute('aria-label') || '').trim();
    if (!label || label.length > 24) return false;
    const badge = region.querySelector('span[aria-label]');
    if (badge && badge.getAttribute('aria-label').trim() === label) return true;
    return AD_LABEL_RE.test(label);
  }

  function markGmailAds() {
    const main = document.querySelector('[role="main"]');
    document.querySelectorAll('[role="region"][aria-label]').forEach((region) => {
      if (!isGmailAdRegion(region)) return;
      // Hide the outermost wrapper that holds only this ad, so no empty
      // gap is left above the list.
      let target = region;
      while (target.parentElement && target.parentElement.children.length === 1 &&
             target.parentElement !== main && target.parentElement !== document.body &&
             !target.parentElement.querySelector('tr.zA')) {
        target = target.parentElement;
      }
      if (!target.hasAttribute('data-mc-ad')) target.setAttribute('data-mc-ad', '');
    });
  }

  // Driven by the main page observer (mcScheduleAdScan) rather than one of
  // its own; scans only while the setting is on.
  function initAdHider() {
    let pending = null;
    const apply = () => {
      const on = !!mcSettings.hideGmailAds;
      document.documentElement.classList.toggle('mc-hide-ads', on);
      mcScheduleAdScan = on ? () => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; markGmailAds(); }, 150);
      } : null;
      if (on) markGmailAds();
    };
    mcSettingsListeners.push(apply);
    apply();
  }

  initAdHider();
  initCompanion();
})();
