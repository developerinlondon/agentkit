# shellcheck shell=bash
# shellcheck disable=SC2034 # the GP_ results are read by git-police.sh.
# What the pushes and commits in a command would do, segment by segment. Source
# after lib/git-segments.sh.

# Sets GP_FORCE, GP_PROTECTED (a protected branch named as a destination),
# GP_PUSH_DIRS (where each push to origin runs) and GP_COMMIT_DIRS.
agentkit_push_facts() {
	GP_FORCE=0 GP_PROTECTED=""
	GP_PUSH_DIRS=() GP_COMMIT_DIRS=()
	agentkit_git_segments gp_visit "$1"
}

# Words are matched in any letter case: a case-insensitive filesystem runs GIT.
gp_visit() {
	local dir="$2"
	case "$3" in
	[cC][oO][mM][mM][iI][tT]) GP_COMMIT_DIRS[${#GP_COMMIT_DIRS[@]}]="$dir" ;;
	[pP][uU][sS][hH])
		shift 3
		gp_push "$dir" "$@"
		;;
	esac
	return 0
}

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
	local dir="$1" flags literal=0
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
		--[fF][oO][rR][cC][eE] | --force=* | --force-with-lease* | --force-if-includes) GP_FORCE=1 ;;
		--*) ;;
		-?*)
			flags="${GP_WORD#-}"
			while [[ -n "$flags" ]]; do
				case "${flags:0:1}" in
				[fF]) GP_FORCE=1 ;;
				o)
					[[ -n "${flags:1}" || $# -lt 2 ]] || shift
					break
					;;
				esac
				flags="${flags:1}"
			done
			;;
		+*)
			GP_FORCE=1
			positional[${#positional[@]}]="${GP_WORD#+}"
			;;
		'') ;;
		*) positional[${#positional[@]}]="$GP_WORD" ;;
		esac
		shift
	done
	gp_destinations "$dir" "${positional[@]+"${positional[@]}"}"
}

# Branch protection guards origin; a push naming another remote is a mirror sync.
gp_destinations() {
	local dir="$1" spec branch
	shift
	[[ $# -eq 0 || "$1" == origin ]] || return 0
	GP_PUSH_DIRS[${#GP_PUSH_DIRS[@]}]="$dir"
	[[ $# -eq 0 ]] || shift
	for spec in "$@"; do
		spec="${spec##*:}"
		spec="${spec#refs/}"
		spec="${spec#heads/}"
		for branch in "${PROTECTED_BRANCHES[@]+"${PROTECTED_BRANCHES[@]}"}"; do
			shopt -s nocasematch
			[[ "$spec" != "$branch" ]] || GP_PROTECTED="$branch"
			shopt -u nocasematch
		done
	done
	return 0
}
