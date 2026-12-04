// Shared achievement definitions + storage logic, used by content.js, popup.js,
// and achievements.html. Progress is stored in chrome.storage.sync under a few
// small keys (achv_seen, achv_daily, achv_weekly, achv_unlocked).

const ACHV_ICON_BASE = 'icons/Achievements/icons-pixel/';

const ACHIEVEMENTS = [
  {
    id: 'collector-cat-real',
    name: "Mia's Whole Story",
    description: "Hear every one of Mia's messages through real sends and scheduled sends.",
    category: 'collector',
    theme: 'cat',
    source: 'real',
    icon: ACHV_ICON_BASE + '12-mia.svg'
  },
  {
    id: 'collector-dog-real',
    name: "Annie's Whole Story",
    description: "Hear every one of Annie's messages through real sends and scheduled sends.",
    category: 'collector',
    theme: 'dog',
    source: 'real',
    icon: ACHV_ICON_BASE + '13-annie.svg'
  },
  { id: 'daily-20', name: 'Quick Draw', description: 'Send 20 emails in one day.', category: 'daily', threshold: 20, icon: ACHV_ICON_BASE + '01-quick-draw.svg' },
  { id: 'daily-40', name: 'On a Roll', description: 'Send 40 emails in one day.', category: 'daily', threshold: 40, icon: ACHV_ICON_BASE + '02-on-a-roll.svg' },
  { id: 'daily-60', name: 'Inbox Zero Hero', description: 'Send 60 emails in one day.', category: 'daily', threshold: 60, icon: ACHV_ICON_BASE + '03-inbox-zero-hero.svg' },
  { id: 'weekly-25', name: 'Steady Sender', description: 'Send 25 emails in one week.', category: 'weekly', threshold: 25, icon: ACHV_ICON_BASE + '04-steady-sender.svg' },
  { id: 'weekly-75', name: 'Workweek Warrior', description: 'Send 75 emails in one week.', category: 'weekly', threshold: 75, icon: ACHV_ICON_BASE + '05-workweek-warrior.svg' },
  { id: 'weekly-150', name: 'Email Machine', description: 'Send 150 emails in one week.', category: 'weekly', threshold: 150, icon: ACHV_ICON_BASE + '06-email-machine.svg' },
  { id: 'total-250', name: 'Pen Pal', description: 'Send 250 emails, total.', category: 'total', threshold: 250, icon: ACHV_ICON_BASE + '07-pen-pal.svg' },
  { id: 'total-1000', name: 'Correspondent', description: 'Send 1,000 emails, total.', category: 'total', threshold: 1000, icon: ACHV_ICON_BASE + '08-correspondent.svg' },
  { id: 'total-2500', name: 'Prolific Sender', description: 'Send 2,500 emails, total.', category: 'total', threshold: 2500, icon: ACHV_ICON_BASE + '09-prolific-sender.svg' },
  { id: 'total-3750', name: 'Inbox Legend', description: 'Send 3,750 emails, total.', category: 'total', threshold: 3750, icon: ACHV_ICON_BASE + '10-inbox-legend.svg' },
  { id: 'total-5000', name: 'Email Titan', description: 'Send 5,000 emails, total.', category: 'total', threshold: 5000, icon: ACHV_ICON_BASE + '11-email-titan.svg' },
  {
    id: 'first-avatar',
    name: 'Picture Perfect',
    description: "Customize a contact's avatar - a real photo, an upload, or a pixel character.",
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '14-picture-perfect.svg'
  },
  {
    id: 'email-correction-applied',
    name: 'Second Draft',
    description: 'Apply one of the suggested corrections to an email.',
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '15-second-draft.svg'
  },
  {
    id: 'first-sweep',
    name: 'Spring Cleaning',
    description: 'Finish your first inbox sweep.',
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '17-spring-cleaning.svg'
  },
  {
    id: 'first-unsubscribe',
    name: 'Peace and Quiet',
    description: 'Unsubscribe from a noisy sender.',
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '18-peace-and-quiet.svg'
  },
  {
    id: 'organizer-filters',
    name: 'A Place for Everything',
    description: 'Create a filters file with the inbox organizer.',
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '19-place-for-everything.svg'
  },
  {
    id: 'declutter-500',
    name: 'Declutterer',
    description: 'Clear 500 conversations with sweeps.',
    category: 'milestone',
    kind: 'action',
    icon: ACHV_ICON_BASE + '20-declutterer.svg'
  },
  // --- Added with the Notebook reminders, typing game, walks and tour ---
  // `counter` ones show progress (achv_counts[counter] / threshold) and are
  // unlocked by achvBumpCounter; the rest by achvUnlockMilestone.
  { id: 'first-contact', name: 'Little Black Book', description: 'Add your first contact to the Notebook.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '21-little-black-book.svg' },
  { id: 'notes-10', name: 'Note to Self', description: 'Write 10 notes in the Notebook.', category: 'milestone', kind: 'progress', counter: 'notes', threshold: 10, icon: ACHV_ICON_BASE + '22-note-to-self.svg' },
  { id: 'reminders-10', name: 'Promise Kept', description: 'Complete 10 reminders - mark them done, or email the person.', category: 'milestone', kind: 'progress', counter: 'remindersDone', threshold: 10, icon: ACHV_ICON_BASE + '23-promise-kept.svg' },
  { id: 'penciled-in', name: 'Penciled In', description: 'Send a reminder to Google Calendar.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '24-penciled-in.svg' },
  { id: 'game-first', name: 'Warm-Up', description: 'Finish your first typing game.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '25-warm-up.svg' },
  { id: 'game-flawless', name: 'Flawless', description: 'Win a typing game without losing a heart.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '26-flawless.svg' },
  { id: 'game-speed', name: 'Speed Demon', description: 'Win a typing game at 60 words per minute or faster.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '27-speed-demon.svg' },
  { id: 'pets-10', name: 'Best Friends', description: 'Pet your companion 10 times.', category: 'milestone', kind: 'progress', counter: 'pets', threshold: 10, icon: ACHV_ICON_BASE + '28-best-friends.svg' },
  { id: 'gotcha', name: 'Gotcha!', description: 'Let your pet catch your mouse while it is out for a walk.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '29-gotcha.svg' },
  { id: 'grand-tour', name: 'Grand Tour', description: 'Finish the tour.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '30-grand-tour.svg' },
  { id: 'say-cheese', name: 'Say Cheese', description: 'Save your first screenshot.', category: 'milestone', kind: 'action', icon: ACHV_ICON_BASE + '31-say-cheese.svg' },
  {
    id: 'achievement-hunter',
    name: 'Achievement Hunter',
    description: 'Unlock 5 other achievements.',
    category: 'milestone',
    kind: 'count',
    threshold: 5,
    icon: ACHV_ICON_BASE + '16-achievement-hunter.svg'
  }
];

const ACHV_DEFAULTS = {
  achv_seen: {},
  achv_daily: { date: '', count: 0 },
  achv_weekly: { weekStart: '', count: 0 },
  achv_total: { count: 0 },
  achv_unlocked: {},
  achv_counts: {}
};

function achvTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function achvWeekStartKey() {
  const d = new Date();
  const day = d.getDay(); // 0 = Sunday
  const diff = (day === 0 ? -6 : 1) - day; // shift to Monday
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
}

async function achvGetData() {
  return chrome.storage.sync.get(ACHV_DEFAULTS);
}

// Wipes all achievement progress back to a clean slate (all locked, all
// counters zeroed). Used by the "Reset achievements" button in the popup.
async function achvResetAll() {
  await chrome.storage.sync.set({
    achv_seen: {},
    achv_daily: { date: '', count: 0 },
    achv_weekly: { weekStart: '', count: 0 },
    achv_total: { count: 0 },
    achv_unlocked: {},
    achv_counts: {}
  });
}

function achvEnsureSeenBucket(seen, themeId, source, actionKey) {
  if (!seen[themeId]) seen[themeId] = {};
  if (!seen[themeId][source]) seen[themeId][source] = {};
  if (!seen[themeId][source][actionKey]) seen[themeId][source][actionKey] = [];
  return seen[themeId][source][actionKey];
}

function achvCollectorComplete(seen, unlocked, themeId, source) {
  const theme = SEND_FX_THEMES[themeId];
  const sendLen = theme.actions.send.messages.length;
  const scheduleLen = theme.actions.schedule.messages.length;
  const bucket = (seen[themeId] && seen[themeId][source]) || {};
  const sendSeen = bucket.send || [];
  const scheduleSeen = bucket.schedule || [];
  return sendSeen.length >= sendLen && scheduleSeen.length >= scheduleLen;
}

// Mutates `unlocked` in place if the "unlock N other achievements" meta
// achievement just became true. Returns its id if it newly unlocked, else null.
// Must be called AFTER the triggering achievement(s) have already been added
// to `unlocked`, so the count includes them.
function achvCheckMeta(unlocked) {
  const meta = ACHIEVEMENTS.find((a) => a.category === 'milestone' && a.kind === 'count');
  if (!meta || unlocked[meta.id]) return null;
  const otherCount = Object.keys(unlocked).length;
  if (otherCount >= meta.threshold) {
    unlocked[meta.id] = Date.now();
    return meta.id;
  }
  return null;
}

// Records that a specific message (by index into its pool) was shown, and
// unlocks the matching collector achievement the moment both pools are complete.
// Returns an array of newly-unlocked achievement ids (can include the meta one).
async function achvRecordMessageSeen(themeId, source, actionKey, index) {
  const data = await achvGetData();
  const seen = data.achv_seen;
  const bucket = achvEnsureSeenBucket(seen, themeId, source, actionKey);
  if (!bucket.includes(index)) bucket.push(index);
  await chrome.storage.sync.set({ achv_seen: seen });

  const id = `collector-${themeId}-${source}`;
  if (data.achv_unlocked[id] || !achvCollectorComplete(seen, data.achv_unlocked, themeId, source)) {
    return [];
  }
  const unlocked = { ...data.achv_unlocked, [id]: Date.now() };
  const newlyUnlocked = [id];
  const metaId = achvCheckMeta(unlocked);
  if (metaId) newlyUnlocked.push(metaId);
  await chrome.storage.sync.set({ achv_unlocked: unlocked });
  return newlyUnlocked;
}

// One-off achievements triggered directly by an action (not a counter) - e.g.
// customizing an avatar for the first time. Safe to call repeatedly: a
// second call for an already-unlocked id is a no-op. Returns an array of
// newly-unlocked achievement ids (can include the meta one).
async function achvUnlockMilestone(id) {
  const { achv_unlocked } = await achvGetData();
  if (achv_unlocked[id]) return [];
  const unlocked = { ...achv_unlocked, [id]: Date.now() };
  const newlyUnlocked = [id];
  const metaId = achvCheckMeta(unlocked);
  if (metaId) newlyUnlocked.push(metaId);
  await chrome.storage.sync.set({ achv_unlocked: unlocked });
  return newlyUnlocked;
}

// Adds `by` to a progress counter (achv_counts[key]) and unlocks any
// `counter` achievement that just reached its threshold. Returns an array of
// newly-unlocked achievement ids (can include the meta one).
async function achvBumpCounter(key, by = 1) {
  const { achv_counts, achv_unlocked } = await achvGetData();
  const counts = { ...achv_counts, [key]: (achv_counts[key] || 0) + by };
  const unlocked = { ...achv_unlocked };
  const newlyUnlocked = [];
  ACHIEVEMENTS.forEach((a) => {
    if (a.counter === key && !unlocked[a.id] && counts[key] >= a.threshold) {
      unlocked[a.id] = Date.now();
      newlyUnlocked.push(a.id);
    }
  });
  if (newlyUnlocked.length) {
    const metaId = achvCheckMeta(unlocked);
    if (metaId) newlyUnlocked.push(metaId);
  }
  await chrome.storage.sync.set(newlyUnlocked.length ? { achv_counts: counts, achv_unlocked: unlocked } : { achv_counts: counts });
  return newlyUnlocked;
}

// Records one real "email sent" event toward the daily/weekly volume tiers.
// Returns an array of newly-unlocked achievement ids (can be more than one).
async function achvRecordSendEvent() {
  const { achv_daily, achv_weekly, achv_total, achv_unlocked } = await achvGetData();

  const today = achvTodayKey();
  const daily = achv_daily.date === today ? { ...achv_daily } : { date: today, count: 0 };
  daily.count += 1;

  const weekStart = achvWeekStartKey();
  const weekly = achv_weekly.weekStart === weekStart ? { ...achv_weekly } : { weekStart, count: 0 };
  weekly.count += 1;

  const total = { count: achv_total.count + 1 };

  await chrome.storage.sync.set({ achv_daily: daily, achv_weekly: weekly, achv_total: total });

  const newlyUnlocked = [];
  const unlocked = { ...achv_unlocked };
  for (const a of ACHIEVEMENTS) {
    if (unlocked[a.id]) continue;
    if (a.category === 'daily' && daily.count >= a.threshold) newlyUnlocked.push(a.id);
    if (a.category === 'weekly' && weekly.count >= a.threshold) newlyUnlocked.push(a.id);
    if (a.category === 'total' && total.count >= a.threshold) newlyUnlocked.push(a.id);
  }
  if (newlyUnlocked.length) {
    for (const id of newlyUnlocked) unlocked[id] = Date.now();
    const metaId = achvCheckMeta(unlocked);
    if (metaId) newlyUnlocked.push(metaId);
    await chrome.storage.sync.set({ achv_unlocked: unlocked });
  }
  return newlyUnlocked;
}
