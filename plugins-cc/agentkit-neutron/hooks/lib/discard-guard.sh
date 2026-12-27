# shellcheck shell=bash
# Refuses a git command that would throw away uncommitted work, after looking at
# the tree it targets. Source after lib/shell-tokens.sh; the caller provides
# deny() and reads DISCARD_NOTE for anything that could not be checked. A
# directory or path that cannot be known from the text is never refused: that
# would be a verdict about some other repository.

# DG_DIR is "?" once the directory cannot be known. DG_STASH is what an
# &&-joined `git stash` has saved: 0 nothing, 1 tracked, 2 untracked as well.
agentkit_discard_guard() {
	local rec pending="" glue=0 complete=0
	DG_DIR="$PWD" DG_STASH=0 DG_STASH_TOP="" DG_DEPTH=0 DG_TICK=0
	DG_F_WORDS=() DG_F_DIR=() DG_F_STASH=() DG_F_TOP=()
	while IFS= read -r -d $'\002' rec; do
		case "$rec" in
		$'\007') complete=1 ;;
		$'\006')
			dg_unchecked "the command is too long to split"
			complete=1
			;;
		$'\005'*) ;;
		$'\004'*) dg_operator "${rec#?}" ;;
		*)
			# The rest of a quoted word resumes after its substitution.
			[[ "$glue" == 1 ]] && pending="${pending%$'\003'}"
			glue=0
			pending="$pending$rec"
			;;
		esac
	done < <(printf '%s' "$1" | agentkit_tokenize 50000 1)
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
		DG_STASH=0
		;;
	esac
	return 0
}

dg_push() {
	DG_F_WORDS[DG_DEPTH]="$pending"
	DG_F_DIR[DG_DEPTH]="$DG_DIR"
	DG_F_STASH[DG_DEPTH]="$DG_STASH"
	DG_F_TOP[DG_DEPTH]="$DG_STASH_TOP"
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
}

dg_unchecked() {
	# shellcheck disable=SC2034 # read by the hook that sources this file.
	DISCARD_NOTE="UNCHECKED: git-police could not tell what this command would discard ($1), so it allowed it. Run git status in the target repository first, or name it with a literal path: git -C /absolute/path ..."
}

# Sets DG_RESOLVED to directory $2 as seen from $1, or "?".
dg_resolve() {
	local base="$1" path="$2"
	DG_RESOLVED="?"
	# shellcheck disable=SC2088 # the tilde is matched as text, then expanded here.
	case "$path" in
	'' | *'$'* | *'`'* | *'*'* | *'?'* | *'['*) return 0 ;;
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

dg_run() {
	local -a DG_WORDS
	local at=0 word env_dir=0
	dg_words "$1"
	while [[ "$at" -lt "${#DG_WORDS[@]}" ]]; do
		word="${DG_WORDS[at]}"
		case "$word" in
		GIT_DIR=* | GIT_WORK_TREE=*) env_dir=1 ;;
		[A-Za-z_]*=* | env | command | builtin | exec | time | nohup | sudo) ;;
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
	git | */git) dg_git "$env_dir" "${DG_WORDS[@]:at+1}" ;;
	esac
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
	elif [[ "$1" == - ]]; then
		DG_RESOLVED="?"
	else
		dg_resolve "$DG_DIR" "$1"
	fi
	DG_DIR="$DG_RESOLVED"
}

dg_git() {
	local dir="$DG_DIR"
	[[ "$1" == 0 ]] || dir="?"
	shift
	while [[ $# -gt 0 ]]; do
		case "$1" in
		-C)
			dg_resolve "$dir" "${2:-}"
			dir="$DG_RESOLVED"
			shift
			;;
		-c | --namespace | --config-env) shift ;;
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
	case "$sub" in
	stash) dg_stash "$dir" "$@" ;;
	reset) dg_reset "$dir" "$@" ;;
	checkout) dg_checkout "$dir" "$@" ;;
	switch) dg_switch "$dir" "$@" ;;
	restore) dg_restore "$dir" "$@" ;;
	clean) dg_clean "$dir" "$@" ;;
	esac
	return 0
}

# Records a stash that takes the whole tree; one limited to paths or to part
# of the changes protects nothing here.
dg_stash() {
	local dir="$1" level=1 verb=push top
	shift
	case "${1:-}" in
	push | save)
		verb="$1"
		shift
		;;
	esac
	while [[ $# -gt 0 ]]; do
		case "$1" in
		--include-untracked | --all) level=2 ;;
		--patch | --staged | --pathspec-from-file*) return 0 ;;
		--message) [[ $# -lt 2 ]] || shift ;;
		--)
			[[ $# -eq 1 || "$verb" == save ]] || return 0
			break
			;;
		--*) ;;
		-*)
			local flags="${1#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				u | a) level=2 ;;
				p | S) return 0 ;;
				m)
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		*) [[ "$verb" == save ]] || return 0 ;;
		esac
		shift
	done
	[[ "$dir" != "?" ]] || return 0
	top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
	[[ "$DG_STASH" != 0 && "$DG_STASH_TOP" == "$top" && "$DG_STASH" -gt "$level" ]] || DG_STASH="$level"
	DG_STASH_TOP="$top"
}

dg_reset() {
	local dir="$1" word
	shift
	for word in "$@"; do
		case "$word" in
		--) return 0 ;;
		--hard)
			dg_judge_tracked "$dir" all
			return 0
			;;
		esac
	done
}

dg_checkout() {
	local dir="$1" force=0 dashdash=0 flags
	local -a pre=() post=()
	shift
	while [[ $# -gt 0 ]]; do
		if [[ "$dashdash" == 1 ]]; then
			post[${#post[@]}]="$1"
			shift
			continue
		fi
		case "$1" in
		--) dashdash=1 ;;
		--force) force=1 ;;
		--orphan) [[ $# -lt 2 ]] || shift ;;
		--patch) return 0 ;;
		--pathspec-from-file*)
			dg_unchecked "its paths come from a file"
			return 0
			;;
		--*) ;;
		-?*)
			flags="${1#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				f) force=1 ;;
				p) return 0 ;;
				b | B)
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		*) pre[${#pre[@]}]="$1" ;;
		esac
		shift
	done
	if [[ "${#post[@]}" -gt 0 ]]; then
		local mode=unstaged
		[[ "${#pre[@]}" -eq 0 ]] || mode=all
		dg_judge_paths "$dir" "$mode" "${post[@]}"
	elif [[ "${#pre[@]}" -gt 0 ]]; then
		dg_checkout_args "$dir" "$force" "${pre[@]}"
	elif [[ "$force" == 1 ]]; then
		dg_judge_tracked "$dir" all
	fi
	return 0
}

# Without --, git takes a leading commit as the source and the rest as paths.
dg_checkout_args() {
	local dir="$1" force="$2"
	shift 2
	if [[ "$1" == - ]] || { [[ "$dir" != "?" ]] &&
		git -C "$dir" rev-parse --verify --quiet "$1^{commit}" >/dev/null 2>&1; }; then
		shift
		if [[ $# -gt 0 ]]; then
			dg_judge_paths "$dir" all "$@"
		elif [[ "$force" == 1 ]]; then
			dg_judge_tracked "$dir" all
		fi
		return 0
	fi
	dg_judge_paths "$dir" unstaged "$@"
}

dg_switch() {
	local dir="$1" word
	shift
	for word in "$@"; do
		case "$word" in
		--) return 0 ;;
		--force | --discard-changes) ;;
		--*) continue ;;
		-[cC]*) continue ;;
		-*f*) ;;
		*) continue ;;
		esac
		dg_judge_tracked "$dir" all
		return 0
	done
}

dg_restore() {
	local dir="$1" index=0 tree=0 source=0 dashdash=0 flags
	local -a specs=()
	shift
	while [[ $# -gt 0 ]]; do
		if [[ "$dashdash" == 1 ]]; then
			specs[${#specs[@]}]="$1"
			shift
			continue
		fi
		case "$1" in
		--) dashdash=1 ;;
		--staged) index=1 ;;
		--worktree) tree=1 ;;
		--source=*) source=1 ;;
		--source)
			source=1
			[[ $# -lt 2 ]] || shift
			;;
		--patch) return 0 ;;
		--pathspec-from-file*)
			dg_unchecked "its paths come from a file"
			return 0
			;;
		--*) ;;
		-?*)
			flags="${1#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				S) index=1 ;;
				W) tree=1 ;;
				p) return 0 ;;
				s)
					source=1
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		*) specs[${#specs[@]}]="$1" ;;
		esac
		shift
	done
	[[ "$index" == 0 || "$tree" == 1 ]] || return 0
	[[ "${#specs[@]}" -gt 0 ]] || return 0
	local mode=unstaged
	[[ "$source" == 0 && "$index" == 0 ]] || mode=all
	dg_judge_paths "$dir" "$mode" "${specs[@]}"
}

# Judges the directories, globs and magic pathspecs among $3...; a file named
# on its own is a deliberate revert.
dg_judge_paths() {
	local dir="$1" mode="$2" spec
	local -a broad=()
	shift 2
	for spec in "$@"; do
		case "$spec" in
		*'$'* | *'`'*)
			dg_unchecked "the path ${spec} is only known to the shell"
			continue
			;;
		. | .. | */ | *'*'* | *'?'* | *'['* | :*) ;;
		/*) [[ -d "$spec" ]] || continue ;;
		*) [[ "$dir" != "?" && -d "$dir/$spec" ]] || continue ;;
		esac
		broad[${#broad[@]}]="$spec"
	done
	[[ "${#broad[@]}" -gt 0 ]] || return 0
	dg_judge_tracked "$dir" "$mode" "${broad[@]}"
}

# True when an earlier stash saved at least level $2 of the tree at $1.
dg_stashed() {
	[[ "$DG_STASH" -ge "$2" && "$DG_STASH_TOP" == "$1" ]]
}

# Sets DG_TOP for a repository at $1. Outside one git itself will refuse.
dg_top() {
	if [[ "$1" == "?" ]]; then
		dg_unchecked "its directory is a variable or does not exist yet"
		return 1
	fi
	DG_TOP=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || return 1
}

# mode "unstaged" counts worktree changes only; "all" counts the index too.
dg_judge_tracked() {
	local dir="$1" mode="$2" out line
	local -a lost=()
	shift 2
	dg_top "$dir" || return 0
	! dg_stashed "$DG_TOP" 1 || return 0
	if ! out=$(git -C "$dir" --no-optional-locks -c core.quotePath=false status --porcelain --untracked-files=no -- "$@" 2>/dev/null); then
		dg_unchecked "git status failed in $DG_TOP"
		return 0
	fi
	while IFS= read -r line; do
		[[ -n "$line" ]] || continue
		[[ "$mode" == all || "${line:1:1}" != " " ]] || continue
		lost[${#lost[@]}]="${line:3}"
	done < <(printf '%s\n' "$out")
	[[ "${#lost[@]}" -eq 0 ]] || dg_refuse "${lost[@]}"
}

dg_clean() {
	local dir="$1" force=0 dirs="" dashdash=0 flags line out
	local -a specs=() excludes=() lost=()
	shift
	while [[ $# -gt 0 ]]; do
		if [[ "$dashdash" == 1 ]]; then
			specs[${#specs[@]}]="$1"
			shift
			continue
		fi
		case "$1" in
		--) dashdash=1 ;;
		--force) force=$((force + 1)) ;;
		--dry-run | --interactive) return 0 ;;
		--exclude=*) excludes[${#excludes[@]}]="$1" ;;
		--exclude)
			excludes[${#excludes[@]}]="--exclude=${2:-}"
			[[ $# -lt 2 ]] || shift
			;;
		--*) ;;
		-?*)
			flags="${1#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				n | X | i) return 0 ;;
				f) force=$((force + 1)) ;;
				d) dirs=-d ;;
				e)
					if [[ -n "${flags:1}" ]]; then
						excludes[${#excludes[@]}]="--exclude=${flags:1}"
					else
						excludes[${#excludes[@]}]="--exclude=${2:-}"
						[[ $# -lt 2 ]] || shift
					fi
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		*) specs[${#specs[@]}]="$1" ;;
		esac
		shift
	done
	[[ "$force" -gt 0 ]] || return 0
	dg_top "$dir" || return 0
	! dg_stashed "$DG_TOP" 2 || return 0
	for line in "${specs[@]+"${specs[@]}"}"; do
		if [[ "$line" == *'$'* || "$line" == *'`'* ]]; then
			dg_unchecked "the path ${line} is only known to the shell"
			return 0
		fi
	done
	local -a args=(clean -n)
	[[ -z "$dirs" ]] || args[${#args[@]}]=-d
	[[ "$force" -lt 2 ]] || args=("${args[@]}" -f -f)
	# No -x: the dry run then lists only what is not ignored.
	if ! out=$(LC_ALL=C git -C "$dir" -c core.quotePath=false "${args[@]}" "${excludes[@]+"${excludes[@]}"}" -- "${specs[@]+"${specs[@]}"}" 2>/dev/null); then
		dg_unchecked "the clean dry run failed in $DG_TOP"
		return 0
	fi
	while IFS= read -r line; do
		[[ "$line" == "Would remove "* ]] && lost[${#lost[@]}]="${line#Would remove }"
	done < <(printf '%s\n' "$out")
	[[ "${#lost[@]}" -eq 0 ]] || dg_refuse "${lost[@]}"
}

dg_refuse() {
	local total=$# shown=0 list="" path keep='stash push -u -m "<why>"'
	for path in "$@"; do
		[[ "$shown" -lt 10 ]] || break
		list="$list
  $path"
		shown=$((shown + 1))
	done
	[[ "$total" -le "$shown" ]] || list="$list
  ... and $((total - shown)) more"
	deny "BLOCKED: this command would discard uncommitted work in ${DG_TOP}. ${total} path(s) would be lost:${list}

Another agent may own those edits, so look before overriding. To keep them: git ${keep} && <your command>. Intentional discard: prefix the command with AGENTKIT_ALLOW_DISCARD=1."
	return 0
}
