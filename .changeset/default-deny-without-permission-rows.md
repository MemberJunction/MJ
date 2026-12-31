---
"@memberjunction/ai-agent-manager": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-engine-base": minor
"@memberjunction/ai-mcp-client": minor
"@memberjunction/cli": minor
"@memberjunction/conversations-runtime": minor
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/inbox-server": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/messaging-adapters": minor
"@memberjunction/metadata-sync": minor
"@memberjunction/ng-agents": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-file-storage": minor
"@memberjunction/open-app-engine": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/storage": minor
"@memberjunction/task-graph": minor
---

Explicit access grants for AI agents, AI skills, MCP server connections and file storage accounts:

- Agent, skill, MCP server connection and file storage account permissions get a grant type: `Everyone`, `Role` or `User`. Access comes from explicit grants, plus the record owner, Owner-type users and the system user. `Everyone` grants apply to signed-in users, not anonymous ones.
- The migration writes explicit rows for existing records so current access carries over, and shipped agents and skills carry `Everyone` grants in metadata. Related row-level security filters use the same rule.
- When a new permission row sets only `UserID` or `RoleID`, the server sets `Type` to match. A saved grant can't be moved to another record.
- Creators of new MCP connections and storage accounts get a grant row, saved together with the record.
- Deleting a storage account or an AI skill also deletes its permission rows in the same transaction.
- Open App installs, upgrades and `mj sync push` give catalog agents and skills that arrive with no permission rows an `Everyone` grant and a deprecation warning. When the records can't be read reliably, the step is skipped with a warning.
- Default permissions for the `UI` role are updated in metadata.
- The agent, skill and storage permission panels show and offer `Everyone` grants.

Upgrade notes:

- A record with no permission rows is available only to its owner, Owner-type users and the system user.
- Grants on shipped agents and skills can be changed by Owner-type users and the system user. Grants on MCP connections and storage accounts can also be changed by users who hold modify (MCP) or write (storage) access through a grant; they can only grant access they hold themselves, and only Owner-type users and the system user can change `Everyone` grants. Entity-level permission on the permission tables alone is not enough.
- MCP connection access comes only from explicit grants, ownership, Owner-type users and the system user.
- Voice sessions always run through a co-agent (the shipped Realtime Co-Agent unless another is configured). An agent pinned to a web widget after the upgrade therefore needs grants for the widget's guest role (`Widget Guest`) on the agent, its co-agent and its parent agents. Colleague agents listed in a co-agent's configuration that were open to everyone before the upgrade also need a grant for the guest role. Widget guests are anonymous, so `Everyone` grants do not reach them.
