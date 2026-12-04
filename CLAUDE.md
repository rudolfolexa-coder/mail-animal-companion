# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

"Mail Animal Companion" (formerly "Mail Companion") — an unpacked Chrome MV3 extension that adds a virtual pet (Mia the cat or Annie the dog) to Gmail. It plays a celebration animation/sound/message when you send or schedule an email, tracks achievements, and adds a companion bubble with: a **Notebook** (contacts in folders, notes, files, optional reminders), **Tidy up** (noise tracker, unsubscribe help, inbox sweeps, filter organizer — including "do it for me" automation), a **writing coach** (pet chip in compose windows), and a screenshot tool. Pure vanilla JS/CSS/HTML — no build step, no bundler, no package.json, no test suite in the repo.

## Running / testing changes

There is no build step. To try a change:
1. Load the folder as an unpacked extension at `chrome://extensions` (enable Developer Mode → "Load unpacked").
2. Open/reload a `https://mail.google.com/*` tab.
3. **Editing `content.js`, `themes.js`, `achievements.js`, or `content.css` requires a full reload of the Gmail tab** (content scripts are injected once per page load). Editing `background.js` requires clicking the reload icon for the extension itself on `chrome://extensions`. Editing `popup.js`/`popup.html`/`popup.css` or `achievements-page.js`/`.html`/`.css` just needs the popup/page reopened.
4. There's no automated test suite or linter in the repo — verify changes in a live Gmail tab.
5. `./package.sh` builds `dist/mail-animal-companion-<version>.zip` with only the shipped files (no reference art / sprite iterations). Add new top-level files to its `FILES` list.

### Driving real Gmail with `playwright-cli`

`.playwright/ext-cft.config.json` launches a persistent Chrome-for-Testing profile with the extension loaded via `--load-extension`:

```
playwright-cli -s=gmail open https://mail.google.com --persistent --config=.playwright/ext-cft.config.json
playwright-cli -s=gmail run-code --filename=<script.js>   # script is `async page => { ... }`
```

The user signs into Gmail in that window themselves (never handle their credentials); the profile keeps the session. Gotchas:
- **Treat it as the user's real mailbox.** Keep checks read-only; anything that archives/deletes/unsubscribes/changes settings needs the user's explicit OK per action.
- `page.evaluate` runs in Gmail's main world, so it can't see content-script functions or `chrome.storage`. Read extension storage from an extension page instead (open `chrome-extension://<id>/achievements.html` in a tab and evaluate there). The id is visible in the bubble sprite's `src`.
- **Don't call `chrome.runtime.reload()`** in that profile — a command-line-loaded extension unloads and doesn't come back. Restart the session (`close` + `open`) to pick up code changes.
- `run-code` scripts have no `setTimeout` — use `page.waitForTimeout`.
- An untargeted `chrome.runtime.sendMessage` never reaches a content script — only `chrome.tabs.sendMessage(tabId, ...)` does.
- Leaving Gmail settings with unsaved changes (e.g. an import preview) raises Gmail's "Confirm discard changes" dialog, which blocks clicks until dismissed.
- The persistent test profile keeps a **stale cached copy of the extension's service worker** across restarts (content scripts and the manifest do refresh). To test new `background.js` code there, run it inside the worker with `ctx.serviceWorkers()[n].evaluate(...)`. In a normal Chrome, reloading the extension on `chrome://extensions` picks it up.

## Architecture

### Load order and shared globals

`manifest.json` injects three content scripts into Gmail in a fixed order — **`themes.js` → `achievements.js` → `content.js`** — as classic (non-module) scripts sharing one global scope. `themes.js` defines `SEND_FX_THEMES` (cat/dog theme objects: messages, sounds, accent colors), the sprite-rendering helpers, the pixel-icon set (`PIXEL_ICONS` / `pixelIcon(name, size)` — 12×12 character grids rendered as inline SVG, used instead of emoji throughout the dialog), and the feature-settings defaults (`MC_SETTINGS_KEY` / `MC_SETTINGS_DEFAULTS`). `achievements.js` defines `ACHIEVEMENTS` and the `achv*` unlock/progress functions. `content.js` (by far the largest file — one IIFE) is everything else. `popup.js` and `achievements-page.js` load `themes.js`/`achievements.js` via `<script>` tags in their own pages.

### The companion bubble and its dialog (content.js: `initCompanion`)

A single floating, draggable circular button (`.mc-companion-btn`). Clicking it opens a dialog (`.mc-companion-dialog`) whose body is swapped between "views" — each a `render*View(body, theme)` function that rebuilds `body.innerHTML` and wires its own listeners: `renderMenuView`, `renderWritingView` (→ `renderEmailHelpView` for the opt-in LanguageTool check), `renderNotebookView`, `renderTidyView`, `renderScreenshotView`, `renderAchievementsView`. No router — navigating is calling the next `render*View`. Menu-style lists get the bobbing ▶ via `renderChoiceList`/`applyChoiceHover` (which preserves inner HTML, so icons survive).

- `setDialogWide(wide, crumb)` switches the dialog to the large two-pane size used by the Notebook and Tidy up, shows the header's ◀ back button and a "Mia, the Cat › <crumb>" breadcrumb. `renderMenuView` switches it back.
- The menu has no "Writing check" entry: the writing view (incl. the opt-in LanguageTool check) is reached from the compose pill's "More checks…" link (`openWritingView`), where there's always a draft to check.
- `renderMenuView` reads the notebook/noise/tidy stats first so the pet's greeting can be a nudge: a due follow-up ("Psst! You wanted to follow up with…") beats the weekly tidy nudge, which beats a random greeting; each nudge adds a shortcut option at the top.
- The bubble idles, sleeps after 25–55s, wakes on hover/click (`scheduleSleep`/`wakeUp`). `makeDraggable` is reused for the dialog header (`makeDialogDraggable`, which ignores the close/back buttons).
- `.mc-btn-badge` on the bubble shows the due-follow-up count (refreshed on notebook storage changes and every 15 min for the midnight rollover).

### Character sprites (themes.js: `buildSplashMarkup` / `initSpriteBehavior`)

Mia and Annie are stacked, opacity-toggled PNG frames (idle/blink/sleep/talk + reaction frames) — `buildSplashMarkup(theme)` builds the markup pointing at `sprites/{mia,annie}-{state}.png`, `initSpriteBehavior(rootEl)` returns a small state machine (`setSleeping`, `setTalking`, `playReaction`, `destroy`). Reused in the bubble, the popup's theme picker, and the send/schedule splash. The bubble's per-character crop is baked into its frames by `tools/make_bubble_sprites.py`.

`sprites/` holds the canonical PNGs. The bubble uses its own 28×28 frames in `sprites/bubble/` (`buildSplashMarkup(theme, { set: 'bubble' })`) and the send/schedule card 30×30 ones in `sprites/splash/` (`{ set: 'splash' }`); the popup's theme picker still uses the full-size art. The bubble's are drawn at 2px per pixel inside a stepped pixel-circle ring on the same 2px grid (SVG masks in content.css). Regenerate both sets with `python3 tools/make_bubble_sprites.py` (needs Pillow) after changing any full-size frame. Don't rotate or non-integer-scale the bubble art; it smears the pixels. A blink frame must be pixel-identical to its idle frame except the eyes — otherwise blinks read as the whole head jittering (this happened with `annie-blink.png`).

### Storage

- `chrome.storage.sync`: small cross-device, per-person state — theme, mute, drag toggle, accent overrides, achievements (`achv_*`), feature settings (`mc_settings`).
- `chrome.storage.local` (with `unlimitedStorage`): larger/device state. **Notebook (contacts, notes, folders, files), noise tracker and tidy stats are per Gmail account**: keys are suffixed with the signed-in address (`mc_crm::me@gmail.com`). Notebook file contents live one key per file (`mc_file::<account>::<id>`) so listing never loads them; use `chrome.storage.local.getKeys()` rather than `get(null)` when scanning keys. `resolveAccountScope()` (first thing in `initCompanion`) detects the address from Gmail's tab title (fallback: the account button's aria-label), reassigns the `*_STORAGE_KEY` variables, and migrates pre-scoping unscoped data to the `/mail/u/0` account. Anything that can fire before that (right-click note, send toast) awaits `mcAccountReady`. Bubble/dialog positions and the zoom DPR baseline stay unscoped.
- **Notebook sync** (content.js: "Notebook sync"): the local copy stays the working copy; `runNotebookSync` mirrors contacts, folders, notes, reminders and file *names* into `chrome.storage.sync` (`nb1.<acct>.c.<hash>` per contact, `nb1.<acct>.f` folders; >7 KB records are split into `#n` chunks). Three-way compare against the last synced state (`mc_nbsync::<account>`): one side changed → copy it; both → union notes/files by id minus deletions; deletions are tombstones. A missing remote record is never treated as a deletion. File contents and uploaded avatars never sync (shown as "On your other computer" / initials). Publishes only what fits under the 100 KB / 512-item quota (`NB_SYNC_RESERVE` kept for settings + achievements) and shows a sidebar warning + one toast when full. "Keep on this computer only" sets `crm[email].localOnly` (never synced itself) and replaces the synced record with a `{ detached: 1, e }` marker: other computers keep their copy but mark it local-only too; "Sync again" republishes and copies merge when both sides re-enable. The Notebook's "Sync space" page (`renderNotebookView(body, theme, ':sync')`, opened from the sidebar status line or the "full" toast via `mcOpenNotebook`) lists contacts by size using `nbSyncUsage`. Only syncs per Chrome profile with Chrome sync on; an unpacked copy has its own extension ID and so its own sync data. Chrome for Testing can't sign into Chrome sync, so test the logic by simulating a second computer.
- Feature settings are applied live: `mcSettings` + `mcSettingsListeners` in content.js react to `storage.onChanged`, so popup toggles never need a Gmail reload.

### Notebook (content.js: "Mini CRM" helpers + "Notebook" section)

A deliberately simple contacts notebook (it replaced an earlier CRM with stages and a conversation log). A contact = an entry in `mc_crm` (name kept for compatibility): `{ folder, reminders: [{ id, followUp: 'YYYY-MM-DD', followUpTime: 'HH:MM' | '', followUpReason, announced }], addedAt }` (old `stage`/`activities` fields may linger in data but aren't shown). Contacts used to hold one reminder as `followUp*` fields on the entry; `crmNormalizeEntry` (run by `getCrmData` on every read, by sync on incoming records, and by import) moves it into the list with the fixed id `legacy-<date>`, so two computers converting it agree. Name/company/avatar in `mc_contacts`, notes in `mc_notes`, folders in `mc_folders` (`[{ id, name }]`, one folder per contact, '' = Unfiled), files in `mc_files` (`{ [email]: [{ id, name, type, size, addedAt }] }`) + per-file data URLs (max 10 MB each). Anyone with notes but no entry is adopted (`crmAdoptNoteContacts`), so deleting a contact deletes their notes and files too.
- `renderNotebookView` = folder tree sidebar (collapsible folders, contact rows draggable onto a folder head, rename/delete on hover, search over names/companies/notes, "+ Add <current person>") and `renderNotebookContact` (header with name/company/avatar editing, folder dropdown, Email, optional reminder, notes with a quick composer, files with "+ Add file", drag-and-drop and "+ From the open email").
- Files open by type: images in the screenshot lightbox (`showLightbox`), PDFs in a new tab, others download under their name. Email attachments are found via Gmail's `download_url="mime:name:url"` tiles (`findOpenEmailAttachments`) and fetched by background.js (`MC_FETCH_ATTACHMENT`): Gmail redirects to `mail-attachment.googleusercontent.com`, which only the extension (host permission + session cookies) can read — verified in real Gmail.
- **Reminders** (the one extra kept): any number per contact, each with an optional time; due = `crmIsDue(rem)` (date passed, and time if set). Helpers take a single reminder; `crmReminderEntries(crm)` lists `{ email, entry, rem }` soonest first. Each reminder has a Google Calendar button (`openReminderInCalendar` → Calendar's own prefilled "new event" page via `action=TEMPLATE`, the user presses Save; no API or permission). Sync merges reminders by id like notes (`rids` in the sync state). The sidebar's "Reminders" entry lists them all (`renderRemindersPage`; `renderNotebookView(body, theme, ':reminders')` opens it). The bubble badge refreshes every minute and a timed reminder gets one pop-up toast when due (`announceTimedReminders`, deduped via `entry.announced`, only within 12h; only while a Gmail tab is open). Due ones drive the bubble badge, the pet's menu nudge, and the writing coach's "you planned to…" check. Sending an email to that person completes their *due* reminders (not later ones) and offers "Follow up again?" (`crmHandleMessageSent`, fed by `captureComposeForCrm`); nothing is logged.
- **Note → reminder suggestion:** saving a note runs `suggestReminderFromText` (narrow English/Czech time phrases: tomorrow/zítra, next week/příští týden, in N days/za N dny, weekdays, "in December"/"v prosinci", "Dec 24"/"24. prosince"/"24.12."; dates more than ~6 months ahead are ignored as past events). If it finds a date that has no reminder yet, `offerReminderFromNote` (adds one) shows a "Remind you about X on …?" toast after the quill box. Keep the phrase list narrow.
- Contact card (`initContextCard`): small card next to an open compose (or the open thread's sender) for notebook contacts — reminder, latest note, "Save N attachments to notebook", "Open notebook". Hidden while the dialog is open (the dialog lives on `<html>`, outside the body observer, so open/close call `contextCard.update()` explicitly).
- Backup: JSON export (v2, includes folders and file contents) / import (merges by id, local values win) and CSV, through background.js's data-URL download handler.

### Tidy up (content.js: "Tidy up" section)

Works only through Gmail's own UI — no Gmail API/OAuth.
- **Noise tracker**: `scanInboxRows` records per-sender, per-thread (`tr.zA`, `data-legacy-thread-id`, unread = `.zE`) whether each thread was ever seen read; saves merge with storage (multiple tabs). `noisySenders` = ≥4 threads in 30 days, ≤20% opened, not in the notebook, not kept/unsubscribed.
- **Unsubscribe**: Gmail's own header "Unsubscribe" link (`role="link"`, label matched in ~19 UI languages) then its confirm dialog; body links only as a fallback (opened in a tab for the user to finish).
- **Sweeps**: preset searches always suffixed with `-is:starred -is:important -from:(<notebook contacts>)`. "Guide me" mode (`startSweep`) highlights Gmail's buttons; "do it for me" (`runAutoSweep`, `doFullTidy`, `doUnsubscribeForMe`) presses them.
- **Organizer**: builds Gmail's filter-import XML (`buildFiltersXml`); "Set it up for me" (`runOrganizerImport`) drives Settings → Filters → Import filters, handing the file to Gmail's upload input via `DataTransfer`.
- **Automation rules** (keep these when touching it): find elements by Gmail's structural markers (`[gh="mtb"]`, `act="7"`/`act="10"`, `role`, `button[name="ok"]`, `.Dj .ts` counters, aria-live notices), with text only as fallback; verify every press before the next (`pressAndVerify`); on failure throw `AutoStuck` and hand over to the manual guide — never guess; Stop works until the irreversible click (`mcAutoJob.committed`). Verified in real Gmail: the select-all checkbox (`span[role=checkbox]`) needs `click()` (mousedown/mouseup is ignored); toolbar buttons are divs; the result counter can read "of many".

### Hiding Gmail's ads (content.js: `initAdHider`)

Setting `hideGmailAds` (default on). Gmail's sponsored entry in Promotions/Social is a `role="region"` whose `aria-label` ("Ad") equals the badge `span[aria-label]` inside it — language-independent; `AD_LABEL_RE` is the fallback. `markGmailAds` sets `data-mc-ad` on the outermost single-child wrapper; CSS hides it while `html.mc-hide-ads` is set. Never mark anything containing an email row (`tr.zA`, `data-legacy-thread-id`, `role="row"`). Verified in real Gmail (Promotions); ads only appear in the real tab view, not in a `category:` search.

### Writing coach (content.js: "Writing coach" section)

Planned in layers: (1) rule-based companion checks — built; (2) on-device AI (Chrome built-in `LanguageModel`/`Proofreader`/`Rewriter`) — not built yet, availability is probed by `getOnDeviceAiStatus()` (never triggers a download); (3) opt-in cloud — the old LanguageTool check, only after the consent stored as `mc_settings.cloudGrammarConsent`.
- `initWritingCoach` attaches a pixel **pill** (`.mc-coach-chip`: "✎ 2 fixes ▾" / "✎ ✓ ▾", coloured by level) to each compose editor (`[contenteditable="true"][role="textbox"]` / `[g_editable]`), re-analysing on input (debounced) and recipient changes. It's deliberately a tool, not a second pet. Placement: in a popup compose's **title bar**, just left of Gmail's icons — `composeTitleBar` finds the bar by shape (full-width ≤60px strip at the `role="dialog"` window's top), so it's language-independent; inline replies (no dialog) fall back to the editor's top-right. Anchored by its right edge so a longer label grows leftwards. Verified in real Gmail. The breakdown popover drops down below it.
- `analyzeDraft` returns `{ id, kind: 'warn'|'tip'|'good', title, detail }`; it only reads the user's own text (`ownComposeText` strips quoted thread + signature) and uses notebook reminders for follow-up-promise checks (keyword stems of `followUpReason`, subject included).
- When a draft newly covers a planned follow-up, `onCelebrate` makes the bubble pet play its `love` reaction.
- `COACH_GRAMMAR_RULES` / `grammarFindings`: narrow, high-confidence English rules (missing apostrophes, lowercase "i", "Is I", "could of", "alot", "more then", a/an…) with one-click **Fix** via `replaceWordInEditable` (whole-word, nth occurrence, never inside quote/signature). Specific rules run before generic ones and overlapping matches are skipped, so one spot never gets two fixes. Keep new rules equally narrow — false alarms make the pet annoying.
- **One pet on screen:** the bubble stays the only pet. `onComposeRects` (popup compose window rects, every coach update) sets `--mc-dodge-x` on the bubble so it steps to the left of any compose window it would cover (Gmail docks compose bottom-right, over the bubble's corner and the compose toolbar/bin button); no dodge if there's no room (e.g. full-screen compose). Applied via CSS `translate`, which doesn't fight the idle keyframes' `transform`.

### Mini game after sending (content.js: "Mini game after sending")

Setting `miniGames` (default on). After a real send, `shouldOfferMiniGame` allows an offer at most once per `MC_GAME_OFFER_EVERY_MS` (3 h, `mc_game_last_offer` in local storage) and never during a "do it for me" job. The send card then freezes (`freezeSplashCard`) and asks; an unanswered offer closes after 12 s (not while hovered). The game is a typing game: three lines, one per tier of `MC_GAME_LINES` (easy, moderate, difficult; our own email-ish phrases), each later line locked until the previous one is done, a per-line timer bar, three hearts (`heart`/`heartEmpty` pixel icons); a wrong Enter or a timeout costs a heart. Results: WPM over finished lines, accuracy over keystrokes, best, plays (`mc_game_stats` in sync), then the pet says "back to work" (`MC_GAME_TEXT`). The stats also show in a "Typing game" box at the top of the dialog's Achievements view (`gameStatsHtml`). Keys are stopped from reaching Gmail's shortcuts. Game classes are prefixed (`mcg-*`/`send-fx-game-*`) because Gmail's CSS styles short names like `.next`. `makeSplashCardDraggable` ignores pointerdown on buttons/inputs/the game (pointer capture would steal their clicks). Testing tip: the send detector ignores further toasts under a target it already fired on, so give each fake "Message sent" toast its own fresh container.

### Out for a walk (content.js: `initWanderingPet`)

Setting `wanderingPet` (default on). Every 6–14 min (first after 1.5–3 min) the pet hops out of the bubble and walks along the bubble's resting baseline: a stroll left (or right when there's no room), then sits, or lies down and naps (z's), or wanders on; then walks back and hops in. The bubble shows a `paw` pixel icon meanwhile (`.mc-pet-out`), so there's still one pet on screen. Click it: happy sound, hop, runs home. It hops out of / back into the bubble in an arc (`hop`: grows/shrinks and fades, the bubble pet fading and popping back via `.mc-pet-out` / `.mc-pet-back`). While out and awake it chases a nearby moving mouse along the ground (`runChase`: run far / walk near / stand under it), pounces when the cursor is just above it, and a landing on the cursor is a catch (happy sound, hearts); max 9 s per chase, 2 chases per walk, a napping pet ignores the mouse, `pointermove` is only listened to while it's out. Walk step order and a small body lift per pet are in `GAIT` (Mia's drawn cycle has two near-identical frames, so hers reuses the in-between frame as a sixth step). Skipped/aborted while the dialog, a popup compose (`setComposeOpen` from the coach's compose rects) or the send card is up, in a hidden tab, with reduced motion, or when the bubble is pressed. Frames: `sprites/walk/{mia,annie}.png`, built by `tools/make_walk_sprites.py` from `art-src/pets-walk-sheet.png` (not shipped): rows walk ×5, run ×5, poses stand/sit/lie/sleep/extra, 47×34 cells drawn at 2px per pixel, all facing right (mirrored with the `scale` property). Keep `FW`/`FH` and the CSS `background-size` in step with the tool's printed cell size. The menu's "Go for a walk" option (`mcStartWalk`) sends it out right away; automated tests can also send `{ type: 'MC_WALK_NOW' }` to the Gmail tab from an extension page.

### Tour (content.js: `renderTourView`)

The pet walks through the features in the dialog, one step per screen (`tourSteps`: the pet as its talking bubble, pixel icon, typed text, dots, Back/Next, and a "try it" button for Notebook / Tidy up / walk). Shown once automatically ~4 s after Gmail loads on first run (`MC_TOUR_SEEN_KEY` in sync storage, so not again on other computers; skipped while a compose window is open) and from the menu's "Take the tour". The "this is my bubble" step pulses a ring around the bubble (`.mc-tour-spot`). `endTour` (also called by `closeDialog`) stops the sprite and the ring.

### Effects, achievements, background

- `playEffect(theme, actionKey, muted, source)` drives the send/schedule celebration (sound + typewritten message + sprite talk), cleaned up via `createPausableTimeout` (hover pauses). `pixelConfetti` is reused for tidy celebrations.
- `achievements.js` tracks unlocks in `chrome.storage.sync` across `collector`, `daily`/`weekly`/`total`, and `milestone` (one-off actions incl. the Tidy-up ones: `first-sweep`, `first-unsubscribe`, `organizer-filters`, `declutter-500`). Icons are 32×32 pixel SVGs in `icons/Achievements/icons-pixel/`.
- `background.js` is a thin service worker: grammar-check fetch (dodges Gmail's CSP), `captureVisibleTab` for screenshots, `downloads.download` for data-URL files (images, backups, filter files, notebook files), the Notebook's attachment fetch, and the "Add as note" context menu.

### Screenshot capture

**Permissions:** host access is Gmail, `mail-attachment.googleusercontent.com` (Notebook attachment fetch) and LanguageTool only. `captureVisibleTab` needs all-sites access, so `<all_urls>` is an *optional* host permission: the screenshot view checks `MC_HAS_SCREENSHOT_ACCESS` first and, if missing, `renderScreenshotPermissionView` opens `permissions.html`, which calls `chrome.permissions.request` on a click (content scripts can't).


Captures a full open message by scroll-and-stitch (`captureFullMessage` → `captureVisibleTab` per segment → `stitchSegments`, trimming blank rows), then an in-place crop overlay (`openCropTool`/`wireCropInteractions`) before saving via background.js.

### The zoom-compensation trick (content.js `initCompanion`, content.css keyframes)

The bubble keeps a constant *physical* size regardless of page zoom: the first-load `devicePixelRatio` is stored (`MC_ZOOM_DPR_KEY`) and `--mc-zoom-fix` (`baselineDpr / current dpr`) is consumed *inside* the `mc-btn-idle`/`mc-btn-sleep` keyframes as `scale(var(--mc-zoom-fix, 1))` — an inline transform would be clobbered by the idle-bounce animation.
