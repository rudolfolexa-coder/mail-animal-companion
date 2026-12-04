#!/usr/bin/env python3
"""Rebuilds the low-res pixel-art frames drawn at 2px per pixel:

- sprites/bubble/ (28x28): the companion bubble. Each frame is cropped to the
  part the bubble's circle shows (per character, matching the old CSS zoom:
  Mia scale 1.45 / shift 11%, Annie 1.5 / 4%), the same 2px grid as the
  bubble's stepped ring (content.css).
- sprites/splash/ (30x30): the whole frame, for the send/schedule card's
  60px peeking pet.

Frames are box-downscaled and given hard-edged alpha. Box scaling is
deterministic, so a blink frame still differs from idle only at the eyes.

Usage: python3 tools/make_bubble_sprites.py   (needs Pillow)
"""
import os
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SRC = os.path.join(ROOT, 'sprites')
CHARS = {
    'mia': (1.45, 0.11, ['idle', 'blink', 'sleep', 'talk', 'angry-1', 'angry-2', 'love-2']),
    'annie': (1.5, 0.04, ['idle', 'blink', 'sleep', 'talk', 'angry-1', 'love-1', 'love-2']),
}

SETS = {'bubble': (28, True), 'splash': (30, False)}  # name: (size, crop to the bubble circle)

for set_name, (size, crop) in SETS.items():
    out = os.path.join(SRC, set_name)
    os.makedirs(out, exist_ok=True)
    for name, (scale, shift, states) in CHARS.items():
        for state in states:
            im = Image.open(os.path.join(SRC, f'{name}-{state}.png')).convert('RGBA')
            if crop:
                w = im.width
                half = (w / 2) / scale
                cy = w / 2 - shift * w
                im = im.crop(tuple(round(v) for v in (w / 2 - half, cy - half, w / 2 + half, cy + half)))
            small = im.resize((size, size), Image.BOX)
            alpha = small.getchannel('A').point(lambda v: 255 if v >= 110 else 0)
            small = small.convert('RGB')
            small.putalpha(alpha)
            small.save(os.path.join(out, f'{name}-{state}.png'), optimize=True)
            print('wrote', f'sprites/{set_name}/{name}-{state}.png')
