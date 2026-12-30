#!/usr/bin/env bash
# One-way sync: hooks/claude sources -> the Muse plugins (plugins-muse/agentkit*).
# hooks/claude/settings.json is the canonical wiring (the same source
# scripts/sync-cc-plugin.sh consumes). Muse plugin hooks key on `event` alone —
# the validator rejects a `matcher` field — so the matcher is dropped and the
# scripts self-filter through lib/hook-input.sh tool families, the way the
# OpenCode plugins already do. Each hook ID gets a generated launcher
# (hooks/launchers/<id>.sh) because Muse forbids two hook IDs sharing one
# source path, and a launcher beside its canonical script would shadow it;
# the launcher execs the canonical script sitting beside it, which also keeps
# the fail-closed inner script resolvable from any session cwd. Run after
# changing hooks/claude and commit the result — the plugin trees must never be
# edited directly.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SETTINGS="$REPO_DIR/hooks/claude/settings.json"

# shellcheck source=../lib/skill-kits.sh
source "$REPO_DIR/lib/skill-kits.sh"
validate_skill_kits || exit 1

if ! command -v jq >/dev/null 2>&1; then
	echo "[sync-muse] ERROR: jq is required to generate Muse plugin manifests." >&2
	exit 1
fi

# Kit assignment mirrors scripts/sync-cc-plugin.sh exactly: a hook script
# belongs to exactly one plugin, by the same lists the Claude sync uses.
review_hook_script() {
	case "$(basename "$1")" in
	review-police.sh | fail-closed-hook.sh) return 0 ;;
	esac
	return 1
}
brain_hook_script() {
	case "$(basename "$1")" in
	memory-inject.sh | memory-index.sh) return 0 ;;
	esac
	return 1
}
neutron_hook_script() {
	case "$(basename "$1")" in
	dispatch-police.sh) return 0 ;;
	esac
	return 1
}
kit_for_script() {
	if review_hook_script "$1"; then
		printf '%s' adversarial-review
	elif brain_hook_script "$1"; then
		printf '%s' brain
	elif neutron_hook_script "$1"; then
		printf '%s' neutron
	else
		printf '%s' core
	fi
}

plugin_dir_for() {
	printf '%s/plugins-muse/%s' "$REPO_DIR" "$(kit_plugin_id "$1")"
}

display_name_for() {
	case "$1" in
	core) printf 'Agentkit' ;;
	adversarial-review) printf 'Agentkit Adversarial Review' ;;
	brain) printf 'Agentkit Brain' ;;
	neutron) printf 'Agentkit Neutron' ;;
	*) printf 'Agentkit %s' "$1" ;;
	esac
}

slugify() {
	# ".*[Mm]erge.*" (the merge-tool matcher) slugs to "merge", not "mm-erge":
	# drop the regex anchors and collapse a two-letter character class to one.
	printf '%s' "$1" | sed -E 's/^\.\*//; s/\.\*$//; s/\[([A-Za-z])[A-Za-z]\]/\1/g' | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//'
}

VERSION="$(jq -r .version "$REPO_DIR/plugins-cc/agentkit/.claude-plugin/plugin.json")"

# Flatten the canonical wiring once: event, matcher, timeout (s), async,
# statusMessage, command. Fields are joined on \x1f, not TSV: tab is IFS
# whitespace, so bash read would collapse the empty matcher/status fields
# and shift every later field left. The contract fails loudly below on any
# command string shape it cannot translate token-by-token.
rows="$(jq -r '
	.hooks | to_entries[] | .key as $event | .value[] |
	(.matcher // "") as $matcher | .hooks[] |
	[$event, $matcher, (.timeout // 10), ((.async // false) | tostring), (.statusMessage // ""), .command] | join("\u001f")
' "$SETTINGS")"

for kit in core adversarial-review brain neutron; do
	if [[ "$kit" != core ]] && ! kit_declared "$kit"; then
		continue
	fi
	dir="$(plugin_dir_for "$kit")"
	hooks_dir="$dir/hooks"
	rm -rf "$hooks_dir" "$dir/tools"
	mkdir -p "$hooks_dir/lib" "$hooks_dir/launchers" "$dir/.muse-plugin"

	for hook in "$REPO_DIR"/hooks/claude/*.sh; do
		if [[ "$(kit_for_script "$hook")" == "$kit" ]]; then
			cp "$hook" "$hooks_dir/$(basename "$hook")"
			chmod +x "$hooks_dir/$(basename "$hook")"
		fi
	done
	cp -a "$REPO_DIR"/hooks/claude/lib/. "$hooks_dir/lib/"

	# Portable tools the hooks resolve beside themselves (plan-gate,
	# review-gate, wiki-editor, bounded-run), mirroring the
	# sync-cc-plugin.sh allowlist. Muse plugins have no tools capability;
	# the files ride along in the package because hooks invoke them by path
	# ($HOOK_DIR/../tools/<name>, $CLAUDE_PLUGIN_ROOT/tools/<name>).
	case "$kit" in
	core) kit_tools="agentkit-check agentkit-delivery bounded-run plan-gate wait-for wiki-editor wip" ;;
	adversarial-review) kit_tools="review-gate review-profile" ;;
	*) kit_tools="" ;;
	esac
	if [[ -n "$kit_tools" ]]; then
		mkdir -p "$dir/tools"
		for tool in $kit_tools; do
			cp "$REPO_DIR/tools/$tool" "$dir/tools/$tool"
			chmod +x "$dir/tools/$tool"
		done
	fi

	hooks_json='[]'
	batch=()
	batch_timeout=0
	declare -A seen_id=()
	count=0
	while IFS=$'\x1f' read -r event matcher timeout async status command; do
		[[ -n "$event" ]] || continue
		case "$command" in
		*'"'* | *"'"* | *'>'* | *'|'*)
			echo "[sync-muse] ERROR: cannot translate hook command shape: $command" >&2
			exit 1
			;;
		esac
		read -ra tokens <<<"$command"
		name="$(basename "${tokens[0]}")"
		name="${name%.sh}"
		[[ "$(kit_for_script "$name.sh")" == "$kit" ]] || continue
		if [[ ! -f "$hooks_dir/$name.sh" ]]; then
			echo "[sync-muse] ERROR: wiring names $name.sh but hooks/claude/$name.sh does not exist." >&2
			exit 1
		fi
		id="$name"
		if [[ -n "${seen_id[$id]:-}" ]]; then
			if [[ -n "$matcher" ]]; then
				cand="$name-$(slugify "$matcher")"
			else
				cand="$name-$(slugify "$event")"
			fi
			id="$cand"
			n=2
			while [[ -n "${seen_id[$id]:-}" ]]; do
				id="$cand-$n"
				n=$((n + 1))
			done
		fi
		seen_id[$id]=1
		if [[ "$kit" == core && "$event" == PreToolUse && "$async" == false && ${#tokens[@]} == 1 ]]; then
			case "$name" in
			git-police | issue-police | kubectl-police | pkg-police | pages-police | resource-police | selfmatch-police | mr-police | taste-police | prose-police | editor-police | plan-police)
				batch+=("$name.sh")
				batch_timeout=$((batch_timeout + timeout))
				continue
				;;
			esac
		fi
		launcher="$hooks_dir/launchers/$id.sh"
		{
			printf '#!/usr/bin/env bash\n'
			printf '# Generated by scripts/sync-muse-plugin.sh from hooks/claude/settings.json — do not edit.\n'
			# shellcheck disable=SC2016 # launcher text is generated, not expanded here.
			printf 'exec bash "${BASH_SOURCE[0]%%/*}/../%s.sh"' "$name"
			for tok in "${tokens[@]:1}"; do
				# shellcheck disable=SC2016 # launcher text is generated, not expanded here.
				case "$tok" in
				*hooks/*.sh) printf ' "${BASH_SOURCE[0]%%/*}/../%s"' "$(basename "$tok")" ;;
				*[!A-Za-z0-9._/-]* | '') printf ' %q' "$tok" ;;
				*) printf " '%s'" "$tok" ;;
				esac
			done
			printf '\n'
		} >"$launcher"
		chmod +x "$launcher"
		entry="$(jq -n --arg id "$id" --arg event "$event" --argjson timeoutMs "$((timeout * 1000))" \
			--arg status "$status" --argjson async "$async" --arg fname "launchers/$id.sh" '
			{id: $id, event: $event, command: ["bash", "hooks/" + $fname], timeoutMs: $timeoutMs}
			+ (if $status != "" then {statusMessage: $status} else {} end)
			+ (if $async then {async: true} else {} end)')"
		hooks_json="$(printf '%s' "$hooks_json" | jq --argjson e "$entry" '. + [$e]')"
		count=$((count + 1))
	done <<<"$rows"

	if ((${#batch[@]})); then
		launcher="$hooks_dir/launchers/police-batch.sh"
		cat >"$launcher" <<'LAUNCHER'
#!/usr/bin/env bash
source "${BASH_SOURCE[0]%/*}/../lib/hook-input.sh" || exit 2
agentkit_slurp_input || exit 2
if agentkit_input command && [[ -z "$AGENTKIT_INPUT" ]] && agentkit_input tool_name && [[ -n "$AGENTKIT_INPUT" ]]; then
	case "$(agentkit_tool_family "$AGENTKIT_INPUT")" in
	Edit | Write) set -- prose-police.sh plan-police.sh ;;
	Bash) ;;
	*) exit 0 ;;
	esac
fi
exec bash "${BASH_SOURCE[0]%/*}/../police-batch.sh" "$@" <<<"$AGENTKIT_RAW_INPUT"
LAUNCHER
		chmod +x "$launcher"
		hooks_json="$(jq --argjson timeout "$((batch_timeout * 1000))" --args '
			. + [{id:"police-batch", event:"PreToolUse", timeoutMs:$timeout,
				command:(["bash", "hooks/launchers/police-batch.sh"] + $ARGS.positional),
				statusMessage:"Checking tool permissions..."}]' "${batch[@]}" <<<"$hooks_json")"
		count=$((count + 1))
	fi

	jq -n --arg name "$(kit_plugin_id "$kit")" \
		--arg displayName "$(display_name_for "$kit")" \
		--arg version "$VERSION" \
		--arg description "$(kit_description "$kit") Muse hooks plugin for Muse Code (generated by scripts/sync-muse-plugin.sh; matcher-less — scripts self-filter by tool family)." \
		--argjson hooks "$hooks_json" '{
		schemaVersion: 1,
		name: $name,
		displayName: $displayName,
		version: $version,
		description: $description,
		compat: {source: "native", manifestDir: ".muse-plugin"},
		capabilities: {skills: [], commands: [], hooks: $hooks, mcpServers: [], reminders: []}
	}' >"$dir/.muse-plugin/plugin.json"
	echo "[sync-muse] $(kit_plugin_id "$kit") -> plugins-muse/$(kit_plugin_id "$kit") ($count hooks, version $VERSION)"
done

# Drop plugin trees for kits the manifest no longer declares.
for stale in "$REPO_DIR"/plugins-muse/agentkit-*/; do
	[[ -d "$stale" ]] || continue
	stale_kit="$(basename "$stale")"
	stale_kit="${stale_kit#agentkit-}"
	if ! kit_declared "$stale_kit"; then
		echo "[sync-muse] removing dropped kit plugin: $(basename "$stale")"
		rm -rf "$stale"
	fi
done

# Fail loudly if a generated plugin is invalid (best-effort: needs muse CLI).
if command -v muse >/dev/null 2>&1; then
	for kit in core adversarial-review brain neutron; do
		dir="$(plugin_dir_for "$kit")"
		[[ -d "$dir/.muse-plugin" ]] || continue
		if ! muse plugins validate "$dir" --json 2>/dev/null | jq -e '.valid' >/dev/null; then
			echo "[sync-muse] ERROR: $(kit_plugin_id "$kit") is not a valid Muse plugin." >&2
			muse plugins validate "$dir" --json 2>&1 | head -40 >&2
			exit 1
		fi
		echo "[sync-muse] $(kit_plugin_id "$kit") manifest valid"
	done
fi

if ! git -C "$REPO_DIR" diff --quiet -- plugins-muse; then
	echo "[sync-muse] Muse plugins updated — review and commit the changes"
else
	echo "[sync-muse] Muse plugins already in sync"
fi
