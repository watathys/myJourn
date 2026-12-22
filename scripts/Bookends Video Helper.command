#!/bin/bash
# Looks for notes on a draft once a minute, and has Claude make the next version.
# Leave this window open. Closing it stops any video being made.
cd "$(dirname "$0")/.." || exit 1
printf '\033]0;Bookends Video Helper\007'
echo "Bookends Video Helper is on. When you send notes on a draft, the next version starts here."
while true; do
  PYTHONUNBUFFERED=1 PYTHONWARNINGS=ignore .venv/bin/python scripts/build_video.py --notes
  sleep 60
done
