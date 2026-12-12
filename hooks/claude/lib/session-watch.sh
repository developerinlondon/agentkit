# shellcheck shell=bash
# Shared helpers for the session-watch hooks (session-watch.sh,
# session-watch-compact.sh, session-handoff.sh).

sw_skipped() {
	local skip
	[[ -n "${AGENTKIT_SKIP_HOOKS:-}" ]] || return 1
	skip=",$(printf '%s' "$AGENTKIT_SKIP_HOOKS" | tr -d '[:space:]'),"
	case "$skip" in
	*",session-watch,"* | *",all,"*) return 0 ;;
	esac
	return 1
}

# sw_cfg_file FILE KEY: value of KEY inside the top-level `session-watch:`
# block, trailing comment and quotes stripped. Empty when absent.
sw_cfg_file() {
	[[ -f "$1" ]] || return 0
	awk -v key="$2" '
		/^[^[:space:]#]/ { in_section = ($0 ~ /^session-watch:/); next }
		in_section {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			if (index(line, key ":") == 1) {
				sub(/^[^:]*:[[:space:]]*/, "", line)
				sub(/[[:space:]]+#.*$/, "", line)
				gsub(/^["\047]|["\047]$/, "", line)
				print line
				exit
			}
		}
	' "$1"
}

# Session role: lead, implementer (default) or worker. Picks the threshold
# defaults; the launcher sets it, for example AGENTKIT_SESSION_ROLE=lead.
sw_role() {
	case "${AGENTKIT_SESSION_ROLE:-implementer}" in
	lead | worker) printf '%s' "$AGENTKIT_SESSION_ROLE" ;;
	*) printf 'implementer' ;;
	esac
}

# sw_role_default KEY: the role's built-in default for a threshold key.
sw_role_default() {
	case "$(sw_role):$1" in
	lead:soft-context-tokens) echo 200000 ;;
	lead:hard-context-tokens) echo 300000 ;;
	lead:soft-cost-usd) echo 240 ;;
	lead:hard-cost-usd) echo 600 ;;
	worker:soft-context-tokens) echo 150000 ;;
	worker:hard-context-tokens) echo 250000 ;;
	worker:soft-cost-usd) echo 180 ;;
	worker:hard-cost-usd) echo 450 ;;
	implementer:soft-context-tokens) echo 500000 ;;
	implementer:hard-context-tokens) echo 800000 ;;
	implementer:soft-cost-usd) echo 600 ;;
	implementer:hard-cost-usd) echo 1500 ;;
	esac
}

# sw_cfg KEY DEFAULT [ENV_NAME]: env override, then the repo's
# .agentkit/config.yaml, then the global config.yaml, then DEFAULT. Each file
# is asked for the role-prefixed key (lead-soft-cost-usd) before the plain one.
sw_cfg() {
	local key="$1" default="$2" env_name="${3:-}" value="" file
	if [[ -n "$env_name" && -n "${!env_name:-}" ]]; then
		printf '%s' "${!env_name}"
		return 0
	fi
	for file in "${SW_ROOT:+$SW_ROOT/.agentkit/config.yaml}" "${XDG_CONFIG_HOME:-$HOME/.config}/agentkit/config.yaml"; do
		[[ -n "$file" ]] || continue
		value=$(sw_cfg_file "$file" "$(sw_role)-$key")
		[[ -n "$value" ]] || value=$(sw_cfg_file "$file" "$key")
		[[ -z "$value" ]] || break
	done
	printf '%s' "${value:-$default}"
}

sw_disabled() {
	local flag
	case "$(sw_cfg enabled true AGENTKIT_SESSION_WATCH_ENABLED)" in false | 0 | no) return 0 ;; esac
	if flag=$(git ${SW_ROOT:+-C "$SW_ROOT"} config --get agentkit.sessionwatch.enabled 2>/dev/null); then
		case "$flag" in false | 0 | no) return 0 ;; esac
	fi
	return 1
}

sw_project_root() {
	local dir="$1" top
	if top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) && [[ -n "$top" ]]; then
		printf '%s' "$top"
	else
		printf '%s' "$dir"
	fi
}

# Handoff location: AGENTKIT_HANDOFF_PATH, then handoff-path in config, then
# <git root>/.agentkit/handoff.md, and outside a git repo
# ~/.agentkit/handoff/<cwd-slug>.md so a session in a plain directory such as
# ~/code does not scatter .agentkit directories.
sw_handoff_path() {
	local rel dir="${SW_CWD:-${SW_ROOT:-$PWD}}" slug
	if [[ -n "${AGENTKIT_HANDOFF_PATH:-}" ]]; then
		rel="$AGENTKIT_HANDOFF_PATH"
	else
		# A config path that is absolute or climbs with .. would leave the
		# repo, so it is ignored.
		rel=$(sw_cfg handoff-path "")
		case "$rel" in
		/* | *..*) rel="" ;;
		esac
	fi
	case "$rel" in
	/*) printf '%s' "$rel" ;;
	"")
		if git -C "$dir" rev-parse --show-toplevel >/dev/null 2>&1; then
			printf '%s/.agentkit/handoff.md' "$SW_ROOT"
		else
			slug="${dir//[^A-Za-z0-9._-]/-}"
			printf '%s/.agentkit/handoff/%s.md' "$HOME" "${slug#-}"
		fi
		;;
	*) printf '%s/%s' "$SW_ROOT" "$rel" ;;
	esac
}

sw_mtime() {
	stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0
}

# 300k / 1m / 300000 -> integer tokens
sw_tokens() {
	local v
	v=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
	case "$v" in
	*k) echo $((${v%k} * 1000)) ;;
	*m) echo $((${v%m} * 1000000)) ;;
	*) echo "${v//[^0-9]/}" ;;
	esac
}
