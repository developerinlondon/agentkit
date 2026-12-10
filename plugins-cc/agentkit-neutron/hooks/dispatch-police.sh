#!/usr/bin/env bash
# dispatch-police.sh — PreToolUse (Agent|Task): no work item, no dispatch. An agent spawn
# must name a work item and carry an estimate line before it starts. Warns by default;
# mode: refuse, or a refuse_from date that has arrived, turns the warning into a refusal.
# Only acts where a Neutron project is named (git config agentkit.neutron.project, or
# `neutron-work: project:` in config.yaml). Fails open: anything it cannot parse lets the
# spawn through.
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
WORKDIR="$(agentkit_workdir)"
agentkit_hook_off dispatch-police agentkit.dispatchpolice.enabled "$WORKDIR" && exit 0

NEUTRON_PROJECT="$(git ${WORKDIR:+-C "$WORKDIR"} config --get agentkit.neutron.project 2>/dev/null)"
NEUTRON_PROJECT="${NEUTRON_PROJECT:-$(agentkit_hook_string neutron-work project)}"
[[ -n "$NEUTRON_PROJECT" ]] || exit 0

TEXT=$(agentkit_jq_raw -r '[(.tool_input.prompt // .toolInput.prompt // ""), (.tool_input.description // .toolInput.description // "")] | join("\n")') || exit 0

# AGENTKIT_DISPATCH_REF_PATTERN or ref_pattern: in config.yaml replaces the built-in
# detection with an ERE that must capture the whole ref. A pattern grep rejects is ignored.
CUSTOM_REF="${AGENTKIT_DISPATCH_REF_PATTERN:-$(agentkit_hook_string dispatch-police ref_pattern)}"
if [[ -n "$CUSTOM_REF" ]]; then
	grep -E -e "$CUSTOM_REF" </dev/null >/dev/null 2>&1
	(($? == 2)) && CUSTOM_REF=""
fi
# Uppercase-dash-number tokens that are not work items.
NOT_A_REF='^(UTF|SHA|ISO|RFC|AES|RSA|TLS|GPT|CVE|MD|HTTP|TCP|UDP|IPV|PD|PR|COVID)-[0-9]'
# Words that make a following #N a count rather than an item.
NOT_A_NUMBERED='^(step|no|number|phase|option|item|point|rule|case|part|slice|figure|fig|table|line|row|column)[[:space:]]'
BOUND='(^|[^A-Za-z0-9_#/-])'
# shellcheck disable=SC2016 # ERE pattern; the dollars are literal.
ESTIMATE_PATTERN='^[^:]{0,20}(estimate|budget)[[:space:]]*[:=][^$0-9:]{0,15}(\$[[:space:]]*[0-9]|[0-9][0-9.,]*[[:space:]]*(usd|dollars)|usd[[:space:]]*[0-9])'

grep_refs() { grep -oE -e "$1" <<<"$TEXT" 2>/dev/null; }

custom_ref() {
	local m
	while IFS= read -r m; do
		[[ -n "$m" ]] && return 0
	done < <(grep_refs "$BOUND($CUSTOM_REF)")
	return 1
}

default_ref() {
	local m w
	while IFS= read -r m; do
		m="${m#"${m%%[A-Za-z0-9]*}"}"
		[[ -n "$m" && ! "$m" =~ $NOT_A_REF ]] && return 0
	done < <(grep_refs "${BOUND}[A-Z]{2,5}-[0-9]+")
	if [[ "$NEUTRON_PROJECT" =~ ^[A-Za-z0-9]{1,10}$ ]]; then
		grep -qiE -e "${BOUND}${NEUTRON_PROJECT}-[0-9]+" <<<"$TEXT" 2>/dev/null && return 0
	fi
	grep -qE -e "${BOUND}[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)?#[0-9]+" <<<"$TEXT" 2>/dev/null && return 0
	grep -qE -e '/(issues|pull|merge_requests)/[0-9]+' <<<"$TEXT" 2>/dev/null && return 0
	while IFS= read -r m; do
		m="${m#"${m%%[![:space:]]*}"}"
		w="$(printf "%s" "$m" | tr "[:upper:]" "[:lower:]")"
		[[ "$w" =~ $NOT_A_NUMBERED ]] && continue
		return 0
	done < <(grep -oE -e '(^|[[:space:]])([A-Za-z]+[[:space:]]+)?#[1-9][0-9]{0,4}([^A-Za-z0-9]|$)' <<<"$TEXT" 2>/dev/null)
	return 1
}

has_ref() {
	if [[ -n "$CUSTOM_REF" ]]; then custom_ref; else default_ref; fi
}

has_estimate() {
	grep -qiE -e "$ESTIMATE_PATTERN" <<<"$TEXT" 2>/dev/null
}

MISSING=""
has_ref || MISSING="a work item reference (e.g. NC-135, #12, owner/repo#12)"
if ! has_estimate; then
	[[ -n "$MISSING" ]] && MISSING="$MISSING and "
	MISSING="${MISSING}an estimate line (e.g. \"Estimate: \$3\", \"Budget: about \$3\" or \"Estimate: 3 USD\")"
fi
[[ -n "$MISSING" ]] || exit 0

MODE="${AGENTKIT_DISPATCH_MODE:-$(agentkit_hook_string dispatch-police mode)}"
REFUSE_FROM="${AGENTKIT_DISPATCH_REFUSE_FROM:-$(agentkit_hook_string dispatch-police refuse_from)}"
# AGENTKIT_DISPATCH_TODAY is a test-only clock override.
TODAY="${AGENTKIT_DISPATCH_TODAY:-$(date -u +%Y-%m-%d 2>/dev/null)}"
REFUSING=0
case "$MODE" in refuse | Refuse | REFUSE) REFUSING=1 ;; esac
DATE_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ].*)?$'
DATE_OK=0
[[ "$REFUSE_FROM" =~ $DATE_RE ]] && DATE_OK=1
if ((!REFUSING && DATE_OK)) && [[ "$TODAY" =~ $DATE_RE ]]; then
	[[ ! "${TODAY:0:10}" < "${REFUSE_FROM:0:10}" ]] && REFUSING=1
fi

ADVICE="This agent spawn is missing ${MISSING}. No work item, no dispatch: create or name the item (work_create / work_search), log the estimate on it first (work_estimate: tier, \$, minutes), then put the item key and an \"Estimate: \$<usd>\" line in the agent prompt."
if ((REFUSING)); then
	agentkit_deny_json "DISPATCH WITHOUT A WORK ITEM (dispatch-police)
$ADVICE
Off for this session: AGENTKIT_SKIP_HOOKS=dispatch-police"
	exit 0
fi
WARN_NOTE=""
((DATE_OK)) && WARN_NOTE=" This becomes a refusal on ${REFUSE_FROM:0:10}."
[[ -n "$REFUSE_FROM" ]] && ((!DATE_OK)) && WARN_NOTE=" refuse_from '${REFUSE_FROM}' is not a date; ignored."
agentkit_advise_json "dispatch-police (warn only): ${ADVICE}${WARN_NOTE}"
exit 0
