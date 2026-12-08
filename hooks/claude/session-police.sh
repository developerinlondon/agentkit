#!/usr/bin/env bash
# session-police.sh — UserPromptSubmit: warns when the session transcript is
# big enough that the client risks freezing (a 55 MB transcript pinned the main
# thread until the process was killed). Reads the file size only, never the file.
set -uo pipefail

AGENTKIT_HOOK_LIB="${BASH_SOURCE[0]%/*}/lib"
for lib in hook-input.sh hook-switches.sh; do
	[[ -r "$AGENTKIT_HOOK_LIB/$lib" ]] || exit 0
done
# shellcheck source=lib/hook-input.sh
source "$AGENTKIT_HOOK_LIB/hook-input.sh"
# shellcheck source=lib/hook-switches.sh
source "$AGENTKIT_HOOK_LIB/hook-switches.sh"

command -v jq >/dev/null 2>&1 || exit 0
agentkit_slurp_input
agentkit_hook_off session-police agentkit.sessionpolice.enabled "$(agentkit_workdir)" && exit 0

TRANSCRIPT=$(agentkit_transcript_path)
[[ -n "$TRANSCRIPT" && -f "$TRANSCRIPT" ]] || exit 0

whole_number() { [[ "${1:-}" =~ ^[0-9]+$ ]] && ((10#$1 > 0)); }

WARN_MB="${AGENTKIT_SESSION_WARN_MB:-$(agentkit_hook_setting session-police warn_mb)}"
whole_number "$WARN_MB" || WARN_MB=40
BAND_MB="${AGENTKIT_SESSION_BAND_MB:-$(agentkit_hook_setting session-police band_mb)}"
whole_number "$BAND_MB" || BAND_MB=10

# GNU stat first: BSD stat has no -c and fails, while GNU stat reads -f as
# "file system" and would print the wrong thing.
BYTES=$(stat -c %s "$TRANSCRIPT" 2>/dev/null || stat -f %z "$TRANSCRIPT" 2>/dev/null) || exit 0
[[ "$BYTES" =~ ^[0-9]+$ ]] || exit 0
MB=$((BYTES / 1048576))
((MB >= WARN_MB)) || exit 0

# One warning per band: at the threshold, then again every BAND_MB above it.
# Without a writable state file it warns on every prompt instead of going quiet.
BAND=$(((MB - WARN_MB) / BAND_MB + 1))
SESSION=$(agentkit_session_id | LC_ALL=C tr -cd 'A-Za-z0-9_-')
STATE="${HOME:-/tmp}/.agentkit/session-police/${SESSION:-unknown}"
LAST=$(cat "$STATE" 2>/dev/null) || LAST=0
[[ "$LAST" =~ ^[0-9]+$ ]] || LAST=0
((BAND > LAST)) || exit 0
mkdir -p "${STATE%/*}" 2>/dev/null && printf '%s\n' "$BAND" >"$STATE" 2>/dev/null

MSG="session-police: this session's transcript is ${MB} MB (warning threshold ${WARN_MB} MB). Sessions this large have frozen the client outright: the main thread pinned, no input accepted, recoverable only by killing it. Tell the user now, before doing the task, that this session is at risk of freezing, and recommend running /compact or handing off to a fresh session (write a short handoff of the current state first). Next warning at $((WARN_MB + BAND * BAND_MB)) MB."
jq -n --arg m "$MSG" '{
  systemMessage: $m,
  hookSpecificOutput: {hookEventName: "UserPromptSubmit", additionalContext: $m}
}'
exit 0
