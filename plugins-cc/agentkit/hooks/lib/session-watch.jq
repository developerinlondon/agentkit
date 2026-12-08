def price($m): ($prices[0].models | map(. as $r | select($m | startswith($r.match))) | sort_by(.match | length) | last)
	// ($prices[0].models[] | select(.match == "default"));
def cost($u; $m): price($m) as $p
	| ($u.cache_creation.ephemeral_1h_input_tokens // 0) as $c1
	| (($u.cache_creation_input_tokens // 0) - $c1) as $c5
	| ((($u.input_tokens // 0) * $p.input) + (($u.output_tokens // 0) * $p.output)
		+ (($u.cache_read_input_tokens // 0) * $p.cache_read)
		+ ((if $c5 < 0 then 0 else $c5 end) * $p.cache_write) + ($c1 * $p.cache_write_1h)) / 1000000;
[inputs | fromjson? | select(.type == "assistant" and (.isSidechain // false | not)
	and (.message.usage != null) and ((.message.model // "") != "<synthetic>"))]
| to_entries | map({i: .key, id: (.value.message.id // .value.uuid), e: .value})
| group_by(.id) | map(max_by(.i)) | sort_by(.i)
| map({id, ctx: ((.e.message.usage.input_tokens // 0) + (.e.message.usage.cache_read_input_tokens // 0)
		+ (.e.message.usage.cache_creation_input_tokens // 0)),
	cost: cost(.e.message.usage; (.e.message.model // ""))})
| if length == 0 then empty else
	{ctx: .[-1].ctx, last_id: .[-1].id, last_cost: .[-1].cost,
	 cost: ((map(.cost) | add) - (if .[0].id == $lastid then $lastcost else 0 end))}
end
