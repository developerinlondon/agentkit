#!/usr/bin/env bash
# jev-triage.sh — Claude Code UserPromptSubmit hook, OFF by default
# Holds inter-agent messages that need nothing from the lead in a per-session
# digest instead of spending a lead turn on them. Jev supplies one probability
# ("does this message need a decision, approval or action from the lead?");
# every decision is in tools/agentkit. A plain human prompt is never held, a
# message carrying a pass-through word is never held, and with no key or a
# failed call nothing is held and UNCHECKED is logged.
set -uo pipefail

[[ -z "${AGENTKIT_SKIP_HOOKS:-}" ]] || {
	_skip=",$(printf '%s' "$AGENTKIT_SKIP_HOOKS" | tr -d '[:space:]'),"
	case "$_skip" in
	*",jev-triage,"* | *",all,"*) exit 0 ;;
	esac
}

# jev_cfg KEY: value of KEY under `jev-triage:` in the global config.
jev_cfg() {
	local config="${XDG_CONFIG_HOME:-$HOME/.config}/agentkit/config.yaml"
	[[ -f "$config" ]] || return 0
	awk -v key="$1" '
		/^[^[:space:]#]/ { in_section = ($0 ~ /^jev-triage:/); next }
		in_section {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			if (index(line, key ":") == 1) {
				sub(/^[^:]*:[[:space:]]*/, "", line)
				sub(/[[:space:]]+#.*$/, "", line)
				print line
				exit
			}
		}
	' "$config"
}

ENABLED="${AGENTKIT_JEV_TRIAGE:-$(jev_cfg enabled)}"
case "$ENABLED" in true | 1 | yes) ;; *) exit 0 ;; esac

command -v bun >/dev/null 2>&1 || exit 0

TOOL=""
for dir in "${CLAUDE_PLUGIN_ROOT:+$CLAUDE_PLUGIN_ROOT/tools}" "$HOME/.claude/tools" "$HOME/.local/bin" "${BASH_SOURCE[0]%/*}/../../tools"; do
	[[ -n "$dir" && -x "$dir/agentkit" ]] && TOOL="$dir/agentkit" && break
done
[[ -n "$TOOL" ]] || exit 0

THRESHOLD="${AGENTKIT_JEV_TRIAGE_THRESHOLD:-$(jev_cfg threshold)}"
ARGS=(triage)
[[ -n "$THRESHOLD" ]] && ARGS+=(--threshold "$THRESHOLD")

exec "$TOOL" "${ARGS[@]+"${ARGS[@]}"}"
