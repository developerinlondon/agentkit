# shellcheck shell=bash
# shellcheck disable=SC2034 # the GP_ results are read by git-police.sh.
# What the pushes and commits in a command would do, segment by segment. Source
# after lib/git-segments.sh.

# Sets GP_FORCE, GP_PROTECTED (a protected branch named as a destination),
# GP_ALL (a push of many refs, protected ones included), GP_ORIGIN (something is
# pushed to origin), and the places to check for a protected branch:
# GP_PUSH_AT and GP_COMMIT_AT, each "<branch><TAB><dir>" where <branch> is what
# an earlier switch leaves checked out, or empty to ask the repository.
agentkit_push_facts() {
	GP_FORCE=0 GP_PROTECTED="" GP_ALL=0 GP_ORIGIN=0 GP_SWITCHED=0
	GP_STICKY="" GP_STICKY_TOP="" GP_STICKY_WALK=""
	GP_PUSH_AT=() GP_COMMIT_AT=()
	agentkit_git_segments gp_visit "$1"
}

# Words are matched in any letter case: a case-insensitive filesystem runs GIT.
gp_visit() {
	local dir="$2"
	case "$3" in
	[cC][oO][mM][mM][iI][tT])
		gp_on "$dir"
		GP_COMMIT_AT[${#GP_COMMIT_AT[@]}]="$GP_ON"$'\t'"$dir"
		;;
	[pP][uU][sS][hH])
		shift 3
		gp_push "$dir" "$@"
		;;
	checkout | switch | branch | stash | bisect | rebase | symbolic-ref)
		# Only what a shell really runs can move the branch.
		[[ "$1" == run || "$1" == script ]] || return 0
		shift 2
		case "$1" in
		checkout | switch) gp_switch "$dir" "$@" ;;
		*) gp_other_move "$dir" "$@" ;;
		esac
		;;
	esac
	return 0
}

gp_protected() {
	local branch hit=1
	shopt -s nocasematch
	for branch in "${PROTECTED_BRANCHES[@]+"${PROTECTED_BRANCHES[@]}"}"; do
		if [[ "$1" == "$branch" ]]; then
			GP_PROTECTED_NAME="$branch"
			hit=0
		fi
	done
	shopt -u nocasematch
	return "$hit"
}

# Sets GP_ON to the branch earlier steps leave at $1, or empty.
gp_on() {
	local top
	GP_ON=""
	[[ "$1" != "?" && "$GP_SWITCHED" == 1 ]] || return 0
	top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || return 0
	if [[ -n "$DG_SAFE" && "$DG_SAFE_TOP" == "$top" ]]; then
		GP_ON="$DG_SAFE"
	elif [[ "$GP_STICKY_TOP" == "$top" && "$GP_STICKY_WALK" == "$DG_WALK" ]]; then
		GP_ON="$GP_STICKY"
	fi
	return 0
}

# Forgets the branch the chain switched to, so the one checked out is judged.
gp_drop_credit() {
	DG_SAFE="" DG_SAFE_TOP="" DG_BROKE=1
}

# After a move in $1 that cannot be followed, a remembered switch to a
# protected branch may no longer hold either.
gp_lose() {
	gp_drop_credit
	if [[ "$GP_STICKY_TOP" == "$1" && "$GP_STICKY_WALK" == "$DG_WALK" ]]; then
		GP_STICKY="" GP_STICKY_TOP=""
	fi
}

# Other git commands in $1 that can leave a different branch checked out.
gp_other_move() {
	local dir="$1" word names=0 top
	shift
	case "$1 ${2:-}" in
	'branch -'[dDmM]* | 'branch --delete' | 'branch --move' | 'stash branch' | 'bisect '* | 'symbolic-ref '*) ;;
	'rebase '*)
		for word in "${@:2}"; do
			[[ "$word" == -* ]] || names=$((names + 1))
		done
		[[ "$names" -ge 2 ]] || return 0
		;;
	*) return 0 ;;
	esac
	# Deleting a branch moves nothing by itself: main stays remembered unless a
	# switch away from it had been believed.
	case "$1 ${2:-}" in
	'branch -'[dD]* | 'branch --delete')
		if [[ -z "$DG_SAFE" ]]; then
			gp_drop_credit
			return 0
		fi
		;;
	esac
	[[ "$dir" != "?" ]] && top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || top=""
	gp_lose "$top"
	return 0
}

# Notes where a checkout or switch leaves the repository. One form is believed:
# a plain `git checkout` or `git switch`, in the current shell, to a branch
# named outright. Anything else that may move the branch only drops what was
# believed before, which leaves the branch checked out to be judged.
gp_switch() {
	local dir="$1" sub="$2" flag="" target="" odd=0 names=0 top
	shift 2
	while [[ $# -gt 0 ]]; do
		case "$sub $1" in
		*' --')
			# Paths after -- are restored, and the branch stays.
			[[ $# -eq 1 ]] || return 0
			odd=1
			;;
		'checkout -p' | 'checkout --patch') return 0 ;;
		'checkout -b' | 'checkout -B' | 'switch -c' | 'switch -C' | 'switch --create' | 'switch --force-create')
			flag="$1" target="${2:-}"
			[[ $# -lt 2 ]] || shift
			;;
		*' -q' | *' --quiet' | *' -t' | *' --track' | *' --no-track') ;;
		*' -'*) odd=1 ;;
		*)
			names=$((names + 1))
			[[ -n "$flag" ]] || target="$1"
			;;
		esac
		shift
	done
	if [[ -z "$flag" ]]; then
		# Two names to checkout are a source and a path.
		[[ "$sub" != checkout || "$names" -lt 2 ]] || return 0
		[[ "$names" -gt 0 || "$odd" == 1 ]] || return 0
		[[ "$target" != HEAD ]] || return 0
		[[ "$names" == 1 ]] || odd=1
	fi
	[[ "$dir" != "?" ]] || return 0
	top=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || return 0
	GP_SWITCHED=1
	# A switch a || may skip earns nothing, and may not have moved at all.
	if [[ "$DG_AFTER_OR" == 1 ]]; then
		gp_drop_credit
		return 0
	fi
	[[ "$DG_PLAIN" == 1 ]] || odd=1
	case "$flag" in
	# -b and -c fail on a name that exists, so a variable there names a new branch.
	-b | -c | --create) ;;
	*) [[ "$target" =~ $RE_PLAIN_NAME ]] || odd=1 ;;
	esac
	if [[ "$odd" == 1 ]]; then
		gp_lose "$top"
		return 0
	fi
	# A word git has in its index restores that file.
	if [[ -z "$flag" && "$sub" == checkout ]] && ! gp_protected "$target" &&
		! git -C "$dir" rev-parse --verify --quiet "$target^{commit}" >/dev/null 2>&1 &&
		git -C "$dir" ls-files --error-unmatch -- "$target" >/dev/null 2>&1; then
		return 0
	fi
	DG_BROKE=0
	if gp_protected "$target"; then
		GP_STICKY="$GP_PROTECTED_NAME" GP_STICKY_TOP="$top" GP_STICKY_WALK="$DG_WALK" DG_SAFE="" DG_SAFE_TOP=""
	else
		DG_SAFE="$target" DG_SAFE_TOP="$top"
	fi
	return 0
}
RE_PLAIN_NAME='^[A-Za-z0-9._/][A-Za-z0-9._/-]*$'

# Sets GP_WORD to $1 without a redirection, reading ${x:-word} and ${x:+word}
# as word.
gp_word() {
	GP_WORD="${1%%[<>]*}"
	if [[ "$GP_WORD" =~ $RE_EXPANSION ]]; then
		GP_WORD="${BASH_REMATCH[1]}"
	fi
}
RE_EXPANSION='^\$\{[A-Za-z_][A-Za-z0-9_]*:?[-+=](.*)\}$'

gp_push() {
	local dir="$1" flags literal=0 force=0 many=0 mirror=0
	local -a positional=()
	shift
	while [[ $# -gt 0 ]]; do
		gp_word "$1"
		if [[ "$literal" == 1 ]]; then
			positional[${#positional[@]}]="$GP_WORD"
			shift
			continue
		fi
		case "$GP_WORD" in
		--) literal=1 ;;
		-o | --push-option | --repo | --receive-pack | --exec) [[ $# -lt 2 ]] || shift ;;
		--recurse-submodules)
			case "${2:-}" in check | on-demand | only | no) shift ;; esac
			;;
		--dry-run) return 0 ;;
		--[fF][oO][rR][cC] | --[fF][oO][rR][cC][eE] | --force=* | --force-w*) force=1 ;;
		--mirror) many=1 mirror=1 ;;
		--all | --branches) many=1 ;;
		--*) ;;
		-?*)
			flags="${GP_WORD#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				n) return 0 ;;
				[fF]) force=1 ;;
				o)
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		+*)
			force=1
			positional[${#positional[@]}]="${GP_WORD#+}"
			;;
		'') ;;
		*) positional[${#positional[@]}]="$GP_WORD" ;;
		esac
		shift
	done
	[[ "$force" == 0 ]] || GP_FORCE=1
	gp_destinations "$dir" "$many" "$mirror" "${positional[@]+"${positional[@]}"}"
}

# Branch protection guards origin; a push naming another remote is a mirror sync.
gp_destinations() {
	local dir="$1" many="$2" mirror="$3" spec dst current=1 tag=0
	shift 3
	[[ $# -eq 0 || "$1" == origin ]] || return 0
	GP_ORIGIN=1
	[[ "$mirror" == 0 ]] || GP_FORCE=1
	[[ $# -eq 0 ]] || shift
	[[ $# -eq 0 ]] || current=0
	for spec in "$@"; do
		if [[ "$tag" == 1 ]]; then
			tag=0
			continue
		fi
		dst="${spec##*:}"
		dst="${dst#refs/}"
		dst="${dst#heads/}"
		case "$spec" in
		tag) tag=1 ;;
		:) many=1 ;;
		# Where this goes is what is checked out, or what a variable holds.
		HEAD | @ | *:HEAD) current=1 ;;
		*)
			case "$dst" in
			*'*'*) many=1 ;;
			*'$'* | *'`'*) current=1 ;;
			*'{'*','*'}'*) gp_braces "$dst" ;;
			*) ! gp_protected "$dst" || GP_PROTECTED="$GP_PROTECTED_NAME" ;;
			esac
			;;
		esac
	done
	[[ "$many" == 0 ]] || GP_ALL=1
	[[ "$current" == 0 ]] || {
		gp_on "$dir"
		GP_PUSH_AT[${#GP_PUSH_AT[@]}]="$GP_ON"$'\t'"$dir"
	}
	return 0
}

# {a,b} expands in the shell, so each part is a name of its own.
gp_braces() {
	local part IFS='{},'
	set -f
	for part in $1; do
		! gp_protected "$part" || GP_PROTECTED="$GP_PROTECTED_NAME"
	done
	set +f
}
