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
