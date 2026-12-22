#!/bin/bash
# Once a minute, looks for notes on a draft (Claude makes the next version) and for finals to render.
# Leave this window open. Closing it stops any video being made.
cd "$(dirname "$0")/.." || exit 1
printf '\033]0;Bookends Video Helper\007'
echo "Bookends Video Helper is on. New versions and finals you ask for start here."
while true; do
  PYTHONUNBUFFERED=1 PYTHONWARNINGS=ignore .venv/bin/python scripts/build_video.py --drafts
  sleep 60
done
