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

# sw_cfg KEY DEFAULT [ENV_NAME]: env override, then the repo's
# .agentkit/config.yaml, then the global config.yaml, then DEFAULT.
sw_cfg() {
	local key="$1" default="$2" env_name="${3:-}" value=""
	if [[ -n "$env_name" && -n "${!env_name:-}" ]]; then
		printf '%s' "${!env_name}"
		return 0
	fi
	[[ -n "${SW_ROOT:-}" ]] && value=$(sw_cfg_file "$SW_ROOT/.agentkit/config.yaml" "$key")
	[[ -n "$value" ]] || value=$(sw_cfg_file "${XDG_CONFIG_HOME:-$HOME/.config}/agentkit/config.yaml" "$key")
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

sw_handoff_path() {
	local rel
	rel=$(sw_cfg handoff-path ".agentkit/handoff.md" AGENTKIT_SESSION_WATCH_HANDOFF)
	case "$rel" in
	/*) printf '%s' "$rel" ;;
	*) printf '%s/%s' "$SW_ROOT" "$rel" ;;
	esac
}

sw_mtime() {
	stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || echo 0
}

# 300k / 1m / 300000 -> integer tokens
sw_tokens() {
	local v="${1,,}"
	case "$v" in
	*k) echo $((${v%k} * 1000)) ;;
	*m) echo $((${v%m} * 1000000)) ;;
	*) echo "${v//[^0-9]/}" ;;
	esac
}
