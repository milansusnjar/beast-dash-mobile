#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DASH="$(cd "${BEAST_DASH_REPO:-$ROOT/../beast-dashboard}" && pwd)"
CONF="$HOME/.config/beast-dash/release.conf"
[ ! -f "$CONF" ] || . "$CONF"
export GH="${GH:-gh}" BEAST_DASH_REPO="$DASH" PATH="$HOME/.bun/bin:$PATH"
cd "$ROOT"
. "$ROOT/scripts/common.sh"

APP=(src Modules ios android patches package.json bun.lock app.json ':!ios/Tests')
NATIVE=(ios android patches package.json bun.lock app.json ':(glob)Modules/*/ios/**' ':(glob)Modules/*/android/**' ':(glob)Modules/*/cpp/**' 'Modules/*/Package.swift' 'Modules/*/*.json' 'Modules/*.nitro.ts' ':!ios/Tests')
PICTURES=('ios/*.xcassets/*' 'android/app/src/*/res/*' 'android/app/google-services.json')
fail() { echo "release: $*" >&2; exit 1; }
number() { sed -n 's/^\(js\|build\)-//p' | sort -n | tail -1; }
native() { git diff --name-only "build-$STORE" -- "$@" | while read -r file; do
  [ "$file" = android/app/build.gradle.kts ] && ! git diff -U0 "build-$STORE" -- "$file" | grep -E '^[+-] ' | grep -qv versionCode || echo "$file"
done; }

git fetch -q --tags origin || [ "${1:-status}" = status ] || fail "GitHub does not answer"
STORE="$(git tag -l 'build-*' | number)"
LAST="$(git tag -l 'js-*' 'build-*' | number)"
LAST_TAG="$(git tag -l "js-$LAST" "build-$LAST" | head -1)"

shared() {
  cmp -s "$DASH/public/shared-chat.js" src/core/shared-chat.cjs && cmp -s "$DASH/test/fixtures/app-contract.json" fixtures/app-contract.json
}

status() {
  local waiting=
  if ! shared; then
    waiting=1
    echo "The shared code or the contract of $DASH is newer than the copy here: bun tools/shared.ts, bun run check, commit"
  fi
  if ! git diff --quiet "$LAST_TAG" -- "${APP[@]}"; then
    waiting=1
    echo "Not on the phones yet (since $LAST_TAG):"
    git log --no-merges --format='  %h %s' "$LAST_TAG..HEAD" -- "${APP[@]}"
    if [ -n "$(native "${NATIVE[@]}")" ]; then
      echo "Native files changed since build-$STORE, it probably needs TestFlight and Google Play:"
      native "${NATIVE[@]}" | sed 's/^/  /'
    else
      echo "Only JavaScript changed since build-$STORE: an update over the dashboard is enough"
    fi
    echo "Release it as in README.md, Release. Newest number so far: $LAST"
  fi
  [ -n "$waiting" ] || echo "The phones have everything: $LAST_TAG"
}

ready() {
  [ -z "$(git status --porcelain)" ] || fail "commit first: a release is made from a commit"
  git merge-base --is-ancestor origin/main HEAD || fail "main moved on GitHub: merge it first"
  [ "$(version_code)" -gt "$LAST" ] || fail "raise versionCode over $LAST and add its entry to RELEASES in src/core/news.ts"
  shared || fail "the shared code differs from $DASH: bun tools/shared.ts"
  bun install --frozen-lockfile
}

case "${1:-status}" in
  status) status ;;
  ota)
    ready
    "$DASH/bin/release.sh" check
    [ -z "$(native "${PICTURES[@]}")" ] || fail "an icon or another native resource changed, that needs a store build: scripts/release.sh store"
    mkdir -p build
    bun run check > build/check.log 2>&1 & CHECK=$!
    BUILT=0
    scripts/update.sh build || BUILT=$?
    wait "$CHECK" || { tail -40 build/check.log; fail "the check is red, nothing is published"; }
    [ "$BUILT" = 0 ] || fail "no update was made. When it says to ship a new native binary: scripts/release.sh store"
    PORT="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')"
    "$DASH/bin/gate.sh" "$PORT" > build/gate.log 2>&1 || { tail -40 build/gate.log; fail "the dashboard gate is red, nothing is published"; }
    sed -n '/FLAKY/p' build/gate.log
    scripts/update.sh publish
    BEAST_RELEASING=1 git push -q origin HEAD:main
    cp build/update/app-update.json "$DASH/app-update.json"
    "$DASH/bin/release.sh"
    ;;
  store)
    ready
    bun run check
    scripts/ios.sh archive & IOS=$!
    BUILT=0
    scripts/android.sh bundle || BUILT=$?
    wait "$IOS" || fail "the iOS archive failed, nothing is uploaded"
    [ "$BUILT" = 0 ] || fail "the Android bundle failed, nothing is uploaded"
    BEAST_RELEASING=1 git push -q origin HEAD:main
    scripts/ios.sh upload
    AAB="$(free_name "beast-dash-$(version_code)" aab)"
    cp android/app/build/outputs/bundle/release/app-release.aab "$AAB"
    echo "TestFlight has it. Upload $AAB to Google Play, then: scripts/release.sh stores"
    ;;
  stores)
    "$DASH/bin/release.sh" check
    bun tools/ota.ts stores "$DASH/app-update.json"
    "$DASH/bin/release.sh"
    ;;
  *)
    echo "Usage: scripts/release.sh status|ota|store|stores" >&2
    exit 1
    ;;
esac
