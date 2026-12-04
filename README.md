# Mail Animal Companion

<p align="center">
  <img src="docs/banner.png" alt="Mail Animal Companion - a pixel pet for your Gmail" width="100%">
</p>

<p align="center">
  A little pixel cat or dog that lives in your Gmail, cheers you on when you hit Send,<br>
  remembers who you need to follow up with, and helps you keep your inbox tidy.
</p>

<p align="center">
  <b>Chrome Web Store:</b> coming soon &nbsp;·&nbsp;
  <a href="#install-from-source">Install from source</a> &nbsp;·&nbsp;
  <a href="PRIVACY.md">Privacy</a>
</p>

---

## Meet Mia and Annie

Pick **Mia the cat** or **Annie the dog**. Your pet sits in a small bubble in the corner of Gmail, blinks, dozes off when you're busy and wakes up when you come back. Stroke the bubble back and forth to pet it. Now and then it hops out for a walk along the bottom of the window, naps, and chases your mouse if you wiggle it nearby.

<p align="center">
  <img src="docs/menu.png" alt="The companion menu, with a follow-up nudge" width="360">
  &nbsp;
  <img src="docs/walk.png" alt="Mia out for a walk next to the bubble" width="420">
</p>

## What it does

**Send celebrations.** Every email you send or schedule gets a little celebration: a typed message from your pet, a sound and some pixel confetti. Collect all of their messages for achievements.

**Notebook.** A simple contacts notebook built into Gmail: folders, notes, files, and as many reminders per person as you like. Due reminders show up on the bubble, your pet nudges you about them, and a reminder can go straight to Google Calendar. When a note mentions a time like "next week" or "v pátek", it offers to set the reminder for you.

<p align="center">
  <img src="docs/notebook.png" alt="The Notebook with folders, reminders and notes" width="720">
</p>

**A quick typing game.** Once in a while, after you send, your pet asks if you've got a minute. Type three lines (easy, moderate, hard) against the clock with three lives, see your words per minute, then get sent back to work.

<p align="center">
  <img src="docs/send.png" alt="The send celebration asking to play" width="420">
  &nbsp;
  <img src="docs/game.png" alt="The typing game" width="420">
</p>

**Tidy up.** Spots senders you never open, helps you unsubscribe, sweeps old promotions and sets up Gmail filters. It works through Gmail's own buttons and can do it for you. It never touches starred or important mail, or people in your notebook.

**Writing coach.** A small chip in each compose window catches common slips (missing apostrophes, "could of", a/an), reminds you what you planned to tell that person, and celebrates when you cover it. An optional full grammar check runs only after you agree to send the text to LanguageTool.

**And more:** screenshots of a whole email (scroll and stitch, then crop), hiding the ads in Gmail's Promotions and Social tabs, notes from any selected text via right-click, and syncing your notebook and achievements to your other computers through Chrome sync.

Everything can be switched on or off from the extension's popup.

## Privacy

Mail Animal Companion has no servers and no analytics. Your notebook, settings and stats stay in your browser, and sync between your own computers through your Chrome sync account. Files you attach never leave the computer you added them on. Email text only leaves your browser if you turn on the optional LanguageTool grammar check and agree to it. Read the full [privacy policy](PRIVACY.md).

### Permissions

| Permission | Why |
|---|---|
| `mail.google.com` | The companion lives inside Gmail. |
| `storage`, `unlimitedStorage` | Your notebook, settings and stats. Notebook files can be up to 10 MB each. |
| `downloads` | Saving screenshots, backups and Gmail filter files. |
| `contextMenus` | The "Add as note" right-click item. |
| `mail-attachment.googleusercontent.com` | Saving an email's attachments to your notebook. |
| `api.languagetool.org` | The optional grammar check, only after you agree. |
| All sites (optional, asked on first use) | Chrome only allows tab screenshots with this permission. It's requested the first time you take a screenshot. |

## Install from source

1. Download this repository (Code → Download ZIP) and unzip it, or `git clone` it.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the folder.
4. Open or reload Gmail. Your pet appears in the bottom-right corner.

## Development

It's plain JavaScript, CSS and HTML: no build step and no dependencies.

- `content.js`, `content.css`: everything that runs in Gmail. `themes.js` (pets, sprites, pixel icons, settings) and `achievements.js` load first.
- `background.js`: a small service worker (screenshots, downloads, attachment fetching, the grammar check request).
- `popup.*`: the toolbar popup. `permissions.*`: the screenshot permission page.
- `./package.sh` builds `dist/mail-animal-companion-<version>.zip` with only the files the extension needs.
- `tools/make_bubble_sprites.py` and `tools/make_walk_sprites.py` rebuild the small pixel-art frames from the full-size art (needs Pillow).
- `CLAUDE.md` has detailed architecture notes.

After changing a content script, reload the extension on `chrome://extensions` and refresh Gmail.

## Credits and license

- Code and pixel art: [MIT License](LICENSE). The pet art was made with AI image tools and then cut and pixel-tuned by hand and script.
- Font: [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) by CodeMan38, under the SIL Open Font License (`fonts/OFL.txt`).
- Sound effects (purr, camera shutter, click): from [Pixabay](https://pixabay.com), used under the [Pixabay Content License](https://pixabay.com/service/license-summary/); not covered by the MIT license. All other sounds are synthesized in code.

Mail Animal Companion isn't affiliated with Google. Gmail is a trademark of Google LLC.
