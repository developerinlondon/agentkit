#!/usr/bin/env bash
# selfmatch-police.sh — PreToolUse (Bash): blocks pgrep -f / pkill -f with a
# pattern that matches its own shell. The Bash tool runs `bash -c '<command>'`,
# so that shell's command line carries the pattern: a `while pgrep -f x` loop
# never ends and `pkill -f x` kills the shell it runs in.
set -uo pipefail

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib"
for lib in hook-input.sh hook-switches.sh shell-tokens.sh; do
	[[ -r "$AGENTKIT_HOOK_LIB/$lib" ]] && continue
	printf 'selfmatch-police: DISABLED — %s not found. pgrep -f / pkill -f patterns are NOT being checked.\n' "$lib" >&2
	exit 0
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
if agentkit_input command; then COMMAND=$AGENTKIT_INPUT; else COMMAND=$(agentkit_command); fi
[[ "$COMMAND" == *pgrep* || "$COMMAND" == *pkill* ]] || exit 0
if ! agentkit_input workdir; then AGENTKIT_INPUT="$(agentkit_workdir)"; fi; agentkit_hook_off selfmatch-police agentkit.selfmatchpolice.enabled "$AGENTKIT_INPUT" && exit 0
# The tokenizer's own record markers; a command carrying one cannot be parsed.
[[ "$COMMAND" != *[$'\001\002\003\004\005\006\007']* ]] || exit 0

MAX_SEPARATORS=12000
PATTERN=""
ANCESTORS=0
LISTED=0

# Sets PATTERN when the arguments select full-command-line matching (-f,
# --full, or f inside a short-option cluster) and name a pattern. Sets
# ANCESTORS when pgrep is told to skip its own ancestors (-A, procps-ng) and
# LISTED when -a is given (on BSD, -a includes the ancestors in the match).
full_match_pattern() {
	local t c j full=0 expect=0 opts_done=0
	PATTERN=""
	ANCESTORS=0 LISTED=0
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
		--ignore-ancestors) ANCESTORS=1 ;;
		--*=*) ;;
		--delimiter | --pgroup | --group | --parent | --session | --terminal | --euid | --uid | \
			--pidfile | --signal | --runstates | --ns | --nslist | --env | --cgroup | --older) expect=1 ;;
		--*) ;;
		*)
			for ((j = 1; j < ${#t}; j++)); do
				c="${t:j:1}"
				case "$c" in
				f) full=1 ;;
				A) ANCESTORS=1 ;;
				a) LISTED=1 ;;
				[dgGPstuUFrO])
					((j == ${#t} - 1)) && expect=1
					break
					;;
				esac
			done
			;;
		esac
	done
	if ((full)) && [[ -n "$PATTERN" ]]; then
		return 0
	fi
	return 1
}

# Whether the pattern matches the command text as the wrapper shell will hold
# it. A pattern built at run time ($VAR, $(…), `…`) is not in the command text
# as written, so whether it matches its own shell cannot be told from here.
# A here-string, not a pipe into grep -q: grep exiting early SIGPIPEs the writer.
self_matching() {
	[[ "$PATTERN" == *'$'* || "$PATTERN" == *'`'* ]] && return 1
	# pgrep anchors ^ at the start of the whole command line, grep at every line.
	local anchor='(^|[(|])\^'
	[[ "$PATTERN" =~ $anchor ]] && return 1
	grep -qE -e "$PATTERN" <<<"$COMMAND" 2>/dev/null
}

# macOS and FreeBSD pgrep leave out the process itself and its ancestors (the
# wrapper shell) unless -a is given, so only pgrep -a / pkill -a self-matches.
bsd_pgrep() {
	case "${AGENTKIT_UNAME:-$(uname -s 2>/dev/null)}" in Darwin | FreeBSD) return 0 ;; esac
	return 1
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
  - wait on the PID: while kill -0 <pid> 2>/dev/null; do sleep 5; done (GNU only: tail --pid=<pid> -f /dev/null)
  - a bracket expression, which matches the process but not its own text: $tool -f '$(bracketed)'
  - procps-ng only: pgrep -A -f '$PATTERN' skips its own ancestors, the wrapper shell
  - wait on what the process produces: wait-for --cap 1800 --every 30 --file <path>
Off for this session: AGENTKIT_SKIP_HOOKS=selfmatch-police"
	exit 0
}

TOKS=()
ended=0
while IFS= read -r -d $'\002' rec || [[ -n "$rec" ]]; do
	if [[ "$rec" == $'\006' ]]; then
		printf 'selfmatch-police: command has more than %s statement separators; pgrep -f / pkill -f patterns in it were NOT checked.\n' "$MAX_SEPARATORS" >&2
		exit 0
	fi
	if [[ "$rec" == $'\007' ]]; then
		ended=1
		continue
	fi
	[[ -z "$rec" || "$rec" == $'\005'* ]] && continue
	set -f
	IFS=$'\003'
	# shellcheck disable=SC2206
	TOKS=($rec)
	IFS=$' \t\n'
	set +f
	i=0 wrapper=""
	while ((i < ${#TOKS[@]})); do
		case "$wrapper:${TOKS[i]}" in
		sudo:-[ugT] | sudo:--user | sudo:--group | timeout:-[sk] | timeout:--signal | timeout:--kill-after | \
			nice:-n | nice:--adjustment | env:-[uC] | env:--unset | env:--chdir | exec:-a | \
			ionice:-[cnp] | doas:-u | xargs:-[nPILdsEa])
			i=$((i + 2))
			continue
			;;
		esac
		case "${TOKS[i]}" in
		sudo | timeout | nice | env | exec | ionice | doas | xargs) wrapper="${TOKS[i]}" ;;
		esac
		case "${TOKS[i]}" in
		if | then | elif | else | do | while | until | '!' | '{' | env | sudo | command | exec | nice | \
			time | nohup | timeout | stdbuf | setsid | ionice | chrt | doas | xargs | \
			-- | -* | *=* | [0-9]*) i=$((i + 1)) ;;
		*) break ;;
		esac
	done
	((i < ${#TOKS[@]})) || continue
	tool="${TOKS[i]##*/}"
	[[ "$tool" == pgrep || "$tool" == pkill ]] || continue
	full_match_pattern "${TOKS[@]:i+1}" || continue
	((ANCESTORS)) && continue
	bsd_pgrep && ((!LISTED)) && continue
	self_matching && deny "$tool"
done < <(printf '%s' "$COMMAND" | agentkit_tokenize "$MAX_SEPARATORS")
((ended)) || printf 'selfmatch-police: the parser stopped before the end of the command; pgrep -f / pkill -f patterns in it were NOT checked.\n' >&2

exit 0
