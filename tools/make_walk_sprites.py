#!/usr/bin/env python3
"""Builds sprites/walk/{mia,annie}.png - the wandering pets' frame sheets -
from the big drawn sheet art-src/pets-walk-sheet.png (not shipped).

The source sheet has 8 rows of 5 frames on a transparent background:
  Annie: 0 turn-around, 1 walk, 2 run, 3 sit / lie / sleep
  Mia:   4 turn-around, 5 walk, 6 run, 7 yawn / sit / curl / lie
drawn at roughly 5 screen pixels per art pixel with soft edges. Each frame
is cut out, box-shrunk by SHRINK back to about one pixel per art pixel and
given hard-edged alpha. The page draws them at 2px per pixel, like the
bubble.

Output: one sheet per pet, FRAME_W x FRAME_H cells, rows:
  0 walk (5 frames), 1 run (5 frames), 2 poses: stand, sit, lie, sleep, extra
Frames stand on the cell's bottom edge. Walk/run frames are lined up on the
front of the head (the tail and legs move, the head shouldn't jitter);
poses are centred. All moving frames face right - the page mirrors them.

Usage: python3 tools/make_walk_sprites.py   (needs Pillow)
Prints the cell size; keep WALK_FRAME_W/H in content.js in step.
"""
import os
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SRC = os.path.join(ROOT, 'art-src', 'pets-walk-sheet.png')
OUT = os.path.join(ROOT, 'sprites', 'walk')
SHRINK = 5
ALPHA_CUT = 120

PETS = {
    'annie': {'walk': (1, range(5)), 'run': (2, range(5)), 'poses': [(0, 3), (3, 0), (3, 2), (3, 3), (3, 1)]},
    'mia':   {'walk': (5, range(5)), 'run': (6, range(5)), 'poses': [(4, 3), (7, 1), (7, 3), (7, 2), (7, 0)]},
}


def bands(profile, gap):
    out, start, last = [], None, None
    for i, v in enumerate(profile):
        if v:
            if start is None:
                start = i
            last = i
        elif start is not None and i - last > gap:
            out.append((start, last + 1))
            start = None
    if start is not None:
        out.append((start, last + 1))
    return out


def cut_frames(sheet):
    alpha = sheet.getchannel('A').point(lambda v: 255 if v > 128 else 0)
    w, h = sheet.size
    px = alpha.load()
    rows = bands([sum(1 for x in range(w) if px[x, y]) for y in range(h)], gap=2)
    frames = {}
    for r, (y0, y1) in enumerate(rows):
        cols = [c for c in bands([sum(1 for y in range(y0, y1) if px[x, y]) for x in range(w)], gap=10) if c[1] - c[0] > 30]
        for c, (x0, x1) in enumerate(cols):
            bb = alpha.crop((x0, y0, x1, y1)).getbbox()
            frames[(r, c)] = sheet.crop((x0 + bb[0], y0 + bb[1], x0 + bb[2], y0 + bb[3]))
    return frames


def shrink(img):
    small = img.resize((max(1, round(img.width / SHRINK)), max(1, round(img.height / SHRINK))), Image.BOX)
    alpha = small.getchannel('A').point(lambda v: 255 if v >= ALPHA_CUT else 0)
    small = small.convert('RGB')
    small.putalpha(alpha)
    return small.crop(alpha.getbbox())


def head_front(img):
    """Right-most opaque column in the top half - the front of the head."""
    a = img.getchannel('A')
    top = a.crop((0, 0, img.width, max(1, img.height // 2))).getbbox()
    return top[2] if top else img.width


def main():
    frames = cut_frames(Image.open(SRC).convert('RGBA'))
    sets = {}
    for pet, spec in PETS.items():
        rows = [[shrink(frames[(spec[k][0], c)]) for c in spec[k][1]] for k in ('walk', 'run')]
        rows.append([shrink(frames[rc]) for rc in spec['poses']])
        sets[pet] = rows
    every = [f for rows in sets.values() for row in rows for f in row]
    fw = max(f.width for f in every) + 2
    fh = max(f.height for f in every) + 1
    os.makedirs(OUT, exist_ok=True)
    for pet, rows in sets.items():
        sheet = Image.new('RGBA', (fw * 5, fh * 3), (0, 0, 0, 0))
        for r, row in enumerate(rows):
            front = max(head_front(f) for f in row) if r < 2 else None
            for c, f in enumerate(row):
                if r < 2:
                    # line up the head fronts, then centre the whole cycle
                    shift = front - head_front(f)
                    x = (fw - max(g.width + (front - head_front(g)) for g in row)) // 2 + shift
                else:
                    x = (fw - f.width) // 2
                sheet.alpha_composite(f, (c * fw + max(0, x), r * fh + fh - f.height))
        sheet.save(os.path.join(OUT, f'{pet}.png'), optimize=True)
        print('wrote', f'sprites/walk/{pet}.png')
    print(f'cell size: {fw} x {fh}')


if __name__ == '__main__':
    main()
