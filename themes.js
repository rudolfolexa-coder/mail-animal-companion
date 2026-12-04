// Shared theme definitions used by both the popup and the content script.
//
// An action's sound can optionally point at real audio files by adding
// { folder: 'sounds/<theme>/<action>', prefix, max } - drop numbered files
// there, e.g. sounds/cat/schedule/purr-01.mp3, purr-02.mp3, ... up to `max`.
// Gaps are fine - content.js tries a few random picks and falls back to
// `synthFallback` if a file is missing. Without a `folder`, content.js goes
// straight to the synthesized sound.

const SEND_FX_DEFAULT_THEME = 'cat';

const SEND_FX_THEMES = {
  cat: {
    id: 'cat',
    label: 'Mia',
    characterName: 'Mia, the Cat',
    accentColor: '#F5B3FF',
    furColor: '#8B8D90',
    eyeColor: '#D8DE7C',
    actions: {
      send: {
        effectMs: 4200,
        sound: { synthFallback: 'meow' },
        messages: [
          'Purrfect! Email sent.',
          'Meow-nificent send!',
          'Nailed it. 🐾',
          'Sent with feline grace.',
          'Pawsitively delivered!',
          'Claw-some send!',
          'That email really pounced off!',
          "Fur real, it's sent.",
          'Whisker away and it’s gone!',
          'Cat-tastic delivery!',
          'Sent faster than a laser pointer chase.',
          'Meow mail, on its way!',
          "That's the cat's meow of emails.",
          'Pawsome job, human.',
          'Sent it like a boss cat.',
          'Zero hairballs, all delivered.',
          'One swipe, fully sent.',
          'Purrsistence paid off!',
          "Cat-ch you later, email's gone.",
          "Sent so smooth, even the cat's impressed.",
          'Nine lives, one perfect send.',
          "Claw-ver move, that email's away.",
          'Meow! Right on target.',
          'Sending complete, no cat-astrophes.',
          'That send had real cat-titude.',
          'Off it goes, quick as a pounce.',
          'Delivered with paw-fection.',
          "Meowvelous! It's sent.",
          'Fetch that — oh wait, wrong animal. Sent!',
          'Purr-cision sending achieved.'
        ]
      },
      schedule: {
        effectMs: 5800,
        // Recorded purrs are mastered louder than the other clips, so this
        // one gets its own quieter volume instead of the 0.6 default.
        sound: { folder: 'sounds/cat/schedule', prefix: 'purr', max: 4, synthFallback: 'purr', volume: 0.35 },
        messages: [
          "Purring patiently... it'll send later.",
          'Scheduled! Time for a cat nap.',
          'This one’s simmering like a warm patch of sun.',
          'Purr mode: engaged. Sending later.',
          'Curled up and waiting to send.',
          'Patience of a cat watching a mouse hole.',
          "It'll pounce out at the scheduled time.",
          'Napping now, sending later.',
          'On the windowsill, waiting for the right moment.',
          "Purring away until it's go-time.",
          'Set to send — now, where’s that sunbeam...',
          'This email is marinating like a lazy Sunday nap.',
          'Scheduled and chill.',
          'Purrfectly timed for later.',
          'Waiting it out, whiskers twitching.',
          "It'll leave the drafts pile right on schedule.",
          "Patiently perched, ready to pounce at send time.",
          'Purring contentedly until launch time.',
          'Set. Now back to grooming.',
          "This one's snoozing until its cue.",
          'Scheduled for later — cats are experts at waiting.',
          'Quietly purring in the background.',
          "Timed to perfection, now let's nap.",
          "It'll slip out later, sneaky as a cat at 3am.",
          'On standby, purring like an engine.',
          'Set for later. Zen mode: activated.',
          "This one's on a cat's schedule now.",
          'Waiting it out with practiced patience.',
          'Purr-gramed to send later.',
          'Scheduled — now, about that nap...'
        ]
      }
    }
  },
  dog: {
    id: 'dog',
    label: 'Annie',
    characterName: 'Annie, the Dog',
    accentColor: '#B3E5FF',
    furColor: '#B98A5C',
    earColor: '#6B6660',
    chestColor: '#F4F0E1',
    eyeColor: '#5C4327',
    actions: {
      send: {
        effectMs: 4200,
        sound: { synthFallback: 'woof' },
        messages: [
          'Good girl! Email sent.',
          'Woof! Delivered.',
          'Fetch complete! 🐾',
          "Zoomies! It's on its way.",
          'Tail-waggingly delivered!',
          'Sent like a dog chasing a squirrel.',
          'Best fetch ever — email delivered!',
          'Paw-sitively sent!',
          "Bark! It's gone.",
          'Delivered faster than treat time.',
          "Good dog energy, email's away.",
          'Sent with a full-body wag.',
          'That email really ran for it.',
          'Woof woof, mission accomplished!',
          'Off like a dog at the dog park gate.',
          'Sent — belly rubs all around!',
          'Bounding out the door, straight to the inbox.',
          'Delivered with maximum enthusiasm.',
          "Zoom zoom, email's gone!",
          'That send deserves a treat.',
          'Sniffed it out and sent it.',
          'Ears up, tail wagging — email sent!',
          'Good girl status: achieved.',
          'Sent so fast it left dust behind.',
          'Fetch: successful. Email: delivered.',
          'One good girl, one great send.',
          'Delivered with puppy-dog enthusiasm.',
          "Woof! Straight into their inbox.",
          'Chased it down and sent it home.',
          'Bark-solutely delivered!'
        ]
      },
      schedule: {
        effectMs: 5800,
        sound: { synthFallback: 'whine' },
        messages: [
          "Sit. Stay. It'll send later.",
          'Patiently waiting by the door for send time.',
          'Scheduled! Time to settle down.',
          'Good girl, waiting it out.',
          'On standby, tail slowly wagging.',
          'Staying put until the scheduled time.',
          "It'll bound out the door right on time.",
          "Waiting for send time like it's dinner time.",
          'Ears perked, patiently on watch.',
          'Set to send — now, a nice long nap.',
          "This one's on a leash until send time.",
          'Good dog, holding the sit-stay.',
          'Waiting quietly, tail thumping softly.',
          'Scheduled and settling in for a snooze.',
          "It'll dash out the moment it's time.",
          'On guard duty until launch time.',
          'Patiently watching the clock like it’s a squirrel.',
          "Set for later — practicing good behavior.",
          "This one's resting until its moment.",
          'Waiting like a good girl at the window.',
          'Scheduled for later, tail still wagging.',
          'Holding steady until send time.',
          'Good girl energy, patient edition.',
          "It'll fetch its moment right on schedule.",
          'Set. Now, where’s that favorite toy...',
          'Patiently pacing until go-time.',
          "Timed to perfection, now let's rest.",
          "This one's on standby, ears alert.",
          'Waiting it out with puppy patience.',
          'Scheduled — now for a well-earned nap.'
        ]
      }
    }
  }
};

// Lets each character's accent color be customized (from the toolbar
// popup) without touching its built-in default - keyed by theme id in
// chrome.storage.sync so it syncs across devices like everything else.
const MC_ACCENT_OVERRIDES_KEY = 'mc_accent_overrides';

// Returns `theme` with its accentColor swapped for a stored override, or
// `theme` unchanged if the user never customized it - a shallow copy only
// when overridden, so the shared SEND_FX_THEMES objects are never mutated.
function applyAccentOverride(theme, overrides) {
  const override = overrides && overrides[theme.id];
  return override ? Object.assign({}, theme, { accentColor: override }) : theme;
}

// Standard YIQ perceived-brightness formula, 0 (black) - 255 (white).
function getColorBrightness(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000;
}

// A free-form accent color can land anywhere from near-black to near-white,
// but every place that uses accentColor as a *background* still assumes the
// app's default dark (#1f1f1f) text. This picks whichever of dark/cream
// text stays readable.
function getContrastTextColor(hex) {
  return getColorBrightness(hex) > 150 ? '#1f1f1f' : '#F4F0E1';
}

// Mia and Annie are hand-painted sprite frames (idle/blink/sleep/talk) rather
// than the flat-vector shapes used elsewhere in the app - a from-scratch
// vector redesign didn't land, and this is the art that did. The four frames
// are stacked and opacity-toggled by initSpriteBehavior() below instead of
// animating parts of one shape, so there's no fx-eye/fx-pupil hook here.
// opts.set: a low-res pixel-art frame set drawn at 2px per pixel with
// pixelated scaling (made by tools/make_bubble_sprites.py) - 'bubble' (28x28,
// pre-cropped to the bubble's circle) or 'splash' (30x30, the send/schedule
// card). Omitted: the full-size art in sprites/.
function buildSplashMarkup(theme, opts = {}) {
  const dir = opts.set === 'bubble' || opts.set === 'splash' ? `${opts.set}/` : '';
  const base = `sprites/${dir}${theme.id === 'dog' ? 'annie' : 'mia'}`;
  // draggable="false" stops the browser's native image drag-and-drop from
  // hijacking the companion button's own pointer-based drag (a real <img>
  // is draggable by default, unlike the inline SVGs this replaced).
  const frame = (state) => `<img class="mc-sprite-layer mc-sprite-${state}" src="${chrome.runtime.getURL(base + '-' + state + '.png')}" alt="" draggable="false">`;
  // Extra frames only used for the wake-up reaction (see playReaction()
  // below) - Mia's "love" reaction reuses the happy closed-eye blink frame
  // above as its first beat, so only Annie needs a dedicated love-1 file.
  const reactionFrames = theme.id === 'dog'
    ? [frame('angry-1'), frame('love-1'), frame('love-2')]
    : [frame('angry-1'), frame('angry-2'), frame('love-2')];
  return `
    <span class="mc-sprite">
      ${frame('idle')}
      ${frame('blink')}
      ${frame('sleep')}
      ${frame('talk')}
      ${reactionFrames.join('\n      ')}
    </span>`;
}

// Wires up the idle blink loop for a sprite built by buildSplashMarkup() and
// returns a controller to switch it into sleeping or talking. Call once per
// mounted sprite; call destroy() before the element is thrown away or
// re-built (e.g. on theme change) to stop its timers.
function initSpriteBehavior(rootEl) {
  const idle = rootEl.querySelector('.mc-sprite-idle');
  if (!idle) return null;
  const blink = rootEl.querySelector('.mc-sprite-blink');
  const sleep = rootEl.querySelector('.mc-sprite-sleep');
  const talk = rootEl.querySelector('.mc-sprite-talk');
  const angry1 = rootEl.querySelector('.mc-sprite-angry-1');
  const angry2 = rootEl.querySelector('.mc-sprite-angry-2');
  const love1 = rootEl.querySelector('.mc-sprite-love-1') || blink;
  const love2 = rootEl.querySelector('.mc-sprite-love-2');

  let mode = 'idle';
  let blinkTimeoutId = null;
  let talkIntervalId = null;
  let reactionStepId = null;
  let reactionEndId = null;

  function setOpacity(el, value) { if (el) el.style.opacity = value; }

  function blinkOnce() {
    setOpacity(blink, '1');
    setTimeout(() => { if (mode === 'idle') setOpacity(blink, '0'); }, 130);
  }
  function scheduleBlink() {
    clearTimeout(blinkTimeoutId);
    blinkTimeoutId = setTimeout(() => {
      blinkOnce();
      scheduleBlink();
    }, 2200 + Math.random() * 3200);
  }
  function stopAll() {
    clearTimeout(blinkTimeoutId);
    clearInterval(talkIntervalId);
    clearTimeout(reactionStepId);
    clearInterval(reactionStepId);
    clearTimeout(reactionEndId);
    setOpacity(blink, '0');
    setOpacity(sleep, '0');
    setOpacity(talk, '0');
    setOpacity(angry1, '0');
    setOpacity(angry2, '0');
    setOpacity(love1, '0');
    setOpacity(love2, '0');
  }

  function setSleeping(on) {
    stopAll();
    if (on) {
      mode = 'sleep';
      setOpacity(sleep, '1');
    } else {
      mode = 'idle';
      scheduleBlink();
    }
  }

  function setTalking(on) {
    stopAll();
    if (on) {
      mode = 'talk';
      let flipped = false;
      talkIntervalId = setInterval(() => {
        flipped = !flipped;
        setOpacity(talk, flipped ? '1' : '0');
      }, 160);
    } else {
      mode = 'idle';
      scheduleBlink();
    }
  }

  const REACTION_MS = 1400;
  const LOVE_SWAP_MS = 500;

  // Briefly swaps in a grumpy (angry1, or angry2 picked at random for Mia
  // who has two near-identical scowl frames - alternating between them
  // read as spinning rather than blinking, so just hold one) or smitten
  // (love1 -> love2) expression when the companion is poked awake, then
  // settles back into the normal idle blink loop on its own - kept in
  // sync with the reaction emoji in content.js's wakeUp() so the face
  // never contradicts it.
  function playReaction(kind) {
    stopAll();
    mode = 'reaction';
    if (kind === 'love') {
      setOpacity(love1, '1');
      reactionStepId = setTimeout(() => {
        setOpacity(love1, '0');
        setOpacity(love2, '1');
      }, LOVE_SWAP_MS);
    } else {
      const angryFrame = (angry2 && Math.random() < 0.5) ? angry2 : angry1;
      setOpacity(angryFrame, '1');
    }
    reactionEndId = setTimeout(() => {
      if (mode === 'reaction') setSleeping(false);
    }, REACTION_MS);
  }

  scheduleBlink();

  return {
    setSleeping,
    setTalking,
    playReaction,
    destroy() {
      clearTimeout(blinkTimeoutId);
      clearInterval(talkIntervalId);
      clearTimeout(reactionStepId);
      clearInterval(reactionStepId);
      clearTimeout(reactionEndId);
    }
  };
}

// Feature switches from the popup's "Features" section, stored together in
// chrome.storage.sync and applied live by content.js (storage.onChanged), so
// flipping one never needs a Gmail reload. Shared here because both the
// popup and the content script load this file.
const MC_SETTINGS_KEY = 'mc_settings';
const MC_SETTINGS_DEFAULTS = {
  contactCard: true,    // contact card next to compose / open thread
  followUpBadge: true,  // red due-follow-up count on the bubble
  noiseTracker: true,   // learn which senders are never opened
  tidyNudge: true,      // weekly "your inbox could use a tidy" greeting
  autoCountdown: 5,     // seconds before a "Do it for me" job starts (3/5/10)
  writingCoach: true,   // pet chip with companion checks in compose windows
  hideGmailAds: true,   // hide the sponsored rows at the top of Promotions/Social
  miniGames: true,      // now and then, offer a quick typing game after sending
  wanderingPet: true,   // now and then, the pet goes for a walk along the bottom
  cloudGrammarConsent: false // allow the opt-in LanguageTool check to send email text
};

// Tiny pixel-art UI icons used in place of emoji inside the companion dialog,
// so its buttons match the hand-pixeled sprites/achievement art instead of
// the OS emoji font. Each icon is a 12x12 grid: '.' is transparent, every
// other character is a key into PIXEL_ICON_PALETTE ('#' = the same #1f1f1f
// outline the achievement icons use). Rendered as inline SVG so it needs no
// web_accessible_resources entry and inherits no font metrics.
const PIXEL_ICON_PALETTE = {
  '#': '#1f1f1f', // outline
  w: '#F4F0E1',   // cream / paper
  l: '#C9C3B0',   // light grey
  g: '#8E939B',   // grey
  y: '#F2B33D',   // gold
  o: '#C9822B',   // gold shade
  r: '#D9534F',   // red
  b: '#7FB2E5',   // blue
  n: '#8A5A3C',   // brown
  k: '#E8B48C'    // skin
};

const PIXEL_ICONS = {
  // Four toes of about the same size (8-9 pixels each) over the pad.
  paw: [
    '............',
    '...gg..gg...',
    '..ggg..ggg..',
    '..ggg..ggg..',
    'gg.gg..gg.gg',
    'ggg......ggg',
    'ggg.gggg.ggg',
    '.g.gggggg.g.',
    '..gggggggg..',
    '..gggggggg..',
    '...gggggg...',
    '............'
  ],
  calendar: [
    '..#....#....',
    '############',
    '#rrrrrrrrrr#',
    '#rrrrrrrrrr#',
    '############',
    '#wwwwwwwwww#',
    '#w##w##w##w#',
    '#wwwwwwwwww#',
    '#w##w##wwww#',
    '#wwwwwwwwww#',
    '############',
    '............'
  ],
  lock: [
    '....####....',
    '...#gggg#...',
    '..#g#..#g#..',
    '..#g#..#g#..',
    '..#g#..#g#..',
    '.##########.',
    '.#yyyyyyyy#.',
    '.#yyy##yyy#.',
    '.#yyy##yyy#.',
    '.#oooooooo#.',
    '.##########.',
    '............'
  ],
  heart: [
    '............',
    '.###....###.',
    '#rrr#..#rrr#',
    '#rwrr##rrrr#',
    '#rwrrrrrrrr#',
    '#rrrrrrrrrr#',
    '.#rrrrrrrr#.',
    '..#rrrrrr#..',
    '...#rrrr#...',
    '....#rr#....',
    '.....##.....',
    '............'
  ],
  heartEmpty: [
    '............',
    '.###....###.',
    '#lll#..#lll#',
    '#llll##llll#',
    '#llllllllll#',
    '#llllllllll#',
    '.#llllllll#.',
    '..#llllll#..',
    '...#llll#...',
    '....#ll#....',
    '.....##.....',
    '............'
  ],
  mail: [
    '............',
    '............',
    '############',
    '##wwwwwwww##',
    '#w#wwwwww#w#',
    '#ww#wwww#ww#',
    '#www#ww#www#',
    '#wwww##wwww#',
    '#wwwwwwwwww#',
    '############',
    '............',
    '............'
  ],
  note: [
    '.##########.',
    '.#rrrrrrrr#.',
    '.##########.',
    '.#wwwwwwww#.',
    '.#w######w#.',
    '.#wwwwwwww#.',
    '.#w######w#.',
    '.#wwwwwwww#.',
    '.#w####www#.',
    '.#wwwwwwww#.',
    '.##########.',
    '............'
  ],
  camera: [
    '............',
    '...####.....',
    '..#llll#....',
    '############',
    '#ggg####ggr#',
    '#gg#bbbb#gg#',
    '#gg#bwbb#gg#',
    '#gg#bbbb#gg#',
    '#ggg####ggg#',
    '############',
    '............',
    '............'
  ],
  trophy: [
    '............',
    '..########..',
    '###ywyyyo###',
    '#.#ywyyyo#.#',
    '.##ywyyyo##.',
    '...#yyyo#...',
    '....#yo#....',
    '....#yo#....',
    '...#yyyy#...',
    '..#nnnnnn#..',
    '..########..',
    '............'
  ],
  pencil: [
    '.........##.',
    '........#rr#',
    '.......#rr#.',
    '......#yy#..',
    '.....#yy#...',
    '....#yy#....',
    '...#yy#.....',
    '..#nn#......',
    '.#nn#.......',
    '.##.........',
    '............',
    '............'
  ],
  magnifier: [
    '............',
    '...####.....',
    '..#bbbb#....',
    '.#bwbbbb#...',
    '.#bwbbbb#...',
    '.#bbbbbb#...',
    '.#bbbbbb#...',
    '..#bbbb##...',
    '...#####n#..',
    '.......#nn#.',
    '........#nn#',
    '.........##.'
  ],
  clipboard: [
    '....####....',
    '.###gggg###.',
    '.#nn####nn#.',
    '.#wwwwwwww#.',
    '.#w##w###w#.',
    '.#wwwwwwww#.',
    '.#w##w###w#.',
    '.#wwwwwwww#.',
    '.#w##w###w#.',
    '.#wwwwwwww#.',
    '.##########.',
    '............'
  ],
  floppy: [
    '............',
    '.#########..',
    '.#bb#ll#b##.',
    '.#bb#ll#bb#.',
    '.#bb####bb#.',
    '.#bbbbbbbb#.',
    '.#b######b#.',
    '.#b#wwww#b#.',
    '.#b#wwww#b#.',
    '.#b#wwww#b#.',
    '.##########.',
    '............'
  ],
  scissors: [
    '##.......##.',
    '#l#.....#l#.',
    '.#l#...#l#..',
    '..#l#.#l#...',
    '...#l#l#....',
    '....#g#.....',
    '...#r#r#....',
    '..#r#.#r#...',
    '###r#.#r###.',
    '#r.r#.#r.r#.',
    '#rrr#.#rrr#.',
    '#####.#####.'
  ],
  trash: [
    '....####....',
    '....#..#....',
    '.##########.',
    '.#gggggggg#.',
    '.##########.',
    '..#l#ll#l#..',
    '..#l#ll#l#..',
    '..#l#ll#l#..',
    '..#l#ll#l#..',
    '..#l#ll#l#..',
    '..########..',
    '............'
  ],
  document: [
    '..######....',
    '..#wwww##...',
    '..#wwww#w#..',
    '..#wwww####.',
    '..#wwwwwww#.',
    '..#w#####w#.',
    '..#wwwwwww#.',
    '..#w#####w#.',
    '..#wwwwwww#.',
    '..#w###www#.',
    '..#wwwwwww#.',
    '..#########.'
  ],
  broom: [
    '..........##',
    '.........#n#',
    '........#n#.',
    '.......#n#..',
    '......#n#...',
    '....###r#...',
    '...#yyrr#...',
    '..#yyyyy#...',
    '.#yyoyoy#...',
    '#yyoyoyy#...',
    '#yoyoyy#....',
    '########....'
  ],
  notebook: [
    '..#########.',
    '.##wwwwwww#.',
    '#.#w#####w#.',
    '.##wwwwwww#.',
    '#.#w#####w#.',
    '.##wwwwwww#.',
    '#.#w###www#.',
    '.##wwwwwww#.',
    '#.#wwwwwww#.',
    '.##wwwwwww#.',
    '..#########.',
    '............'
  ],
  folder: [
    '............',
    '.####.......',
    '#yyyy#......',
    '############',
    '#yyyyyyyyyy#',
    '#yyyyyyyyyy#',
    '#yyyyyyyyyy#',
    '#yyyyyyyyyy#',
    '#yyyyyyyyyy#',
    '############',
    '............',
    '............'
  ],
  bell: [
    '............',
    '.....##.....',
    '....#yy#....',
    '...#ywyy#...',
    '..#ywyyyy#..',
    '..#yyyyyy#..',
    '..#yyyyyy#..',
    '.#yyyyyyyy#.',
    '############',
    '....#oo#....',
    '.....##.....',
    '............'
  ],
  crm: [
    '............',
    '............',
    '############',
    '#wwwwwwwwww#',
    '#wnnwwwwwww#',
    '#wkkw#####w#',
    '#bbbbwwwwww#',
    '#bbbb###www#',
    '#wwwwwwwwww#',
    '############',
    '............',
    '............'
  ],
  monitor: [
    '............',
    '############',
    '#bbbbbbbbbb#',
    '#bwwbbbbbbb#',
    '#bwbbbbbbbb#',
    '#bbbbbbbbbb#',
    '#bbbbbbbbbb#',
    '############',
    '....#gg#....',
    '....#gg#....',
    '..########..',
    '............'
  ]
};

// Returns inline-SVG markup for one of PIXEL_ICONS, merging horizontal runs
// of the same color into single <rect>s to keep the markup small.
function pixelIcon(name, size = 16) {
  const rows = PIXEL_ICONS[name];
  if (!rows) return '';
  let rects = '';
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let run = 1;
      while (x + run < row.length && row[x + run] === ch) run++;
      if (ch !== '.' && PIXEL_ICON_PALETTE[ch]) {
        rects += `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${PIXEL_ICON_PALETTE[ch]}"/>`;
      }
      x += run;
    }
  });
  return `<svg class="mc-pixel-icon" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${rects}</svg>`;
}

// Simple Stardew-Valley-style character creator: a few swappable colors and
// a hairstyle, kept minimal on purpose rather than a full sprite system.
// Colours and style can come from an imported backup or another computer
// (Notebook sync), so only plain hex colours and known styles get into the SVG.
const AVATAR_COLOR_RE = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;
const AVATAR_HAIR_STYLES = ['short', 'long', 'bald'];

function buildPersonAvatarSvg(opts) {
  const safeColor = (c, fallback) => (AVATAR_COLOR_RE.test(c || '') ? c : fallback);
  const skinColor = safeColor(opts.skinColor, '#E8B48C');
  const hairColor = safeColor(opts.hairColor, '#4A3222');
  const shirtColor = safeColor(opts.shirtColor, '#5B8FD9');
  const hairStyle = AVATAR_HAIR_STYLES.includes(opts.hairStyle) ? opts.hairStyle : 'short';
  const hairCap = hairStyle === 'bald'
    ? ''
    : `<ellipse cx="32" cy="17" rx="15" ry="14" fill="${hairColor}" stroke="#1f1f1f" stroke-width="3"/>`;
  const longLocks = hairStyle === 'long'
    ? `
      <rect x="14" y="20" width="7" height="22" rx="3" fill="${hairColor}" stroke="#1f1f1f" stroke-width="2"/>
      <rect x="43" y="20" width="7" height="22" rx="3" fill="${hairColor}" stroke="#1f1f1f" stroke-width="2"/>`
    : '';
  return `
    <svg viewBox="0 0 64 64" width="64" height="64">
      <rect x="16" y="36" width="32" height="24" rx="8" fill="${shirtColor}" stroke="#1f1f1f" stroke-width="3"/>
      ${hairCap}
      ${longLocks}
      <circle cx="32" cy="26" r="13" fill="${skinColor}" stroke="#1f1f1f" stroke-width="3"/>
      <circle cx="27" cy="26" r="2" fill="#1f1f1f"/>
      <circle cx="37" cy="26" r="2" fill="#1f1f1f"/>
      <path d="M 27 32 Q 32 35 37 32" stroke="#1f1f1f" stroke-width="2" stroke-linecap="round" fill="none"/>
    </svg>`;
}
