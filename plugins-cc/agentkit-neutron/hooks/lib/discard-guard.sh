# shellcheck shell=bash
# shellcheck disable=SC2153 # DG_C_RECURSE and friends come from lib/git-segments.sh.
# Refuses a git command that would throw away uncommitted work, after looking at
# the tree it targets. Source after lib/git-segments.sh; the caller provides
# deny(). A directory or path that cannot be known from the text is never
# refused: that would be a verdict about some other repository.

# DG_UNSTAGED lists repositories an earlier step unstaged in; DG_ADDED holds
# "<top><TAB><path>" for untracked files an earlier add made tracked.
agentkit_discard_guard() {
	DG_UNSTAGED="" DG_ADDED=()
	agentkit_git_segments dg_visit_discard "$1"
}

# Only a git that leads its segment runs here for certain.
dg_visit_discard() {
	[[ "$1" == run ]] || return 0
	local dir="$2" sub="$3" word
	shift 3
	DG_REF="" DG_RECURSE="$DG_C_RECURSE"
	for word in "$@"; do
		case "$word" in
		--) break ;;
		--recurse-submodules | --recurse-submodules=yes | --recurse-submodules=true) DG_RECURSE=1 ;;
		--no-recurse-submodules | --recurse-submodules=no | --recurse-submodules=false) DG_RECURSE=0 ;;
		esac
	done
	case "$sub" in
	add) dg_add "$dir" "$@" ;;
	commit) dg_commit "$dir" "$@" ;;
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
	pop | apply | drop | clear | branch)
		DG_STASH=0
		return 0
		;;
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
	local dir="$1" word kind=mixed ref=""
	shift
	for word in "$@"; do
		case "$word" in
		--) break ;;
		--ha | --har | --hard) kind=hard ;;
		--merge | --soft | --keep) kind="${word#--}" ;;
		-*) ;;
		*) [[ -n "$ref" ]] || ref="$word" ;;
		esac
	done
	case "$kind" in
	hard)
		dg_source "$ref"
		dg_judge_tracked "$dir" all
		;;
	merge) dg_judge_tracked "$dir" staged ;;
	mixed | soft)
		[[ "$dir" != "?" ]] || return 0
		DG_TOP=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
		[[ "$kind" == soft ]] || DG_UNSTAGED="$DG_UNSTAGED|$DG_TOP|"
		# Stepping back over the commit that saved the work unsaves it.
		if [[ -n "$ref" && "$ref" != HEAD && "$DG_COMMITTED" == *"|$DG_TOP|"* ]]; then
			DG_STASH=0
		fi
		;;
	esac
	return 0
}

# Notes the ref a command takes content from, when the text names it.
dg_source() {
	case "$1" in
	'' | *'$'* | *'`'*) ;;
	-) DG_REF='@{-1}' ;;
	*) DG_REF="$1" ;;
	esac
}

# Records the untracked files an add makes tracked, which a later discard of
# the whole tree would then delete.
dg_add() {
	local dir="$1" all=0 base top line out
	local -a specs=()
	shift
	while [[ $# -gt 0 ]]; do
		case "$1" in
		--)
			shift
			specs=("${specs[@]+"${specs[@]}"}" "$@")
			break
			;;
		--all) all=1 ;;
		--dry-run | --update | --patch | --interactive | --edit) return 0 ;;
		--*) ;;
		-*[nupie]*) return 0 ;;
		-*A*) all=1 ;;
		-*) ;;
		*) specs[${#specs[@]}]="$1" ;;
		esac
		shift
	done
	[[ "$dir" != "?" && ( "$all" == 1 || "${#specs[@]}" -gt 0 ) ]] || return 0
	top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
	base="$dir"
	if [[ "${#specs[@]}" -eq 0 ]]; then
		base="$top"
		DG_ADDALL="$top"
	elif [[ "${specs[*]}" == . && -z $(git -C "$dir" rev-parse --show-prefix 2>/dev/null) ]]; then
		DG_ADDALL="$top"
	fi
	out=$(dg_read "$base" ls-files --others --exclude-standard --full-name -- "${specs[@]+"${specs[@]}"}") || return 0
	while IFS= read -r line; do
		[[ -z "$line" ]] || DG_ADDED[${#DG_ADDED[@]}]="$top"$'\t'"$line"
	done < <(printf '%s\n' "$out")
	return 0
}

# A commit of every change, chained before a discard, saves what a stash would.
dg_commit() {
	local dir="$1" every=0 level=0 flags top
	shift
	while [[ $# -gt 0 ]]; do
		case "$1" in
		--all) every=1 ;;
		--dry-run | --patch | --interactive | --include | --only | --) return 0 ;;
		--message | --file | --author | --date | --trailer | --reuse-message | --template) [[ $# -lt 2 ]] || shift ;;
		--*) ;;
		-?*)
			flags="${1#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				a) every=1 ;;
				p | i | o) return 0 ;;
				m | F | C | c | t)
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		*) return 0 ;;
		esac
		shift
	done
	[[ "$dir" != "?" ]] || return 0
	top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
	DG_COMMITTED="$DG_COMMITTED|$top|"
	[[ "$every" == 0 ]] || level=1
	[[ "$DG_ADDALL" != "$top" ]] || level=2
	[[ "$level" -gt 0 ]] || return 0
	[[ "$DG_STASH_TOP" == "$top" && "$DG_STASH" -gt "$level" ]] || DG_STASH="$level"
	DG_STASH_TOP="$top"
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
		if [[ "${#pre[@]}" -gt 0 ]]; then
			mode=all
			dg_source "${pre[0]}"
		fi
		dg_judge_paths "$dir" "$mode" "${post[@]}"
	elif [[ "${#pre[@]}" -gt 0 ]]; then
		# A lone variable is a branch to switch to, which discards nothing.
		if [[ "$force" == 0 && "${#pre[@]}" -eq 1 && "${pre[0]}" == *['$`']* && "${pre[0]}" != */ ]]; then
			return 0
		fi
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
		dg_source "$1"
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
	local dir="$1" force=0 ref=""
	shift
	while [[ $# -gt 0 ]]; do
		case "$1" in
		--) break ;;
		--force | --discard-changes) force=1 ;;
		--*) ;;
		-[cC]) [[ $# -lt 2 ]] || shift ;;
		-[cC]*) ;;
		-) ref=- ;;
		-*f*) force=1 ;;
		-*) ;;
		*) [[ -n "$ref" ]] || ref="$1" ;;
		esac
		shift
	done
	[[ "$force" == 1 ]] || return 0
	dg_source "$ref"
	dg_judge_tracked "$dir" all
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
		--source=*)
			source=1
			dg_source "${1#*=}"
			;;
		--source)
			source=1
			dg_source "${2:-}"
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
					if [[ -n "${flags:1}" ]]; then
						dg_source "${flags:1}"
					else
						dg_source "${2:-}"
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
	if [[ "$index" == 1 && "$tree" == 0 ]]; then
		[[ "$dir" != "?" ]] || return 0
		DG_TOP=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
		DG_UNSTAGED="$DG_UNSTAGED|$DG_TOP|"
		return 0
	fi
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
		esac
		dg_broad "$dir" "$spec" || continue
		broad[${#broad[@]}]="$spec"
	done
	[[ "${#broad[@]}" -gt 0 ]] || return 0
	dg_judge_tracked "$dir" "$mode" "${broad[@]}"
}

# A path that exists is read as written, so brackets in a file name stay a file.
dg_broad() {
	local path="$2"
	[[ "$path" == /* || "$1" == "?" ]] || path="$1/$path"
	if [[ "$path" == /* && -e "$path" ]]; then
		[[ -d "$path" ]]
		return
	fi
	case "$2" in
	. | .. | */ | *'*'* | *'?'* | *'['* | :*) return 0 ;;
	esac
	return 1
}

# True when an earlier step saved at least level $2 of the tree at $1.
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

# A read of the repository at $1 that runs no repository program and, where
# `timeout` exists, gives up after five seconds.
dg_read() {
	local dir="$1"
	shift
	local -a run=(git -C "$dir" --no-optional-locks -c core.fsmonitor=false -c core.quotePath=false)
	! command -v timeout >/dev/null 2>&1 || run=(timeout 5 "${run[@]}")
	"${run[@]}" "$@" 2>/dev/null
}

# mode "unstaged" counts worktree changes only, "staged" the index only and
# "all" both. DG_REF, when set, is where the command takes content from.
dg_judge_tracked() {
	local dir="$1" mode="$2"
	local -a DG_LOST=()
	shift 2
	dg_top "$dir" || return 0
	if ! dg_stashed "$DG_TOP" 1; then
		[[ "$mode" != unstaged || "$DG_UNSTAGED" != *"|$DG_TOP|"* ]] || mode=all
		dg_changed "$dir" "$mode" "$@"
		[[ $# -gt 0 || "$mode" == unstaged ]] || dg_added
	fi
	if [[ -n "$DG_REF" ]] && ! dg_stashed "$DG_TOP" 2; then
		dg_overwritten "$dir" "$@"
	fi
	[[ "${#DG_LOST[@]}" -eq 0 ]] || dg_refuse "${DG_LOST[@]}"
}

# Sets DG_IGNORE: a submodule is left alone unless the command recurses into it.
dg_submodules() {
	local recurse="$DG_RECURSE"
	DG_IGNORE=all
	[[ -e "$DG_TOP/.gitmodules" ]] || return 0
	[[ -n "$recurse" ]] || [[ $(dg_read "$1" config --type=bool submodule.recurse) != true ]] || recurse=1
	[[ "$recurse" != 1 ]] || DG_IGNORE=none
	return 0
}

# Adds the tracked changes the command would lose to DG_LOST. A deletion holds
# no content, so restoring the file loses nothing.
dg_changed() {
	local dir="$1" mode="$2" out line path
	shift 2
	dg_submodules "$dir"
	if ! out=$(dg_read "$dir" status --porcelain --untracked-files=no "--ignore-submodules=$DG_IGNORE" -- "$@"); then
		dg_unchecked "git status failed in $DG_TOP"
		return 0
	fi
	while IFS= read -r line; do
		[[ -n "$line" ]] || continue
		path="${line:3}"
		case "${line:0:2}" in
		' D') continue ;;
		'D ')
			# A file left at a removed path is in no commit.
			path="${path#\"}"
			path="${path%\"}"
			[[ -e "$DG_TOP/$path" ]] || continue
			;;
		esac
		case "$mode" in
		unstaged) [[ "${line:1:1}" != [' D'] ]] || continue ;;
		staged) [[ "${line:0:1}" != " " ]] || continue ;;
		esac
		DG_LOST[${#DG_LOST[@]}]="$path"
	done < <(printf '%s\n' "$out")
	return 0
}

dg_added() {
	local entry
	[[ "$DG_COMMITTED" != *"|$DG_TOP|"* ]] || return 0
	for entry in "${DG_ADDED[@]+"${DG_ADDED[@]}"}"; do
		[[ "$entry" != "$DG_TOP"$'\t'* ]] || DG_LOST[${#DG_LOST[@]}]="${entry#*$'\t'}"
	done
	return 0
}

# Adds the untracked files that DG_REF tracks, under $2..., to DG_LOST.
dg_overwritten() {
	local dir="$1" out line
	local -a present=()
	shift
	out=$(dg_read "$dir" diff --name-only --no-renames --diff-filter=A HEAD "$DG_REF" -- "$@") || return 0
	while IFS= read -r line; do
		[[ -n "$line" && -e "$DG_TOP/$line" ]] && present[${#present[@]}]="$line"
	done < <(printf '%s\n' "$out")
	[[ "${#present[@]}" -gt 0 ]] || return 0
	out=$(dg_read "$DG_TOP" --literal-pathspecs ls-files --others --exclude-standard -- "${present[@]}") || return 0
	while IFS= read -r line; do
		[[ -z "$line" ]] || DG_LOST[${#DG_LOST[@]}]="$line"
	done < <(printf '%s\n' "$out")
	return 0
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
	if ! out=$(LC_ALL=C dg_read "$dir" "${args[@]}" "${excludes[@]+"${excludes[@]}"}" -- "${specs[@]+"${specs[@]}"}"); then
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
