#!/usr/bin/env bash
# dispatch-police.sh — PreToolUse (Agent|Task): no work item, no dispatch. An agent spawn
# must name a work item and carry an estimate line before it starts. Warns by default;
# mode: refuse, or a refuse_after date that has passed, turns the warning into a refusal.
# Fails open: anything it cannot parse lets the spawn through.
set -uo pipefail

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib"
for lib in hook-input.sh hook-switches.sh; do
	[[ -r "$AGENTKIT_HOOK_LIB/$lib" ]] || exit 0
done
# shellcheck source=lib/hook-input.sh
source "$AGENTKIT_HOOK_LIB/hook-input.sh"
# shellcheck source=lib/hook-switches.sh
source "$AGENTKIT_HOOK_LIB/hook-switches.sh"

command -v jq >/dev/null 2>&1 || exit 0
agentkit_slurp_input

case "$(agentkit_tool_name)" in Agent | Task) ;; *) exit 0 ;; esac
agentkit_hook_off dispatch-police agentkit.dispatchpolice.enabled "$(agentkit_workdir)" && exit 0

TEXT=$(agentkit_jq_raw -r '[(.tool_input.prompt // .toolInput.prompt // ""), (.tool_input.description // .toolInput.description // "")] | join("\n")') || exit 0

# Neutron KEY-123, owner/repo#N, bare #N. Override: AGENTKIT_DISPATCH_REF_PATTERN or ref_pattern:
# in config.yaml (an ERE; it replaces this one and must capture the whole ref).
DEFAULT_REF='[A-Z]{2,5}-[0-9]+|[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[0-9]+|#[0-9]+'
REF_PATTERN="${AGENTKIT_DISPATCH_REF_PATTERN:-$(agentkit_hook_string dispatch-police ref_pattern)}"
REF_PATTERN="${REF_PATTERN:-$DEFAULT_REF}"
# Uppercase-dash-number tokens that are not work items.
NOT_A_REF='^(UTF|SHA|ISO|RFC|AES|RSA|TLS|GPT|CVE|MD|HTTP|TCP|UDP|IPV|X)-[0-9]'
ESTIMATE_PATTERN='^[[:space:]>*_-]*(estimate|budget)[^$]{0,40}\$[[:space:]]*[0-9]'

has_ref() {
	local m
	while IFS= read -r m; do
		[[ -n "$m" && ! "$m" =~ $NOT_A_REF ]] && return 0
	done < <(grep -oE -e "(^|[^A-Za-z0-9_#/-])($REF_PATTERN)" <<<"$TEXT" 2>/dev/null | sed -E 's/^[^A-Za-z0-9#]//')
	return 1
}

has_estimate() {
	grep -qiE -e "$ESTIMATE_PATTERN" <<<"$TEXT" 2>/dev/null
}

MISSING=""
has_ref || MISSING="a work item reference (e.g. NC-135, #12, owner/repo#12)"
if ! has_estimate; then
	[[ -n "$MISSING" ]] && MISSING="$MISSING and "
	MISSING="${MISSING}an estimate line (e.g. \"Estimate: \$3\" or \"Budget: about \$3\")"
fi
[[ -n "$MISSING" ]] || exit 0

MODE="${AGENTKIT_DISPATCH_MODE:-$(agentkit_hook_string dispatch-police mode)}"
REFUSE_AFTER="${AGENTKIT_DISPATCH_REFUSE_AFTER:-$(agentkit_hook_string dispatch-police refuse_after)}"
TODAY="${AGENTKIT_DISPATCH_TODAY:-$(date -u +%Y-%m-%d 2>/dev/null)}"
REFUSING=0
case "$MODE" in refuse | Refuse | REFUSE) REFUSING=1 ;; esac
DATE_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}'
if ((!REFUSING)) && [[ "$REFUSE_AFTER" =~ $DATE_RE && "$TODAY" =~ $DATE_RE ]]; then
	[[ "${TODAY:0:10}" > "${REFUSE_AFTER:0:10}" || "${TODAY:0:10}" == "${REFUSE_AFTER:0:10}" ]] && REFUSING=1
fi

ADVICE="This agent spawn is missing ${MISSING}. No work item, no dispatch: create or name the item (work_create / work_search), log the estimate on it first (work_estimate: tier, \$, minutes), then put the item key and an \"Estimate: \$<usd>\" line in the agent prompt."
if ((REFUSING)); then
	agentkit_deny_json "DISPATCH WITHOUT A WORK ITEM (dispatch-police)
$ADVICE
Off for this session: AGENTKIT_SKIP_HOOKS=dispatch-police"
	exit 0
fi
WARN_NOTE=""
[[ "$REFUSE_AFTER" =~ $DATE_RE ]] && WARN_NOTE=" This becomes a refusal on ${REFUSE_AFTER:0:10}."
agentkit_advise_json "dispatch-police (warn only): ${ADVICE}${WARN_NOTE}"
exit 0
