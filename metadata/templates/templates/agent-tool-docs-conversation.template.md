## Conversation History Tools
Older parts of this conversation may have been replaced by a summary. The FULL history remains stored, addressable by the `[seq N]` sequence numbers the summary references. {% if nativeTools %}Page exact messages back in by calling the `conversation_tool` tool with a `tool` and `input` from the table below — each result comes back as that call's result.{% else %}Page exact messages back in with `conversationToolCalls` in your response — results arrive as a conversation message on your next turn.{% endif %} Prefer paging in exact messages over trusting the summary for precise wording, identifiers, numbers, or decisions.{% if hasHistoryFloor %}

This run may read the conversation only from a set point onward: the tools return only messages from that point, and earlier sequence numbers are not available.{% endif %}

| tool | input | returns |
|---|---|---|
| `getMessageBySequence` | `{ "sequence": 42 }` | the exact message at that sequence |
| `getMessagesByRange` | `{ "startSequence": 10, "endSequence": 20 }` | the messages in the inclusive range (max {{ maxRangeMessages }}) |
| `searchConversation` | `{ "query": "text or regex", "isRegex"?: true, "role"?: "User"\|"AI", "startSequence"?, "endSequence"?, "maxResults"? }` | matching hits as `{sequence, role, agent, snippet}` (default {{ defaultSearchResults }}) — then page the hits you need |
| `summarizeRange` | `{ "startSequence": 1, "endSequence": 120, "lens": "what the summary should focus on" }` | a focused summary of the range through YOUR lens (max {{ maxSummarizeRangeMessages }} messages) — use when a range is too big to page in raw |

{% if not nativeTools %}
Max {{ maxConversationToolCallsPerTurn }} tool calls per response — excess calls are skipped and reported back; re-request them on your next turn.{% endif %}

{% if nativeTools %}Example: call `conversation_tool` with `{ "tool": "searchConversation", "input": { "query": "budget approval" } }`{% else %}Example: `"conversationToolCalls": [{ "tool": "searchConversation", "input": { "query": "budget approval" } }]`{% endif %}