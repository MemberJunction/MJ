---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-agent-harness": patch
"@memberjunction/ai-cli": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/global": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/content-pipeline": patch
---

Fix AI Prompt Run saves failing for UI, Developer and Integration users (MJ#7634). Row-level security hides standalone prompt runs from these roles while letting them insert one, so a prompt run saved as the user was inserted, could not be read back ("no rows returned from SQL"), and every retry hit the primary key. Prompt-run log rows are now written as the system user through the new `GetPromptRunLogEntityObject` (`@memberjunction/ai-core-plus`); `UserID` still records who ran the prompt, and what each user may read is unchanged. A new source guard (`PromptRunWriterCompliance`, part of `check:guards` and CI's Source guards job) fails any server code that builds a prompt run to write with a bare `GetEntityObject`. Loads of an existing prompt run by a caller-supplied ID (the realtime usage, message and finalize updates) stay on the caller's identity, so permissions and RLS still refuse a run the caller does not own, and a `Metadata` wrapper passed as the provider is unwrapped so parallel-child and judge runs also resolve the system user.
