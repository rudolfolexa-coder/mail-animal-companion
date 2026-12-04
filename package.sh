#!/bin/sh
# Builds dist/mail-animal-companion-<version>.zip containing only the files the
# extension uses, leaving out the reference art and sprite iterations
# (Refferences/, sprites2-5/, Test/, exports/, quill-extension/) and dev notes.
# The zip is what you'd upload to the Chrome Web Store or share.
#
# Usage: ./package.sh
set -eu
cd "$(dirname "$0")"

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' manifest.json | head -1)
OUT="dist/mail-animal-companion-$VERSION.zip"

FILES="manifest.json
background.js
themes.js achievements.js content.js content.css
popup.html popup.js popup.css
permissions.html permissions.js
icons/icon16.png icons/icon48.png icons/icon128.png
icons/Achievements/icons-pixel
sprites sounds/cat sounds/screenshot sounds/ui fonts art"

for f in $FILES; do
  [ -e "$f" ] || { echo "Missing: $f" >&2; exit 1; }
done

mkdir -p dist
rm -f "$OUT"
# -X drops macOS extra attributes; .DS_Store files are excluded.
# shellcheck disable=SC2086
zip -qrX "$OUT" $FILES -x '*.DS_Store'
echo "Built $OUT ($(du -h "$OUT" | cut -f1), $(unzip -l "$OUT" | tail -1 | awk '{print $2}') files)"
