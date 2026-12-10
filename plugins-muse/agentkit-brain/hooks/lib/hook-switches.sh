# shellcheck shell=bash
# The three off switches every police hook honours, in one place:
#   agentkit_hook_off <hook-name> <git-config-key> [repo-dir]
# succeeds when the session (AGENTKIT_SKIP_HOOKS=<hook-name> or all), the
# global config (enabled: false under <hook-name>: in config.yaml) or the repo
# (git config <git-config-key> false) turns the hook off.
# Meant for new hooks; migrating the older ones onto it is optional.

agentkit_hook_off() {
	local name="$1" key="$2" dir="${3:-}" skip flag
	local config="${XDG_CONFIG_HOME:-${HOME:-}/.config}/agentkit/config.yaml"
	if [[ -n "${AGENTKIT_SKIP_HOOKS:-}" ]]; then
		skip=",$(printf '%s' "$AGENTKIT_SKIP_HOOKS" | tr -d '[:space:]'),"
		case "$skip" in *",$name,"* | *",all,"*) return 0 ;; esac
	fi
	if [[ -f "$config" ]] && awk -v section="$name:" '
		/^[^[:space:]#]/ { in_section = (index($0, section) == 1); next }
		in_section {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			if (line ~ /^enabled:[[:space:]]*(false|0|no)[[:space:]]*(#.*)?$/) { found = 1 }
		}
		END { exit(found ? 0 : 1) }
	' "$config" 2>/dev/null; then
		return 0
	fi
	if flag=$(git ${dir:+-C "$dir"} config --get "$key" 2>/dev/null); then
		case "$flag" in false | 0 | no) return 0 ;; esac
	fi
	return 1
}

# A numeric setting from config.yaml: agentkit_hook_setting <hook-name> <key>.
# Prints nothing when the key is absent or not a whole number.
agentkit_hook_setting() {
	local config="${XDG_CONFIG_HOME:-${HOME:-}/.config}/agentkit/config.yaml"
	[[ -f "$config" ]] || return 0
	awk -v section="$1:" -v key="$2" '
		/^[^[:space:]#]/ { in_section = (index($0, section) == 1); next }
		in_section {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			if (index(line, key ":") != 1) next
			sub(/^[^:]*:[[:space:]]*/, "", line)
			sub(/[[:space:]]*(#.*)?$/, "", line)
			if (line ~ /^[0-9]+$/) value = line
		}
		END { if (value != "") print value }
	' "$config" 2>/dev/null
}

# A free-text setting from config.yaml: agentkit_hook_string <hook-name> <key>.
# Prints the value without surrounding quotes; nothing when absent.
agentkit_hook_string() {
	local config="${XDG_CONFIG_HOME:-${HOME:-}/.config}/agentkit/config.yaml"
	[[ -f "$config" ]] || return 0
	awk -v section="$1:" -v key="$2" '
		/^[^[:space:]#]/ { in_section = (index($0, section) == 1); next }
		in_section {
			line = $0
			sub(/^[[:space:]]+/, "", line)
			if (index(line, key ":") != 1) next
			sub(/^[^:]*:[[:space:]]*/, "", line)
			if (line ~ /^"/) { sub(/^"/, "", line); sub(/".*$/, "", line) }
			else if (line ~ /^'\''/) { sub(/^'\''/, "", line); sub(/'\''.*$/, "", line) }
			else sub(/[[:space:]]+#.*$/, "", line)
			sub(/[[:space:]]+$/, "", line)
			value = line
		}
		END { if (value != "") print value }
	' "$config" 2>/dev/null
}
