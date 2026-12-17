---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-agent-manager": minor
---

Agent relationships (`MJ: AI Agent Relationships`): replace on merge-back, `*` as the whole payload, and settings that apply the same way on every dispatch path (minor because of a field-description migration).

- A `SubAgentOutputMapping` entry can be `{ "to": "<path>", "merge": "replace" }`, which overwrites the value at that path instead of merging it position by position, so an item or key the sub-agent dropped is removed from the parent. A plain string (or `"merge": "update"`) merges as before. Both apply in single dispatch and in parallel fan-out.
- `{"*": "*"}` now means the whole payload: as an input mapping it starts the sub-agent with every top-level key of the parent payload, and as an output mapping it applies the result at the parent's root (`{"*": {"to": "*", "merge": "replace"}}` makes the parent payload the result). Before, both created a literal `"*"` key. `{"*": "someKey"}` is unchanged.
- An output target ending in `[]` now appends to that list. Before, it merged the value into the list's first item, so `{"*": "codeAnalysis[]"}` (Research Agent and others) kept only the latest result.
- A relationship row's `MessageMode` / `MaxMessages` apply only while the row is `Active`.
- A row's `ChatHandlingOption` applies however the sub-agent was dispatched, including child-style through a driver that drops the row, so it always matches the Consult support advertised in the prompt and the `delegate_to_*` tool. Rows inherited through `BaseAgentID` count, the same as in name resolution.
- `SubAgentOutputMapping` on `AgentSpec` is typed `SubAgentOutputMapping` (string or `{ to, merge }` entries).
- Field descriptions for the relationship's mappings, `MessageMode` and `MaxMessages`, and for `AIAgent.PayloadDownstreamPaths` / `PayloadUpstreamPaths` (set on the sub-agent, not the parent), plus the sub-agents guide, now match the code.
- A sub-agent that fails its starting payload validation now returns the validation errors as `errorMessage`, so the parent's Sub-Agent step records why instead of "no error message".
