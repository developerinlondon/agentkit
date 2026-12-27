# shellcheck shell=bash
# Refuses a git command that would throw away uncommitted work, after looking at
# the tree it targets. Source after lib/git-segments.sh; the caller provides
# deny(). A directory or path that cannot be known from the text is never
# refused: that would be a verdict about some other repository.

agentkit_discard_guard() {
	agentkit_git_segments dg_visit_discard "$1"
}

# Only a git that leads its segment runs here for certain.
dg_visit_discard() {
	[[ "$1" == run ]] || return 0
	local dir="$2" sub="$3"
	shift 3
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
