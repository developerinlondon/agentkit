# shellcheck shell=bash
# shellcheck disable=SC2034 # several DG_ variables are read by the visitors.
# Walks a command segment by segment, following `cd` and `git -C`, and calls a
# visitor as `visitor <kind> <dir> <subcommand> <args...>` for every git call.
# kind: "run" git leads the segment, directly or behind a known wrapper;
# "script" the same inside a script handed to a shell; "loose" it follows
# another word; "text" it is in a heredoc body. dir is "?" once it cannot be
# known. DG_PLAIN is 1 when git is the segment's first word, outside any
# subshell or substitution. When DG_OTHER is set it
# is called as `$DG_OTHER <name> <dir> <args...>` for gh and glab. Source after
# lib/shell-tokens.sh.

# DG_STASH is what an &&-joined step has saved: 0 nothing, 1 tracked, 2
# untracked as well. It, DG_ADDALL, DG_COMMITTED and DG_SAFE (a branch an &&
# chain switched to) are the visitor's to set and last only along that chain.
# DG_C_RECURSE carries `-c submodule.recurse`. DG_AFTER_OR is 1 for the
# segment a || may skip.
agentkit_git_segments() {
	local DG_VISIT="$1" at=0
	DG_Q_TEXT=("$2") DG_Q_DIR=("$PWD") DG_NESTED=0
	# The queue grows as scripts handed to another shell are met.
	while [[ "$at" -lt "${#DG_Q_TEXT[@]}" ]]; do
		DG_WALK="$at"
		DG_DIR="${DG_Q_DIR[at]}"
		dg_walk "${DG_Q_TEXT[at]}" || return 1
		at=$((at + 1))
		DG_NESTED=1
	done
}

dg_chain_end() {
	DG_STASH=0 DG_ADDALL="" DG_COMMITTED="" DG_SAFE="" DG_SAFE_TOP="" DG_BROKE=0
}

dg_walk() {
	local rec pending="" glue=0 complete=0
	dg_chain_end
	DG_STASH_TOP="" DG_C_RECURSE="" DG_DEPTH=0 DG_TICK=0 DG_AFTER_OR=0
	DG_F_WORDS=() DG_F_DIR=() DG_F_STASH=() DG_F_TOP=() DG_F_ADDALL=() DG_F_COMMITTED=()
	DG_F_SAFE=() DG_F_SAFE_TOP=() DG_F_AFTER_OR=()
	while IFS= read -r -d $'\002' rec; do
		case "$rec" in
		$'\007') complete=1 ;;
		$'\006')
			dg_unchecked "the command is too long to split"
			complete=1
			;;
		$'\005'*) dg_unchecked "a quote is not closed" ;;
		$'\004'*) dg_operator "${rec#?}" ;;
		$'\010'*) dg_text "${rec#?}" ;;
		*)
			# The rest of a quoted word resumes after its substitution.
			[[ "$glue" == 1 ]] && pending="${pending%$'\003'}"
			glue=0
			pending="$pending$rec"
			;;
		esac
	done < <(printf '%s' "$1" | agentkit_tokenize 200000 1)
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
		dg_substitution "$pending"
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
			dg_substitution "$pending"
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
		dg_chain_end
		[[ "$1" != '||' ]] || DG_AFTER_OR=1
		;;
	esac
	return 0
}

# Sets DG_VALUE to what substitution $1 prints, for the two whose answer is the
# directory the walk is already in.
dg_substitution() {
	DG_VALUE=""
	[[ "$DG_DIR" != "?" ]] || return 0
	case "$1" in
	pwd$'\003') DG_VALUE="$DG_DIR" ;;
	git$'\003'rev-parse$'\003'--show-toplevel$'\003')
		DG_VALUE=$(git -C "$DG_DIR" rev-parse --show-toplevel 2>/dev/null) || DG_VALUE=""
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
	DG_F_SAFE[DG_DEPTH]="$DG_SAFE"
	DG_F_SAFE_TOP[DG_DEPTH]="$DG_SAFE_TOP"
	DG_F_AFTER_OR[DG_DEPTH]="$DG_AFTER_OR"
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
	DG_SAFE="${DG_F_SAFE[DG_DEPTH]}"
	DG_SAFE_TOP="${DG_F_SAFE_TOP[DG_DEPTH]}"
	DG_AFTER_OR="${DG_F_AFTER_OR[DG_DEPTH]}"
	# A branch moved inside stays moved, whatever the outer chain believed.
	[[ "$DG_BROKE" == 0 ]] || DG_SAFE="" DG_SAFE_TOP=""
	# The word the substitution stood in ends in the $ that marked it.
	if [[ -n "${DG_VALUE:-}" && "$pending" == *'$'$'\003' ]]; then
		pending="${pending%??}$DG_VALUE"$'\003'
	fi
	DG_VALUE=""
}

dg_unchecked() {
	# shellcheck disable=SC2034 # read by the hook that sources this file.
	UNCHECKED_NOTE="UNCHECKED: git-police could not judge part of this command ($1), so it allowed it. Check the target repository first, or name it with a literal path: git -C /absolute/path ..."
}

# Sets DG_RESOLVED to directory $2 as seen from $1, or "?".
dg_resolve() {
	local base="$1" path="$2" rest
	DG_RESOLVED="?"
	# shellcheck disable=SC2016,SC2088 # matched as text, then expanded here.
	case "$path" in
	'$PWD' | '$PWD/'* | '${PWD}' | '${PWD}/'*)
		rest="${path#*PWD}"
		[[ "$base" != "?" ]] || return 0
		path="$base${rest#\}}"
		;;
	'$HOME' | '$HOME/'* | '${HOME}' | '${HOME}/'*)
		rest="${path#*HOME}"
		path="${HOME:-}${rest#\}}"
		;;
	'~') path="${HOME:-}" ;;
	'~/'*) path="${HOME:-}/${path#??}" ;;
	'~'*) return 0 ;;
	esac
	case "$path" in '' | *'$'* | *'`'*) return 0 ;; esac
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

# Sets DG_NAME to the file name of $1. Stripping a long word is quadratic in
# bash, and no command name is that long.
dg_name() {
	DG_NAME=""
	[[ "${#1}" -gt 256 ]] || DG_NAME="${1##*/}"
}

# The commands that run their arguments as a command: one list for every rule.
dg_is_wrapper() {
	case "$1" in
	sudo | env | time | nice | timeout | nohup | setsid | stdbuf | ionice) return 0 ;;
	command | builtin | exec | coproc | xargs | flock | agentkit-run | bounded-run) return 0 ;;
	esac
	return 1
}

dg_queue() {
	DG_Q_TEXT[${#DG_Q_TEXT[@]}]="$1"
	DG_Q_DIR[${#DG_Q_DIR[@]}]="$2"
}

# Sets DG_AT past the options and operands of wrapper $1, which start at word
# $2, and DG_DIR where the wrapper changes directory.
dg_skip() {
	local wrapper="$1" word value
	DG_AT="$2"
	while [[ "$DG_AT" -lt "${#DG_WORDS[@]}" && "${DG_WORDS[DG_AT]}" == -* ]]; do
		word="${DG_WORDS[DG_AT]}"
		value="${DG_WORDS[DG_AT + 1]:-}"
		DG_AT=$((DG_AT + 1))
		[[ "$word" != -- ]] || break
		case "$wrapper $word" in
		'env -C' | 'sudo -D' | 'env --chdir' | 'sudo --chdir')
			dg_resolve "$DG_DIR" "$value"
			DG_DIR="$DG_RESOLVED"
			DG_AT=$((DG_AT + 1))
			;;
		'env --chdir='* | 'sudo --chdir='*)
			dg_resolve "$DG_DIR" "${word#*=}"
			DG_DIR="$DG_RESOLVED"
			;;
		'sudo -'[ugChprtUT] | 'env -'[uS] | 'nice -n' | 'timeout -'[ks] | 'stdbuf -'[ioe] | 'ionice -'[cnp] | \
			'xargs -'[InPLdEas] | 'flock -'[wE] | *' --user' | *' --group' | *' --unset' | *' --profile' | \
			*' --signal' | *' --kill-after') DG_AT=$((DG_AT + 1)) ;;
		esac
	done
	# timeout takes a duration and flock a lock file before the command.
	case "$wrapper" in timeout | flock) DG_AT=$((DG_AT + 1)) ;; esac
	if [[ "$wrapper" == flock && "${DG_WORDS[DG_AT]:-}" == -c ]]; then
		dg_queue "${DG_WORDS[DG_AT + 1]:-}" "$DG_DIR"
		DG_AT=$((DG_AT + 2))
	fi
	return 0
}

# False for a segment with nothing the walk acts on: no word that could be git,
# gh, glab, a directory change, a wrapper or a shell. Substrings, so it errs
# towards the full walk, which a long segment always takes.
dg_may_matter() {
	[[ "${#1}" -le 256 ]] || return 0
	case "$1" in
	*[gG][iI][tT]* | *gh* | *glab* | *cd* | *popd* | *sh* | *su* | *eval* | \
		*env* | *time* | *nice* | *nohup* | *setsid* | *stdbuf* | *command* | *builtin* | \
		*exec* | *coproc* | *xargs* | *flock* | *-run*) return 0 ;;
	esac
	return 1
}

dg_run() {
	# All such a segment can change is DG_AFTER_OR, so only while that is set
	# does it need splitting into words.
	[[ "$DG_AFTER_OR" == 1 ]] || dg_may_matter "$1" || return 0
	local -a DG_WORDS
	local at=0 word env_dir=0 here="$DG_DIR"
	dg_words "$1"
	while [[ "$at" -lt "${#DG_WORDS[@]}" ]]; do
		word="${DG_WORDS[at]}"
		case "$word" in
		GIT_DIR=.git) ;;
		GIT_DIR=* | GIT_WORK_TREE=*) env_dir=1 ;;
		[A-Za-z_]*=*) ;;
		then | do | else | if | elif | while | until | '!') ;;
		*)
			dg_name "$word"
			dg_is_wrapper "$DG_NAME" || break
			dg_skip "$DG_NAME" $((at + 1))
			at="$DG_AT"
			continue
			;;
		esac
		at=$((at + 1))
	done
	DG_PLAIN=0
	[[ "$at" != 0 || "$DG_DEPTH" != 0 ]] || DG_PLAIN=1
	if [[ "$at" -lt "${#DG_WORDS[@]}" ]]; then
		dg_command "$env_dir" "$at"
	fi
	[[ "${#DG_WORDS[@]}" -eq 0 ]] || DG_AFTER_OR=0
	# A wrapper changes directory for its own command only; cd stays.
	[[ "${DG_WORDS[at]:-}" == cd || "${DG_WORDS[at]:-}" == pushd || "${DG_WORDS[at]:-}" == popd ]] || DG_DIR="$here"
	return 0
}

# Acts on the command whose name is word $2.
dg_command() {
	local env_dir="$1" at="$2" word="${DG_WORDS[$2]}"
	local -a rest=()
	[[ $((at + 1)) -ge "${#DG_WORDS[@]}" ]] || rest=("${DG_WORDS[@]:at+1}")
	case "$word" in
	cd | pushd) dg_cd "${rest[@]+"${rest[@]}"}" ;;
	popd) DG_DIR="?" ;;
	[gG][iI][tT] | */[gG][iI][tT]) dg_git "$([[ "$DG_NESTED" == 0 ]] && echo run || echo script)" "$env_dir" "${rest[@]+"${rest[@]}"}" ;;
	bash | sh | zsh | dash | ksh | su | */bash | */sh | */zsh) dg_shell "${rest[@]+"${rest[@]}"}" ;;
	eval) [[ "${#rest[@]}" -eq 0 ]] || dg_queue "${rest[*]}" "$DG_DIR" ;;
	ssh | */ssh) dg_ssh "${rest[@]+"${rest[@]}"}" ;;
	*)
		dg_name "$word"
		case "$DG_NAME" in
		gh | glab) [[ -z "${DG_OTHER:-}" ]] || "$DG_OTHER" "$DG_NAME" "$DG_DIR" "${rest[@]+"${rest[@]}"}" ;;
		esac
		dg_find_git loose "$env_dir" "$at"
		;;
	esac
	return 0
}

# Queues the script a shell is given with -c.
dg_shell() {
	while [[ $# -gt 1 ]]; do
		case "$1" in
		--command | -[!-]*c* | -c*)
			shift
			[[ "$1" != -- || $# -lt 2 ]] || shift
			dg_queue "$1" "$DG_DIR"
			return 0
			;;
		esac
		shift
	done
	return 0
}

# Queues what ssh runs on the other host, whose directories are unknown here.
dg_ssh() {
	while [[ $# -gt 0 ]]; do
		case "$1" in
		-*) ;;
		*) break ;;
		esac
		shift
	done
	[[ $# -gt 1 ]] || return 0
	shift
	local IFS=' '
	dg_queue "$*" "?"
}

# A heredoc body line: nothing in it moves the directory.
dg_text() {
	local -a DG_WORDS
	local away=0
	dg_words "$1"
	# The tokenizer leads a line with ? when its directory cannot be known.
	[[ "${DG_WORDS[0]:-}" != '?' ]] || away=1
	dg_find_git text "$away" 0
}

# Judges every git from word $3 on, since a word before the real one may also be
# spelt git.
dg_find_git() {
	local kind="$1" env_dir="$2" at="$3"
	while [[ "$at" -lt "${#DG_WORDS[@]}" ]]; do
		case "${DG_WORDS[at]}" in
		[gG][iI][tT] | */[gG][iI][tT])
			dg_git "$kind" "$env_dir" "${DG_WORDS[@]:at+1}"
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
	dg_runs "$dir" "$sub" "$@"
}

# The git subcommands that run another command for us.
dg_runs() {
	local dir="$1" sub="$2" IFS=' '
	shift 2
	case "$sub ${1:-}" in
	'submodule foreach' | 'bisect run')
		shift
		while [[ $# -gt 0 && "$1" == -* ]]; do shift; done
		[[ $# -eq 0 ]] || dg_queue "$*" "$dir"
		;;
	'rebase '*)
		while [[ $# -gt 0 ]]; do
			case "$1" in
			-x | --exec) [[ $# -lt 2 ]] || dg_queue "$2" "$dir" ;;
			--exec=*) dg_queue "${1#*=}" "$dir" ;;
			esac
			shift
		done
		;;
	esac
	return 0
}
