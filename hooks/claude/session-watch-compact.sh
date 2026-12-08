#!/usr/bin/env bash
# session-watch-compact.sh — Claude Code PreCompact hook
# Stdout on exit 0 becomes instructions for the compaction summary. Tells the
# summary to keep the handoff path, work in flight and open decisions verbatim.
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
SW_CWD="${CWD:-$PWD}"
SW_ROOT=$(sw_project_root "$SW_CWD")
sw_disabled && exit 0

printf 'Preserve verbatim in the summary: (1) the handoff file path %s; (2) every item of work in flight with its owner and next step; (3) every open decision and every decision the user already made, so none is asked again. State the current cost rules and tools in use. Begin the resumed session by re-reading the handoff file.\n' "$(sw_handoff_path)"
exit 0
