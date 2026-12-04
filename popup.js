const listEl = document.getElementById('theme-list');
const statusEl = document.getElementById('status');
const testSendBtn = document.getElementById('test-send-btn');
const testScheduleBtn = document.getElementById('test-schedule-btn');
const muteToggle = document.getElementById('mute-toggle');
const dragToggle = document.getElementById('drag-toggle');
const achievementsLink = document.getElementById('achievements-link');
const achievementsCount = document.getElementById('achievements-count');
const mainView = document.getElementById('main-view');
const achievementsView = document.getElementById('achievements-view');
const achievementsBackBtn = document.getElementById('achievements-back-btn');
const achvResetBtn = document.getElementById('achv-reset-btn');

// Populated once in init() from chrome.storage.sync - lets each character's
// customized accent color (picked right here in the popup) persist across
// opens, instead of always showing the built-in default.
let accentOverrides = {};

function applyThemeColors(themeId) {
  const theme = applyAccentOverride(SEND_FX_THEMES[themeId] || SEND_FX_THEMES[SEND_FX_DEFAULT_THEME], accentOverrides);
  document.documentElement.style.setProperty('--theme-accent', theme.accentColor);
  document.documentElement.style.setProperty('--theme-accent-text', getContrastTextColor(theme.accentColor));
}

async function setAccentOverride(themeId, color) {
  const { [MC_ACCENT_OVERRIDES_KEY]: stored } = await chrome.storage.sync.get({ [MC_ACCENT_OVERRIDES_KEY]: {} });
  stored[themeId] = color;
  await chrome.storage.sync.set({ [MC_ACCENT_OVERRIDES_KEY]: stored });
  accentOverrides = stored;
}

async function clearAccentOverride(themeId) {
  const { [MC_ACCENT_OVERRIDES_KEY]: stored } = await chrome.storage.sync.get({ [MC_ACCENT_OVERRIDES_KEY]: {} });
  delete stored[themeId];
  await chrome.storage.sync.set({ [MC_ACCENT_OVERRIDES_KEY]: stored });
  accentOverrides = stored;
}

function render(selectedId) {
  listEl.innerHTML = '';
  Object.values(SEND_FX_THEMES).forEach((baseTheme) => {
    const theme = applyAccentOverride(baseTheme, accentOverrides);
    // A plain div, not a button - the color input and reset button inside
    // it are themselves interactive, and a button can't legally nest them.
    const card = document.createElement('div');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.className = 'theme-card' + (theme.id === selectedId ? ' selected' : '');
    card.style.setProperty('--accent', theme.accentColor);
    card.innerHTML = `
      <span class="theme-icon">${buildSplashMarkup(theme)}</span>
      <span class="theme-label">${theme.label}</span>
      <span class="theme-color-row">
        <input type="color" class="theme-color-input" value="${theme.accentColor}" title="${theme.label}'s accent color">
        <button type="button" class="theme-color-reset" title="Reset to default">↺</button>
      </span>
    `;
    initSpriteBehavior(card.querySelector('.theme-icon'));

    const selectThisTheme = () => selectTheme(baseTheme.id);
    card.addEventListener('click', (e) => {
      if (e.target.closest('.theme-color-row')) return;
      selectThisTheme();
    });
    card.addEventListener('keydown', (e) => {
      if (e.target.closest('.theme-color-row')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectThisTheme();
      }
    });

    const colorInput = card.querySelector('.theme-color-input');
    colorInput.addEventListener('click', (e) => e.stopPropagation());
    // 'change' (not 'input') so this only writes once the native color
    // picker is closed/confirmed, instead of on every drag tick.
    colorInput.addEventListener('change', async () => {
      await setAccentOverride(baseTheme.id, colorInput.value);
      render(selectedId);
    });

    card.querySelector('.theme-color-reset').addEventListener('click', async (e) => {
      e.stopPropagation();
      await clearAccentOverride(baseTheme.id);
      render(selectedId);
    });

    listEl.appendChild(card);
  });
  applyThemeColors(selectedId);
}

async function selectTheme(themeId) {
  await chrome.storage.sync.set({ theme: themeId });
  render(themeId);
  statusEl.textContent = `${SEND_FX_THEMES[themeId].label} theme selected.`;
}

async function init() {
  const { theme, muted, dragEnabled, [MC_ACCENT_OVERRIDES_KEY]: overrides } = await chrome.storage.sync.get({
    theme: SEND_FX_DEFAULT_THEME,
    muted: false,
    dragEnabled: true,
    [MC_ACCENT_OVERRIDES_KEY]: {}
  });
  accentOverrides = overrides;
  render(theme);
  muteToggle.checked = muted;
  dragToggle.checked = dragEnabled;

  const { achv_unlocked } = await chrome.storage.sync.get({ achv_unlocked: {} });
  const unlockedCount = ACHIEVEMENTS.filter((a) => achv_unlocked[a.id]).length;
  achievementsCount.textContent = `Achievements (${unlockedCount}/${ACHIEVEMENTS.length})`;
}

async function preview(action) {
  const { theme } = await chrome.storage.sync.get({ theme: SEND_FX_DEFAULT_THEME });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.startsWith('https://mail.google.com/')) {
    statusEl.textContent = 'Open Gmail in the active tab to preview.';
    return;
  }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'SEND_FX_PREVIEW', themeId: theme, action });
    statusEl.textContent = `Playing ${action} preview in Gmail…`;
  } catch (e) {
    statusEl.textContent = 'Reload the Gmail tab, then try again.';
  }
}

testSendBtn.addEventListener('click', () => preview('send'));
testScheduleBtn.addEventListener('click', () => preview('schedule'));

muteToggle.addEventListener('change', async () => {
  await chrome.storage.sync.set({ muted: muteToggle.checked });
  statusEl.textContent = muteToggle.checked ? 'Sounds muted.' : 'Sounds unmuted.';
});

dragToggle.addEventListener('change', async () => {
  await chrome.storage.sync.set({ dragEnabled: dragToggle.checked });
  statusEl.textContent = dragToggle.checked ? 'You can drag companion elements again.' : 'Companion elements are locked in place.';
});

const ACHV_CATEGORY_LABELS = {
  collector: 'Message Collector',
  daily: 'Daily Volume',
  weekly: 'Weekly Volume',
  total: 'Lifetime Total',
  milestone: 'Milestones'
};

async function renderAchievementsView() {
  const rowsEl = document.getElementById('achv-rows');
  rowsEl.textContent = 'Loading…';

  const data = await achvGetData();
  const unlockedIds = new Set(Object.keys(data.achv_unlocked));
  const totalCount = ACHIEVEMENTS.length;
  const unlockedCount = ACHIEVEMENTS.filter((a) => unlockedIds.has(a.id)).length;

  document.getElementById('achv-overall-fill').style.width = `${Math.round((unlockedCount / totalCount) * 100)}%`;
  document.getElementById('achv-overall-text').textContent = `${unlockedCount} / ${totalCount} unlocked`;

  const today = achvTodayKey();
  const weekStart = achvWeekStartKey();
  const dailyCount = data.achv_daily.date === today ? data.achv_daily.count : 0;
  const weeklyCount = data.achv_weekly.weekStart === weekStart ? data.achv_weekly.count : 0;
  const lifetimeCount = data.achv_total.count;

  rowsEl.innerHTML = ['collector', 'daily', 'weekly', 'total', 'milestone'].map((category) => {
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
        <div class="achv-row ${unlocked ? 'unlocked' : ''}">
          <div class="achv-row-icon"><img src="${chrome.runtime.getURL(a.icon)}" alt=""></div>
          <div class="achv-row-body">
            <div class="achv-row-name">${a.name}</div>
            <div class="achv-row-desc">${a.description}</div>
            <div class="achv-row-bar"><div class="achv-row-fill" style="width:${pct}%"></div></div>
            <div class="achv-row-progress">${progressText}</div>
          </div>
        </div>`;
    }).join('');
    return `<div class="achv-category"><h4>${ACHV_CATEGORY_LABELS[category]}</h4>${itemsHtml}</div>`;
  }).join('');
}

achievementsLink.addEventListener('click', () => {
  mainView.style.display = 'none';
  achievementsView.style.display = 'block';
  renderAchievementsView();
});

achievementsBackBtn.addEventListener('click', () => {
  achievementsView.style.display = 'none';
  mainView.style.display = 'block';
});

achvResetBtn.addEventListener('click', async () => {
  if (!confirm('Reset all achievement progress? This can\'t be undone.')) return;
  await achvResetAll();
  await renderAchievementsView();
  achievementsCount.textContent = `Achievements (0/${ACHIEVEMENTS.length})`;
});

init();

// --- Features (MC_SETTINGS_KEY / MC_SETTINGS_DEFAULTS live in themes.js) ---
// Every [data-setting] control reads and writes one field of the shared
// settings object; content.js picks changes up live.
const featuresStatus = document.getElementById('features-status');
const forgetNoiseBtn = document.getElementById('forget-noise-btn');

async function initFeatures() {
  const { [MC_SETTINGS_KEY]: saved } = await chrome.storage.sync.get({ [MC_SETTINGS_KEY]: {} });
  const settings = { ...MC_SETTINGS_DEFAULTS, ...saved };
  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.getAttribute('data-setting');
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = String(settings[key]);
    el.addEventListener('change', async () => {
      const { [MC_SETTINGS_KEY]: current } = await chrome.storage.sync.get({ [MC_SETTINGS_KEY]: {} });
      const value = el.type === 'checkbox' ? el.checked : Number(el.value);
      await chrome.storage.sync.set({ [MC_SETTINGS_KEY]: { ...MC_SETTINGS_DEFAULTS, ...current, [key]: value } });
      featuresStatus.textContent = 'Saved - Gmail picks it up right away.';
    });
  });
}

// Deletes what the noise tracker has learned, for every Gmail account in
// this browser (its data is stored per account as "mc_noise::<address>").
// Two clicks, so it can't happen by accident.
let forgetArmed = false;
forgetNoiseBtn.addEventListener('click', async () => {
  if (!forgetArmed) {
    forgetArmed = true;
    forgetNoiseBtn.textContent = 'Click again to forget';
    setTimeout(() => {
      forgetArmed = false;
      forgetNoiseBtn.textContent = 'Forget learned senders';
    }, 4000);
    return;
  }
  forgetArmed = false;
  // getKeys() avoids loading every stored value (notebook files can be big).
  const allKeys = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
  const keys = allKeys.filter((k) => k === 'mc_noise' || k.startsWith('mc_noise::'));
  if (keys.length) await chrome.storage.local.remove(keys);
  forgetNoiseBtn.textContent = 'Forget learned senders';
  featuresStatus.textContent = keys.length ? 'Forgot everything I learned about your senders.' : 'Nothing learned yet.';
});

initFeatures();

// Whether Chrome's built-in (on-device) AI is usable here - asked from the
// popup because extension pages are where Chrome exposes it most reliably.
// Only asks; never starts a model download.
async function showAiStatus() {
  const el = document.getElementById('ai-status');
  // Each probe names the language it would use (English) - Chrome warns otherwise.
  const probe = async (name, options) => {
    const api = globalThis[name];
    if (!api || typeof api.availability !== 'function') return 'missing';
    try { return await api.availability(options); } catch (_) { return 'error'; }
  };
  const status = {
    prompt: await probe('LanguageModel', { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }),
    proofreader: await probe('Proofreader', { expectedInputLanguages: ['en'] }),
    rewriter: await probe('Rewriter', { expectedInputLanguages: ['en'], outputLanguage: 'en' })
  };
  const values = Object.values(status);
  let text;
  if (values.includes('available')) text = 'On-device AI: ready on this computer';
  else if (values.includes('downloadable') || values.includes('downloading')) text = 'On-device AI: supported (model downloads on first use)';
  else if (values.every((v) => v === 'missing')) text = 'On-device AI: not offered by this Chrome';
  else text = 'On-device AI: not available on this computer';
  el.textContent = text;
  el.title = `Prompt: ${status.prompt} · Proofreader: ${status.proofreader} · Rewriter: ${status.rewriter}`;
}

showAiStatus();
