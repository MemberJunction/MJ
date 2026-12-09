---
"@memberjunction/core": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Polish agent model routing, native implicit scratchpad/inline-write ergonomics, and Mermaid diagram action clarity:

- Normalize UUID case in `BaseModelRunner.sortPromptModelsForSpecificStrategy` and `AIEngineBase.GetConfigurationChain`, treat falsy `ConfigurationID` consistently as universal fallback in `BaseModelRunner.filterPromptModelsByConfiguration`, inherit `ModelSelectionMode` from prompt-owning ancestors for derived personal instances carrying the untouched SQL default `'Agent Type'`, and copy `ModelSelectionMode` in `Manage My Agent Instance`.
- Allow zero-turn inline write tools (`scratchpad_write`, `memory_write`, `emit_ui_commands`) to execute inline on the same turn as `ask_user` and `complete_task` in strict `NativeImplicit` mode (while continuing to reject Actions, Sub-Agents, Loop controls, `payload_change_request`, and inline read tools alongside them), and proactively instruct multi-step Loop agents to maintain a scratchpad `taskList` and working `data`.
- Clarify in `Create Mermaid Diagram` metadata and runtime output (while populating the declared `SVG` output parameter) that the action returns raw SVG text for server/pipeline/file use and does not display in chat UI, directing agents to use fenced ` ```mermaid ` blocks or governed artifacts for chat display.
