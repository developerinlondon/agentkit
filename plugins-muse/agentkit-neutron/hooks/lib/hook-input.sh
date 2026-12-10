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
		AGENTKIT_RAW_INPUT=$("$CAT_BIN")
	else
		AGENTKIT_RAW_INPUT=$(cat)
	fi
}

agentkit_jq_raw() {
	printf '%s' "${AGENTKIT_RAW_INPUT:-}" | _agentkit_jq "$@"
}

agentkit_tool_name() {
	agentkit_jq_raw -r '.tool_name // .toolName // empty'
}

agentkit_command() {
	agentkit_jq_raw -r '.tool_input.command // .toolInput.command // empty'
}

agentkit_workdir() {
	agentkit_jq_raw -r '
    .tool_input.workdir // .tool_input.cwd //
    .toolInput.workdir // .toolInput.cwd //
    .cwd // empty'
}

agentkit_session_id() {
	agentkit_jq_raw -r '.session_id // .sessionId // "unknown"'
}

agentkit_file_path() {
	agentkit_jq_raw -r '
    .tool_input.file_path // .tool_input.filePath // .tool_input.path //
    .tool_input.target_file // .tool_input.targetFile //
    .toolInput.file_path // .toolInput.filePath // .toolInput.path //
    .toolInput.target_file // .toolInput.targetFile // empty'
}

agentkit_edit_text() {
	agentkit_jq_raw -r '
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
