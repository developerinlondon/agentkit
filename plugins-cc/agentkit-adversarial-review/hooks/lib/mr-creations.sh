# shellcheck shell=bash
# shellcheck disable=SC2034 # the MR_ results are read by mr-police.sh.
# The merge and pull requests a command creates, each from its own segment.
# Source after lib/shell-tokens.sh and lib/git-segments.sh.

# Sets one entry per creation in MR_FORGE (glab or gh), MR_DIR, MR_REPO,
# MR_BASE and MR_HEAD, and MR_HELP when a creation only asks for help.
agentkit_mr_creations() {
	MR_FORGE=() MR_DIR=() MR_REPO=() MR_BASE=() MR_HEAD=() MR_HELP=0
	DG_OTHER=mr_other
	agentkit_git_segments mr_git "$1"
}

mr_add() {
	local at="${#MR_FORGE[@]}"
	MR_FORGE[at]="$1" MR_DIR[at]="$2" MR_REPO[at]="$3" MR_BASE[at]="$4" MR_HEAD[at]="$5"
}

# GitLab also opens a request from a push option.
mr_git() {
	local dir="$2" sub="$3" word
	shift 3
	[[ "$sub" == push ]] || return 0
	for word in "$@"; do
		case "$word" in
		*merge_request.create*)
			mr_add glab "$dir" "" "" ""
			return 0
			;;
		esac
	done
	return 0
}

# True when `api` arguments post to a merge or pull request collection.
mr_posts() {
	local word post=0 path=0
	while [[ $# -gt 0 ]]; do
		word="$1"
		case "$word" in
		-XPOST | --method=POST) post=1 ;;
		-X | --method)
			[[ "${2:-}" != [Pp][Oo][Ss][Tt] ]] || post=1
			;;
		*/merge_requests | */pulls | */merge_requests\?* | */pulls\?*) path=1 ;;
		esac
		shift
	done
	[[ "$post" == 1 && "$path" == 1 ]]
}

mr_other() {
	local name="$1" dir="$2" repo="" base="" head="" word
	shift 2
	case "$name ${1:-} ${2:-}" in
	'gh pr create' | 'glab mr create') shift 2 ;;
	"$name api "*)
		mr_posts "$@" || return 0
		mr_add "$name" "$dir" "" "" ""
		return 0
		;;
	*) return 0 ;;
	esac
	while [[ $# -gt 0 ]]; do
		word="$1"
		case "$name $word" in
		*' --help' | *' -h')
			MR_HELP=1
			return 0
			;;
		*' --repo' | *' -R') repo="${2:-}" ;;
		*' --repo='*) repo="${word#*=}" ;;
		'gh --base' | 'gh -B' | 'glab --target-branch' | 'glab -b') base="${2:-}" ;;
		'gh --base='* | 'glab --target-branch='*) base="${word#*=}" ;;
		'gh --head' | 'gh -H' | 'glab --source-branch' | 'glab -s') head="${2:-}" ;;
		'gh --head='* | 'glab --source-branch='*) head="${word#*=}" ;;
		esac
		shift
	done
	mr_add "$name" "$dir" "$repo" "$base" "$head"
}
