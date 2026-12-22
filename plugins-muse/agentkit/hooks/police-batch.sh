#!/usr/bin/env bash
# police-batch.sh <police.sh>... — a PreToolUse hook that runs several police
# in one process. The payload is read and parsed once; each police, named by
# file name and taken from this directory, is sourced in its own subshell, in
# order. The first that blocks is returned verbatim, as is a lone result;
# several are combined as the hooks reference page describes.

_akb_dir="${BASH_SOURCE[0]%/*}"
[[ "$_akb_dir" != "${BASH_SOURCE[0]}" ]] || _akb_dir=.

if (($# == 0)); then
	printf 'police-batch: name the police to run, e.g. police-batch.sh git-police.sh issue-police.sh\n' >&2
	exit 1
fi

# The police re-source this library from the same directory, which is what
# lets them find the payload already read. Without it no police gets as far as
# reading stdin, so each still fails exactly as it would alone.
if source "$_akb_dir/lib/hook-input.sh" 2>/dev/null; then
	agentkit_slurp_input
	_agentkit_parse_input
	# shellcheck disable=SC2034 # read by the copy of hook-input.sh each police sources.
	AGENTKIT_INPUT_SHARED=$$
else
	_agentkit_jq() { jq "$@"; }
fi

_akb_scratch=""
# shellcheck disable=SC2317,SC2329 # invoked through the EXIT trap
_akb_cleanup() {
	if [[ -n "$_akb_scratch" ]]; then
		rm -f "$_akb_scratch.out" "$_akb_scratch.err" >/dev/null 2>&1
	fi
	return 0
}
trap _akb_cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# noclobber creates each file exclusively, so a name planted in a shared TMPDIR
# is never written through.
set -C
for _akb_try in 1 2 3 4 5; do
	_akb_name="${TMPDIR:-/tmp}/agentkit-police-batch.$$.$RANDOM"
	if { : >"$_akb_name.out"; } 2>/dev/null; then
		if { : >"$_akb_name.err"; } 2>/dev/null; then
			_akb_scratch="$_akb_name"
			break
		fi
		rm -f "$_akb_name.out"
	fi
done
set +C

# The scratch files are opened inside the subshell, not on the call: bash 5
# runs a police's EXIT trap with the caller's descriptors when set -e kills it
# inside a function whose call carries the redirect, and the trap's verdict
# escapes. Without arguments the unit writes where its caller points it.
# shellcheck disable=SC2317,SC2329 # called in the loop below
_akb_unit() {
	(
		if (($#)); then exec >|"$1" 2>|"$2"; fi
		unset -v _akb_dir _akb_scratch _akb_try _akb_name _akb_code _akb_count _akb_outs _akb_errs _akb_codes _akb_text
		unset -f _akb_cleanup _akb_unit
		set --
		# shellcheck disable=SC1090 # the police is named by the caller.
		source "$_akb_police"
	)
}

_akb_count=0
for _akb_police in "$@"; do
	_akb_police="$_akb_dir/${_akb_police##*/}"
	if [[ "${_akb_police##*/}" == police-batch.sh || ! -r "$_akb_police" ]]; then
		_akb_outs[_akb_count]=""
		_akb_errs[_akb_count]="police-batch: ${_akb_police##*/}: no such police in $_akb_dir"$'\n'
		_akb_codes[_akb_count]=127
		_akb_count=$((_akb_count + 1))
		continue
	fi
	_akb_text=""
	if [[ -n "$_akb_scratch" ]]; then
		_akb_unit "$_akb_scratch.out" "$_akb_scratch.err"
		_akb_code=$?
		# A full disk creates a file and then drops what is written to it. The
		# mark goes in last, so a file that ends in it is whole.
		{ printf x >>"$_akb_scratch.out" && printf x >>"$_akb_scratch.err"; } 2>/dev/null
		_akb_errs[_akb_count]=""
		IFS= read -r -d '' _akb_text <"$_akb_scratch.err"
		if [[ "$_akb_text" == *x ]]; then
			_akb_errs[_akb_count]="${_akb_text%x}"
			_akb_text=""
			IFS= read -r -d '' _akb_text <"$_akb_scratch.out"
		else
			_akb_text=""
		fi
		if [[ "$_akb_text" != *x ]]; then
			# bash 3.2 keeps a mark it could not write and would put it in front
			# of the next thing printed.
			printf x >/dev/null
			_akb_cleanup
			_akb_scratch=""
		fi
	fi
	if [[ -z "$_akb_scratch" ]]; then
		# Without a scratch file the police still decide: stdout is captured in
		# memory and stderr goes straight to the caller.
		_akb_errs[_akb_count]=""
		_akb_text=$(
			_akb_unit
			_akb_rc=$?
			printf x
			exit "$_akb_rc"
		)
		_akb_code=$?
	fi
	# bash 3.2 gives a sourced file that does not parse 1, and a script 2. Only
	# 2 blocks.
	if ((_akb_code != 0 && _akb_code != 2)) && ! "${BASH:-bash}" -n "$_akb_police" 2>/dev/null; then
		_akb_code=2
	fi
	_akb_outs[_akb_count]="${_akb_text%x}"
	_akb_codes[_akb_count]=$_akb_code
	_akb_count=$((_akb_count + 1))
done

_akb_deny='"permissionDecision"[[:space:]]*:[[:space:]]*"(deny|ask)"'
_akb_block='"decision"[[:space:]]*:[[:space:]]*"(block|deny)"'
_akb_found=()
_akb_json=()
for ((_akb_i = 0; _akb_i < _akb_count; _akb_i++)); do
	_akb_code="${_akb_codes[_akb_i]}"
	_akb_out="${_akb_outs[_akb_i]}"
	if ((_akb_code == 2)) || { ((_akb_code == 0)) && [[ "$_akb_out" =~ $_akb_deny || "$_akb_out" =~ $_akb_block ]]; }; then
		printf '%s' "$_akb_out"
		printf '%s' "${_akb_errs[_akb_i]}" >&2
		exit "$_akb_code"
	fi
	if ((_akb_code != 0)) || [[ -n "$_akb_out" || -n "${_akb_errs[_akb_i]}" ]]; then
		_akb_found[${#_akb_found[@]}]=$_akb_i
	fi
	if ((_akb_code == 0)) && [[ -n "$_akb_out" ]]; then
		_akb_json[${#_akb_json[@]}]=${_akb_out//$'\036'/}
	fi
done

if ((${#_akb_found[@]} == 0)); then
	exit 0
fi
if ((${#_akb_found[@]} == 1)); then
	_akb_i="${_akb_found[0]}"
	printf '%s' "${_akb_outs[_akb_i]}"
	printf '%s' "${_akb_errs[_akb_i]}" >&2
	exit "${_akb_codes[_akb_i]}"
fi

_akb_code=0
for _akb_i in "${_akb_found[@]}"; do
	printf '%s' "${_akb_errs[_akb_i]}" >&2
	if ((_akb_code == 0)); then
		_akb_code="${_akb_codes[_akb_i]}"
	fi
done
if ((${#_akb_json[@]} == 0)); then
	exit "$_akb_code"
fi
if ((${#_akb_json[@]} == 1)); then
	printf '%s' "${_akb_json[0]}"
	exit 0
fi
# Text that is not JSON is what Claude Code shows the user: systemMessage.
# The separator is not NUL because jq 1.6 stops reading raw input there.
# shellcheck disable=SC2016 # jq program; dollar-prefixed names are jq variables.
printf '%s\036' "${_akb_json[@]}" | _agentkit_jq -Rs '
	split("\u001e")[:-1]
	| map(. as $raw | try fromjson catch {systemMessage: $raw})
	| map(if type == "object" then . else {} end)
	| def joined(f): [.[] | f | select(type == "string")] | if length == 0 then null else join("\n") end;
	(joined(.systemMessage)) as $system
	| (joined(.hookSpecificOutput.additionalContext?)) as $context
	| ([.[] | .hookSpecificOutput.hookEventName? | select(type == "string")] | first // "PreToolUse") as $event
	| {}
	| if $system == null then . else .systemMessage = $system end
	| if $context == null then . else .hookSpecificOutput = {hookEventName: $event, additionalContext: $context} end'
exit 0
