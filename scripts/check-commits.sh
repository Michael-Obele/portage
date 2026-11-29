#!/usr/bin/env bash
# Rejects any commit release-please cannot version, keeping "every commit bumps".
# Usage: check-commits.sh <from-sha> <to-sha>
set -euo pipefail

from="${1:?usage: check-commits.sh <from-sha> <to-sha>}"
to="${2:?usage: check-commits.sh <from-sha> <to-sha>}"

# Every standard type is allowed; all of them are releases in release-please-config.json.
allowed='^(feat|fix|perf|deps|revert|ci|build|docs|refactor|test|style|chore)(\([a-z0-9._-]+\))?!?: .+'

failed=0
count=0

while IFS= read -r line; do
	[ -z "$line" ] && continue
	sha="${line%% *}"
	subject="${line#* }"

	# Merge commits are created by GitHub itself and carry no version meaning.
	case "$subject" in
	"Merge "*)
		continue
		;;
	esac

	count=$((count + 1))

	if ! printf '%s' "$subject" | grep -Eq "$allowed"; then
		echo "::error::$sha is not a releasable commit: \"$subject\""
		echo "           Use a Conventional Commit type (feat, fix, ci, docs, chore,"
		echo "           test, build, refactor, style, perf, deps, revert), optionally"
		echo "           with a scope, and ! before the colon for a breaking change."
		failed=1
	fi

	# The convention is 50; CI allows 72 so a long scope is not punished twice.
	length=${#subject}
	if [ "$length" -gt 72 ]; then
		echo "::error::$sha subject is $length characters (max 72): \"$subject\""
		failed=1
	fi
done < <(git log --format='%h %s' "$from..$to")

echo "Checked $count commit(s) between $from and $to."
exit "$failed"
