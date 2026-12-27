# shellcheck shell=bash
# shellcheck disable=SC2034 # several DG_ variables are read by the visitors.
# Walks a command segment by segment, following `cd` and `git -C`, and calls a
# visitor as `visitor <kind> <dir> <subcommand> <args...>` for every git call.
# kind: "run" git leads the segment, "loose" it follows another word (sudo,
# xargs, timeout), "text" it is a line of a heredoc body. dir is "?" once it
# cannot be known. Source after lib/shell-tokens.sh.

# DG_STASH is what an &&-joined step has saved: 0 nothing, 1 tracked, 2
# untracked as well. It, DG_ADDALL and DG_COMMITTED are the visitor's to set and
# last only along an && chain. DG_C_RECURSE carries `-c submodule.recurse`.
agentkit_git_segments() {
	local rec pending="" glue=0 complete=0 DG_VISIT="$1"
	DG_DIR="$PWD" DG_STASH=0 DG_STASH_TOP="" DG_ADDALL="" DG_COMMITTED="" DG_C_RECURSE="" DG_DEPTH=0 DG_TICK=0
	DG_F_WORDS=() DG_F_DIR=() DG_F_STASH=() DG_F_TOP=() DG_F_ADDALL=() DG_F_COMMITTED=()
	while IFS= read -r -d $'\002' rec; do
		case "$rec" in
		$'\007') complete=1 ;;
		$'\006')
			dg_unchecked "the command is too long to split"
			complete=1
			;;
		$'\005'*) ;;
		$'\004'*) dg_operator "${rec#?}" ;;
		$'\010'*) dg_text "${rec#?}" ;;
		*)
			# The rest of a quoted word resumes after its substitution.
			[[ "$glue" == 1 ]] && pending="${pending%$'\003'}"
			glue=0
			pending="$pending$rec"
			;;
		esac
	done < <(printf '%s' "$2" | agentkit_tokenize 50000 1)
	[[ "$complete" == 1 ]] || return 1
	dg_run "$pending"
}

# Reads and updates the caller's pending and glue.
dg_operator() {
	case "$1" in
	'(' | '(q')
		[[ "$1" == '(q' ]] && pending="${pending%$'\003'}\$"$'\003'
		dg_push
		;;
	')' | ')q')
		dg_run "$pending"
		dg_pop
		[[ "$1" == ')q' ]] && glue=1
		;;
	'`')
		if [[ "$DG_TICK" == 0 ]]; then
			pending="$pending\$"$'\003'
			dg_push
			DG_TICK=1
		else
			dg_run "$pending"
			dg_pop
			DG_TICK=0
		fi
		;;
	'&&')
		dg_run "$pending"
		pending=""
		;;
	*)
		# A line break or brace with no words before it joins nothing.
		if [[ -z "$pending" ]]; then
			case "$1" in $'\n' | '{' | '}') return 0 ;; esac
		fi
		dg_run "$pending"
		pending=""
		DG_STASH=0 DG_ADDALL="" DG_COMMITTED=""
		;;
	esac
	return 0
}

dg_push() {
	DG_F_WORDS[DG_DEPTH]="$pending"
	DG_F_DIR[DG_DEPTH]="$DG_DIR"
	DG_F_STASH[DG_DEPTH]="$DG_STASH"
	DG_F_TOP[DG_DEPTH]="$DG_STASH_TOP"
	DG_F_ADDALL[DG_DEPTH]="$DG_ADDALL"
	DG_F_COMMITTED[DG_DEPTH]="$DG_COMMITTED"
	DG_DEPTH=$((DG_DEPTH + 1))
	pending=""
}

dg_pop() {
	pending=""
	[[ "$DG_DEPTH" -gt 0 ]] || return 0
	DG_DEPTH=$((DG_DEPTH - 1))
	pending="${DG_F_WORDS[DG_DEPTH]}"
	DG_DIR="${DG_F_DIR[DG_DEPTH]}"
	DG_STASH="${DG_F_STASH[DG_DEPTH]}"
	DG_STASH_TOP="${DG_F_TOP[DG_DEPTH]}"
	DG_ADDALL="${DG_F_ADDALL[DG_DEPTH]}"
	DG_COMMITTED="${DG_F_COMMITTED[DG_DEPTH]}"
}

dg_unchecked() {
	# shellcheck disable=SC2034 # read by the hook that sources this file.
	UNCHECKED_NOTE="UNCHECKED: git-police could not judge part of this command ($1), so it allowed it. Check the target repository first, or name it with a literal path: git -C /absolute/path ..."
}

# Sets DG_RESOLVED to directory $2 as seen from $1, or "?".
dg_resolve() {
	local base="$1" path="$2"
	DG_RESOLVED="?"
	# shellcheck disable=SC2088 # the tilde is matched as text, then expanded here.
	case "$path" in
	'' | *'$'* | *'`'*) return 0 ;;
	'~') path="${HOME:-}" ;;
	'~/'*) path="${HOME:-}/${path#??}" ;;
	'~'*) return 0 ;;
	esac
	if [[ "$path" != /* ]]; then
		[[ "$base" != "?" ]] || return 0
		path="$base/$path"
	fi
	[[ -d "$path" ]] || return 0
	DG_RESOLVED="$path"
}

# Splits one segment into DG_WORDS, leaving redirections out.
dg_words() {
	local IFS=$'\003' word skip=0
	local -a raw
	set -f
	# shellcheck disable=SC2206 # split on the token separator, globbing off.
	raw=($1)
	set +f
	DG_WORDS=()
	for word in "${raw[@]+"${raw[@]}"}"; do
		if [[ "$skip" == 1 ]]; then
			skip=0
			continue
		fi
		case "$word" in
		'>' | '>>' | '<' | [0-9]'>' | [0-9]'>>' | '&>' | '&>>' | '>|') skip=1 ;;
		'>'* | '<'* | [0-9]'>'* | '&>'*) ;;
		*) DG_WORDS[${#DG_WORDS[@]}]="$word" ;;
		esac
	done
}

# Sets DG_AT past the options of wrapper $1, which start at word $2, and past
# the duration timeout takes.
dg_options() {
	local wrapper="$1"
	DG_AT="$2"
	while [[ "$DG_AT" -lt "${#DG_WORDS[@]}" && "${DG_WORDS[DG_AT]}" == -* ]]; do
		case "$wrapper ${DG_WORDS[DG_AT]}" in
		'sudo -'[ugChprtUD] | 'env -'[uC] | 'nice -n' | 'timeout -'[ks]) DG_AT=$((DG_AT + 2)) ;;
		*) DG_AT=$((DG_AT + 1)) ;;
		esac
	done
	[[ "$wrapper" != timeout ]] || DG_AT=$((DG_AT + 1))
	return 0
}

dg_run() {
	local -a DG_WORDS
	local at=0 word env_dir=0
	dg_words "$1"
	while [[ "$at" -lt "${#DG_WORDS[@]}" ]]; do
		word="${DG_WORDS[at]}"
		case "$word" in
		GIT_DIR=* | GIT_WORK_TREE=*) env_dir=1 ;;
		sudo | env | time | nice | timeout)
			dg_options "$word" $((at + 1))
			at="$DG_AT"
			continue
			;;
		[A-Za-z_]*=* | command | builtin | exec | nohup | coproc) ;;
		then | do | else | if | elif | while | until | '!') ;;
		*) break ;;
		esac
		at=$((at + 1))
	done
	[[ "$at" -lt "${#DG_WORDS[@]}" ]] || return 0
	word="${DG_WORDS[at]}"
	case "$word" in
	cd) dg_cd "${DG_WORDS[@]:at+1}" ;;
	pushd | popd) DG_DIR="?" ;;
	[gG][iI][tT] | */[gG][iI][tT]) dg_git run "$env_dir" "${DG_WORDS[@]:at+1}" ;;
	*) dg_find_git loose "$env_dir" "$at" ;;
	esac
	return 0
}

# A heredoc body line: nothing in it moves the directory.
dg_text() {
	local -a DG_WORDS
	dg_words "$1"
	dg_find_git text 0 0
}

# Judges the first git at or after word $3, if there is one.
dg_find_git() {
	local kind="$1" env_dir="$2" at="$3"
	while [[ "$at" -lt "${#DG_WORDS[@]}" ]]; do
		case "${DG_WORDS[at]}" in
		[gG][iI][tT] | */[gG][iI][tT])
			dg_git "$kind" "$env_dir" "${DG_WORDS[@]:at+1}"
			return 0
			;;
		esac
		at=$((at + 1))
	done
	return 0
}

dg_cd() {
	while [[ $# -gt 0 ]]; do
		case "$1" in
		-L | -P | -e | --) shift ;;
		*) break ;;
		esac
	done
	if [[ $# -eq 0 ]]; then
		dg_resolve "$DG_DIR" "${HOME:-}"
	else
		dg_resolve "$DG_DIR" "$1"
	fi
	DG_DIR="$DG_RESOLVED"
}

dg_git() {
	local kind="$1" dir="$DG_DIR"
	[[ "$2" == 0 ]] || dir="?"
	shift 2
	DG_C_RECURSE=""
	while [[ $# -gt 0 ]]; do
		case "$1" in
		-C)
			dg_resolve "$dir" "${2:-}"
			dir="$DG_RESOLVED"
			shift
			;;
		-c)
			case "${2:-}" in
			submodule.recurse=true | submodule.recurse) DG_C_RECURSE=1 ;;
			submodule.recurse=false) DG_C_RECURSE=0 ;;
			esac
			shift
			;;
		--namespace | --config-env) shift ;;
		--git-dir | --work-tree)
			dir="?"
			shift
			;;
		--git-dir=* | --work-tree=*) dir="?" ;;
		-*) ;;
		*) break ;;
		esac
		[[ $# -eq 0 ]] || shift
	done
	[[ $# -gt 0 ]] || return 0
	local sub="$1"
	shift
	"$DG_VISIT" "$kind" "$dir" "$sub" "$@"
}
