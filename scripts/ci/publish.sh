#!/bin/bash
# PUBLISH, run by hand on a tag's pipeline once its draft looks right (.gitlab-ci.yml's publish): the files to R2,
# the website deployed from the tag, Cloudflare's cache cleared, and the GitLab release made, its files linking to
# dl.pokedaisy.com. Uses the Mac's own logins (wrangler, firebase) and ~/.config/pokedaisy/cloudflare.env.
# Afterwards commit website/src/data/release-files.json (this job's artifact) to main, or the next deploy lists the
# release without its files (docs/RELEASING.md).
set -euo pipefail
tag="$1"
cd website
npm ci --silent
npm install --prefix functions --no-audit --no-fund --silent # its tests read functions/ (no lockfile there)
grep -q "\"tag\": \"$tag\"" src/data/releases.json || { echo "src/data/releases.json has no notes for $tag: add them before tagging"; exit 1; }
if [[ "$tag" != *-* ]]; then
    # A release (not a beta) is the newest: the site's /downloads/latest/ and /releases/latest must point at it.
    grep -q "\"destination\": \"/dl/$tag/:file\"" firebase.json && grep -q "\"destination\": \"/releases/$tag/\"" firebase.json \
        || { echo "firebase.json's /downloads/latest/ and /releases/latest don't point at $tag: move them before tagging"; exit 1; }
fi

node scripts/release-files.mjs "$tag" --upload
npm test
npm run build
npx --yes firebase-tools@15.31.0 deploy --only hosting,functions:downloads --project pokedaisy --non-interactive

if [ -f "$HOME/.config/pokedaisy/cloudflare.env" ]; then
    # shellcheck disable=SC1091
    . "$HOME/.config/pokedaisy/cloudflare.env"
    if [ -n "${CF_TOKEN:-}" ] && [ -n "${CF_ZONE:-}" ]; then
        curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/$CF_ZONE/purge_cache" \
            -H "Authorization: Bearer $CF_TOKEN" -H "Content-Type: application/json" --data '{"purge_everything":true}' >/dev/null
        echo "Cloudflare's cache cleared"
    fi
fi

# The GitLab release: the notes from releases.json, each file a link to the download counter.
node --input-type=module - "$tag" > /tmp/pokedaisy-gitlab-release.json <<'JS'
import { readFileSync } from 'node:fs';
const tag = process.argv[2];
const notes = JSON.parse(readFileSync('src/data/releases.json', 'utf8')).releases.find((r) => r.tag === tag);
const files = JSON.parse(readFileSync('src/data/release-files.json', 'utf8')).releases[tag] ?? [];
const description = `${notes.prerelease ? '**Beta.** ' : ''}${notes.body}\n\nDownloads and the release page: https://pokedaisy.com/releases/${tag}/`;
process.stdout.write(JSON.stringify({
  name: notes.name ?? tag, tag_name: tag, description,
  assets: { links: files.map((f) => ({ name: f.name, url: `https://pokedaisy.com/dl/${tag}/${f.name}`, link_type: f.name.endsWith('.tar.gz') ? 'other' : 'package' })) },
}));
JS
api="$CI_API_V4_URL/projects/$CI_PROJECT_ID/releases"
if curl -fsS -H "JOB-TOKEN: $CI_JOB_TOKEN" "$api/$tag" >/dev/null 2>&1; then
    echo "the GitLab release $tag exists already: left as it is"
else
    curl -fsS -X POST -H "JOB-TOKEN: $CI_JOB_TOKEN" -H "Content-Type: application/json" \
        --data @/tmp/pokedaisy-gitlab-release.json "$api" >/dev/null
    echo "GitLab release $tag made"
fi
rm -f /tmp/pokedaisy-gitlab-release.json
