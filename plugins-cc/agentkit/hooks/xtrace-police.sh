#!/usr/bin/env bash
# xtrace-police.sh — PreToolUse (Bash): blocks shell xtrace and verbose or
# trace curl on a command that also touches secrets. `bash -x`, `set -x` and
# `curl -v` print every expanded value, so a token the script reads lands in
# the transcript and has to be rotated.
set -uo pipefail

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib"
for lib in hook-input.sh hook-switches.sh; do
	[[ -r "$AGENTKIT_HOOK_LIB/$lib" ]] && continue
	printf 'xtrace-police: DISABLED — %s not found. xtrace on secret-touching commands is NOT being checked.\n' "$lib" >&2
	exit 0
done
# shellcheck source=lib/hook-input.sh
source "$AGENTKIT_HOOK_LIB/hook-input.sh"
# shellcheck source=lib/hook-switches.sh
source "$AGENTKIT_HOOK_LIB/hook-switches.sh"

command -v jq >/dev/null 2>&1 || {
	printf 'xtrace-police: DISABLED — jq not found. xtrace on secret-touching commands is NOT being checked.\n' >&2
	exit 0
}

agentkit_slurp_input
COMMAND=$(agentkit_command)
[[ -n "$COMMAND" ]] || exit 0
agentkit_hook_off xtrace-police agentkit.xtracepolice.enabled "$(agentkit_workdir)" && exit 0

MAX_SCRIPT_BYTES=1048576
SECRET_RE='openbao|bao-kv|[A-Za-z0-9_]-token|secrets/|TOKEN'
XTRACE_RE='(^|[^[:alnum:]_./-])((ba|da|z|k)?sh[[:space:]]+(-[[:alnum:]]*x[[:alnum:]]*|-o[[:space:]]+xtrace)|set[[:space:]]+(-[[:alnum:]]*x[[:alnum:]]*|-o[[:space:]]+xtrace))([[:space:]]|;|$)'
CURL_RE='(^|[^[:alnum:]_./-])curl[[:space:]]([^|;&]*[[:space:]])?(-[[:alnum:]]*v[[:alnum:]]*|--verbose|--trace(-ascii|-time)?)([[:space:]=]|;|$)'

# `bash -x deploy.sh`: the secret reads are in the file, not the command text.
script_text() {
	local re='(^|[^[:alnum:]_./-])(ba|da|z|k)?sh[[:space:]]+-[[:alnum:]]*x[[:alnum:]]*[[:space:]]+([^[:space:];|&<>]+)'
	[[ "$COMMAND" =~ $re ]] || return 0
	local path="${BASH_REMATCH[3]//[\"\']/}" dir
	dir=$(agentkit_workdir)
	[[ "$path" == /* ]] || path="${dir:-.}/$path"
	[[ -f "$path" && -r "$path" ]] || return 0
	head -c "$MAX_SCRIPT_BYTES" "$path" 2>/dev/null
}

touches_secrets() {
	grep -qE -e "$SECRET_RE" <<<"$COMMAND" && return 0
	local body
	body=$(script_text)
	[[ -z "$body" ]] && return 1
	grep -qE -e "$SECRET_RE" <<<"$body"
}

deny() {
	agentkit_deny_json "XTRACE ON A SECRET-TOUCHING COMMAND (xtrace-police)
\`$1\` prints every expanded value, and this command touches secrets (openbao, bao-kv, a *-token file, secrets/ or TOKEN). A token printed that way is in the transcript and must be rotated.
Use one of:
  - echo only the non-secret variables you need to see
  - shellcheck the script, or run it against a stub that returns fake values
  - for curl, drop -v/--trace and read the status with: curl -sS -o /dev/null -w '%{http_code}\\n'
Off for this session: AGENTKIT_SKIP_HOOKS=xtrace-police"
	exit 0
}

if [[ "$COMMAND" =~ $XTRACE_RE ]]; then
	hit="${BASH_REMATCH[0]}"
	touches_secrets && deny "$(tr -s '[:space:]' ' ' <<<"${hit# }")"
fi
if [[ "$COMMAND" =~ $CURL_RE ]]; then
	touches_secrets && deny 'curl -v/--trace'
fi
exit 0
