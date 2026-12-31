---
"@memberjunction/core": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/task-graph": minor
"@memberjunction/integration-test-suite": minor
---

Add structured key-value `data` (`Record<string, unknown>`) to agent scratchpads (`scratchpad_write`, `ScratchpadManager`, and `ForEach` / `While` / `Decisions` / loop `outputMapping` `scratchpad.*` resolution plus inline `ForEach.items`), and unify native-tool control flow for implicit Loop agents by unlocking all framework tools, promoting every remaining Loop step-transition primitive (`activate_skill`, `run_foreach`, `run_while`, `run_pipeline`, `submit_task_graph`, `handoff_conversation`, `submit_plan`, `run_client_tools`, `expand_message`) plus UI commands (`complete_task` / `emit_ui_commands`) onto native tool declarations, and updating the Loop Agent Type system prompt template accordingly.
