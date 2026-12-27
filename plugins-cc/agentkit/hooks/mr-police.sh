#!/usr/bin/env bash
# mr-police.sh — Claude Code PreToolUse hook (matcher: Bash)
# Blocks opening a NEW merge request while this session already has open MR(s)
# it opened on the same repo (recorded in $XDG_STATE_HOME/agentkit/mr-police/
# opened.jsonl); with no session id it counts every open MR you authored. Stops unmerged MRs from accumulating into a tangle
# of interdependent branches — merge or close the existing one(s) first.
#
# The repo is resolved from the command itself, not the hook's cwd (which may
# be a different repo entirely): an explicit --repo/-R flag wins, then a
# `cd <path>` prefix, then the cwd.
#
# GitHub and GitLab are each asked about their own requests; a forge that cannot
# answer is reported UNCHECKED, never read as an empty list.
#
# Threshold is configurable: AGENTKIT_MR_POLICE_MAX (default 1) = how many open
# MRs you may already have before opening another is blocked. Honored from the
# hook's environment or inline in the command (`AGENTKIT_MR_POLICE_MAX=2 glab
# mr create …`) — inline assignments never reach the hook process.
set -euo pipefail

# A non-zero exit other than 2 lets the command run with nothing said, so a
# crash on a forge command reports itself. Written without jq, which may be what
# failed. An unread command exits as it was: git-police already says so, and
# police-batch.sh cannot combine two notices without jq.
# shellcheck disable=SC2329 # invoked by name from the EXIT trap below.
on_unexpected_exit() {
	local code=$?
	[[ $code -eq 0 ]] && return 0
	case "${COMMAND:-}" in
	*'gh '* | *'glab '* | *merge_request*) ;;
	*) return "$code" ;;
	esac
	trap - EXIT
	local msg="UNCHECKED: mr-police failed (exit $code), so the open-MR limit was not applied to this command."
	printf '{"systemMessage":"%s","hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}\n' "$msg" "$msg"
	exit 0
}
trap on_unexpected_exit EXIT

# shellcheck source=lib/hook-input.sh
# Pure bash dirname: external `dirname` is missing when PATH is empty (the
# missing-jq fail-open probe), and a source failure under set -e would silence
# the gate. BASH_SOURCE is absolute when the harness invokes the script by path.
source "${BASH_SOURCE[0]%/*}/lib/hook-input.sh"
# shellcheck source=lib/forge-config.sh
source "${BASH_SOURCE[0]%/*}/lib/forge-config.sh"
agentkit_slurp_input
if agentkit_input command; then COMMAND=$AGENTKIT_INPUT; else COMMAND=$(agentkit_command); fi
[[ -z "$COMMAND" ]] && exit 0

# Quoted strings are emptied before the trigger is matched, so an MR body that
# quotes a creation command is not itself a creation.
if agentkit_lacks "$COMMAND" '"' "'"; then STRIPPED="$COMMAND"; else STRIPPED=$(echo "$COMMAND" |
	sed -E "s/\"([^\"\\\\]|\\\\.)*\"/\"\"/g" |
	sed -E "s/'[^']*'/''/g"); fi

# The REST path creates exactly the same MR as the CLI does, so a unit that only
# knows the CLI is a gate with a documented way around it.
is_rest_creation() {
	grep -qiE '\b(gh|glab)[[:space:]]+api\b' < <(printf '%s\n' "$STRIPPED") || return 1
	grep -qiE '(--method|-X)[[:space:]=]+POST\b' < <(printf '%s\n' "$STRIPPED") || return 1
	local scrubbed
	scrubbed=$(sed -E 's/[[:space:]](--field|--raw-field|-f|--input|--body|--body-file|--description-file)[[:space:]=].*//' < <(printf '%s\n' "$COMMAND"))
	grep -qE '/(merge_requests|pulls)([^/[:alnum:]_]|$)' < <(printf '%s\n' "$scrubbed")
}

is_cli_creation() {
	grep -qiE 'glab[[:space:]]+mr[[:space:]]+create|gh[[:space:]]+pr[[:space:]]+create|merge_request\.create' < <(printf '%s\n' "$STRIPPED")
}

# Only act on MR-creation commands; everything else passes through instantly.
if agentkit_lacks "$STRIPPED" 'gh[[:space:]]' 'glab[[:space:]]' merge_request.create; then exit 0; fi; is_cli_creation || is_rest_creation || exit 0

deny() {
	agentkit_deny_json "$1"
	exit 0
}

# Every MR carries an assignee from the moment it exists — ownership is never
# ambiguous. Applies to any agent using these hooks (Claude Code, Proxima, …).
if grep -qiE 'glab[[:space:]]+mr[[:space:]]+create' < <(printf '%s\n' "$COMMAND") \
	&& ! grep -qE -- '--assignee|[[:space:]]-a[[:space:]]' < <(printf '%s\n' "$COMMAND"); then
	deny "BLOCKED: glab mr create must include an assignee. Add --assignee <username> (or --assignee @me) and retry — unassigned MRs are not allowed."
fi

if is_rest_creation && ! grep -qE 'assignee' < <(printf '%s\n' "$COMMAND"); then
	deny "BLOCKED: this creates a merge request through the REST API with no assignee.

The API path lands exactly the MR the CLI would, so it carries the same rule — an unassigned MR has no owner from the moment it exists.

Prefer the CLI, which names the flag for you: glab mr create --assignee <username>"
fi

mr_body_text() {
	local text="$COMMAND" file
	for file in $(echo "$COMMAND" |
		grep -oE -- '(--body-file|--description-file|-F)[[:space:]=]+[^[:space:]"'"'"']+' |
		sed -E 's/^[^[:space:]=]+[[:space:]=]+//' || true); do
		[[ "$file" == "-" || ! -r "$file" ]] && continue
		text="$text"$'\n'"$(cat "$file" 2>/dev/null || true)"
	done
	printf '%s' "$text"
}

if agentkit_forge_flag mr-police require-issue-reference; then
	if ! grep -qE '(#[0-9]+|/issues/[0-9]+|![0-9]+)' < <(mr_body_text; echo); then
		deny "BLOCKED: this merge request names no issue, and this project runs issue-first.

A merged diff with no issue is an orphan: the reason it was made lives in a session nobody else can read.

Reference the issue in the description — Addresses #<n> — or file one first if none covers this work. Turn the requirement off with mr-police.require-issue-reference in .agentkit/config.yaml."
	fi
fi

# GitLab closes an issue when a keyword lands next to its number, which takes the
# completion call away from whoever asked for the work.
if agentkit_forge_flag mr-police forbid-closing-keywords; then
	if grep -qiE '\b(clos(e|es|ed|ing)|fix(es|ed)?|resolv(e|es|ed)|implement(s|ed)?)\b[[:space:]]*[#!][0-9]+' < <(mr_body_text; echo); then
		deny "BLOCKED: this merge request carries a closing keyword next to an issue reference.

On merge the forge would close that issue, deciding the work is done before the person who asked for it has verified anything.

Write Addresses #<n> or Refs #<n> instead. Turn this off with mr-police.forbid-closing-keywords in .agentkit/config.yaml."
	fi
fi

# Threshold: inline assignment in the command wins over the hook's environment.
MAX_OPEN="${AGENTKIT_MR_POLICE_MAX:-1}"
INLINE_MAX=$(echo "$COMMAND" | grep -oE '(^|[[:space:];&|])AGENTKIT_MR_POLICE_MAX=[0-9]+' | head -1 | sed -E 's/.*=([0-9]+)/\1/' || true)
[[ -n "$INLINE_MAX" ]] && MAX_OPEN="$INLINE_MAX"

# A forge that hangs must not hold the session: ten seconds, where `timeout`
# exists.
forge_run() {
	if command -v timeout >/dev/null 2>&1; then
		timeout 10 "$@"
	else
		"$@"
	fi
}

gh_here() { (cd "${TARGET_DIR:-.}" && forge_run gh "$@"); }

# Sets MINE to my open requests on the targeted repo, one "<number><TAB><source
# branch>" line each, or fails when the forge did not answer.
list_open() {
	local json me
	command -v "$FORGE" >/dev/null 2>&1 || return 1
	if [[ "$FORGE" == gh ]]; then
		json=$(gh_here pr list --author @me --state open ${GH_REPO_FLAG:+--repo "$GH_REPO_FLAG"} --json number,headRefName 2>/dev/null) || return 1
		MINE=$(printf '%s' "$json" | jq -r '.[] | "\(.number)\t\(.headRefName)"' 2>/dev/null) || return 1
		return 0
	fi
	me=$(forge_run glab api /user 2>/dev/null | jq -r '.username // empty' 2>/dev/null) || return 1
	[[ -n "$me" ]] || return 1
	json=$(forge_run glab mr list --author "$me" ${REPO_ARG:+--repo "$REPO_ARG"} -F json 2>/dev/null) || return 1
	if ! MINE=$(printf '%s' "$json" | jq -r '.[] | "\(.iid)\t\(.source_branch)"' 2>/dev/null); then
		# Some glab versions print a sentence instead of [] when there are none.
		[[ "$json" == *[Nn]"o open merge requests"* ]] || return 1
		MINE=""
	fi
}

# OWNER/REPO, whatever form (URL, scp-style, HOST/OWNER/REPO) named the repo.
repo_key() {
	printf '%s' "$1" | sed -E 's#\.git$##; s#^[a-z+]+://([^@/]*@)?[^/]+/##; s#^[^/@]+@[^:/]+[:/]##; s#^[^/@]+:##; s#^[^/]*\.[^/]*/([^/]+/.+)$#\1#'
}
if agentkit_input session_id; then SESSION_ID=$AGENTKIT_INPUT; else SESSION_ID=$(agentkit_session_id); fi
[[ "$SESSION_ID" == "unknown" ]] && SESSION_ID=""
REGISTRY="${XDG_STATE_HOME:-$HOME/.local/state}/agentkit/mr-police/opened.jsonl"

# Narrows MINE to the requests that count against this one, as "!<n>" or "#<n>".
count_mine() {
	local iid branch own="" branches=""
	SCOPE="you authored on this repo"
	if [[ -n "$SESSION_ID" ]]; then
		SCOPE="opened by this session on this repo"
		if [[ -r "$REGISTRY" ]]; then
			branches=$(jq -r --arg s "$SESSION_ID" --arg r "$REPO_KEY" \
				'select(.session_id == $s and .repo == $r) | .source_branch' "$REGISTRY" 2>/dev/null || true)
		fi
		while IFS=$'\t' read -r iid branch; do
			[[ -z "$iid" ]] && continue
			if grep -qxF -- "$branch" <<<"$branches"; then
				own="${own}${SIGIL}${iid}"$'\n'
			fi
		done < <(printf '%s\n' "$MINE")
		MINE="$own"
	else
		MINE=$(printf '%s\n' "$MINE" | cut -f1 | grep -v '^$' | sed "s/^/${SIGIL}/" || true)
	fi
	COUNT=$(printf '%s\n' "$MINE" | grep -c . || true)
}

git_in() { git ${TARGET_DIR:+-C "$TARGET_DIR"} "$@"; }

command_value() {
	printf '%s' "$COMMAND" | sed -nE "s/.*($1)([^[:space:]\"']+).*/\\2/p" | head -1 || true
}

diff_base() {
	local target="$BASE" ref
	[[ -n "$target" ]] || target=$(command_value 'target_branch=|merge_request\.target=')
	[[ -z "$target" ]] && target=$(git_in symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##' || true)
	local candidates=("origin/${target:-main}")
	[[ -z "$target" ]] && candidates+=("origin/master")
	for ref in "${candidates[@]}"; do
		if git_in rev-parse --verify -q "${ref}^{commit}" >/dev/null 2>&1; then
			printf '%s' "$ref"
			return 0
		fi
	done
	return 1
}

project_path() {
	[[ -z "$REPO_ARG" ]] && return 1
	local p
	p=$(printf '%s' "$REPO_ARG" | sed -E 's#^[a-z+]+://([^@/]*@)?[^/]+/##; s#^[^@/]+@[^:/]+[:/]##; s#\.git$##; s#^[^/]*\.[^/]*/##')
	printf '%s' "${p//\//%2F}"
}

# Open MR changes as "M<TAB>path<TAB>start<TAB>end" (base-side lines). A new,
# deleted, renamed, empty, collapsed or too-large diff cannot be placed, so it
# counts as the whole file (ALL) and fails closed.
mr_ranges() {
	local out
	out=$(forge_run glab api "projects/$1/merge_requests/$2/diffs?per_page=100" --paginate 2>/dev/null |
		jq -r "$RANGE_FILTER" 2>/dev/null) || out=""
	if [[ -z "$out" ]]; then
		out=$(forge_run glab api "projects/$1/merge_requests/$2/changes" 2>/dev/null |
			jq -r "$RANGE_FILTER" 2>/dev/null) || out=""
	fi
	[[ -n "$out" ]] || return 1
	printf '%s\n' "$out"
}

# shellcheck disable=SC2016 # $f/$h/$a/$n are jq variables
RANGE_FILTER='(if type == "object" then (.changes // []) else . end)[] | . as $f
		| if ($f.new_file or $f.deleted_file or $f.renamed_file or $f.too_large or $f.collapsed or (($f.diff // "") == ""))
			then ([$f.old_path, $f.new_path] | unique[] | "M\t\(.)\tALL\tALL")
			else ([($f.diff | scan("(?:^|\n)@@ -([0-9]+)(?:,([0-9]+))? "))]) as $h
				| if ($h | length) == 0 then "M\t\($f.old_path)\tALL\tALL"
				else $h[] | (.[0] | tonumber) as $a | (if .[1] == null then 1 else (.[1] | tonumber) end) as $n
					| "M\t\($f.old_path)\t\($a)\t\(if $n == 0 then $a else $a + $n - 1 end)" end
			end'

# New branch changes as "B<TAB>path<TAB>start<TAB>end" (base-side lines). Pure
# insertions count as the single line they follow; renames, and files with no
# hunk (mode change, binary), count as the whole file.
branch_ranges() {
	local base="$1" head_ref="$2" new_files="$3" f hunks
	git_in -c core.quotepath=off diff -U0 --no-renames --no-color "$base...$head_ref" 2>/dev/null |
		awk '
			/^diff --git / { f = $0; sub(/^diff --git a\/.* b\//, "", f) }
			/^@@ / {
				s = $2; sub(/^-/, "", s)
				n = split(s, p, ",")
				c = (n > 1) ? p[2] : 1
				print "B\t" f "\t" p[1] "\t" ((c == 0) ? p[1] : p[1] + c - 1)
			}'
	git_in -c core.quotepath=off diff -M --name-status "$base...$head_ref" 2>/dev/null |
		awk -F'\t' '/^R/ { print "B\t" $2 "\tALL\tALL"; print "B\t" $3 "\tALL\tALL" }'
	while IFS= read -r f; do
		hunks=$(git_in -c core.quotepath=off diff -U0 --no-renames "$base...$head_ref" -- "$f" 2>/dev/null || true)
		[[ "$hunks" == *$'\n@@ '* ]] || printf 'B\t%s\tALL\tALL\n' "$f"
	done <<<"$new_files"
}

# The same ranges for a GitHub pull request, reshaped to what mr_ranges reads.
pr_ranges() {
	local out repo="{owner}/{repo}"
	[[ -z "$GH_REPO_FLAG" ]] || repo="$REPO_KEY"
	out=$(gh_here api "repos/$repo/pulls/$1/files?per_page=100" --paginate 2>/dev/null |
		jq -c '[.[] | {old_path: (.previous_filename // .filename), new_path: .filename,
			new_file: (.status == "added"), deleted_file: (.status == "removed"),
			renamed_file: (.status == "renamed"), diff: (.patch // "")}]' 2>/dev/null |
		jq -r "$RANGE_FILTER" 2>/dev/null) || return 1
	[[ -n "$out" ]] || return 1
	printf '%s\n' "$out"
}

# Reads B and M range lines on stdin; prints the first pair on one file whose
# ranges lie within the margin of each other, as "path<TAB>branch<TAB>mr".
first_hunk_overlap() {
	awk -F'\t' -v m="$1" '
		function label(s, e) { return (s == "ALL") ? "the whole file" : (s == e ? "line " s : "lines " s "-" e) }
		$1 == "B" { n++; bp[n] = $2; bs[n] = $3; be[n] = $4; next }
		$1 == "M" {
			for (i = 1; i <= n; i++) {
				if (bp[i] != $2) continue
				if (bs[i] == "ALL" || $3 == "ALL" || (bs[i] + 0 <= $4 + m && $3 + 0 <= be[i] + m)) {
					print $2 "\t" label(bs[i], be[i]) "\t" label($3, $4); exit
				}
			}
		}'
}

# Sets SMALL_NOTE when the new change may sit beside the open MRs, WHY when it may not.
small_change_verdict() {
	local small="${AGENTKIT_MR_POLICE_SMALL_LINES:-50}" head_ref base project new_files lines mr overlap file mine theirs
	head_ref="$HEAD_FLAG"
	[[ -n "$head_ref" ]] || head_ref=$(command_value 'source_branch=')
	head_ref="${head_ref##*:}"
	head_ref="${head_ref:-HEAD}"
	if ! base=$(diff_base) || ! new_files=$(git_in diff --name-only "$base...$head_ref" 2>/dev/null) || [[ -z "$new_files" ]]; then
		WHY="the automatic small-change check could not read this branch's diff against the target branch."
		return 1
	fi
	lines=$(git_in diff --numstat "$base...$head_ref" 2>/dev/null |
		awk '{ if ($1 == "-") s += 1000000; else s += $1 + $2 } END { print s + 0 }')
	if [[ "$lines" -gt "$small" ]]; then
		WHY="the automatic small-change check found ${lines} changed lines, over the ${small}-line threshold (AGENTKIT_MR_POLICE_SMALL_LINES)."
		return 1
	fi
	new_files=$(printf '%s\n' "$new_files" | sort -u)
	project=""
	if [[ "$FORGE" == glab ]] && ! project=$(project_path); then
		WHY="the automatic small-change check could not resolve the target project."
		return 1
	fi
	local margin="${AGENTKIT_MR_POLICE_HUNK_MARGIN:-20}" branch mr_lines
	[[ "$margin" =~ ^[0-9]+$ ]] || margin=20
	branch=$(branch_ranges "$base" "$head_ref" "$new_files")
	for mr in $MINE; do
		if [[ "$FORGE" == gh ]]; then
			mr_lines=$(pr_ranges "${mr#?}") || mr_lines=""
		else
			mr_lines=$(mr_ranges "$project" "${mr#?}") || mr_lines=""
		fi
		if [[ -z "$mr_lines" ]]; then
			WHY="the automatic small-change check could not read the changed files of ${mr}."
			return 1
		fi
		overlap=$(printf '%s\n%s\n' "$branch" "$mr_lines" | first_hunk_overlap "$margin")
		if [[ -n "$overlap" ]]; then
			IFS=$'\t' read -r file mine theirs <<<"$overlap"
			WHY="the automatic small-change check found this change touches ${file} (${mine}), which ${mr} also touches (${theirs}), within the ${margin}-line margin (AGENTKIT_MR_POLICE_HUNK_MARGIN)."
			return 1
		fi
	done
	SMALL_NOTE="mr-police: allowed beside open MR(s) $(printf '%s' "$MINE" | tr '\n' ' ')- this change is ${lines} changed line(s) (limit ${small}) and no changed lines within ${margin} lines of theirs. Name them in the MR description."
}

# Denies when the limit is reached on the repository now in TARGET_DIR and
# REPO_ARG, and otherwise records what this session opens there.
judge_limit() {
	local LIST NOTE="" WHY="" SMALL_NOTE="" source
	if [[ "$COUNT" -ge "$MAX_OPEN" ]]; then
		LIST="${MINE//$'\n'/ }"
		[[ -z "$SESSION_ID" ]] && NOTE=" The hook received no session id, so it counted every open MR on the account rather than only this session's."
		if small_change_verdict; then
			mr_note "$SMALL_NOTE"
		else
			deny "BLOCKED: you already have ${COUNT} open MR(s) ${SCOPE} (${LIST}). Do not stack another unmerged MR on top — merge or close the existing one(s) first, then open the next. Why this was not allowed automatically: ${WHY} Exception you may take without asking when the automatic check cannot see the situation: if this change is small and cannot conflict with those open MRs, prefix the command with AGENTKIT_MR_POLICE_MAX=$((COUNT + 1)) and say in the MR description which open MRs it sits beside and why they cannot conflict.${NOTE}"
		fi
	fi
	# Remember what this session opened, so its next creation counts only its own.
	[[ -n "$SESSION_ID" ]] || return 0
	source="${HEAD_FLAG##*:}"
	[[ -n "$source" ]] || source=$(git_in branch --show-current 2>/dev/null || true)
	if [[ -n "$source" ]] && mkdir -p "${REGISTRY%/*}" 2>/dev/null; then
		jq -nc --arg s "$SESSION_ID" --arg r "$REPO_KEY" --arg b "$source" \
			'{session_id: $s, repo: $r, source_branch: $b}' >>"$REGISTRY" 2>/dev/null || true
	fi
	return 0
}

mr_note() {
	NOTES="${NOTES:+$NOTES }$1"
}

# Applies the limit to one creation: $1 forge, $2 directory, $3 --repo value,
# $4 base branch, $5 head branch.
check_creation() {
	local FORGE="$1" SIGIL='!' TARGET_DIR="$2" REPO_ARG="$3" GH_REPO_FLAG="$3" BASE="$4" HEAD_FLAG="$5"
	local ORIGIN_URL HOST REPO_KEY MINE="" COUNT=0 SCOPE=""
	[[ "$FORGE" == glab ]] || SIGIL='#'
	if [[ "$TARGET_DIR" == "?" ]]; then
		mr_note "UNCHECKED: mr-police cannot tell which directory this creates from, so the open-MR limit was not applied."
		return 0
	fi
	ORIGIN_URL=$(git ${TARGET_DIR:+-C "$TARGET_DIR"} remote get-url origin 2>/dev/null || echo "")
	[[ -z "$REPO_ARG" && -n "$ORIGIN_URL" ]] && REPO_ARG="$ORIGIN_URL"
	# Target the GitLab instance this repo lives on (glab otherwise defaults to
	# gitlab.com, or to a stale GITLAB_HOST in the environment).
	HOST=$(echo "$ORIGIN_URL" | sed -E 's#^(git@|https?://)([^:/]+).*#\2#')
	[[ "$FORGE" == glab && -n "$HOST" ]] && export GITLAB_HOST="$HOST"
	REPO_KEY=$(repo_key "$REPO_ARG")
	if ! list_open; then
		mr_note "UNCHECKED: mr-police could not list your open requests with ${FORGE}, so the open-MR limit was not applied."
		MINE=""
	fi
	count_mine
	judge_limit
}

# Each creation is read from its own segment, so a mention of the other forge
# elsewhere in the command does not decide which one is asked.
MR_FORGE=() MR_HELP=0
for lib in shell-tokens git-segments mr-creations; do
	[[ -r "${BASH_SOURCE[0]%/*}/lib/$lib.sh" ]] || exit 127
	# shellcheck source=/dev/null
	source "${BASH_SOURCE[0]%/*}/lib/$lib.sh"
done
agentkit_mr_creations "$COMMAND"

# A shape the reader does not place still gets the limit, judged from the text.
if [[ "${#MR_FORGE[@]}" -eq 0 ]]; then
	[[ "$MR_HELP" == 0 ]] || exit 0
	FORGE=glab
	if ! grep -qiE 'glab[[:space:]]+(mr|api)|merge_request\.create' < <(printf '%s\n' "$STRIPPED") &&
		grep -qiE '(^|[^[:alnum:]_-])gh[[:space:]]+(pr|api)' < <(printf '%s\n' "$STRIPPED"); then
		FORGE=gh
	fi
	TARGET=$(echo "$COMMAND" | sed -nE 's/(^|.*[;&|])[[:space:]]*cd[[:space:]]+([^[:space:];&|]+).*/\2/p' | head -1 || true)
	mr_add "$FORGE" "${TARGET/#\~/$HOME}" "" "" ""
fi

NOTES=""
CHECKED="|"
for ((n = 0; n < ${#MR_FORGE[@]}; n++)); do
	# Two creations on one forge and repository are one question.
	key="${MR_FORGE[n]}:${MR_DIR[n]}:${MR_REPO[n]}"
	[[ "$CHECKED" != *"|$key|"* ]] || continue
	CHECKED="$CHECKED$key|"
	check_creation "${MR_FORGE[n]}" "${MR_DIR[n]}" "${MR_REPO[n]}" "${MR_BASE[n]}" "${MR_HEAD[n]}"
done

[[ -z "$NOTES" ]] || agentkit_advise_json "$NOTES"

exit 0
