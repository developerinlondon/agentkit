# shellcheck shell=bash
# Shared Pre/PostToolUse input helpers for Claude Code, Grok CLI, and Muse Code.
# Source from a police hook:
#   # shellcheck source=lib/hook-input.sh
#   source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/hook-input.sh"
#
# Grok sends camelCase (toolName, toolInput, sessionId). Claude sends snake_case.
# Muse Code sends Claude's snake_case keys but names its tools
# bash/write_file/edit_file, so those names join the family map below.
# Matchers already alias tool names; scripts must still read both key styles and
# treat Grok tool names as their Claude family (Bash/Edit/Write).

_agentkit_jq() {
	if [[ -n "${JQ_BIN:-}" ]]; then
		"$JQ_BIN" "$@"
	else
		jq "$@"
	fi
}

agentkit_slurp_input() {
	if [[ -n "${CAT_BIN:-}" ]]; then
		_agentkit_read_stdin "$CAT_BIN" || AGENTKIT_RAW_INPUT=$("$CAT_BIN")
	else
		_agentkit_read_stdin cat || AGENTKIT_RAW_INPUT=$(cat)
	fi
}

agentkit_jq_raw() {
	printf '%s' "${AGENTKIT_RAW_INPUT:-}" | _agentkit_jq "$@"
}

agentkit_tool_name() {
	_agentkit_cached tool_name || agentkit_jq_raw -r '.tool_name // .toolName // empty'
}

agentkit_command() {
	_agentkit_cached command || agentkit_jq_raw -r '.tool_input.command // .toolInput.command // empty'
}

agentkit_workdir() {
	_agentkit_cached workdir || agentkit_jq_raw -r '
    .tool_input.workdir // .tool_input.cwd //
    .toolInput.workdir // .toolInput.cwd //
    .cwd // empty'
}

agentkit_session_id() {
	_agentkit_cached session_id || agentkit_jq_raw -r '.session_id // .sessionId // "unknown"'
}

agentkit_file_path() {
	_agentkit_cached file_path || agentkit_jq_raw -r '
    .tool_input.file_path // .tool_input.filePath // .tool_input.path //
    .tool_input.target_file // .tool_input.targetFile //
    .toolInput.file_path // .toolInput.filePath // .toolInput.path //
    .toolInput.target_file // .toolInput.targetFile // empty'
}

agentkit_edit_text() {
	_agentkit_cached edit_text || agentkit_jq_raw -r '
    .tool_input.new_string // .tool_input.content // .tool_input.replace // .tool_input.newString //
    .toolInput.new_string // .toolInput.content // .toolInput.newString // empty'
}

# Map harness-specific tool names onto Claude's Bash/Edit/Write families so
# case filters and MCP vs shell branches stay correct under Grok.
agentkit_tool_family() {
	local t="${1-}"
	if [[ -z "$t" ]]; then
		t=$(agentkit_tool_name)
	fi
	case "$t" in
	Bash | bash | run_terminal_command | Shell | shell) printf '%s' 'Bash' ;;
	Edit | edit | edit_file | MultiEdit | multi_edit | search_replace | StrReplace | str_replace) printf '%s' 'Edit' ;;
	Write | write | write_file | create_file | Create | create) printf '%s' 'Write' ;;
	Read | read | read_file) printf '%s' 'Read' ;;
	*) printf '%s' "$t" ;;
	esac
}

agentkit_is_file_write_tool() {
	case "$(agentkit_tool_family "${1-}")" in
	Edit | Write) return 0 ;;
	*) return 1 ;;
	esac
}

# Top-level decision word for a deny. Claude Code validates it as approve|block
# and treats anything else as a non-blocking hook error; Grok's payload carries
# camelCase keys and expects "deny". Plain string match, so it works without jq.
agentkit_deny_decision() {
	case "${AGENTKIT_RAW_INPUT:-}" in
	*'"toolName"'*) printf '%s' deny ;;
	*) printf '%s' block ;;
	esac
}

# Dual-emit Claude (hookSpecificOutput) and Grok ({decision, reason}) deny shapes.
agentkit_deny_json() {
	local reason="$1"
	# shellcheck disable=SC2016 # jq program; dollar-prefixed names are jq variables.
	_agentkit_jq -n --arg r "$reason" --arg d "$(agentkit_deny_decision)" '{
    decision: $d,
    reason: $r,
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $r
    }
  }'
}

agentkit_advise_json() {
	local msg="$1"
	# shellcheck disable=SC2016 # jq program; dollar-prefixed names are jq variables.
	_agentkit_jq -n --arg m "$msg" '{
    systemMessage: $m,
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      additionalContext: $m
    }
  }'
}

# Stop-hook payload. `stop_hook_active` is true when the turn was already
# continued by a Stop hook; blocking again from there is what loops a session.
agentkit_transcript_path() {
	agentkit_jq_raw -r '.transcript_path // .transcriptPath // empty'
}

agentkit_stop_hook_active() {
	local flag
	flag=$(agentkit_jq_raw -r '.stop_hook_active // .stopHookActive // false')
	[[ "$flag" == "true" ]]
}

agentkit_block_json() {
	local reason="$1"
	# shellcheck disable=SC2016 # jq program; dollar-prefixed names are jq variables.
	_agentkit_jq -n --arg r "$reason" '{decision: "block", reason: $r}'
}

# One jq pass reads every field the accessors above serve, each with the
# accessor's own expression, so the payload costs one jq whatever is asked of
# it. A field that is not a single string free of NUL (jq -r would print it
# differently, or bash would drop the NUL) is marked X and its accessor asks
# jq itself. -s makes the pass all or nothing: a payload that is not exactly
# one JSON document yields no output, and every accessor then asks jq itself,
# failing the way it always did.
_AGENTKIT_FIELDS='def one(f): [f] | if length == 0 then "E"
	elif length == 1 and (.[0] | type) == "string" and (.[0] | explode | map(select(. == 0)) | length) == 0 then "S" + .[0]
	else "X" end;
if length != 1 then empty else .[0] | [one(.tool_name // .toolName // empty),
	one(.tool_input.command // .toolInput.command // empty),
	one(.tool_input.workdir // .tool_input.cwd // .toolInput.workdir // .toolInput.cwd // .cwd // empty),
	one(.session_id // .sessionId // "unknown"),
	one(.tool_input.file_path // .tool_input.filePath // .tool_input.path //
		.tool_input.target_file // .tool_input.targetFile //
		.toolInput.file_path // .toolInput.filePath // .toolInput.path //
		.toolInput.target_file // .toolInput.targetFile // empty),
	one(.tool_input.new_string // .tool_input.content // .tool_input.replace // .tool_input.newString //
		.toolInput.new_string // .toolInput.content // .toolInput.newString // empty)
] | map(. + "\u0000") | add end'

# police-batch.sh reads and parses the payload once for every police it
# sources; the marker is its pid, which an inherited variable cannot match.
_agentkit_shared_input() {
	[[ "${AGENTKIT_INPUT_SHARED:-}" == "$$" ]]
}

# $(</dev/stdin) is the bytes $(cat) would return, read without a process. A
# regular file would reopen at offset 0, so only a pipe or a socket qualifies,
# and a socket only where /dev/stdin opens one (macOS, not Linux): the probing
# open reads nothing. Without a runnable cat the caller runs it, failing as ever.
# The open can still fail after the probe (macOS: an empty socket whose writer
# closed in between); then the caller reads descriptor 0, which it holds.
# A closed descriptor 0 is an empty payload: cat inside $() would hang on it.
# Probed onto 3: the 2> redirect itself takes a closed 0, so <&0 alone succeeds.
_agentkit_read_stdin() {
	if _agentkit_shared_input; then
		return 0
	fi
	if ! { : 3<&0; } 2>/dev/null; then
		AGENTKIT_RAW_INPUT=""
		return 0
	fi
	if { [[ -p /dev/stdin ]] || { [[ -S /dev/stdin ]] && { : </dev/stdin; } 2>/dev/null; }; } &&
		command -v "$1" >/dev/null 2>&1; then
		{ AGENTKIT_RAW_INPUT=$(</dev/stdin); } 2>/dev/null && return 0
	fi
	return 1
}

# Parses the payload once per process, when a field is first asked for: a hook
# that exits before reading one starts no jq at all.
_agentkit_parse_input() {
	local tool command workdir session file edit
	if [[ "${_agentkit_parse_tried:-}" == "$$ ${JQ_BIN:-}" ]]; then
		return 0
	fi
	_agentkit_parse_tried="$$ ${JQ_BIN:-}"
	AGENTKIT_INPUT_PARSED=""
	{
		IFS= read -r -d '' tool && IFS= read -r -d '' command && IFS= read -r -d '' workdir &&
			IFS= read -r -d '' session && IFS= read -r -d '' file && IFS= read -r -d '' edit
	} < <(
		if [[ -n "${JQ_BIN:-}" ]]; then
			exec "$JQ_BIN" -s -j "$_AGENTKIT_FIELDS" 2>/dev/null <<<"${AGENTKIT_RAW_INPUT:-}"
		fi
		exec jq -s -j "$_AGENTKIT_FIELDS" 2>/dev/null <<<"${AGENTKIT_RAW_INPUT:-}"
	) || return 0
	_agentkit_in_tool_name="$tool" _agentkit_in_command="$command" _agentkit_in_workdir="$workdir"
	_agentkit_in_session_id="$session" _agentkit_in_file_path="$file" _agentkit_in_edit_text="$edit"
	AGENTKIT_INPUT_PARSED="$$ ${JQ_BIN:-}"
	return 0
}

# Prints what the jq accessor for field $1 would print, or fails when that
# field must be asked of jq.
_agentkit_cached() {
	local value
	_agentkit_parse_input
	[[ "${AGENTKIT_INPUT_PARSED:-}" == "$$ ${JQ_BIN:-}" ]] || return 1
	value="_agentkit_in_$1"
	value="${!value}"
	case "$value" in
	S*) printf '%s\n' "${value#S}" ;;
	E) ;;
	*) return 1 ;;
	esac
	return 0
}

# agentkit_input FIELD sets AGENTKIT_INPUT to what $(agentkit_FIELD) would
# hold, without the subshell, or fails and sets nothing when that field must be
# asked of jq. The caller then runs the substitution itself, on its own line,
# so a warning bash prints about it names the line it always did.
agentkit_input() {
	local value
	if [[ "$1" == tool_family ]]; then
		if ! agentkit_input tool_name; then
			AGENTKIT_INPUT=$(agentkit_tool_family)
		elif [[ -n "$AGENTKIT_INPUT" ]]; then
			AGENTKIT_INPUT=$(agentkit_tool_family "$AGENTKIT_INPUT")
		fi
		return 0
	fi
	_agentkit_parse_input
	[[ "${AGENTKIT_INPUT_PARSED:-}" == "$$ ${JQ_BIN:-}" ]] || return 1
	value="_agentkit_in_$1"
	value="${!value-}"
	case "$value" in
	S*)
		# $() drops trailing newlines, which is left to jq: bash's % takes
		# quadratic time over a long value even when nothing matches, and a
		# hook that outlasts its timeout allows the command.
		if [[ "$value" == *$'\n' ]]; then return 1; fi
		AGENTKIT_INPUT="${value#S}"
		return 0
		;;
	E)
		AGENTKIT_INPUT=""
		return 0
		;;
	esac
	return 1
}

# agentkit_lacks TEXT GLOB... succeeds only when TEXT matches none of the
# GLOBs in any letter case, and grep, sed, awk and echo would all see TEXT as
# it is: plain ASCII or the C locale (else the Kelvin sign is a k to grep -i,
# and BSD sed refuses an encoding error), and nothing echo could expand (no
# leading -e, no xpg_echo). A matcher whose every match holds a GLOB is moot.
agentkit_lacks() {
	local text="$1"$'\n' pattern hit=0 nocase=0
	shift
	if [[ "$text" == -* ]] || shopt -q xpg_echo; then
		return 1
	fi
	case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
	'' | C | POSIX) ;;
	*)
		if [[ "$text" == *[![:ascii:]]* ]]; then
			return 1
		fi
		;;
	esac
	if shopt -q nocasematch; then nocase=1; fi
	shopt -s nocasematch
	for pattern in "$@"; do
		# shellcheck disable=SC2053 # the pattern is a glob on purpose.
		if [[ "$text" == *$pattern* ]]; then
			hit=1
			break
		fi
	done
	if ((nocase == 0)); then shopt -u nocasematch; fi
	return "$hit"
}

# Runs a command for at most $1 seconds where something here can stop it: macOS
# has no timeout but ships perl, whose alarm outlives the exec. A command cut
# off exits non-zero, 124 or 142.
agentkit_limit() {
	local seconds="$1"
	shift
	if command -v timeout >/dev/null 2>&1; then
		timeout "$seconds" "$@"
	elif command -v gtimeout >/dev/null 2>&1; then
		gtimeout "$seconds" "$@"
	elif command -v perl >/dev/null 2>&1; then
		perl -e 'alarm shift; exec @ARGV or exit 127' "$seconds" "$@"
	else
		"$@"
	fi
}
