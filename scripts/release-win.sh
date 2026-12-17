#!/usr/bin/env bash
# Publish a locally built Windows release to GitHub Releases.
# Usage: scripts/release-win.sh 1.1.11
# Expects builds/v<version>/ with Lumivara-Setup-<version>.exe, its .blockmap, latest.yml
# and Lumivara-<version>-win.zip (older releases: just builds/Lumivara-<version>-win.zip).
# Needs the GitHub CLI (gh), logged in.
set -euo pipefail

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <version>   e.g. $0 1.1.11" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
TAG="v$VERSION"
REPO="mekickmicky/app-lumivara"
DIR="builds/v$VERSION"

if [[ -d "$DIR" ]]; then
  FILES=("$DIR/Lumivara-Setup-$VERSION.exe" "$DIR/Lumivara-Setup-$VERSION.exe.blockmap" "$DIR/latest.yml" "$DIR/Lumivara-$VERSION-win.zip")
else
  FILES=("builds/Lumivara-$VERSION-win.zip")
fi
for f in "${FILES[@]}"; do [[ -f "$f" ]] || { echo "Missing $f" >&2; exit 1; }; done

command -v gh >/dev/null || { echo "Install GitHub CLI first: brew install gh" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run: gh auth login" >&2; exit 1; }

git push origin HEAD
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  git tag "$TAG"
fi
git push origin "$TAG"

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" "${FILES[@]}" --repo "$REPO" --clobber
  gh release edit "$TAG" --repo "$REPO" --draft=false --latest
else
  gh release create "$TAG" "${FILES[@]}" --repo "$REPO" --title "$TAG" --generate-notes --latest
fi

echo "Published $TAG: https://github.com/$REPO/releases/tag/$TAG"
