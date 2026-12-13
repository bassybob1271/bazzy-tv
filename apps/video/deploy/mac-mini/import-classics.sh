#!/bin/bash
# Pull public-domain classics (Capra, Vidor, Keaton, war documentaries, 1930s–60s horror) from the
# Internet Archive into the Bazzy TV library: downloads each film to this Mac, adds it under the
# Bazzy Classics account and transcodes it to B2 like any upload. Run on the Mac mini:
#
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh"            # preview only
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --go       # add the next 5
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --go --limit 20
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --go --category horror --include-medium --limit 10   # just horror
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --status
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --publish  # finished ones go live
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --remove "Title"  # take one out to redo it
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --retry            # restart stuck conversions
#   bash ~/"Bazzy TV/bazzy-tv/apps/video/deploy/mac-mini/import-classics.sh" --rehost --go      # move the demo films off archive.org onto B2
#
# More: --include-medium (titles whose status is likely but unconfirmed), --rent 200 (charge instead of
# free), --pick "Title=archive-identifier" (use a specific copy), --only "Title".
# Safe to stop and rerun: films already in the library are skipped and downloads resume. Only one
# import runs at a time, and every download is checked against the Internet Archive checksum.
# All of these are public domain in the US only, so they play only to US viewers.
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$PATH"
cd "$HOME/Bazzy TV/bazzy-tv/apps/video" || { echo "Can't find ~/Bazzy TV/bazzy-tv/apps/video"; exit 1; }
docker compose -p bazzy-video exec -T api python -u -m app.pd_library "$@"
