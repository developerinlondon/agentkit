#!/usr/bin/env bash
# session-handoff.sh — Claude Code SessionStart hook (startup, resume, compact)
# Injects the project's handoff file, when one exists and is recent, so a fresh
# or compacted session starts from the written state instead of from nothing.
set -uo pipefail

[[ -z "${AGENTKIT_SKIP_HOOKS:-}" ]] || {
	_skip=",$(printf '%s' "$AGENTKIT_SKIP_HOOKS" | tr -d '[:space:]'),"
	case "$_skip" in
	*",session-watch,"* | *",all,"*) exit 0 ;;
	esac
}

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib/hook-input.sh"
SW_LIB="${BASH_SOURCE[0]%/*}/lib/session-watch.sh"
[[ -r "$AGENTKIT_HOOK_LIB" && -r "$SW_LIB" ]] || exit 0
# shellcheck source=lib/hook-input.sh
source "$AGENTKIT_HOOK_LIB"
# shellcheck source=lib/session-watch.sh
source "$SW_LIB"

command -v jq >/dev/null 2>&1 || exit 0
agentkit_slurp_input
CWD=$(agentkit_jq_raw -r '.cwd // empty')
SOURCE=$(agentkit_jq_raw -r '.source // empty')
case "$SOURCE" in startup | resume | compact) ;; *) exit 0 ;; esac
SW_CWD="${CWD:-$PWD}"
SW_ROOT=$(sw_project_root "$SW_CWD")
sw_disabled && exit 0

HANDOFF=$(sw_handoff_path)
[[ -f "$HANDOFF" && -r "$HANDOFF" ]] || exit 0
# A handoff git tracks is committed project content, not local session state.
if git -C "$SW_ROOT" ls-files --error-unmatch .agentkit/handoff.md >/dev/null 2>&1; then
	exit 0
fi

MAX_AGE_DAYS=$(sw_cfg handoff-max-age-days 7 AGENTKIT_SESSION_WATCH_HANDOFF_DAYS)
MAX_CHARS=$(sw_cfg handoff-inject-chars 6000 AGENTKIT_SESSION_WATCH_HANDOFF_CHARS)
((MAX_CHARS > 9000)) && MAX_CHARS=9000

MTIME=$(sw_mtime "$HANDOFF")
AGE_DAYS=$((($(date +%s) - MTIME) / 86400))
((AGE_DAYS <= MAX_AGE_DAYS)) || exit 0

BODY=$(head -c "$MAX_CHARS" "$HANDOFF")
NOTE=""
[[ "$(wc -c <"$HANDOFF" | tr -d ' ')" -gt "$MAX_CHARS" ]] && NOTE=" (truncated; read the file for the rest)"
HEADER="session-watch: handoff from ${HANDOFF}, ${AGE_DAYS}d old${NOTE}. Treat it as the starting state and verify anything time-sensitive."

jq -nc --arg c "$HEADER"$'\n\n'"$BODY" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $c}}'
exit 0
