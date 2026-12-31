#!/usr/bin/env bash
# Check commit subjects against Conventional Commits, which release-please reads
# to choose the next version.
#   commitlint.sh <file>   check one message file (the .githooks/commit-msg hook)
#   commitlint.sh          check base..HEAD in a PR (GITHUB_BASE_REF set), else HEAD
set -euo pipefail
cd "$(dirname "$0")/../.."

TYPES='build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
PATTERN="^($TYPES)(\([^()]+\))?!?: [^[:space:][:upper:]]"
failed=0

check() {
  local subject="$1"
  # Git writes these subjects itself.
  [[ "$subject" =~ ^(Merge\ |Revert\ \"|fixup!\ |squash!\ ) ]] && return
  if [[ ! "$subject" =~ $PATTERN || "$subject" == *. || ${#subject} -gt 100 ]]; then
    echo "✗ $subject" >&2
    failed=1
  else
    echo "✓ $subject"
  fi
}

if [ $# -gt 0 ]; then
  # First line that is neither blank nor a Git comment.
  check "$(awk 'NF && !/^#/ { print; exit }' "$1")"
else
  if [ -n "${GITHUB_BASE_REF:-}" ]; then
    git fetch --quiet origin "$GITHUB_BASE_REF"
    subjects="$(git log --no-merges --format=%s "FETCH_HEAD..HEAD")"
  else
    subjects="$(git log -1 --format=%s)"
  fi
  while IFS= read -r subject; do
    [ -z "$subject" ] || check "$subject"
  done <<< "$subjects"
fi

if [ "$failed" -ne 0 ]; then
  echo "Expected: type(optional-scope): summary" >&2
  echo "Types: ${TYPES//|/, }. Start the summary in lowercase, omit the final full stop, use at most 100 characters." >&2
  exit 1
fi
