#!/usr/bin/env bash
# Run by a main push that is no longer main's head: its change ships only
# through the head's run, so wait for that run's worker publish and go red
# when it fails or is skipped, instead of reporting a green, undeployed merge.
set -euo pipefail

repo="${GITHUB_REPOSITORY:?}"
deadline=$(($(date +%s) + ${AWAIT_SECONDS:-3600}))
while :; do
	head=$(gh api "repos/$repo/commits/main" --jq .sha)
	run=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?head_sha=$head&event=push&branch=main" --jq '.workflow_runs[0].id // empty')
	state=pending
	if [ -n "$run" ]; then
		state=$(gh api "repos/$repo/actions/runs/$run/jobs?per_page=100" \
			--jq '[.jobs[] | select(.name == "Publish the Pages worker") | (.conclusion // "pending")][0] // "pending"')
	fi
	case "$state" in
	success)
		echo "main's head $head published the worker, which includes this commit"
		exit 0
		;;
	pending) ;;
	*)
		echo "::error title=Pages worker not deployed::main's head $head did not publish the worker ($state), so this commit's change is not live"
		exit 1
		;;
	esac
	if [ "$(date +%s)" -ge "$deadline" ]; then
		echo "::error title=Pages worker deploy unconfirmed::main's head $head has not published the worker yet"
		exit 1
	fi
	sleep "${AWAIT_INTERVAL:-30}"
done
