#!/usr/bin/env bash
# selfmatch-police.sh — PreToolUse (Bash): blocks pgrep -f / pkill -f with a
# pattern that matches its own shell. The Bash tool runs `bash -c '<command>'`,
# so that shell's command line carries the pattern: a `while pgrep -f x` loop
# never ends and `pkill -f x` kills the shell it runs in.
set -uo pipefail

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib"
for lib in hook-input.sh hook-switches.sh shell-tokens.sh; do
	[[ -r "$AGENTKIT_HOOK_LIB/$lib" ]] || exit 0
done
# shellcheck source=lib/hook-input.sh
source "$AGENTKIT_HOOK_LIB/hook-input.sh"
# shellcheck source=lib/hook-switches.sh
source "$AGENTKIT_HOOK_LIB/hook-switches.sh"
# shellcheck source=lib/shell-tokens.sh
source "$AGENTKIT_HOOK_LIB/shell-tokens.sh"

for dep in jq awk; do
	command -v "$dep" >/dev/null 2>&1 && continue
	printf 'selfmatch-police: DISABLED — %s not found. pgrep -f / pkill -f patterns are NOT being checked.\n' "$dep" >&2
	exit 0
done

agentkit_slurp_input
COMMAND=$(agentkit_command)
[[ "$COMMAND" == *pgrep* || "$COMMAND" == *pkill* ]] || exit 0
agentkit_hook_off selfmatch-police agentkit.selfmatchpolice.enabled "$(agentkit_workdir)" && exit 0
# The tokenizer's own record markers; a command carrying one cannot be parsed.
[[ "$COMMAND" != *[$'\001\002\003\004\005\006\007']* ]] || exit 0

MAX_SEPARATORS=12000
RE_BRACKET='\[[^]]+\]'
PATTERN=""

# Sets PATTERN when the arguments select full-command-line matching (-f,
# --full, or f inside a short-option cluster) and name a pattern.
full_match_pattern() {
	local t c j full=0 expect=0 opts_done=0
	PATTERN=""
	for t in "$@"; do
		if ((expect)); then
			expect=0
			continue
		fi
		if ((opts_done)) || [[ "$t" != -* || "$t" == - ]]; then
			PATTERN="$t"
			break
		fi
		case "$t" in
		--) opts_done=1 ;;
		--full) full=1 ;;
		--*=*) ;;
		--delimiter | --pgroup | --group | --parent | --session | --terminal | --euid | --uid | \
			--pidfile | --signal | --runstates | --ns | --nslist | --env | --cgroup) expect=1 ;;
		--*) ;;
		*)
			for ((j = 1; j < ${#t}; j++)); do
				c="${t:j:1}"
				case "$c" in
				f) full=1 ;;
				[dgGPstuUFr])
					((j == ${#t} - 1)) && expect=1
					break
					;;
				esac
			done
			;;
		esac
	done
	((full)) && [[ -n "$PATTERN" ]]
}

# A pattern built at run time ($VAR, $(…), `…`) is not in the command text as
# written, so whether it matches its own shell cannot be told from here.
self_matching() {
	[[ "$PATTERN" =~ $RE_BRACKET ]] && return 1
	[[ "$PATTERN" == *'$'* || "$PATTERN" == *'`'* ]] && return 1
	return 0
}

bracketed() {
	local i c
	for ((i = 0; i < ${#PATTERN}; i++)); do
		c="${PATTERN:i:1}"
		case "$c" in
		[A-Za-z0-9])
			printf '%s[%s]%s' "${PATTERN:0:i}" "$c" "${PATTERN:i+1}"
			return 0
			;;
		esac
	done
	printf '%s' "$PATTERN"
}

deny() {
	local tool="$1"
	agentkit_deny_json "SELF-MATCHING PATTERN (selfmatch-police)
\`$tool -f '$PATTERN'\` matches its own shell. The Bash tool runs a command as bash -c '<the whole command text>', so the shell running it has '$PATTERN' in its own command line, and $tool -f matches against full command lines. It always finds that shell: a while-$tool loop never ends, and pkill -f kills the shell it runs in.
Use one of:
  - a bracket expression, which matches the process but not its own text: $tool -f '$(bracketed)'
  - wait on the PID: tail --pid=<pid> -f /dev/null, or: while kill -0 <pid> 2>/dev/null; do sleep 5; done
  - wait on what the process produces: wait-for --cap 1800 --every 30 --file <path>
Off for this session: AGENTKIT_SKIP_HOOKS=selfmatch-police"
	exit 0
}

TOKS=()
while IFS= read -r -d $'\002' rec || [[ -n "$rec" ]]; do
	[[ "$rec" == $'\006' || "$rec" == $'\007' ]] && exit 0
	[[ -z "$rec" || "$rec" == $'\005'* ]] && continue
	set -f
	IFS=$'\003'
	# shellcheck disable=SC2206
	TOKS=($rec)
	IFS=$' \t\n'
	set +f
	i=0
	while ((i < ${#TOKS[@]})); do
		case "${TOKS[i]}" in
		if | then | elif | else | do | while | until | '!' | '{' | env | sudo | command | exec | nice | \
			time | nohup | timeout | -- | -* | *=* | [0-9]*) i=$((i + 1)) ;;
		*) break ;;
		esac
	done
	((i < ${#TOKS[@]})) || continue
	tool="${TOKS[i]##*/}"
	[[ "$tool" == pgrep || "$tool" == pkill ]] || continue
	full_match_pattern "${TOKS[@]:i+1}" || continue
	self_matching && deny "$tool"
done < <(printf '%s' "$COMMAND" | agentkit_tokenize "$MAX_SEPARATORS")

exit 0
