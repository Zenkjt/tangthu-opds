#!/usr/bin/env bash
set -euo pipefail

COMMIT_MESSAGE="${1:-chore: persist shelf configuration [skip ci]}"

if git diff --quiet -- config/branches.json; then
  echo "No config/branches.json changes to persist."
  exit 0
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add config/branches.json

if git diff --cached --quiet -- config/branches.json; then
  echo "No staged shelf configuration changes."
  exit 0
fi

git commit -m "$COMMIT_MESSAGE"

# Build outputs may dirty tracked docs/ and create untracked diagnostics.
# Stash them while rebasing the config-only commit, then restore after push.
STASH_BEFORE="$(git rev-parse -q --verify refs/stash 2>/dev/null || true)"
git stash push --include-untracked -m "temporary build outputs during config persistence"
STASH_AFTER="$(git rev-parse -q --verify refs/stash 2>/dev/null || true)"
STASH_CREATED=0
if [[ -n "$STASH_AFTER" && "$STASH_AFTER" != "$STASH_BEFORE" ]]; then
  STASH_CREATED=1
fi

restore_build_outputs() {
  if [[ "$STASH_CREATED" == "1" ]]; then
    echo "Restoring build outputs from temporary stash..."
    git stash pop stash@{0} || {
      echo "::error::Could not restore build outputs cleanly; stash retained for recovery."
      return 1
    }
    STASH_CREATED=0
  fi
}

trap 'restore_build_outputs' EXIT

PUSHED=0
for attempt in 1 2 3; do
  echo "Persist config attempt ${attempt}/3"
  git fetch origin main
  if git rebase origin/main; then
    if git push origin HEAD:main; then
      echo "Shelf configuration saved to main."
      PUSHED=1
      break
    fi
  else
    git rebase --abort || true
  fi
  sleep 3
done

if [[ "$PUSHED" != "1" ]]; then
  echo "::error::Unable to persist shelf configuration after 3 attempts."
  exit 1
fi

restore_build_outputs
trap - EXIT
