#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GLOBAL=false
TARGET_DIR=""

usage() {
	cat <<'USAGE'
Usage: ./install.sh [options] [target-project-dir]

Installs agentkit (skills + rules + plugins + hooks + tools + policies) for all
supported AI coding tools: OpenCode, Claude Code, Codex CLI, Grok CLI, and Muse Code.

Options:
  --global             Install globally (all tools, all projects)
  --with <kit>         Also install an opt-in skill kit (repeatable). Kits
                       are declared in skills/KITS; every unlisted skill is
                       in the always-installed `core` kit.
                         --with brain            memory vault: reflect, meditate, ruminate
                                                 (taste is core — it installs unasked)
                         --with product          product-intelligence, product-review
                         --with advisory-review  asks for a reviewer pass
                         --with adversarial-review    adversarial-review + merge gate
                       The two review modes are independent: enable either,
                       both, or neither.
                       A global install run on a terminal with no kit flags
                       and nothing remembered yet asks about each optional
                       kit instead; every other run is unattended.
                       Kits marked `explicit` in skills/KITS
                       (advisory-review, adversarial-review) are never offered by
                       that prompt and are excluded from --all: only a literal
                       --with installs them. Every optional kit, explicit or
                       prompted, is removed from managed install locations when
                       it is not selected.
  --no-prompt          Never ask about optional kits, even on a terminal.
                       AGENTKIT_SKIP_PROMPT=1 and a non-empty CI do the same.
  --without <kit>      Drop a kit from the selection and from the remembered
                       set (repeatable), removing its managed artifacts on this
                       install. `core` cannot be dropped.
  --all                Install every declared skill kit. A global install
                       remembers the chosen kits in ~/.agentkit/kits, so a
                       later bare `install.sh --global` upgrades the same set
                       without re-passing flags.
  --claude-plugin      Global only: install Claude Code bits as the agentkit
                       plugin (marketplace add + plugin install) INSTEAD of
                       copying hooks/skills and merging settings.json. The two
                       modes are mutually exclusive — plugin hooks.json on top
                       of settings.json hooks would fire every hook twice.
  --muse-plugin        Global only: also install the generated Muse plugins
                       (plugins-muse/, one per selected hook kit) and approve
                       their hook definitions. Without it Muse gets the
                       advisory surface only (skills/rules via the ~/.agents
                       links every install already writes); hooks there run
                       solely as plugins, so there is no settings merge.
  --no-session-scope   Global only: skip the per-session resource shims that
                       run each agent CLI in its own systemd scope, and leave
                       ~/.bashrc untouched.
  --uninstall          Remove what the installer wrote instead of writing it.
                       Honours --global and a target-project-dir the same way
                       an install does, so the uninstall mirrors the install.
                       Files are removed by the names this checkout ships, or
                       by symlinks pointing into the shared root; managed
                       blocks and entries are stripped out of the configs you
                       own (~/.claude/settings.json, ~/.claude/CLAUDE.md,
                       ~/.config/opencode/opencode.json, $CODEX_HOME/config.toml,
                       $CODEX_HOME/hooks.json, ~/.bashrc). Anything the
                       installer did not write is left alone, including
                       ~/.config/agentkit/config.yaml. Add --claude-plugin to
                       also uninstall the Claude plugins and marketplace, and
                       --muse-plugin to also uninstall the Muse plugins.
  --purge-config       With --uninstall: also delete ~/.config/agentkit/config.yaml.
  target-project-dir   Project directory to install into (default: current dir)

Global install locations:
  Shared root: ~/.agentkit/{skills,rules,instructions,hooks,tools}
               (single copy — clients get per-entry symlinks, so non-agentkit
               skills in ~/.claude/skills or ~/.grok/skills are left alone)
  OpenCode:    ~/.agents/skills|rules|instructions → ~/.agentkit/…
               ~/.config/opencode/plugins/ (TS plugins still copied, except
               ports of Claude hooks that oh-my-openagent already runs)
  Claude Code: ~/.claude/skills|hooks|tools → ~/.agentkit/… (per entry)
               ~/.claude/settings.json (hooks section merged)
               (--claude-plugin: agentkit plugin via marketplace instead)
  Muse Code:   skills/rules via the ~/.agents links above (Muse reads them)
               (--muse-plugin: generated plugins from plugins-muse/)
  Grok CLI:    ~/.grok/skills|rules → ~/.agentkit/… (per entry)
               instructions also land as ~/.grok/rules/*.md for always-on load
  Codex CLI:   $CODEX_HOME when set, otherwise ~/.codex
               (rules, prompts, hooks.json, and review gate scripts)
  Executables: ~/.local/bin/ (also mirrored under ~/.agentkit/tools/)
  Prompts:     ~/.agentkit/instructions/*.md (wired into Codex/Claude/OpenCode/Grok)

Project install locations:
  OpenCode:    .opencode/skills/, .opencode/plugins/, .opencode/rules/
  Claude Code: .claude/skills/, .claude/hooks/, .claude/tools/,
               .claude/settings.json (hooks section merged)
  Codex CLI:   .codex/rules/, .codex/hooks.json, .codex/{hooks,tools}/

Examples:
  ./install.sh --global               # Install for all tools globally
  ./install.sh --global --with product   # …plus the opt-in product skills
  ./install.sh --global --claude-plugin  # Claude Code via plugin, rest as usual
  ./install.sh --global --muse-plugin    # …plus Muse hooks via generated plugins
  ./install.sh                        # Install into current project
  ./install.sh ~/code/my-project      # Install into specific project
  ./install.sh --global --uninstall   # Remove the global install
  ./install.sh --uninstall ~/code/my-project   # Remove a project install
  ./install.sh --global --without brain        # Keep everything but the memory vault
USAGE
	exit "${1:-1}"
}

# Single shared content root. Clients never get a second full tree — only
# per-name symlinks into this directory (preserves OMC/Grok builtin skills).
AGENTKIT_HOME="${AGENTKIT_HOME:-$HOME/.agentkit}"

CLAUDE_PLUGIN=false
MUSE_PLUGIN=false
SESSION_SCOPE=true
UNINSTALL=false
CODEX_LEFTOVERS=false
PURGE_CONFIG=false
EXTRA_KITS=""
DROP_KITS=""
ALL_KITS=false
PROMPT=true
# Environment that makes a run unattended whatever is attached to it. Declared
# as one list because it is also what a test asserting the prompt fires has to
# clear from its own environment — a CI runner exports CI to everything it
# starts, so a second copy of these names would drift and silence the wizard
# in exactly the place it is being tested.
PROMPT_SUPPRESSING_ENV="CI AGENTKIT_SKIP_PROMPT"
while [[ $# -gt 0 ]]; do
	case "$1" in
	-h | --help) usage ;;
	--global) GLOBAL=true ;;
	--claude-plugin) CLAUDE_PLUGIN=true ;;
	--muse-plugin) MUSE_PLUGIN=true ;;
	--no-session-scope) SESSION_SCOPE=false ;;
	--uninstall) UNINSTALL=true ;;
	--purge-config) PURGE_CONFIG=true ;;
	--no-prompt) PROMPT=false ;;
	--with)
		shift
		if [[ $# -eq 0 ]]; then
			echo "ERROR: --with requires a kit name (e.g. --with product)." >&2
			exit 1
		fi
		EXTRA_KITS="${EXTRA_KITS:+$EXTRA_KITS }$1"
		;;
	--with=*) EXTRA_KITS="${EXTRA_KITS:+$EXTRA_KITS }${1#--with=}" ;;
	--without)
		shift
		if [[ $# -eq 0 ]]; then
			echo "ERROR: --without requires a kit name (e.g. --without product)." >&2
			exit 1
		fi
		DROP_KITS="${DROP_KITS:+$DROP_KITS }$1"
		;;
	--without=*) DROP_KITS="${DROP_KITS:+$DROP_KITS }${1#--without=}" ;;
	--all) ALL_KITS=true ;;
	# Without this, a typo'd flag is captured as the target directory and the
	# install silently does something other than what was asked for.
	-*)
		echo "ERROR: unknown option '$1'." >&2
		usage 2 >&2
		;;
	*) TARGET_DIR="$1" ;;
	esac
	shift
done

if [[ "$CLAUDE_PLUGIN" == true && "$GLOBAL" != true ]]; then
	echo "ERROR: --claude-plugin requires --global (plugins are user-level)." >&2
	exit 1
fi

if [[ "$MUSE_PLUGIN" == true && "$GLOBAL" != true ]]; then
	echo "ERROR: --muse-plugin requires --global (plugins are user-level)." >&2
	exit 1
fi

if [[ "$PURGE_CONFIG" == true && "$UNINSTALL" != true ]]; then
	echo "ERROR: --purge-config only applies to --uninstall." >&2
	exit 1
fi

# Kit selection decides what an install writes; an uninstall removes every kit's
# artifacts regardless, so the picker would only be a question with no answer.
if [[ "$UNINSTALL" == true ]]; then
	PROMPT=false
fi

# ─── Shared: Skill Kits ────────────────────────────────────────────────────

# shellcheck source=lib/skill-kits.sh
source "$REPO_DIR/lib/skill-kits.sh"
validate_skill_kits || exit 1

kit_selected() {
	case " $SELECTED_KITS " in
	*" $1 "*) return 0 ;;
	esac
	return 1
}

for requested_kit in $EXTRA_KITS $DROP_KITS; do
	if ! kit_declared "$requested_kit"; then
		echo "ERROR: unknown skill kit '$requested_kit'." >&2
		echo "       Declared kits: $(declared_kits | tr '\n' ' ')" >&2
		exit 1
	fi
done

for requested_kit in $DROP_KITS; do
	if [[ "$requested_kit" == core ]]; then
		echo "ERROR: the core kit cannot be deselected." >&2
		exit 2
	fi
done

# Selection persists in the shared root so a later bare `install.sh --global`
# upgrades the same set of kits without re-passing flags.
KITS_STATE_FILE="$AGENTKIT_HOME/kits"

# Kits were called groups until 0.5.2, and the gate kit `review` then
# `strict-review` before `adversarial-review` (the retired names live in
# lib/skill-kits.sh). Deleting that file unread would count every kit recorded in
# it as unselected — and an unselected explicit kit is REMOVED — so an upgrade
# would silently uninstall a merge gate somebody opted into. Carry the selection
# over, then retire the file; installs on other machines need no hand-editing.
RETIRED_KITS_STATE_FILE="$AGENTKIT_HOME/groups"
RETIRED_KIT_REPLACEMENT=adversarial-review

# Answers "what is this machine running?" in one cat, and feeds the
# session-start update notice. Best effort: no git metadata, no stamp — and the
# notice stays silent rather than comparing against a guess.
write_version_stamp() {
	local version
	# A release commit also carries hugo/diagrams/vX.Y.Z; only vX.Y.Z names agentkit.
	version=$(git -C "$REPO_DIR" describe --tags --match 'v[0-9]*' --exact-match HEAD 2>/dev/null) \
		|| version=$(git -C "$REPO_DIR" describe --tags --match 'v[0-9]*' 2>/dev/null) \
		|| version=$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null) \
		|| { echo "[version] No git metadata in $REPO_DIR — not stamping." >&2; return 0; }
	{
		printf '%s\n' "$version"
		printf 'installed_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
	} >"$AGENTKIT_HOME/version"
	echo "[version] Stamped: $version ($AGENTKIT_HOME/version)"
}

kits_state_header() {
	echo "# Skill kits chosen at install time; a bare install.sh --global keeps them."
	echo "# A listed kit that is installed stays until --without <kit> removes it."
}

inherit_retired_kit_state() {
	[[ "$GLOBAL" == true && -f "$RETIRED_KITS_STATE_FILE" ]] || return 0
	local entry inherited=""
	# Written before the old file is removed, so an abort in between cannot land
	# between the two and lose the selection entirely.
	if [[ ! -f "$KITS_STATE_FILE" ]]; then
		mkdir -p "$(dirname "$KITS_STATE_FILE")"
		{
			kits_state_header
			# `|| [[ -n ... ]]`: the header invites hand-editing, and an editor
			# that drops the final newline would otherwise lose the last kit —
			# for an explicit kit that silently uninstalls a merge gate.
			while read -r entry _ || [[ -n "$entry" ]]; do
				entry="${entry%$'\r'}"
				case "$entry" in '' | '#'* | core) continue ;; esac
				if kit_name_retired "$entry"; then entry="$RETIRED_KIT_REPLACEMENT"; fi
				kit_declared "$entry" || continue
				case " $inherited " in *" $entry "*) continue ;; esac
				echo "$entry"
				inherited="${inherited:+$inherited }$entry"
			done <"$RETIRED_KITS_STATE_FILE"
		} >"$KITS_STATE_FILE"
		echo "[kits] Carried over from $RETIRED_KITS_STATE_FILE: ${inherited:-nothing selected}" >&2
		echo "[kits] Retired $RETIRED_KITS_STATE_FILE; kits are recorded in $KITS_STATE_FILE." >&2
	else
		echo "[kits] Retired $RETIRED_KITS_STATE_FILE; $KITS_STATE_FILE already records the selection." >&2
	fi
	rm -f "$RETIRED_KITS_STATE_FILE"
}

inherit_retired_kit_state

read_persisted_kits() {
	[[ "$GLOBAL" == true && -f "$KITS_STATE_FILE" ]] || return 0
	local entry
	while read -r entry _ || [[ -n "$entry" ]]; do
		entry="${entry%$'\r'}"
		case "$entry" in '' | '#'*) continue ;; esac
		# A stale entry must not resurrect a selection, and must not decide the
		# loop's exit status: as the tail, a bare `cond && action` returning 1
		# kills the whole install under set -e with nothing printed.
		if kit_declared "$entry"; then
			printf '%s\n' "$entry"
		else
			echo "[kits] Ignoring unknown kit in $KITS_STATE_FILE: $entry" >&2
		fi
	done <"$KITS_STATE_FILE"
	return 0
}

# Entries this release does not declare belong to a newer one. Installing an
# older tag must not delete them, or the next upgrade silently loses the kit.
read_foreign_persisted_kits() {
	[[ -f "$KITS_STATE_FILE" ]] || return 0
	local entry
	while read -r entry _ || [[ -n "$entry" ]]; do
		entry="${entry%$'\r'}"
		case "$entry" in '' | '#'*) continue ;; esac
		if ! kit_declared "$entry" && ! kit_dropped "$entry"; then
			printf '%s\n' "$entry"
		fi
	done <"$KITS_STATE_FILE"
	return 0
}

write_persisted_kits() {
	[[ "$GLOBAL" == true ]] || return 0
	local kit foreign
	foreign=$(read_foreign_persisted_kits)
	mkdir -p "$(dirname "$KITS_STATE_FILE")"
	{
		kits_state_header
		for kit in $SELECTED_KITS $foreign; do
			[[ "$kit" == core ]] || echo "$kit"
		done
	} >"$KITS_STATE_FILE"
}

kit_dropped() {
	case " $DROP_KITS " in
	*" $1 "*) return 0 ;;
	esac
	return 1
}

prompt_suppressed_by_env() {
	local name
	for name in $PROMPT_SUPPRESSING_ENV; do
		if [[ -n "${!name:-}" ]]; then
			return 0
		fi
	done
	return 1
}

# An unanswered question does not degrade to a decline, it stops the install
# until something kills it, so every condition here fails towards silence.
should_prompt_for_kits() {
	# Only a global install has anywhere to record an answer, and a question
	# whose answer cannot be kept is a nag repeated at every project.
	[[ "$GLOBAL" == true ]] || return 1
	# Both descriptors, not just stdin: output routed into a pipe or a log means
	# an operator who cannot see the question, whatever is attached to stdin.
	[[ -t 0 && -t 1 ]] || return 1
	# A terminal is not evidence of a person. Docker executors, `docker run -it`
	# and Jenkins all hand a job a pty with nobody behind it.
	if prompt_suppressed_by_env; then
		return 1
	fi
	[[ "$PROMPT" == true ]] || return 1
	[[ "$ALL_KITS" == false ]] || return 1
	[[ -z "$EXTRA_KITS" && -z "$DROP_KITS" ]] || return 1
	# Where the file exists the question was already put, and an empty one is
	# the recorded answer "core only" rather than an absent answer.
	[[ ! -f "$KITS_STATE_FILE" ]] || return 1
	return 0
}

# The question belongs on the terminal, not in whatever the caller is capturing.
# `exec` redirections are permanent, so openability is probed in a subshell: a
# failed probe must not leave the installer's own stderr pointing at /dev/null.
open_prompt_channel() {
	if (exec 3<>/dev/tty) 2>/dev/null; then
		exec 3<>/dev/tty
		exec 4<&3
		return 0
	fi
	return 1
}

prompt_for_kits() {
	local kit description reply header=false
	# Nowhere to hold the conversation. Asking anyway would put the question
	# somewhere nobody is reading and then wait forever for the answer, so this
	# declines like every other unattended shape and says so once, out loud.
	if ! open_prompt_channel; then
		echo "[kits] No controlling terminal — installing core only." >&2
		echo "[kits] Use --with <kit> to add an optional kit." >&2
		return 0
	fi
	for kit in $(declared_kits); do
		if [[ "$kit" == core ]]; then continue; fi
		# Explicit kits are consent-gated: a y at a prompt is too easy to give
		# without reading what it wires in. Only a literal --with installs them.
		if kit_explicit "$kit"; then continue; fi
		if [[ "$header" == false ]]; then
			echo "[kits] Optional skill kits — core installs either way." >&3
			header=true
		fi
		description="$(kit_description "$kit")"
		echo "[kits]   $kit: $description" >&3
		printf '[kits]   Install %s? [y/N] ' "$kit" >&3
		# A closed terminal answers nothing; taking the default beats looping on
		# an empty read or aborting an install that is otherwise fine.
		if ! read -r reply <&4; then
			reply=""
			echo "" >&3
		fi
		case "$reply" in
		[yY] | [yY][eE][sS]) EXTRA_KITS="${EXTRA_KITS:+$EXTRA_KITS }$kit" ;;
		esac
	done
	if [[ "$header" == true ]]; then echo "" >&3; fi
	exec 3>&- 4<&-
	return 0
}

select_kits() {
	local candidates kit
	if [[ "$ALL_KITS" == true ]]; then
		# --all never covers explicit kits; those still arrive only via a
		# literal --with (or a selection previously persisted from one).
		candidates=""
		for kit in $(declared_kits); do
			if kit_explicit "$kit"; then continue; fi
			candidates="${candidates:+$candidates }$kit"
		done
		candidates="$candidates $EXTRA_KITS $(read_persisted_kits)"
	else
		candidates="core $EXTRA_KITS $(read_persisted_kits)"
	fi

	SELECTED_KITS="core"
	for kit in $candidates; do
		if kit_dropped "$kit"; then continue; fi
		kit_selected "$kit" || SELECTED_KITS="$SELECTED_KITS $kit"
	done
	keep_installed_kits
	return 0
}

# A kit whose skills are already installed stays selected until --without names
# it. A missing line in the kits file (a lost or rewritten file, a downgrade, an
# unattended run with no flags) is not consent to delete a working install.
# Explicit kits are the opposite: presence is not consent for them.
keep_installed_kits() {
	[[ "$GLOBAL" == true ]] || return 0
	local kit skill
	for kit in $(declared_kits); do
		[[ "$kit" == core ]] && continue
		kit_explicit "$kit" && continue
		kit_dropped "$kit" && continue
		kit_selected "$kit" && continue
		for skill_dir in "$REPO_DIR"/skills/*/; do
			skill="$(basename "$skill_dir")"
			[[ "$(skill_kit "$skill")" == "$kit" ]] || continue
			if [[ -e "$AGENTKIT_HOME/skills/$skill" ]]; then
				echo "[kits] Keeping installed kit '$kit' (not in $KITS_STATE_FILE); --without $kit removes it." >&2
				SELECTED_KITS="$SELECTED_KITS $kit"
				break
			fi
		done
	done
}

if should_prompt_for_kits; then
	prompt_for_kits
fi

select_kits

# shellcheck source=lib/install-platform.sh
source "$REPO_DIR/lib/install-platform.sh"
PLATFORM="$(detect_platform)"
validate_platform "$PLATFORM"
if [[ "$GLOBAL" == true && "$SESSION_SCOPE" == true && "$PLATFORM" != linux ]]; then
	echo "[shims] Session scoping is Linux-only; skipping on $PLATFORM."
	SESSION_SCOPE=false
fi

# ─── Shared: Skills ──────────────────────────────────────────────────────────

# Point dest at src as a symlink. Replaces a previous real file/dir or wrong
# link so re-install is idempotent. Never touches sibling entries in dest's
# parent — that is how ~/.claude/skills keeps OMC skills next to agentkit ones.
link_path() {
	local src="$1"
	local dest="$2"
	mkdir -p "$(dirname "$dest")"
	if [[ -L "$dest" ]]; then
		if [[ "$(readlink "$dest")" == "$src" ]]; then
			return 0
		fi
		rm -f "$dest"
	elif [[ -e "$dest" ]]; then
		rm -rf "$dest"
	fi
	ln -sfn "$src" "$dest"
	echo "[link] $dest -> $src"
}

# Remove symlinks in a client dir whose target no longer exists under the
# shared root — the client-side counterpart of removing a canon entry. Only
# agentkit-owned links (targets inside AGENTKIT_HOME) are touched; a broken
# link the user made by hand is not ours to delete.
prune_dangling_links() {
	local dir="$1"
	[[ -d "$dir" ]] || return 0
	local entry target
	for entry in "$dir"/*; do
		[[ -L "$entry" ]] || continue
		target="$(readlink "$entry")"
		case "$target" in
		"$AGENTKIT_HOME"/*) ;;
		*) continue ;;
		esac
		if [[ ! -e "$target" ]]; then
			rm -f "$entry"
			echo "[link] Pruned dangling: $entry"
		fi
	done
	return 0
}

# Symlink every direct child of canon into each client dir (by basename).
link_children() {
	local canon="$1"
	shift
	[[ -d "$canon" ]] || return 0
	local client name
	for client in "$@"; do
		[[ -n "$client" ]] || continue
		mkdir -p "$client"
		for entry in "$canon"/*; do
			[[ -e "$entry" ]] || continue
			name="$(basename "$entry")"
			link_path "$canon/$name" "$client/$name"
		done
	done
}

install_skills() {
	local dest="$1"
	local bun_bin=""
	local entry name
	mkdir -p "$dest"
	if command -v bun >/dev/null 2>&1; then
		# Version-manager shims such as mise resolve from the current directory.
		# Capture Bun's real executable while still inside the AgentKit checkout;
		# re-resolving the shim after cd'ing into a copied skill can lose the pin.
		bun_bin="$(cd "$REPO_DIR" && bun -e 'process.stdout.write(process.execPath)' 2>/dev/null || true)"
	fi
	# Unattended installs (Ansible become, sudo -u <user> -H, systemd units) run
	# without the login PATH, so Bun's own install location is checked too.
	if [[ -z "$bun_bin" ]]; then
		local candidate
		for candidate in "${BUN_INSTALL:+$BUN_INSTALL/bin/bun}" "$HOME/.bun/bin/bun"; do
			if [[ -n "$candidate" && -x "$candidate" ]]; then
				bun_bin="$candidate"
				break
			fi
		done
	fi

	for skill_dir in "$REPO_DIR"/skills/*/; do
		local skill_name kit
		skill_name="$(basename "$skill_dir")"
		local target="$dest/$skill_name"
		kit="$(skill_kit "$skill_name")"

		# The persisted selection is the active set. Retaining a deselected skill
		# keeps it discoverable and lets harnesses auto-trigger a workflow the
		# user removed. Only this canonical AgentKit-owned tree is reconciled;
		# unrelated skills in client directories are left alone below.
		if ! kit_selected "$kit"; then
			if [[ -e "$target" || -L "$target" ]]; then
				echo "[skills] Removing (kit '$kit' not selected): $skill_name"
				rm -rf "$target"
			else
				echo "[skills] Skipping (kit '$kit' — add --with $kit): $skill_name"
			fi
			continue
		fi

		local kept_modules=""
		if [[ -d "$target" && ! -L "$target" ]]; then
			echo "[skills] Updating: $skill_name"
			# Without Bun the dependencies cannot be reinstalled, so the working
			# set is carried over rather than deleted with the old copy.
			if [[ -z "$bun_bin" && -d "$target/node_modules" && -f "$skill_dir/package.json" ]]; then
				kept_modules="$(mktemp -d "${dest%/}/.${skill_name}.node_modules.XXXXXX")"
				mv "$target/node_modules" "$kept_modules/node_modules"
			fi
			rm -rf "$target"
		elif [[ -L "$target" ]]; then
			# Should not happen for the canonical tree; defend anyway.
			rm -f "$target"
			echo "[skills] Installing: $skill_name"
		else
			echo "[skills] Installing: $skill_name"
		fi

		mkdir -p "$target"
		for entry in "$skill_dir"/* "$skill_dir"/.[!.]* "$skill_dir"/..?*; do
			if [[ ! -e "$entry" && ! -L "$entry" ]]; then
				continue
			fi
			name="$(basename "$entry")"
			if [[ "$name" == "node_modules" ]]; then
				continue
			fi
			cp -R "$entry" "$target/"
		done
		if [[ -n "$kept_modules" ]]; then
			mv "$kept_modules/node_modules" "$target/node_modules"
			rmdir "$kept_modules"
			echo "[skills] Kept the previous node_modules for $skill_name; they may not match the new package.json"
		fi

		# Skills that ship runtime dependencies (a package.json) need an install
		# step: bun does NOT auto-install when a package.json is present.
		if [[ -f "$target/package.json" ]]; then
			if [[ "${AGENTKIT_SKIP_SKILL_DEPS:-}" == 1 ]]; then
				echo "[skills] Skipping dependencies (AGENTKIT_SKIP_SKILL_DEPS): $skill_name"
			elif [[ -n "$bun_bin" && -x "$bun_bin" ]]; then
				echo "[skills] Installing dependencies: $skill_name"
				(cd "$target" && "$bun_bin" install --silent)
				# Build-time artifacts (e.g. browser bundles) are gitignored and
				# produced at install via the skill's own build script.
				if grep -q '"build"' < <(grep -A3 '"scripts"' "$target/package.json"); then
					echo "[skills] Building: $skill_name"
					(cd "$target" && PATH="$(dirname "$bun_bin"):$PATH" "$bun_bin" run build >/dev/null)
				fi
			else
				echo "[skills] WARNING: $skill_name needs 'bun install' in $target (usable bun executable not found)"
			fi
		fi
	done
}

install_rules() {
	local dest="$1"
	mkdir -p "$dest"

	for rule_file in "$REPO_DIR"/rules/*.md; do
		[[ -f "$rule_file" ]] || continue
		local name
		name="$(basename "$rule_file")"

		if [[ -f "$dest/$name" && ! -L "$dest/$name" ]]; then
			echo "[rules] Updating: $name"
		elif [[ ! -e "$dest/$name" ]]; then
			echo "[rules] Installing: $name"
		else
			echo "[rules] Updating: $name"
			rm -f "$dest/$name"
		fi

		cp "$rule_file" "$dest/$name"
	done
}

# ─── Shared: Global Agent Prompts ────────────────────────────────────────────

prompt_basename() {
	basename "$1" .md
}

prompt_marker_start() {
	echo "<!-- agentkit:$(prompt_basename "$1"):start -->"
}

prompt_marker_end() {
	echo "<!-- agentkit:$(prompt_basename "$1"):end -->"
}

prompt_title() {
	grep -m1 '^# ' "$1" | sed 's/^# //'
}

set_codex_developer_instructions() {
	local file="$1"
	local prompt_file="$2"
	local tmp="${file}.tmp"

	mkdir -p "$(dirname "$file")"
	touch "$file"

	awk -v source="$prompt_file" '
		function print_prompt() {
			print "developer_instructions = \"\"\""
			while ((getline line < source) > 0) {
				print line
			}
			close(source)
			print "\"\"\""
		}
		BEGIN {
			done = 0
			in_section = 0
			skip_multiline = 0
		}
		skip_multiline && /^[[:space:]]*"""[[:space:]]*$/ {
			skip_multiline = 0
			next
		}
		skip_multiline {
			next
		}
		/^[[:space:]]*\[/ {
			if (!done) {
				if (NR > 1) {
					print ""
				}
				print_prompt()
				done = 1
			}
			in_section = 1
			print
			next
		}
		!in_section && /^[[:space:]]*model_instructions_file[[:space:]]*=/ {
			next
		}
		!in_section && /^[[:space:]]*developer_instructions[[:space:]]*=/ {
			if (!done) {
				print_prompt()
				done = 1
			}
			if ($0 ~ /"""[[:space:]]*$/ && $0 !~ /^[[:space:]]*developer_instructions[[:space:]]*=[[:space:]]*""".*"""[[:space:]]*$/) {
				skip_multiline = 1
			}
			next
		}
		{
			print
		}
		END {
			if (!done) {
				if (NR > 0) {
					print ""
				}
				print_prompt()
			}
		}
	' "$file" >"$tmp"
	rewrite_file "$tmp" "$file"
}

install_agent_prompt_file() {
	local instructions_dir="$1"
	local source_file="$2"
	local name
	name="$(basename "$source_file")"
	mkdir -p "$instructions_dir"

	if [[ -f "$instructions_dir/$name" ]]; then
		echo "[prompt] Updating: $instructions_dir/$name"
	else
		echo "[prompt] Installing: $instructions_dir/$name"
	fi

	cp "$source_file" "$instructions_dir/$name"
}

codex_has_managed_prompt() {
	local config_file="$1"
	local instructions_dir="$2"
	local prompt_file title
	if grep -Fq "agentkit:" "$config_file"; then
		return 0
	fi
	for prompt_file in "$instructions_dir"/*.md; do
		[[ -f "$prompt_file" ]] || continue
		title="$(prompt_title "$prompt_file")"
		if [[ -n "$title" ]] && grep -Fq "$title" "$config_file"; then
			return 0
		fi
	done
	return 1
}

install_codex_prompts() {
	local instructions_dir="$1"
	local config_file="${CODEX_HOME:-$HOME/.codex}/config.toml"

	if [[ -f "$config_file" ]] \
		&& grep -Eq '^[[:space:]]*developer_instructions[[:space:]]*=' "$config_file" \
		&& ! codex_has_managed_prompt "$config_file" "$instructions_dir"; then
		echo "[codex] WARNING: developer_instructions already exists without agentkit prompt; leaving unchanged: $config_file"
		return
	fi

	local combined_file
	combined_file="$(mktemp)"
	local first=true
	local prompt_file
	for prompt_file in "$instructions_dir"/*.md; do
		[[ -f "$prompt_file" ]] || continue
		if $first; then
			first=false
		else
			echo "" >>"$combined_file"
		fi
		cat "$prompt_file" >>"$combined_file"
	done

	set_codex_developer_instructions "$config_file" "$combined_file"
	rm -f "$combined_file"
	echo "[codex] Wired developer_instructions: $config_file"
}

install_claude_prompt() {
	local prompt_file="$1"
	local claude_file="$HOME/.claude/CLAUDE.md"
	local tmp="${claude_file}.tmp"
	local name
	local marker_start
	local marker_end
	local title
	name="$(basename "$prompt_file")"
	marker_start="$(prompt_marker_start "$prompt_file")"
	marker_end="$(prompt_marker_end "$prompt_file")"
	title="$(prompt_title "$prompt_file")"

	mkdir -p "$(dirname "$claude_file")"

	if [[ ! -f "$claude_file" ]]; then
		cp "$prompt_file" "$claude_file"
		echo "[claude] Created global instructions with $name: $claude_file"
		return
	fi

	if grep -Fq "$marker_start" "$claude_file"; then
		awk -v source="$prompt_file" -v start="$marker_start" -v end="$marker_end" '
			function print_source() {
				while ((getline line < source) > 0) {
					print line
				}
				close(source)
			}
			$0 == start {
				print_source()
				skip = 1
				next
			}
			skip && $0 == end {
				skip = 0
				next
			}
			!skip {
				print
			}
		' "$claude_file" >"$tmp"
		rewrite_file "$tmp" "$claude_file"
		echo "[claude] Updated prompt block ($name): $claude_file"
	elif [[ -n "$title" ]] && grep -Fq "$title" "$claude_file"; then
		echo "[claude] Prompt already present without agentkit markers ($name): $claude_file"
	else
		{
			printf '\n'
			cat "$prompt_file"
		} >>"$claude_file"
		echo "[claude] Added prompt block ($name): $claude_file"
	fi
}

# opencode loads the first global prompt that exists: its own AGENTS.md, else
# ~/.claude/CLAUDE.md, which already carries every agentkit prompt block.
opencode_reads_claude_md() {
	[[ -z "${OPENCODE_DISABLE_CLAUDE_CODE:-}${OPENCODE_DISABLE_CLAUDE_CODE_PROMPT:-}" ]] &&
		[[ ! -e "$HOME/.config/opencode/AGENTS.md" && -f "$HOME/.claude/CLAUDE.md" ]]
}

install_opencode_prompt() {
	local prompt_file="$1"
	local config_dir="$HOME/.config/opencode"
	local config_file="$config_dir/opencode.json"
	local tmp="${config_file}.tmp"

	if opencode_reads_claude_md; then
		remove_opencode_prompt "$prompt_file"
		return
	fi

	if ! command -v jq &>/dev/null; then
		echo "[opencode] WARNING: jq not found. Cannot wire global prompt into opencode.json."
		return
	fi

	mkdir -p "$config_dir"

	if [[ ! -f "$config_file" ]]; then
		jq -n --arg prompt "$prompt_file" '{
			"$schema": "https://opencode.ai/config.json",
			instructions: [$prompt]
		}' >"$config_file"
		echo "[opencode] Created config with global prompt: $config_file"
		return
	fi

	jq --arg prompt "$prompt_file" '
		.instructions = (
			reduce ((.instructions // []) + [$prompt])[] as $entry (
				[];
				if index($entry) then . else . + [$entry] end
			)
		)
	' "$config_file" >"$tmp" || { rm -f "$tmp"; return 1; }
	rewrite_file "$tmp" "$config_file"
	echo "[opencode] Wired global prompt: $config_file"
}

# Grok loads always-on home rules from ~/.grok/rules/*.md (and AGENTS.md).
# Point each instruction at rules/ so Grok does not depend on Claude-compat
# loading ~/.claude/CLAUDE.md for agentkit prompts.
install_grok_prompt() {
	local prompt_file="$1"
	local rules_dir="$HOME/.grok/rules"
	local name
	name="$(basename "$prompt_file")"
	mkdir -p "$rules_dir"
	link_path "$prompt_file" "$rules_dir/$name"
}

instruction_kit() {
	case "$(basename "$1")" in
	evidence-gated-review.md) printf 'adversarial-review' ;;
	# Instructions are concatenated into every prompt, so a core one costs context
	# on every session whether or not the work needs a review pass.
	review-discipline.md) printf 'advisory-review' ;;
	*) printf 'core' ;;
	esac
}

remove_claude_prompt() {
	local name="$1"
	local title="$2"
	local claude_file="$HOME/.claude/CLAUDE.md"
	local tmp="${claude_file}.tmp"
	local marker_start="<!-- agentkit:${name%.md}:start -->"
	local marker_end="<!-- agentkit:${name%.md}:end -->"

	[[ -f "$claude_file" ]] || return 0

	if grep -Fq "$marker_start" "$claude_file"; then
		awk -v start="$marker_start" -v end="$marker_end" '
			$0 == start { skip = 1; next }
			skip && $0 == end { skip = 0; next }
			!skip { print }
		' "$claude_file" >"$tmp"
	elif [[ -n "$title" ]] && grep -Fxq "# $title" "$claude_file"; then
		# Legacy blocks were appended without markers; the prompt is one
		# top-level section, so strip from its heading to the next one.
		awk -v heading="# $title" '
			$0 == heading { skip = 1; next }
			skip && /^# / { skip = 0 }
			!skip { print }
		' "$claude_file" >"$tmp"
	else
		return 0
	fi
	rewrite_file "$tmp" "$claude_file"
	echo "[claude] Removed prompt block ($name): $claude_file"
}

remove_opencode_prompt() {
	local prompt_file="$1"
	local config_file="$HOME/.config/opencode/opencode.json"
	local tmp="${config_file}.tmp"

	[[ -f "$config_file" ]] || return 0
	command -v jq &>/dev/null || return 0
	jq -e --arg prompt "$prompt_file" '(.instructions // []) | index($prompt)' \
		"$config_file" >/dev/null 2>&1 || return 0

	jq --arg prompt "$prompt_file" \
		'.instructions = ((.instructions // []) | map(select(. != $prompt)))' \
		"$config_file" >"$tmp" || { rm -f "$tmp"; return 1; }
	rewrite_file "$tmp" "$config_file"
	echo "[opencode] Removed global prompt: $config_file"
}

remove_agent_prompt_file() {
	local instructions_dir="$1"
	local name="$2"
	local canon_file="$instructions_dir/$name"
	local title=""
	[[ -f "$REPO_DIR/instructions/$name" ]] && title="$(prompt_title "$REPO_DIR/instructions/$name")"

	remove_claude_prompt "$name" "$title"
	remove_opencode_prompt "$canon_file"
	rm -f "$HOME/.grok/rules/$name" "$HOME/.agents/instructions/$name"
	if [[ -e "$canon_file" ]]; then
		rm -f "$canon_file"
		echo "[prompt] Removed (kit not selected): $canon_file"
	fi
}

install_global_agent_prompt() {
	local instructions_dir="${1:-$AGENTKIT_HOME/instructions}"
	mkdir -p "$instructions_dir"

	local source_file
	local found=false
	for source_file in "$REPO_DIR"/instructions/*.md; do
		[[ -f "$source_file" ]] || continue
		if ! kit_selected "$(instruction_kit "$source_file")"; then
			remove_agent_prompt_file "$instructions_dir" "$(basename "$source_file")"
			continue
		fi
		if [[ "$(basename "$source_file")" == resource-safety.md ]] \
			&& ! agentkit_unit_enabled resource-police \
			&& ! agentkit_unit_enabled delegation-police; then
			remove_agent_prompt_file "$instructions_dir" resource-safety.md
			continue
		fi
		install_agent_prompt_file "$instructions_dir" "$source_file"
		found=true
	done

	if ! $found; then
		return
	fi

	# Shared discovery path used by OpenCode docs / older adapters.
	link_children "$instructions_dir" "$HOME/.agents/instructions"

	install_codex_prompts "$instructions_dir"

	local prompt_file
	for prompt_file in "$instructions_dir"/*.md; do
		[[ -f "$prompt_file" ]] || continue
		install_claude_prompt "$prompt_file"
		install_opencode_prompt "$prompt_file"
		install_grok_prompt "$prompt_file"
	done
}

# ─── OpenCode: TypeScript Plugins ────────────────────────────────────────────

DEPRECATED_PLUGINS=(
	"version-check.ts"
	"dprint-autoformat.ts"
	"kubectl-safety.ts"
	"kubectl-enforcer.ts"
	"git-enforcer.ts"
)

cleanup_deprecated_plugins() {
	local plugins_dir="$1"
	for old_name in "${DEPRECATED_PLUGINS[@]}"; do
		if [[ -f "$plugins_dir/$old_name" ]]; then
			echo "[opencode] Removing deprecated: $old_name"
			rm "$plugins_dir/$old_name"
		fi
	done
}

# oh-my-openagent's Claude Code compatibility runs every hook in the Claude
# settings inside opencode, so a TS port of a hook wired there fires twice.
opencode_runs_claude_hooks() {
	local dir="$HOME/.config/opencode" f
	jq -e '(.plugin // []) | any(.[]; type == "string" and test("^oh-my-open(agent|code)(@|$)"))' \
		"$dir/opencode.json" >/dev/null 2>&1 || return 1
	# ~/.omo is where the plugin reads its settings; the opencode-dir names are
	# legacy files it migrates from.
	for f in "$HOME"/.omo/omo.jsonc "$HOME"/.omo/omo.json \
		"$dir"/oh-my-openagent.json "$dir"/oh-my-openagent.jsonc \
		"$dir"/oh-my-opencode.json "$dir"/oh-my-opencode.jsonc; do
		[[ -f "$f" ]] && grep -Eq '"hooks"[[:space:]]*:[[:space:]]*false' "$f" && return 1
	done
	return 0
}

claude_wires_hook() {
	local settings="$1" hook="$2"
	[[ -f "$settings" ]] &&
		jq -e --arg h "/$hook" 'any(.. | .command? | strings; contains($h))' "$settings" >/dev/null 2>&1
}

# A second argument names Claude settings whose wired hooks opencode already
# runs; the TS port of each of those is left out.
install_opencode_plugins() {
	local plugins_dir="$1"
	local claude_settings="${2:-}"
	mkdir -p "$plugins_dir"

	cleanup_deprecated_plugins "$plugins_dir"

	for plugin_file in "$REPO_DIR"/plugins/*.ts; do
		[[ -f "$plugin_file" ]] || continue
		local name
		name="$(basename "$plugin_file")"

		if [[ -n "$claude_settings" ]] && claude_wires_hook "$claude_settings" "${name%.ts}.sh"; then
			if [[ -f "$plugins_dir/$name" ]]; then
				rm "$plugins_dir/$name"
				echo "[opencode] Removed plugin: $name (opencode runs the Claude hook)"
			else
				echo "[opencode] Skipping plugin: $name (opencode runs the Claude hook)"
			fi
			continue
		fi

		if [[ -f "$plugins_dir/$name" ]]; then
			echo "[opencode] Updating plugin: $name"
		else
			echo "[opencode] Installing plugin: $name"
		fi

		cp "$plugin_file" "$plugins_dir/$name"
	done

	# Modules the plugins import. A directory with no index is not a plugin.
	for plugin_file in "$REPO_DIR"/plugins/agentkit-lib/*.ts; do
		[[ -f "$plugin_file" ]] || continue
		mkdir -p "$plugins_dir/agentkit-lib"
		cp "$plugin_file" "$plugins_dir/agentkit-lib/"
	done
}

# ─── Claude Code: Bash Hook Scripts ──────────────────────────────────────────

# fail-closed-hook counts as review: its only wiring is as review-police's supervisor.
# Hooks owned by an opt-in kit rather than core; everything else answers core.
hook_kit() {
	case "$1" in
	review-police.sh | fail-closed-hook.sh) printf 'adversarial-review' ;;
	memory-inject.sh | memory-index.sh) printf 'brain' ;;
	dispatch-police.sh) printf 'neutron' ;;
	*) printf 'core' ;;
	esac
}

# The hook scripts a kit owns, as a JSON array of file names.
kit_hook_names_json() {
	local kit="$1" hook_file name
	for hook_file in "$REPO_DIR"/hooks/claude/*.sh; do
		name="$(basename "$hook_file")"
		if [[ "$(hook_kit "$name")" == "$kit" ]]; then
			printf '%s\n' "$name"
		fi
	done | jq -R . | jq -s .
}

# Install hook scripts into the shared root (canon), then optionally symlink
# each into a client hooks dir (e.g. ~/.claude/hooks) so settings.json paths
# keep working without a second full copy.
install_claude_hooks() {
	local hooks_dir="$1"
	local settings_file="$2"
	local canon_dir="${3:-}"
	mkdir -p "$hooks_dir"

	local install_dir="$hooks_dir"
	if [[ -n "$canon_dir" ]]; then
		mkdir -p "$canon_dir"
		install_dir="$canon_dir"
	fi

	# Copy hook scripts into the install (canonical) dir
	for hook_file in "$REPO_DIR"/hooks/claude/*.sh; do
		[[ -f "$hook_file" ]] || continue
		local name
		name="$(basename "$hook_file")"

		# A removed script with a surviving settings.json entry would fail-closed
		# DENY every Bash call — the settings merge below strips entries in the
		# same run. Without jq that merge cannot run, so the scripts must stay
		# until it can: they live and die together.
		local owning_kit
		owning_kit="$(hook_kit "$name")"
		if [[ "$owning_kit" != core ]] && ! kit_selected "$owning_kit"; then
			if [[ ! -e "$install_dir/$name" && ! -L "$install_dir/$name" ]]; then
				echo "[claude] Skipping hook (kit '$owning_kit' — add --with $owning_kit): $name"
				continue
			fi
			if ! command -v jq &>/dev/null; then
				echo "[claude] ERROR: jq is required to remove deselected $owning_kit hook wiring safely: $name" >&2
				return 1
			fi
			echo "[claude] Removing hook ($owning_kit kit not selected): $name"
			rm -f "$install_dir/$name"
			if [[ "$hooks_dir" != "$install_dir" && (-e "$hooks_dir/$name" || -L "$hooks_dir/$name") ]]; then
				rm -f "$hooks_dir/$name"
			fi
			continue
		fi

		if [[ -f "$install_dir/$name" && ! -L "$install_dir/$name" ]]; then
			echo "[claude] Updating hook: $name"
		else
			echo "[claude] Installing hook: $name"
		fi

		# Drop a stale symlink before writing the real script into canon.
		[[ -L "$install_dir/$name" ]] && rm -f "$install_dir/$name"
		replace_file "$hook_file" "$install_dir/$name"
		chmod +x "$install_dir/$name"
	done

	# Shared helpers (Claude + Grok dual payload). Real files live in the
	# install (canon) dir. Client dirs get lib/ via the top-level
	# link_children below as a *directory* symlink — never re-link files
	# inside lib/, or path resolution turns into self-symlinks.
	if [[ -d "$REPO_DIR/hooks/claude/lib" ]]; then
		# Other toolkits (e.g. OMC) install their own helpers into this dir
		# through the client-dir symlink — copy agentkit's files over, never
		# wipe the dir. A retired agentkit helper must be removed by name here.
		if [[ -L "$install_dir/lib" && ! -e "$install_dir/lib" ]]; then
			rm -f "$install_dir/lib"
		fi
		mkdir -p "$install_dir/lib"
		# Fold a pre-shared-root real client lib/ into canon before
		# link_children swaps the directory for a symlink and loses it.
		if [[ "$hooks_dir" != "$install_dir" && -d "$hooks_dir/lib" && ! -L "$hooks_dir/lib" ]]; then
			cp -a "$hooks_dir/lib/." "$install_dir/lib/"
			rm -rf "${hooks_dir:?}/lib"
		fi
		# A self-symlinked leftover would be followed; drop it first.
		local lib_file lib_dest
		for lib_file in "$REPO_DIR"/hooks/claude/lib/*; do
			lib_dest="$install_dir/lib/$(basename "$lib_file")"
			[[ -L "$lib_dest" ]] && rm -f "$lib_dest"
			replace_file "$lib_file" "$lib_dest"
		done
		echo "[claude] Installed hook lib/ helpers"
	fi

	if [[ -n "$canon_dir" && "$hooks_dir" != "$canon_dir" ]]; then
		link_children "$canon_dir" "$hooks_dir"
	fi

	# Merge hooks into settings.json — commands still resolve under hooks_dir
	# (symlinks to canon), matching historical $HOME/.claude/hooks paths.
	merge_claude_settings "$settings_file" "$hooks_dir"
}

merge_claude_settings() {
	local settings_file="$1"
	local hooks_dir="$2"

	# Check if jq is available
	if ! command -v jq &>/dev/null; then
		echo "[claude] WARNING: jq not found. Cannot merge hooks into settings.json."
		echo "[claude] Install jq and re-run, or manually copy hooks config from:"
		echo "         $REPO_DIR/hooks/claude/settings.json"
		return
	fi

	# Derived from the canonical wiring, never a second copy of it. A duplicate
	# list here silently drifts: review-police was wired in settings.json for
	# months and never installed, so the merge gate was inert on every machine
	# that used this installer.
	local canonical="$REPO_DIR/hooks/claude/settings.json"
	if [[ ! -f "$canonical" ]]; then
		echo "[claude] ERROR: missing $canonical — cannot wire hooks." >&2
		return 1
	fi
	# The merge below replaces the whole hooks section, so filtering review
	# entries here both withholds them on fresh installs and strips previously
	# merged ones on upgrade — the settings side of removing the scripts above.
	local review_selected=true
	kit_selected adversarial-review || review_selected=false

	# The kit strip lists derive from hook_kit so they cannot drift from
	# ownership. Wiring follows the selected set exactly; deselected scripts
	# were removed above before this canonical settings merge.
	local brain_hooks_json neutron_hooks_json
	brain_hooks_json="$(kit_hook_names_json brain)"
	neutron_hooks_json="$(kit_hook_names_json neutron)"
	local brain_wired=false neutron_wired=false
	kit_selected brain && brain_wired=true
	kit_selected neutron && neutron_wired=true

	local hooks_json
	hooks_json=$(jq --arg dir "$hooks_dir" \
		--argjson review "$review_selected" --argjson brain "$brain_wired" \
		--argjson brainHooks "$brain_hooks_json" \
		--argjson neutron "$neutron_wired" --argjson neutronHooks "$neutron_hooks_json" '
    {hooks: (.hooks | with_entries(
      .value |= (map(.hooks |= map(
        select($review or ((.command // "") | contains("review-police") | not))
        | select($brain or ((.command // "") as $c
            | (any($brainHooks[]; . as $h | $c | contains($h))) | not))
        | select($neutron or ((.command // "") as $c
            | (any($neutronHooks[]; . as $h | $c | contains($h))) | not))
        | .command |= gsub("\\$HOME/\\.claude/hooks"; $dir)
      )) | map(select((.hooks | length) > 0)))
    ) | with_entries(select((.value | length) > 0)))}
  ' "$canonical")

	if [[ -f "$settings_file" ]]; then
		# Merge: existing settings + our hooks (our hooks win on conflict)
		local existing
		existing=$(cat "$settings_file")

		# Check if it already has hooks
		if echo "$existing" | jq -e '.hooks.PreToolUse' &>/dev/null; then
			echo "[claude] Replacing existing hooks in: $settings_file"
		else
			echo "[claude] Adding hooks to existing: $settings_file"
		fi

		# Every event is append-after-strip: `*` would replace arrays wholesale
		# and drop entries other tooling or the user wired. Only commands naming
		# an agentkit script are stripped, per command inside each matcher
		# block, so user matcher blocks stay intact. agentkit's canonical blocks
		# are then appended as their own blocks, even when a user block shares
		# the matcher. Stripping also covers events absent from the canonical
		# wiring, so deselecting a kit removes its entries.
		local agentkit_hooks_json
		agentkit_hooks_json="$(for hook_file in "$REPO_DIR"/hooks/claude/*.sh; do
			basename "$hook_file"
		done | jq -R . | jq -s .)"
		echo "$existing" | jq --argjson new_hooks "$hooks_json" \
			--argjson ourScripts "$agentkit_hooks_json" '
      def without_agentkit:
        map(.hooks = ((.hooks // []) | map(select(
          ((.command // "") as $c | any($ourScripts[]; . as $h | $c | test("/hooks/" + ($h | gsub("\\."; "\\.")) + "( |$)"))) | not
        ))))
        | map(select((.hooks | length) > 0));
      (.hooks // {}) as $before
      | .hooks = (
          reduce ((($before | keys) + ($new_hooks.hooks | keys)) | unique)[] as $e ({};
            ((($before[$e] // []) | without_agentkit) + ($new_hooks.hooks[$e] // [])) as $merged
            | if ($merged | length) == 0 then . else .[$e] = $merged end)
        )
    ' >"${settings_file}.tmp" || { rm -f "${settings_file}.tmp"; return 1; }
		rewrite_file "${settings_file}.tmp" "$settings_file"
	else
		# Create new settings file with just hooks
		mkdir -p "$(dirname "$settings_file")"
		echo "$hooks_json" | jq '.' >"$settings_file"
		echo "[claude] Created: $settings_file"
	fi
}

# ─── Codex CLI: Hooks ───────────────────────────────────────────────────────

# Ours is an entry carrying the Codex marker and naming $script, so each hook is
# wired and removed without touching the other or anyone else's.
# shellcheck disable=SC2016 # jq program; $script is a jq variable.
CODEX_HOOK_JQ='def ours: (.command // "")
    | contains("AGENTKIT_HOOK_TARGET=codex") and endswith("/" + $script);
  def without_ours:
    map(.hooks = ((.hooks // []) | map(select(ours | not)))
      | select((.hooks | length) > 0));
  def agentkit: (.command // "") | contains("AGENTKIT_HOOK_TARGET=codex")
    and (endswith("/git-police.sh") or endswith("/review-police.sh"));'

# A file the jq programs here can walk. An empty one counts as {}.
codex_hooks_usable() {
	[[ -f "$1" ]] && grep -q '[^[:space:]]' "$1" || return 0
	jq -e 'type == "object" and ((.hooks // {}) | type == "object"
      and ((.PreToolUse // []) | type == "array" and all(.[]; type == "object"
        and ((.hooks // []) | type == "array" and all(.[];
          type == "object" and ((.command // "") | type == "string"))))))' \
		"$1" >/dev/null 2>&1
}

# One line per hook that is not ours: "group:handler<TAB>command (matcher)".
codex_user_hooks() {
	[[ -f "$1" ]] && command -v jq >/dev/null 2>&1 || return 0
	jq -r --arg script "" "$CODEX_HOOK_JQ"'
    (.hooks.PreToolUse // []) | to_entries[] | .key as $group
    | (.value.matcher // "*") as $matcher
    | .value.hooks // [] | to_entries[] | .key as $handler
    | .value | select(agentkit | not)
    | "\($group):\($handler)\t\(.command // .type | tojson) (matcher \($matcher))"' "$1" 2>/dev/null || true
}

# $2 is codex_user_hooks from before a change to $1.
report_moved_codex_hooks() {
	local file="$1" before="$2" moved line
	[[ -n "$before" ]] || return 0
	moved="$(printf '%s\n' "$before" | grep -Fxv -f <(codex_user_hooks "$file") || true)"
	[[ -n "$moved" ]] || return 0
	echo "[codex] These hooks of yours moved in $file. Codex ties trust to position: trust them again in /hooks."
	while IFS= read -r line; do
		echo "[codex]   ${line#*$'\t'}"
	done <<<"$moved"
}

merge_codex_hooks() {
	local hooks_file="$1"
	local hooks_dir="$2"
	local script="$3"
	local canonical="$REPO_DIR/hooks/codex/hooks.json"

	if ! command -v jq >/dev/null 2>&1; then
		echo "[codex] ERROR: jq is required to merge $script into $hooks_file" >&2
		return 1
	fi
	if [[ ! -f "$canonical" ]]; then
		echo "[codex] ERROR: missing $canonical — cannot wire $script." >&2
		return 1
	fi

	local rendered
	rendered=$(jq --arg token '__AGENTKIT_CODEX_HOOKS_ROOT__' --arg root "$hooks_dir" \
		--arg script "$script" '
    ($root | @sh) as $quoted_root
    | walk(if type == "string" then gsub($token; $quoted_root) else . end)
    | .hooks.PreToolUse |= map(select(any(.hooks[]; .command | endswith("/" + $script))))
  ' "$canonical") || return 1

	mkdir -p "$(dirname "$hooks_file")"
	if ! codex_hooks_usable "$hooks_file"; then
		echo "[codex] ERROR: existing hooks file is malformed: $hooks_file" >&2
		return 1
	fi
	if [[ -f "$hooks_file" ]] && grep -q '[^[:space:]]' "$hooks_file"; then
		# Codex ties its trust in a hook to the hook's position, so entries that
		# are already current stay where they are, and git-police goes ahead of the
		# review gate so that switching the gate never moves it.
		jq --argjson agentkit "$rendered" --arg script "$script" "$CODEX_HOOK_JQ"'
      .hooks = (.hooks // {})
      | if [(.hooks.PreToolUse // [])[] | select(any(.hooks[]?; ours))]
          == $agentkit.hooks.PreToolUse
        then .
        else (.hooks.PreToolUse // []) as $all
          | ($all | without_ours) as $rest
          | (if $script == "git-police.sh"
              then $all | map(any(.hooks[]?; agentkit)) | index(true)
              else null end // ($rest | length)) as $at
          | .hooks.PreToolUse = $rest[:$at] + $agentkit.hooks.PreToolUse + $rest[$at:]
        end
    ' "$hooks_file" >"${hooks_file}.tmp" || { rm -f "${hooks_file}.tmp"; return 1; }
		rewrite_file "${hooks_file}.tmp" "$hooks_file"
		echo "[codex] Updated hooks ($script): $hooks_file"
	elif [[ -f "$hooks_file" ]]; then
		printf '%s\n' "$rendered" >"${hooks_file}.tmp"
		rewrite_file "${hooks_file}.tmp" "$hooks_file"
		echo "[codex] Filled empty hooks file ($script): $hooks_file"
	else
		printf '%s\n' "$rendered" >"$hooks_file"
		echo "[codex] Created hooks ($script): $hooks_file"
	fi
}

# Prints "group:handler" for each entry of $2, the part of Codex's trust key that
# an install can change.
codex_hook_positions() {
	[[ -f "$1" ]] || return 0
	jq -r --arg script "$2" "$CODEX_HOOK_JQ"'
    (.hooks.PreToolUse // []) | to_entries[] | .key as $group
    | .value.hooks // [] | to_entries[] | .key as $handler
    | .value | select(ours) | "\($group):\($handler)"' "$1" 2>/dev/null || true
}

# 0: stripped. 1: nothing of ours there. 2: an entry is there and stays.
unwire_codex_hook() {
	local hooks_file="$1"
	local script="$2"
	[[ -f "$hooks_file" ]] || return 1
	if ! codex_hooks_usable "$hooks_file"; then
		grep -Eq "AGENTKIT_HOOK_TARGET=codex [^\"]*/${script//./\\.}" "$hooks_file" || return 1
		return 2
	fi
	jq -e --arg script "$script" "$CODEX_HOOK_JQ"'
    any((.hooks.PreToolUse // [])[].hooks[]?; ours)' "$hooks_file" >/dev/null 2>&1 || return 1
	jq --arg script "$script" "$CODEX_HOOK_JQ"'
    .hooks.PreToolUse |= without_ours' "$hooks_file" >"${hooks_file}.tmp" ||
		{ rm -f "${hooks_file}.tmp"; return 2; }
	rewrite_file "${hooks_file}.tmp" "$hooks_file" || return 2
}

install_codex_git_police() {
	local codex_dir="$1"
	local hooks_dir="$codex_dir/hooks"
	local lib_file

	if ! command -v jq >/dev/null 2>&1; then
		echo "[codex] WARNING: jq not found — git-police is NOT wired into Codex." >&2
		return 0
	fi

	if ! codex_hooks_usable "$codex_dir/hooks.json"; then
		echo "[codex] WARNING: $codex_dir/hooks.json is malformed and was left untouched." >&2
		echo "[codex]   git-police is NOT active in Codex. Fix the file and run the installer again." >&2
		return 0
	fi

	mkdir -p "$hooks_dir/lib"
	hooks_dir=$(cd "$hooks_dir" && pwd -P)
	for lib_file in "$REPO_DIR"/hooks/claude/lib/*; do
		replace_file "$lib_file" "$hooks_dir/lib/$(basename "$lib_file")"
	done
	replace_file "$REPO_DIR/hooks/claude/git-police.sh" "$hooks_dir/git-police.sh"
	chmod +x "$hooks_dir/git-police.sh"
	local gate_before
	gate_before="$(codex_hook_positions "$codex_dir/hooks.json" review-police.sh)"
	merge_codex_hooks "$codex_dir/hooks.json" "$hooks_dir" git-police.sh
	if [[ -n "$gate_before" &&
		"$gate_before" != "$(codex_hook_positions "$codex_dir/hooks.json" review-police.sh)" ]]; then
		echo "[codex] The review gate moved behind git-police, once. Codex skips it until you trust it again in /hooks."
	fi
	echo "[codex] ACTION NEEDED: Codex skips a new or changed hook until you trust it; codex exec does not say so."
	echo "[codex]   Start codex and open /hooks. Until then git-police does NOT run in Codex."
}

remove_codex_git_police() {
	local codex_dir="$1"
	local hooks_file="$codex_dir/hooks.json"

	if [[ -f "$hooks_file" ]] && ! command -v jq >/dev/null 2>&1; then
		echo "[codex] WARNING: jq missing — leaving git-police installed so hooks.json stays functional." >&2
		return 0
	fi
	local status=0
	unwire_codex_hook "$hooks_file" git-police.sh || status=$?
	if ((status == 2)); then
		echo "[codex] ERROR: could not strip git-police from $hooks_file — leaving the script in place." >&2
		return 1
	fi
	rm -f "$codex_dir/hooks/git-police.sh"
	if ((status == 0)); then
		echo "[codex] Removed git-police hook."
	fi
}

install_codex_review_hooks() {
	local codex_dir="$1"
	local hooks_dir="$codex_dir/hooks"
	local tools_dir="$codex_dir/tools"
	local hook_name source tool_name

	if ! command -v jq >/dev/null 2>&1; then
		echo "[codex] ERROR: jq is required to install the Codex review hook." >&2
		return 1
	fi

	mkdir -p "$hooks_dir/lib" "$tools_dir"
	hooks_dir=$(cd "$hooks_dir" && pwd -P)
	tools_dir=$(cd "$tools_dir" && pwd -P)

	for hook_name in fail-closed-hook.sh review-police.sh; do
		source="$REPO_DIR/hooks/claude/$hook_name"
		if [[ ! -f "$source" ]]; then
			echo "[codex] ERROR: missing review hook: $source" >&2
			return 1
		fi
		replace_file "$source" "$hooks_dir/$hook_name"
		chmod +x "$hooks_dir/$hook_name"
	done
	if [[ ! -f "$REPO_DIR/hooks/claude/lib/hook-input.sh" ]]; then
		echo "[codex] ERROR: missing review hook input helper." >&2
		return 1
	fi
	replace_file "$REPO_DIR/hooks/claude/lib/hook-input.sh" "$hooks_dir/lib/hook-input.sh"
	for tool_name in review-gate review-profile; do
		source="$REPO_DIR/tools/$tool_name"
		if [[ ! -f "$source" ]]; then
			echo "[codex] ERROR: missing review tool: $tool_name" >&2
			return 1
		fi
		replace_file "$source" "$tools_dir/$tool_name"
		chmod +x "$tools_dir/$tool_name"
	done

	merge_codex_hooks "$codex_dir/hooks.json" "$hooks_dir" review-police.sh
	echo "[codex] Review or re-trust the AgentKit hooks with /hooks in a new Codex session."
}

remove_codex_review_hooks() {
	local codex_dir="$1"
	local reason="${2:-adversarial-review kit not selected}"
	local hooks_file="$codex_dir/hooks.json"
	local name removed=false status=0

	# Scripts and their hooks.json entries live and die together; without jq
	# the entries cannot be stripped, so nothing may be deleted.
	if [[ -f "$hooks_file" ]] && ! command -v jq >/dev/null 2>&1; then
		echo "[codex] WARNING: jq missing — leaving review hooks installed so hooks.json stays functional." >&2
		return 0
	fi

	unwire_codex_hook "$hooks_file" review-police.sh || status=$?
	if ((status == 2)); then
		echo "[codex] ERROR: could not strip the review gate from $hooks_file — leaving its scripts in place." >&2
		return 1
	fi
	((status != 0)) || removed=true

	for name in fail-closed-hook.sh review-police.sh; do
		if [[ -e "$codex_dir/hooks/$name" ]]; then
			rm -f "$codex_dir/hooks/$name"
			removed=true
		fi
	done
	for name in review-gate review-profile; do
		if [[ -e "$codex_dir/tools/$name" ]]; then
			rm -f "$codex_dir/tools/$name"
			removed=true
		fi
	done

	if [[ "$removed" == true ]]; then
		echo "[codex] Removed review gate hooks ($reason)."
	fi
}

# ─── Per-Session Resource Shims ──────────────────────────────────────────────

readonly SESSION_RUNTIMES=(claude codex opencode grok muse)

install_session_shims() {
	local shim_dir="$1"
	local tools_dir="$2"
	local created=0

	if [[ ! -x "$tools_dir/agent-session" ]]; then
		echo "[shims] Skipped: agent-session not installed"
		return 0
	fi

	mkdir -p "$shim_dir"

	local runtime real
	for runtime in "${SESSION_RUNTIMES[@]}"; do
		# Without dropping the shim dir, a re-install resolves its own shim.
		real="$(PATH="$(path_without "$shim_dir")" command -v "$runtime" 2>/dev/null || true)"
		if [[ -z "$real" ]]; then
			[[ -L "$shim_dir/$runtime" ]] && rm -f "$shim_dir/$runtime"
			continue
		fi

		ln -sf "$tools_dir/agent-session" "$shim_dir/$runtime"
		echo "[shims] Scoping: $runtime -> $real"
		created=$((created + 1))
	done

	if [[ "$created" -eq 0 ]]; then
		echo "[shims] No supported agent runtimes found on PATH"
	fi
}

# Per-session scopes bound one session; this bounds all of them together. Base
# unit only — operator overrides belong in agent-sessions.slice.d/ drop-ins,
# which systemd layers on top and a re-install will not clobber.
install_session_slice() {
	local unit_dir="$1"
	local unit="$unit_dir/agent-sessions.slice"

	mkdir -p "$unit_dir"
	cat >"$unit" <<-'SLICE'
		# Managed by agentkit install.sh. Override via agent-sessions.slice.d/.
		[Unit]
		Description=Aggregate resource guard for interactive agent CLI sessions

		[Slice]
		CPUQuota=1600%
		MemoryHigh=24G
		MemoryMax=32G
		MemorySwapMax=4G
		TasksMax=24576
	SLICE
	echo "[shims] Aggregate slice: $unit"

	if user_bus_env; then
		systemctl --user daemon-reload || true
		echo "[shims] Reloaded user systemd manager"
	else
		echo "[shims] User systemd manager unavailable; slice applies at next login"
	fi
}

# Terminals spawned by a service manager (code-server, CI) inherit neither of
# these, so the reload silently deferred to next login — leaving the slice
# unapplied exactly when it is needed. Same fix agent-session already makes.
user_bus_env() {
	local runtime_dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
	[[ -e "$runtime_dir/bus" ]] || return 1

	export XDG_RUNTIME_DIR="$runtime_dir"
	export DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime_dir/bus"
	systemctl --user show-environment > /dev/null 2>&1
}

path_without() {
	local drop="$1"
	local entry out=""
	local saved_ifs="$IFS"
	IFS=:
	# shellcheck disable=SC2086
	set -- $PATH
	IFS="$saved_ifs"

	for entry in "$@"; do
		[[ -n "$entry" ]] || continue
		[[ "$entry" == "$drop" ]] && continue
		out="${out:+$out:}$entry"
	done
	printf '%s' "$out"
}

# Markers keep repeated installs idempotent and the block cleanly removable.
login_profile_file() {
	# bash reads exactly one of these for a login shell, in this order.
	local f
	for f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
		[[ -f "$f" ]] && { printf '%s\n' "$f"; return 0; }
	done
	printf '%s\n' "$HOME/.profile"
}

install_shim_path() {
	local shim_dir="$1"
	local rc_file="$2"
	local begin="# >>> agentkit session shims >>>"
	local end="# <<< agentkit session shims <<<"

	# Re-written on every install so an older block is upgraded in place.
	remove_shim_path "$rc_file"

	{
		printf '\n%s\n' "$begin"
		printf '# Runs each agent CLI session in its own systemd scope. Forced to the\n'
		printf '# front: login profiles prepend ~/.local/bin after .bashrc has run, and\n'
		printf '# the real CLI lives there, so "already on PATH" is not enough.\n'
		# $PATH stays unexpanded on purpose: what lands in the rc file has to be
		# read at the reader's shell startup, not resolved to the installer's
		# PATH and frozen there. POSIX sh only, ~/.profile may be read by dash.
		# shellcheck disable=SC2016
		printf 'PATH="%s:$(printf '"'"'%%s'"'"' ":$PATH:" | sed -e '"'"'s#:%s:#:#g'"'"' -e '"'"'s#^:##'"'"' -e '"'"'s#:$##'"'"')"\n' "$shim_dir" "$shim_dir"
		printf 'export PATH\n'
		printf '%s\n' "$end"
	} >>"$rc_file"

	echo "[shims] Added PATH entry to $rc_file"
}

# ─── Codex CLI: Skills as Custom Prompts ─────────────────────────────────────

install_codex_skills() {
	local prompts_dir="$1"
	mkdir -p "$prompts_dir"

	for skill_dir in "$REPO_DIR"/skills/*/; do
		local name target kit
		name="$(basename "$skill_dir")"
		[[ -f "$skill_dir/SKILL.md" ]] || continue
		target="$prompts_dir/$name.md"
		kit="$(skill_kit "$name")"

		if ! kit_selected "$kit"; then
			if [[ -f "$target" || -L "$target" ]]; then
				echo "[codex] Removing prompt (kit '$kit' not selected): $name.md"
				rm -f "$target"
			else
				echo "[codex] Skipping prompt (kit '$kit' — add --with $kit): $name.md"
			fi
			continue
		fi

		if [[ -f "$target" ]]; then
			echo "[codex] Updating prompt: $name.md"
		else
			echo "[codex] Installing prompt: $name.md"
		fi

		# Codex prompts are plain markdown invoked as /<name> — strip the
		# SKILL.md YAML frontmatter, keep the body verbatim.
		awk 'NR==1 && /^---[[:space:]]*$/ {infm=1; next} infm && /^---[[:space:]]*$/ {infm=0; next} !infm {print}' \
			"$skill_dir/SKILL.md" >"$target"
	done
}

# ─── Claude Code: Plugin-Mode Install ────────────────────────────────────────

plugin_is_installed() {
	printf '%s' "$2" |
		jq -e --arg id "$1" '.[] | select(.id == $id and .scope == "user")' >/dev/null
}

claude_plugin_targets() {
	local kit
	for kit in $(declared_kits); do
		# Skills are the whole payload of a kit plugin, so a kit with none
		# publishes none — asking to install it fails the whole run.
		kit_has_skills "$kit" || continue
		kit_selected "$kit" || continue
		printf '%s@agentkit\n' "$(kit_plugin_id "$kit")"
	done
}

ensure_claude_plugin() {
	local id="$1" installed="$2"
	if plugin_is_installed "$id" "$installed"; then
		echo "[claude] Updating plugin: $id"
		if ! claude plugin update "$id"; then
			echo "[claude] ERROR: failed to update $id." >&2
			return 1
		fi
	else
		echo "[claude] Installing plugin: $id"
		if ! claude plugin install "$id"; then
			echo "[claude] ERROR: failed to install $id." >&2
			return 1
		fi
	fi
}

# The plugin id is the one artifact named after the kit, so a rename leaves a
# stale plugin installed under the old id — the only surface where that happens:
# Codex, OpenCode and Grok key everything off instruction and hook filenames.
remove_retired_claude_plugins() {
	local installed="$1" name id
	for name in $RETIRED_KIT_NAMES; do
		kit_name_retired "$name" || continue
		id="$(kit_plugin_id "$name")@agentkit"
		if plugin_is_installed "$id" "$installed"; then
			echo "[claude] Uninstalling retired plugin: $id"
			claude plugin uninstall "$id" || echo "[claude] WARNING: failed to uninstall $id." >&2
		fi
	done
}

remove_deselected_claude_plugins() {
	local installed="$1" kit id
	for kit in $(declared_kits); do
		kit_selected "$kit" && continue
		kit_has_skills "$kit" || continue
		id="$(kit_plugin_id "$kit")@agentkit"
		plugin_is_installed "$id" "$installed" || continue
		echo "[claude] Uninstalling deselected plugin: $id"
		if ! claude plugin uninstall "$id"; then
			echo "[claude] ERROR: failed to uninstall deselected $id." >&2
			return 1
		fi
	done
}

install_claude_plugin() {
	if ! command -v claude &>/dev/null; then
		echo "[claude] WARNING: claude CLI not found — cannot install the plugin."
		return 1
	fi

	echo "[claude] Registering marketplace: $REPO_DIR"
	if ! claude plugin marketplace add "$REPO_DIR" 2>/dev/null; then
		if ! claude plugin marketplace update agentkit; then
			echo "[claude] ERROR: failed to register the agentkit marketplace." >&2
			return 1
		fi
	fi

	if ! command -v jq &>/dev/null; then
		echo "[claude] ERROR: jq is required to inspect the installed plugin state." >&2
		return 1
	fi

	local installed_plugins
	if ! installed_plugins="$(claude plugin list --json)"; then
		echo "[claude] ERROR: could not inspect installed Claude plugins." >&2
		return 1
	fi
	if ! printf '%s' "$installed_plugins" | jq -e 'type == "array"' >/dev/null 2>&1; then
		echo "[claude] ERROR: claude plugin list returned malformed JSON." >&2
		return 1
	fi

	remove_retired_claude_plugins "$installed_plugins"
	remove_deselected_claude_plugins "$installed_plugins" || return 1

	local targets plugin_id
	targets="$(claude_plugin_targets)"
	for plugin_id in $targets; do
		ensure_claude_plugin "$plugin_id" "$installed_plugins" || return 1
	done
	local ready_plugins
	if ! ready_plugins="$(claude plugin list --json)"; then
		echo "[claude] ERROR: could not verify the installed Claude plugin." >&2
		return 1
	fi
	if ! printf '%s' "$ready_plugins" | jq -e 'type == "array"' >/dev/null 2>&1; then
		echo "[claude] ERROR: post-install plugin state was malformed." >&2
		return 1
	fi
	for plugin_id in $targets; do
		if ! printf '%s' "$ready_plugins" | jq -e --arg id "$plugin_id" \
			'.[] | select(.id == $id and .scope == "user" and .enabled == true)' >/dev/null; then
			echo "[claude] ERROR: $plugin_id is not enabled after installation or update." >&2
			return 1
		fi
	done
	local kit
	for kit in $(declared_kits); do
		kit_selected "$kit" && continue
		kit_has_skills "$kit" || continue
		plugin_id="$(kit_plugin_id "$kit")@agentkit"
		if plugin_is_installed "$plugin_id" "$ready_plugins"; then
			echo "[claude] ERROR: deselected $plugin_id remains installed." >&2
			return 1
		fi
	done

	# A leftover manual install would run every hook twice (settings.json +
	# the plugin's hooks.json) — warn loudly, never edit user settings.
	local settings_file="$HOME/.claude/settings.json"
	if [[ -f "$settings_file" ]] && grep -Fq "git-police.sh" "$settings_file"; then
		echo "[claude] WARNING: manually-installed agentkit hooks found in $settings_file."
		echo "[claude] Remove that hooks section to avoid double execution alongside the plugin."
	fi
	local d
	for d in "$REPO_DIR"/skills/*/; do
		if [[ -d "$HOME/.claude/skills/$(basename "$d")" ]]; then
			echo "[claude] NOTE: manually-installed agentkit skills present in ~/.claude/skills/ — remove them in plugin mode to avoid duplicate listings."
			break
		fi
	done

	echo "[claude] Plugin ready — restart Claude Code to load it."
}

# Muse plugins exist only for kits that carry hooks (core always; the
# adversarial-review, brain, and neutron kits). Skills reach Muse through the
# ~/.agents links every install already writes; this is the hooks route.
muse_plugin_targets() {
	local kit
	printf '%s ' "$(kit_plugin_id core)"
	for kit in adversarial-review brain neutron; do
		if kit_selected "$kit"; then
			printf '%s ' "$(kit_plugin_id "$kit")"
		fi
	done
}

muse_plugin_is_installed() {
	printf '%s' "$2" | jq -e --arg id "$1" '.plugins[] | select(.plugin.id == $id)' >/dev/null 2>&1
}

install_muse_plugin() {
	if ! command -v muse &>/dev/null; then
		echo "[muse] WARNING: muse CLI not found — cannot install the Muse plugins."
		return 1
	fi
	if ! command -v jq &>/dev/null; then
		echo "[muse] ERROR: jq is required to inspect the installed Muse plugin state." >&2
		return 1
	fi

	local installed_plugins
	if ! installed_plugins="$(muse plugins list --json)"; then
		echo "[muse] ERROR: could not inspect installed Muse plugins." >&2
		return 1
	fi
	if ! printf '%s' "$installed_plugins" | jq -e '.plugins | type == "array"' >/dev/null 2>&1; then
		echo "[muse] ERROR: muse plugins list returned malformed JSON." >&2
		return 1
	fi

	local targets plugin_id
	targets="$(muse_plugin_targets)"
	# A kit deselected since the last install must stop firing its hooks.
	for plugin_id in agentkit agentkit-adversarial-review agentkit-brain agentkit-neutron; do
		case " $targets " in
		*" $plugin_id "*) continue ;;
		esac
		if muse_plugin_is_installed "$plugin_id" "$installed_plugins"; then
			echo "[muse] Removing deselected plugin: $plugin_id"
			muse plugins remove "$plugin_id" >/dev/null || echo "[muse] WARNING: failed to remove $plugin_id." >&2
		fi
	done

	for plugin_id in $targets; do
		if [[ ! -d "$REPO_DIR/plugins-muse/$plugin_id/.muse-plugin" ]]; then
			echo "[muse] ERROR: $REPO_DIR/plugins-muse/$plugin_id is missing — run scripts/sync-muse-plugin.sh first." >&2
			return 1
		fi
		if muse_plugin_is_installed "$plugin_id" "$installed_plugins"; then
			echo "[muse] Updating plugin: $plugin_id"
			if ! muse plugins update "$plugin_id" >/dev/null; then
				echo "[muse] ERROR: failed to update $plugin_id." >&2
				return 1
			fi
		else
			echo "[muse] Installing plugin: $plugin_id"
			if ! muse plugins install "$REPO_DIR/plugins-muse/$plugin_id" >/dev/null; then
				echo "[muse] ERROR: failed to install $plugin_id." >&2
				return 1
			fi
		fi
		# Approve trusts the current capability definitions. The flag itself
		# is the consent: without --muse-plugin this function never runs.
		if ! muse plugins approve "$plugin_id" >/dev/null; then
			echo "[muse] ERROR: failed to approve $plugin_id." >&2
			return 1
		fi
	done

	if ! installed_plugins="$(muse plugins list --json)"; then
		echo "[muse] ERROR: could not verify the installed Muse plugins." >&2
		return 1
	fi
	for plugin_id in $targets; do
		if ! muse_plugin_is_installed "$plugin_id" "$installed_plugins"; then
			echo "[muse] ERROR: $plugin_id is not installed after installation or update." >&2
			return 1
		fi
	done

	echo "[muse] Plugins ready — restart Muse to load them."
}

# ─── User Config (~/.config/agentkit/) ───────────────────────────────────────

install_config() {
	local config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/agentkit"
	local config_file="$config_dir/config.yaml"
	mkdir -p "$config_dir"

	if [[ -f "$config_file" ]]; then
		echo "[config] Existing config preserved: $config_file"
	else
		cp "$REPO_DIR/config.example.yaml" "$config_file"
		echo "[config] Created default config: $config_file"
		echo "[config] Edit to customize: $config_file"
	fi
}

# ─── Uninstall ───────────────────────────────────────────────────────────────

# Ownership is decided two ways and never inferred: a NAME this checkout ships,
# or a symlink whose target sits inside the shared root. A rules file the
# operator wrote themselves sits beside the managed ones and matches neither.

uninstall_removed() {
	echo "[uninstall] Removed: $1"
}

drop_path() {
	if [[ -e "$1" || -L "$1" ]]; then
		rm -rf "$1"
		uninstall_removed "$1"
	fi
	return 0
}

drop_empty_dir() {
	[[ -d "$1" ]] || return 0
	if rmdir "$1" 2>/dev/null; then
		uninstall_removed "$1"
	fi
	return 0
}

managed_names() {
	local path
	for path in "$@"; do
		[[ -e "$path" ]] || continue
		basename "$path"
	done
	return 0
}

repo_tool_names() {
	managed_names "$REPO_DIR"/tools/*
	# Created by the installer as a compat alias rather than shipped as a file.
	printf '%s\n' agentkit-run
}

repo_hook_names() {
	managed_names "$REPO_DIR"/hooks/claude/*.sh
}

# Removes the modules the plugins import, leaving anything else in there.
drop_plugin_modules() {
	# shellcheck disable=SC2046
	drop_managed_names "$1/agentkit-lib" $(managed_names "$REPO_DIR"/plugins/agentkit-lib/*.ts)
	drop_empty_dir "$1/agentkit-lib"
}

repo_plugin_names() {
	managed_names "$REPO_DIR"/plugins/*.ts
	printf '%s\n' "${DEPRECATED_PLUGINS[@]}"
}

repo_policy_names() {
	managed_names "$REPO_DIR"/policies/codex/*.rules
}

repo_rule_names() {
	managed_names "$REPO_DIR"/rules/*.md
}

repo_instruction_names() {
	managed_names "$REPO_DIR"/instructions/*.md
}

repo_skill_names() {
	local dir
	for dir in "$REPO_DIR"/skills/*/; do
		[[ -d "$dir" ]] || continue
		basename "$dir"
	done
	return 0
}

drop_managed_names() {
	local dir="$1"
	shift
	local name
	[[ -d "$dir" ]] || return 0
	for name in "$@"; do
		drop_path "$dir/$name"
	done
	return 0
}

drop_shared_root_links() {
	local dir="$1"
	[[ -d "$dir" ]] || return 0
	local entry target
	for entry in "$dir"/*; do
		[[ -L "$entry" ]] || continue
		target="$(readlink "$entry")"
		case "$target" in
		"$AGENTKIT_HOME"/*) ;;
		*) continue ;;
		esac
		rm -f "$entry"
		uninstall_removed "$entry"
	done
	return 0
}

# A real directory where a link into the shared root belongs has no agentkit
# provenance — it may be the operator's own fork of a skill, so it is reported
# rather than deleted. Mirrors what the installer does in the same situation.
warn_unmanaged_leftovers() {
	local dir="$1"
	shift
	[[ -d "$dir" ]] || return 0
	local name
	for name in "$@"; do
		if [[ -e "$dir/$name" && ! -L "$dir/$name" ]]; then
			echo "[uninstall] WARNING: leaving $dir/$name — not installed as a link into $AGENTKIT_HOME." >&2
		fi
	done
	return 0
}

# Entries are identified by the hook script they run, so hooks another toolkit
# wired into the same file survive.
remove_claude_settings_hooks() {
	local settings_file="$1"
	[[ -f "$settings_file" ]] || return 0
	if ! command -v jq >/dev/null 2>&1; then
		echo "[uninstall] WARNING: jq missing — agentkit hooks left in $settings_file" >&2
		return 0
	fi

	local names_json tmp="${settings_file}.tmp"
	names_json="$(repo_hook_names | jq -R . | jq -s .)"
	if ! jq --argjson names "$names_json" '
    if ((.hooks // null) | type) == "object" then
      .hooks = (.hooks | with_entries(
        .value |= (map(
          .hooks = ((.hooks // []) | map(select(
            (.command // "") as $c
            | (any($names[]; . as $n | $c | contains($n))) | not
          )))
        ) | map(select((.hooks | length) > 0)))
      ) | with_entries(select((.value | length) > 0)))
      | if (.hooks | length) == 0 then del(.hooks) else . end
    else . end
  ' "$settings_file" >"$tmp"; then
		rm -f "$tmp"
		echo "[uninstall] WARNING: could not parse $settings_file — left unchanged." >&2
		return 0
	fi
	rewrite_file "$tmp" "$settings_file"
	echo "[uninstall] Stripped agentkit hooks: $settings_file"

	# What is left holds nothing at all, so it cannot be holding user content.
	if [[ ! -L "$settings_file" ]] && jq -e '. == {}' "$settings_file" >/dev/null 2>&1; then
		drop_path "$settings_file"
	fi
	return 0
}

remove_codex_developer_instructions() {
	local config_file="$1"
	local instructions_dir="$2"
	[[ -f "$config_file" ]] || return 0
	grep -Eq '^[[:space:]]*developer_instructions[[:space:]]*=' "$config_file" || return 0
	if ! codex_has_managed_prompt "$config_file" "$instructions_dir"; then
		echo "[uninstall] WARNING: developer_instructions in $config_file is not agentkit's; left in place." >&2
		return 0
	fi

	local tmp="${config_file}.tmp"
	awk '
		BEGIN { in_section = 0; skip_multiline = 0 }
		skip_multiline && /^[[:space:]]*"""[[:space:]]*$/ {
			skip_multiline = 0
			next
		}
		skip_multiline { next }
		/^[[:space:]]*\[/ { in_section = 1; print; next }
		!in_section && /^[[:space:]]*developer_instructions[[:space:]]*=/ {
			if ($0 ~ /"""[[:space:]]*$/ && $0 !~ /^[[:space:]]*developer_instructions[[:space:]]*=[[:space:]]*""".*"""[[:space:]]*$/) {
				skip_multiline = 1
			}
			next
		}
		{ print }
	' "$config_file" >"$tmp"
	rewrite_file "$tmp" "$config_file"
	echo "[uninstall] Removed developer_instructions: $config_file"
	return 0
}

remove_shim_path() {
	local rc_file="$1"
	local begin="# >>> agentkit session shims >>>"
	local end="# <<< agentkit session shims <<<"

	[[ -f "$rc_file" ]] || return 0
	grep -Fq "$begin" "$rc_file" || return 0

	local tmp="${rc_file}.tmp"
	# Blank lines are buffered rather than printed so the separator the
	# installer wrote before its block goes with the block, while blank lines
	# the operator put there survive a write/remove cycle.
	awk -v start="$begin" -v end="$end" '
		$0 == start { if (blank > 0) blank-- ; skip = 1; next }
		skip && $0 == end { skip = 0; next }
		skip { next }
		/^[[:space:]]*$/ { blank++; next }
		{ while (blank > 0) { print ""; blank-- } ; print }
		END { while (blank > 0) { print ""; blank-- } }
	' "$rc_file" >"$tmp"
	rewrite_file "$tmp" "$rc_file"
	echo "[uninstall] Removed session shim PATH block: $rc_file"
	return 0
}

uninstall_session_scoping() {
	local shim_dir="$1"
	local unit_dir="$2"
	local unit="$unit_dir/agent-sessions.slice"
	local runtime target had_unit=false

	for runtime in "${SESSION_RUNTIMES[@]}"; do
		[[ -L "$shim_dir/$runtime" ]] || continue
		target="$(readlink "$shim_dir/$runtime")"
		case "$target" in
		*/agent-session) drop_path "$shim_dir/$runtime" ;;
		esac
	done
	drop_empty_dir "$shim_dir"
	drop_empty_dir "$(dirname "$shim_dir")"

	if [[ -f "$unit" ]]; then
		had_unit=true
		drop_path "$unit"
	fi
	remove_shim_path "$HOME/.bashrc"
	remove_shim_path "$(login_profile_file)"

	# Only worth a reload when a unit actually went away, and only where a user
	# manager is reachable — a service-spawned terminal has neither.
	if [[ "$had_unit" == true ]] && user_bus_env; then
		systemctl --user daemon-reload || true
		echo "[uninstall] Reloaded user systemd manager"
	fi
	return 0
}

uninstall_claude_hooks_dir() {
	local dir="$1"
	[[ -d "$dir" ]] || return 0

	local name lib_file
	for name in $(repo_hook_names); do
		drop_path "$dir/$name"
	done

	# Globally lib/ is a directory symlink into canon; in a project install it is
	# a real directory other toolkits also drop helpers into, so only agentkit's
	# files leave and the directory goes only if nothing else is left.
	if [[ -L "$dir/lib" ]]; then
		drop_path "$dir/lib"
	elif [[ -d "$dir/lib" ]]; then
		for lib_file in "$REPO_DIR"/hooks/claude/lib/*; do
			[[ -f "$lib_file" ]] || continue
			drop_path "$dir/lib/$(basename "$lib_file")"
		done
		drop_empty_dir "$dir/lib"
	fi
	drop_empty_dir "$dir"
	return 0
}

uninstall_codex() {
	local codex_dir="$1"
	local with_prompts="$2"
	local name

	local user_hooks
	user_hooks="$(codex_user_hooks "$codex_dir/hooks.json")"
	remove_codex_review_hooks "$codex_dir" "uninstall" || CODEX_LEFTOVERS=true
	remove_codex_git_police "$codex_dir" || CODEX_LEFTOVERS=true
	report_moved_codex_hooks "$codex_dir/hooks.json" "$user_hooks"
	# The lib files serve both hooks, so they leave only once both have.
	if [[ ! -e "$codex_dir/hooks/git-police.sh" && ! -e "$codex_dir/hooks/review-police.sh" ]]; then
		for name in "$REPO_DIR"/hooks/claude/lib/*; do
			rm -f "$codex_dir/hooks/lib/$(basename "$name")"
		done
	fi
	drop_empty_dir "$codex_dir/hooks/lib"
	drop_empty_dir "$codex_dir/hooks"
	drop_empty_dir "$codex_dir/tools"

	local hooks_file="$codex_dir/hooks.json"
	# Left behind by the strip above with every entry gone; the installer
	# created the file, so an empty shell of it is ours to take away.
	if [[ -f "$hooks_file" && ! -L "$hooks_file" ]] && command -v jq >/dev/null 2>&1; then
		if jq -e '((.hooks // {}) | to_entries | map(.value) | flatten | length) == 0' \
			"$hooks_file" >/dev/null 2>&1; then
			drop_path "$hooks_file"
		fi
	fi

	for name in $(repo_policy_names); do
		drop_path "$codex_dir/rules/$name"
	done
	drop_empty_dir "$codex_dir/rules"

	if [[ "$with_prompts" == true ]]; then
		for name in $(repo_skill_names); do
			drop_path "$codex_dir/prompts/$name.md"
		done
		drop_empty_dir "$codex_dir/prompts"
	fi
	drop_empty_dir "$codex_dir"
	return 0
}

uninstall_global_prompts() {
	local instructions_dir="$1"
	local name title
	for name in $(repo_instruction_names); do
		title=""
		[[ -f "$REPO_DIR/instructions/$name" ]] && title="$(prompt_title "$REPO_DIR/instructions/$name")"
		remove_claude_prompt "$name" "$title"
		remove_opencode_prompt "$instructions_dir/$name"
	done

	local claude_file="$HOME/.claude/CLAUDE.md"
	# The installer creates this file from a prompt when none exists; nothing
	# but whitespace is left of it then, and that is not user content.
	if [[ -f "$claude_file" && -z "$(tr -d '[:space:]' <"$claude_file")" ]]; then
		drop_path "$claude_file"
	fi
	return 0
}

uninstall_claude_plugins() {
	if ! command -v claude >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
		echo "[uninstall] WARNING: claude and jq are needed to remove the Claude plugins." >&2
		return 0
	fi
	local installed kit id
	installed="$(claude plugin list --json 2>/dev/null)" || installed=""
	printf '%s' "$installed" | jq -e 'type == "array"' >/dev/null 2>&1 || installed="[]"

	for kit in $(declared_kits) $RETIRED_KIT_NAMES; do
		id="$(kit_plugin_id "$kit")@agentkit"
		if plugin_is_installed "$id" "$installed"; then
			echo "[uninstall] Uninstalling plugin: $id"
			claude plugin uninstall "$id" || echo "[uninstall] WARNING: failed to uninstall $id." >&2
		fi
	done
	if claude plugin marketplace remove agentkit >/dev/null 2>&1; then
		echo "[uninstall] Removed marketplace: agentkit"
	else
		echo "[uninstall] WARNING: failed to remove marketplace agentkit." >&2
	fi
	return 0
}

uninstall_muse_plugins() {
	if ! command -v muse >/dev/null 2>&1 || ! command -v jq >/dev/null 2>&1; then
		echo "[uninstall] WARNING: muse and jq are needed to remove the Muse plugins." >&2
		return 0
	fi
	local installed plugin_id
	installed="$(muse plugins list --json 2>/dev/null)" || installed=""
	printf '%s' "$installed" | jq -e '.plugins | type == "array"' >/dev/null 2>&1 || installed='{"plugins":[]}'

	for plugin_id in agentkit agentkit-adversarial-review agentkit-brain agentkit-neutron; do
		if muse_plugin_is_installed "$plugin_id" "$installed"; then
			echo "[uninstall] Uninstalling Muse plugin: $plugin_id"
			muse plugins remove "$plugin_id" || echo "[uninstall] WARNING: failed to remove Muse plugin $plugin_id." >&2
		fi
	done
	return 0
}

uninstall_global() {
	echo "Uninstalling agentkit globally"
	echo "Shared root: $AGENTKIT_HOME"
	echo ""

	local codex_root="${CODEX_HOME:-$HOME/.codex}"
	local instructions_canon="$AGENTKIT_HOME/instructions"
	local config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/agentkit"
	local shim_dir="${XDG_DATA_HOME:-$HOME/.local/share}/agentkit/shims"
	local name client

	# Config edits first: identifying the managed Codex prompt reads the
	# instruction files, which the shared-root removal below takes away.
	echo "--- Managed config edits ---"
	remove_codex_developer_instructions "$codex_root/config.toml" "$instructions_canon"
	uninstall_global_prompts "$instructions_canon"
	remove_claude_settings_hooks "$HOME/.claude/settings.json"
	echo ""

	echo "--- Per-session resource scoping ---"
	uninstall_session_scoping "$shim_dir" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
	echo ""

	echo "--- Client links ---"
	for client in "$HOME/.agents/skills" "$HOME/.agents/rules" "$HOME/.agents/instructions" \
		"$HOME/.claude/skills" "$HOME/.claude/rules" "$HOME/.claude/tools" \
		"$HOME/.grok/skills" "$HOME/.grok/rules"; do
		drop_shared_root_links "$client"
	done
	# shellcheck disable=SC2046 # names are filenames from this checkout, never globbed paths
	warn_unmanaged_leftovers "$HOME/.claude/skills" $(repo_skill_names)
	# shellcheck disable=SC2046
	warn_unmanaged_leftovers "$HOME/.agents/skills" $(repo_skill_names)
	# shellcheck disable=SC2046
	warn_unmanaged_leftovers "$HOME/.grok/skills" $(repo_skill_names)
	echo ""

	echo "--- Claude Code ---"
	uninstall_claude_hooks_dir "$HOME/.claude/hooks"
	# Older installs put real tool copies here instead of links into canon.
	# shellcheck disable=SC2046
	drop_managed_names "$HOME/.claude/tools" $(repo_tool_names)
	drop_empty_dir "$HOME/.claude/tools"
	if [[ "$CLAUDE_PLUGIN" == true ]]; then
		uninstall_claude_plugins
	fi
	echo ""

	echo "--- Muse Code ---"
	if [[ "$MUSE_PLUGIN" == true ]]; then
		uninstall_muse_plugins
	fi
	echo ""

	echo "--- OpenCode ---"
	# shellcheck disable=SC2046
	drop_managed_names "$HOME/.config/opencode/plugins" $(repo_plugin_names)
	drop_plugin_modules "$HOME/.config/opencode/plugins"
	drop_empty_dir "$HOME/.config/opencode/plugins"
	echo ""

	echo "--- Codex CLI ---"
	uninstall_codex "$codex_root" true
	echo ""

	echo "--- PATH tools ---"
	# shellcheck disable=SC2046
	drop_managed_names "$HOME/.local/bin" $(repo_tool_names)
	echo ""

	echo "--- Shared root ---"
	for name in skills rules instructions hooks tools; do
		drop_path "$AGENTKIT_HOME/$name"
	done
	# kits and its retired name record the selection; version stamps the build.
	for name in kits groups version; do
		drop_path "$AGENTKIT_HOME/$name"
	done
	drop_empty_dir "$AGENTKIT_HOME"
	echo ""

	if [[ "$PURGE_CONFIG" == true ]]; then
		drop_path "$config_dir/config.yaml"
		drop_empty_dir "$config_dir"
	elif [[ -f "$config_dir/config.yaml" ]]; then
		echo "[uninstall] Kept your config: $config_dir/config.yaml (--purge-config removes it)"
	fi

	echo ""
	echo "Done. Anything not written by the installer was left alone:"
	echo "  your own skills, rules, prompts, tools and hook entries"
	echo "  Codex rules files this checkout does not ship"
	echo "  ${config_dir}/config.yaml unless --purge-config was passed"
	return 0
}

uninstall_project() {
	local target_dir="$1"
	target_dir="$(cd "$target_dir" && pwd)"
	echo "Uninstalling agentkit from: $target_dir"
	echo ""

	local name

	echo "--- Skills and rules ---"
	# shellcheck disable=SC2046
	drop_managed_names "$target_dir/.opencode/skills" $(repo_skill_names)
	drop_empty_dir "$target_dir/.opencode/skills"
	# shellcheck disable=SC2046
	drop_managed_names "$target_dir/.opencode/rules" $(repo_rule_names)
	drop_empty_dir "$target_dir/.opencode/rules"
	# shellcheck disable=SC2046
	drop_managed_names "$target_dir/.claude/skills" $(repo_skill_names)
	drop_empty_dir "$target_dir/.claude/skills"
	echo ""

	echo "--- OpenCode ---"
	# shellcheck disable=SC2046
	drop_managed_names "$target_dir/.opencode/plugins" $(repo_plugin_names)
	drop_plugin_modules "$target_dir/.opencode/plugins"
	drop_empty_dir "$target_dir/.opencode/plugins"
	drop_empty_dir "$target_dir/.opencode"
	echo ""

	echo "--- Claude Code ---"
	uninstall_claude_hooks_dir "$target_dir/.claude/hooks"
	# shellcheck disable=SC2046
	drop_managed_names "$target_dir/.claude/tools" $(repo_tool_names)
	drop_empty_dir "$target_dir/.claude/tools"
	remove_claude_settings_hooks "$target_dir/.claude/settings.json"
	drop_empty_dir "$target_dir/.claude"
	echo ""

	echo "--- Codex CLI ---"
	uninstall_codex "$target_dir/.codex" false
	echo ""

	echo "Done. A project install writes no global config, so nothing outside"
	echo "$target_dir was touched."
	return 0
}

if [[ "$UNINSTALL" == true ]]; then
	if [[ "$GLOBAL" == true ]]; then
		uninstall_global
	else
		uninstall_project "${TARGET_DIR:-.}"
	fi
	if [[ "$CODEX_LEFTOVERS" == true ]]; then
		echo "Uninstall incomplete: see the [codex] errors above." >&2
		exit 1
	fi
	exit 0
fi

# ─── Main: Global Install ────────────────────────────────────────────────────

if [[ "$GLOBAL" == true ]]; then
	echo "Installing agentkit globally (all tools)"
	echo "Shared root: $AGENTKIT_HOME"
	echo ""

	# ── Config ──
	echo "--- Config ---"
	install_config
	write_persisted_kits
	echo "[kits] Selected: $SELECTED_KITS ($KITS_STATE_FILE)"
	write_version_stamp
	echo ""

	# ── Shared content root (single copy) ──
	SKILLS_CANON="$AGENTKIT_HOME/skills"
	RULES_CANON="$AGENTKIT_HOME/rules"
	HOOKS_CANON="$AGENTKIT_HOME/hooks"
	TOOLS_CANON="$AGENTKIT_HOME/tools"
	INSTRUCTIONS_CANON="$AGENTKIT_HOME/instructions"

	echo "--- Skills (SKILL.md → $SKILLS_CANON) ---"
	install_skills "$SKILLS_CANON"
	echo ""

	echo "--- Rules → $RULES_CANON ---"
	install_rules "$RULES_CANON"
	echo ""

	echo "--- Global agent prompt → $INSTRUCTIONS_CANON ---"
	install_global_agent_prompt "$INSTRUCTIONS_CANON"
	echo ""

	# Client skill/rule adapters — per-name symlinks only (leave OMC / Grok
	# builtins sitting next to them).
	echo "--- Client skill links ---"
	link_children "$SKILLS_CANON" \
		"$HOME/.agents/skills" \
		"$HOME/.claude/skills" \
		"$HOME/.grok/skills"
	prune_dangling_links "$HOME/.agents/skills"
	prune_dangling_links "$HOME/.claude/skills"
	prune_dangling_links "$HOME/.grok/skills"
	# A real directory under a client skills dir has no agentkit provenance —
	# it may be the user's own fork, so removal only gets a loud warning.
	for skill_dir in "$REPO_DIR"/skills/*/; do
		skill_name="$(basename "$skill_dir")"
		skill_kit_name="$(skill_kit "$skill_name")"
		if ! kit_selected "$skill_kit_name"; then
			for client_skills in "$HOME/.agents/skills" "$HOME/.claude/skills" "$HOME/.grok/skills"; do
				if [[ -e "$client_skills/$skill_name" && ! -L "$client_skills/$skill_name" ]]; then
					echo "[skills] WARNING: leaving $client_skills/$skill_name in place (not installed by this installer); remove it manually if unwanted." >&2
				fi
			done
		fi
	done
	echo ""

	echo "--- Client rule links ---"
	link_children "$RULES_CANON" \
		"$HOME/.agents/rules" \
		"$HOME/.claude/rules" \
		"$HOME/.grok/rules"
	echo ""

	# ── Claude Code ──
	CLAUDE_HOOKS="$HOME/.claude/hooks"
	CLAUDE_TOOLS="$HOME/.claude/tools"
	PATH_TOOLS="$HOME/.local/bin"
	CLAUDE_SKILLS="$HOME/.claude/skills"
	CLAUDE_SETTINGS="$HOME/.claude/settings.json"
	if [[ "$CLAUDE_PLUGIN" == true ]]; then
		install_claude_plugin
		CLAUDE_MODE="plugin (one per selected kit: $SELECTED_KITS)"
		echo ""
	else
		CLAUDE_MODE="manual (hooks via $CLAUDE_HOOKS → $HOOKS_CANON, settings $CLAUDE_SETTINGS)"
		echo "--- Claude Code (bash hooks, shared root) ---"
		install_claude_hooks "$CLAUDE_HOOKS" "$CLAUDE_SETTINGS" "$HOOKS_CANON"
		echo ""
	fi

	# ── Muse Code ──
	if [[ "$MUSE_PLUGIN" == true ]]; then
		echo "--- Muse Code (plugins) ---"
		install_muse_plugin
		MUSE_MODE="plugin (one per selected hook kit: $SELECTED_KITS)"
		echo ""
	else
		MUSE_MODE="advisory only (skills/rules via ~/.agents links; pass --muse-plugin for hooks)"
	fi

	# ── OpenCode ── (after Claude, so the hooks it would duplicate are wired)
	OPENCODE_PLUGINS="$HOME/.config/opencode/plugins"
	echo "--- OpenCode (TypeScript plugins) ---"
	if opencode_runs_claude_hooks; then
		install_opencode_plugins "$OPENCODE_PLUGINS" "$CLAUDE_SETTINGS"
	else
		install_opencode_plugins "$OPENCODE_PLUGINS"
	fi
	echo ""

	echo "--- Standalone tools ---"
	install_tools "$PATH_TOOLS"
	install_tools "$TOOLS_CANON"
	# Claude tools dir: per-tool symlinks into the shared tools root (not a
	# second full copy). Keep ~/.local/bin as real files for PATH.
	link_children "$TOOLS_CANON" "$CLAUDE_TOOLS"
	reconcile_tool_links "$CLAUDE_TOOLS"
	prune_dangling_links "$CLAUDE_TOOLS"
	echo ""

	# ── Per-session resource scoping ──
	SESSION_SHIMS="${XDG_DATA_HOME:-$HOME/.local/share}/agentkit/shims"
	if [[ "$SESSION_SCOPE" == true ]]; then
		echo "--- Per-session resource scoping ---"
		install_session_shims "$SESSION_SHIMS" "$PATH_TOOLS"
		install_session_slice "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
		install_shim_path "$SESSION_SHIMS" "$HOME/.bashrc"
		LOGIN_PROFILE="$(login_profile_file)"
		[[ "$LOGIN_PROFILE" != "$HOME/.bashrc" ]] && install_shim_path "$SESSION_SHIMS" "$LOGIN_PROFILE"
		echo ""
	fi

	# ── Codex CLI ──
	CODEX_ROOT="${CODEX_HOME:-$HOME/.codex}"
	CODEX_RULES="$CODEX_ROOT/rules"
	CODEX_PROMPTS="$CODEX_ROOT/prompts"
	CODEX_USER_HOOKS="$(codex_user_hooks "$CODEX_ROOT/hooks.json")"
	echo "--- Codex CLI (git-police hook) ---"
	install_codex_git_police "$CODEX_ROOT"
	echo ""
	echo "--- Codex CLI (review gate hook) ---"
	if kit_selected adversarial-review; then
		install_codex_review_hooks "$CODEX_ROOT"
	else
		remove_codex_review_hooks "$CODEX_ROOT" || true
	fi
	report_moved_codex_hooks "$CODEX_ROOT/hooks.json" "$CODEX_USER_HOOKS"
	echo ""
	echo "--- Codex CLI (Starlark policies) ---"
	install_codex_policies "$CODEX_RULES"
	echo ""
	echo "--- Codex CLI (skills as prompts) ---"
	install_codex_skills "$CODEX_PROMPTS"
	echo ""

	# ── Summary ──
	echo "Done. Installed globally for all tools:"
	echo ""
	echo "  Shared root:     $AGENTKIT_HOME/{skills,rules,instructions,hooks,tools}"
	echo "  Skill kits:    $SELECTED_KITS"
	echo "  Config:          ${XDG_CONFIG_HOME:-$HOME/.config}/agentkit/config.yaml"
	echo "  Prompts:         $INSTRUCTIONS_CANON/*.md"
	echo "  Skills links:    ~/.agents/skills, ~/.claude/skills, ~/.grok/skills"
	echo "  Rules links:     ~/.agents/rules, ~/.claude/rules, ~/.grok/rules"
	echo "  OpenCode:        $OPENCODE_PLUGINS/ (auto-loaded)"
	echo "  Claude Code:     $CLAUDE_MODE"
	echo "  Muse Code:       $MUSE_MODE"
	echo "  Grok CLI:        skills+rules links; instructions in ~/.grok/rules/"
	echo "  PATH tools:      $PATH_TOOLS/"
	[[ "$SESSION_SCOPE" == true ]] && echo "  Session shims:   $SESSION_SHIMS/ (prepended to PATH in ~/.bashrc)"
	echo "  Claude tools:    $CLAUDE_TOOLS/ → $TOOLS_CANON/"
	echo "  Codex CLI:       $CODEX_RULES/ (policies), $CODEX_PROMPTS/ (prompts), $CODEX_ROOT/hooks.json"

# ─── Main: Project Install ───────────────────────────────────────────────────

else
	TARGET_DIR="${TARGET_DIR:-.}"
	TARGET_DIR="$(cd "$TARGET_DIR" && pwd)"

	echo "Installing agentkit into: $TARGET_DIR"
	echo ""

	# ── Skills (shared) ──
	SKILLS_DEST="$TARGET_DIR/.opencode/skills"
	echo "--- Skills (SKILL.md) ---"
	install_skills "$SKILLS_DEST"
	echo ""

	# ── Rules (shared) ──
	RULES_DEST="$TARGET_DIR/.opencode/rules"
	echo "--- Rules (auto-loaded by glob) ---"
	install_rules "$RULES_DEST"
	echo ""

	# ── OpenCode ──
	OPENCODE_PLUGINS="$TARGET_DIR/.opencode/plugins"
	echo "--- OpenCode (TypeScript plugins) ---"
	install_opencode_plugins "$OPENCODE_PLUGINS"
	echo ""

	# ── Claude Code ──
	CLAUDE_HOOKS="$TARGET_DIR/.claude/hooks"
	CLAUDE_TOOLS="$TARGET_DIR/.claude/tools"
	CLAUDE_SKILLS="$TARGET_DIR/.claude/skills"
	CLAUDE_SETTINGS="$TARGET_DIR/.claude/settings.json"
	echo "--- Claude Code (bash hooks) ---"
	install_claude_hooks "$CLAUDE_HOOKS" "$CLAUDE_SETTINGS"
	echo ""
	echo "--- Claude Code (skills) ---"
	install_skills "$CLAUDE_SKILLS"
	echo ""
	echo "--- Standalone tools ---"
	install_tools "$CLAUDE_TOOLS"
	echo ""

	# ── Codex CLI ──
	CODEX_ROOT="$TARGET_DIR/.codex"
	CODEX_RULES="$CODEX_ROOT/rules"
	CODEX_USER_HOOKS="$(codex_user_hooks "$CODEX_ROOT/hooks.json")"
	echo "--- Codex CLI (git-police hook) ---"
	install_codex_git_police "$CODEX_ROOT"
	echo ""
	echo "--- Codex CLI (review gate hook) ---"
	if kit_selected adversarial-review; then
		install_codex_review_hooks "$CODEX_ROOT"
	else
		remove_codex_review_hooks "$CODEX_ROOT" || true
	fi
	report_moved_codex_hooks "$CODEX_ROOT/hooks.json" "$CODEX_USER_HOOKS"
	echo ""
	echo "--- Codex CLI (Starlark policies) ---"
	install_codex_policies "$CODEX_RULES"
	echo ""

	# ── Summary ──
	echo "Done. Installed into $TARGET_DIR for all tools:"
	echo ""
	echo "  Skills:      $SKILLS_DEST/ (OpenCode), $CLAUDE_SKILLS/ (Claude Code)"
	echo "  Skill kits: $SELECTED_KITS"
	echo "  Rules:       $RULES_DEST/"
	echo "  OpenCode:    $OPENCODE_PLUGINS/"
	echo "  Claude Code: $CLAUDE_HOOKS/ (hooks in $CLAUDE_SETTINGS)"
	echo "  Tools:       $CLAUDE_TOOLS/"
	echo "  Codex CLI:   $CODEX_RULES/, $CODEX_ROOT/hooks.json"
	echo ""
	echo "Verify with:"
	echo "  ls $SKILLS_DEST/"
	echo "  ls $CLAUDE_SKILLS/"
	echo "  ls $OPENCODE_PLUGINS/"
	echo "  ls $CLAUDE_HOOKS/"
	echo "  ls $CLAUDE_TOOLS/"
	echo "  ls $CODEX_RULES/"
fi
