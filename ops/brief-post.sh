#!/usr/bin/env bash
# The pinned "Today" issue (Mike, 12-12; factory#328): rewrite its body with the
# brief, then add a one-line comment so Mike's phone pings. Same link every day;
# the edit history keeps past days. The issue is "brief" in ops/digest.rules.json.
# Its title carries the day, "Factory DD/MM/YY" (Mike, 2026-12-19 11:33 Toronto).
#
#   ops/brief-post.sh <brief.md> <date>     (GH_TOKEN: issues write on the factory)
set -euo pipefail

ref="$(jq -r .brief "$(dirname "$0")/digest.rules.json")"
[[ "$ref" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+#[0-9]+$ ]] || { echo "brief-post: bad brief ref: $ref" >&2; exit 1; }
[[ "$2" =~ ^20([0-9]{2})-([0-9]{2})-([0-9]{2})$ ]] || { echo "brief-post: bad date: $2" >&2; exit 1; }
title="Factory ${BASH_REMATCH[3]}/${BASH_REMATCH[2]}/${BASH_REMATCH[1]}"
gh issue edit "${ref#*#}" -R "${ref%#*}" --title "$title" --body-file "$1"
gh issue comment "${ref#*#}" -R "${ref%#*}" --body "Brief for $2 ready."
