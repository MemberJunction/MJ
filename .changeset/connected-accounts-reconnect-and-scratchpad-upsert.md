---
"@memberjunction/ai-agents": patch
"@memberjunction/ng-dashboards": patch
---

Show a prominent primary `Reconnect` button directly on disconnected/attention cards in My Connected Accounts whenever the connector type is enabled for the organization (while remaining gated off when disabled for the org), and allow `scratchpad_write` / `ScratchpadManager` `taskList.upsert` calls to omit `title` when updating an existing task or creating a new task with `notes`.
