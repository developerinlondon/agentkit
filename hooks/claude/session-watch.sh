#!/usr/bin/env bash
# session-watch.sh — Claude Code UserPromptSubmit + PostToolUse hook
# Watches the session's context size and API-equivalent cost and injects a
# short reminder to refresh the handoff file when either crosses a threshold.
# Neither a hook nor the model can compact or restart a session, so the lever
# is an early, rate-limited nudge plus a durable handoff (see session-handoff.sh).
#
# Throttled: most calls only bump a counter. Real work runs once per N calls or
# M seconds and reads only the transcript bytes appended since the last pass.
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

IFS=$'\t' read -r SESSION EVENT TRANSCRIPT CWD < <(
	agentkit_jq_raw -r '[(.session_id // .sessionId // ""), (.hook_event_name // ""), (.transcript_path // .transcriptPath // ""), (.cwd // "")] | @tsv'
)
SESSION="${SESSION//[^A-Za-z0-9_-]/}"
[[ -n "$SESSION" && -n "$TRANSCRIPT" ]] || exit 0
case "$EVENT" in UserPromptSubmit | PostToolUse) ;; *) exit 0 ;; esac

STATE_DIR="${AGENTKIT_STATE_DIR:-$HOME/.agentkit/state}/session-watch"
STATE="$STATE_DIR/$SESSION.state"
NOW=$(date +%s)

CALLS=0 LAST_TS=0 OFFSET=0 COST=0 LAST_ID="" LAST_COST=0 CTX=0 BAND=0 PROMPTS=0
# shellcheck disable=SC1090
[[ -r "$STATE" ]] && source "$STATE"
[[ "$CALLS$LAST_TS$OFFSET$CTX$BAND$PROMPTS" =~ ^[0-9]+$ ]] || {
	CALLS=0 LAST_TS=0 OFFSET=0 COST=0 LAST_ID="" LAST_COST=0 CTX=0 BAND=0 PROMPTS=0
}

save_state() {
	mkdir -p "$STATE_DIR" 2>/dev/null || return 0
	printf 'CALLS=%s\nLAST_TS=%s\nOFFSET=%s\nCOST=%s\nLAST_ID=%s\nLAST_COST=%s\nCTX=%s\nBAND=%s\nPROMPTS=%s\n' \
		"$CALLS" "$LAST_TS" "$OFFSET" "$COST" "$LAST_ID" "$LAST_COST" "$CTX" "$BAND" "$PROMPTS" \
		>"$STATE.tmp.$$" 2>/dev/null && mv "$STATE.tmp.$$" "$STATE" 2>/dev/null
	return 0
}

CALLS=$((CALLS + 1))
[[ "$EVENT" == UserPromptSubmit ]] && PROMPTS=$((PROMPTS + 1))

SW_CWD="${CWD:-$PWD}"
SW_ROOT=$(sw_project_root "$SW_CWD")
EVERY_CALLS=$(sw_cfg check-every-calls 15 AGENTKIT_SESSION_WATCH_EVERY_CALLS)
EVERY_SECS=$(sw_cfg check-every-seconds 90 AGENTKIT_SESSION_WATCH_EVERY_SECONDS)
if ((CALLS < EVERY_CALLS && NOW - LAST_TS < EVERY_SECS && LAST_TS != 0)); then
	save_state
	exit 0
fi
CALLS=0
LAST_TS=$NOW

if sw_disabled; then
	save_state
	exit 0
fi

[[ -r "$TRANSCRIPT" ]] || {
	save_state
	exit 0
}

# Prices: user override beats the shipped table.
PRICES="${AGENTKIT_SESSION_WATCH_PRICES:-}"
[[ -r "$PRICES" ]] || PRICES="${XDG_CONFIG_HOME:-$HOME/.config}/agentkit/session-watch-prices.json"
[[ -r "$PRICES" ]] || PRICES="${BASH_SOURCE[0]%/*}/lib/session-watch-prices.json"
[[ -r "$PRICES" ]] || {
	save_state
	exit 0
}

SIZE=$(wc -c <"$TRANSCRIPT" 2>/dev/null | tr -d ' ')
[[ "$SIZE" =~ ^[0-9]+$ ]] || SIZE=0
if ((SIZE < OFFSET)); then
	OFFSET=0 COST=0 LAST_ID="" LAST_COST=0
fi

# Bytes between OFFSET and the last complete line; a half-written tail line is
# left for the next pass.
CHUNK_FILE=$(mktemp "${TMPDIR:-/tmp}/session-watch.XXXXXX") || exit 0
trap 'rm -f "$CHUNK_FILE"' EXIT
tail -c +$((OFFSET + 1)) "$TRANSCRIPT" 2>/dev/null | head -c $((SIZE - OFFSET)) >"$CHUNK_FILE"
CONSUMED=$(wc -c <"$CHUNK_FILE" | tr -d ' ')
if [[ "$CONSUMED" -gt 0 && -n "$(tail -c 1 "$CHUNK_FILE")" ]]; then
	CONSUMED=$((CONSUMED - $(tail -n 1 "$CHUNK_FILE" | wc -c)))
fi

RESULT=""
if ((CONSUMED > 0)); then
	# Streamed assistant messages repeat one message id per content block; the
	# last copy carries the final usage. A message split across two passes is
	# corrected by subtracting the cost already counted for LAST_ID.
	RESULT=$(head -c "$CONSUMED" "$CHUNK_FILE" | grep -a '"usage"' | jq -Rn \
		--slurpfile prices "$PRICES" --arg lastid "$LAST_ID" --argjson lastcost "${LAST_COST:-0}" \
		-f "${BASH_SOURCE[0]%/*}/lib/session-watch.jq" 2>/dev/null)
fi

if [[ -n "$RESULT" ]]; then
	IFS=$'\t' read -r R_CTX R_ID R_LAST R_COST < <(printf '%s' "$RESULT" |
		jq -r '[.ctx, .last_id, .last_cost, .cost] | @tsv')
	if [[ "$R_CTX" =~ ^[0-9]+$ ]]; then
		CTX=$R_CTX
		LAST_ID="${R_ID//[^A-Za-z0-9_-]/}"
		LAST_COST="$R_LAST"
		COST=$(awk -v a="$COST" -v b="$R_COST" 'BEGIN { printf "%.4f", a + b }')
	fi
fi
OFFSET=$((OFFSET + ${CONSUMED:-0}))

SOFT_TOK=$(sw_tokens "$(sw_cfg soft-context-tokens "$(sw_role_default soft-context-tokens)" AGENTKIT_SESSION_WATCH_SOFT_TOKENS)")
HARD_TOK=$(sw_tokens "$(sw_cfg hard-context-tokens "$(sw_role_default hard-context-tokens)" AGENTKIT_SESSION_WATCH_HARD_TOKENS)")
SOFT_USD=$(sw_cfg soft-cost-usd "$(sw_role_default soft-cost-usd)" AGENTKIT_SESSION_WATCH_SOFT_USD)
HARD_USD=$(sw_cfg hard-cost-usd "$(sw_role_default hard-cost-usd)" AGENTKIT_SESSION_WATCH_HARD_USD)
RENAG=$(sw_cfg renag-prompts 5 AGENTKIT_SESSION_WATCH_RENAG_PROMPTS)

NEW_BAND=$(awk -v ctx="$CTX" -v cost="$COST" -v st="$SOFT_TOK" -v ht="$HARD_TOK" -v su="$SOFT_USD" -v hu="$HARD_USD" \
	'BEGIN { print (ctx >= ht || cost >= hu) ? 2 : (ctx >= st || cost >= su) ? 1 : 0 }')

INJECT=0
if ((NEW_BAND > BAND)); then
	INJECT=1
elif ((NEW_BAND == 2 && PROMPTS >= RENAG)); then
	INJECT=1
fi
BAND=$NEW_BAND
((INJECT == 1)) && PROMPTS=0
save_state
((INJECT == 1)) || exit 0

HANDOFF=$(sw_handoff_path)
CTX_FMT=$(awk -v n="$CTX" 'BEGIN { printf (n >= 1000) ? "%.0fk" : "%d", (n >= 1000) ? n / 1000 : n }')
COST_FMT=$(awk -v c="$COST" 'BEGIN { printf "$%.0f", c }')
if ((NEW_BAND == 2)); then
	MSG="session-watch URGENT: context ${CTX_FMT} tokens, cost ${COST_FMT}; every turn now re-reads this whole context. Write or refresh the handoff file now (${HANDOFF}), then tell the user in your next reply, in one line, to start a fresh session (or run /compact) and why, giving that path. Keep replies short and delegate mechanical work."
else
	MSG="session-watch: context ${CTX_FMT} tokens, cost ${COST_FMT}. Refresh the handoff file now (${HANDOFF}), keep replies short, delegate mechanical work."
fi

jq -nc --arg m "$MSG" --arg e "$EVENT" '{hookSpecificOutput: {hookEventName: $e, additionalContext: $m}}'
exit 0
