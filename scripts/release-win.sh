#!/usr/bin/env bash
# Publish a locally built Windows zip as a GitHub Release.
# Usage: scripts/release-win.sh 1.1.5
# Needs: builds/Lumivara-<version>-win.zip and the GitHub CLI (gh), logged in.
set -euo pipefail

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <version>   e.g. $0 1.1.5" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
TAG="v$VERSION"
ZIP="builds/Lumivara-$VERSION-win.zip"
REPO="mekickmicky/app-lumivara"

[[ -f "$ZIP" ]] || { echo "Missing $ZIP" >&2; exit 1; }
command -v gh >/dev/null || { echo "Install GitHub CLI first: brew install gh" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run: gh auth login" >&2; exit 1; }

git push origin HEAD
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  git tag "$TAG"
fi
git push origin "$TAG"

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" "$ZIP" --repo "$REPO" --clobber
  gh release edit "$TAG" --repo "$REPO" --draft=false --latest
else
  gh release create "$TAG" "$ZIP" --repo "$REPO" --title "$TAG" --generate-notes --latest
fi

echo "Published $TAG: https://github.com/$REPO/releases/tag/$TAG"
