---
"@memberjunction/messaging-adapters": patch
---

Security fix in messaging adapter access (#6919), for Slack and Teams.

- Agents run only for users allowed to run them: every `@mention`, thread follow-up, default agent, slash command, form submission and delegation checks the user's `CanView`/`CanRun` agent permissions, and sub-agents and child agents cannot be invoked directly. New optional `AllowedAgentIDs` setting limits a bot to a fixed set of agents.
- Messages from senders with no matching active MJ user are refused. Set `AllowFallbackUser: true` to run those senders as `ContextUserEmail` (dev/demo bots only).
- Teams needs a trusted Entra tenant ID: set `MicrosoftAppTenantId` (or `MICROSOFT_APP_TENANT_ID`) and/or `AllowedTenantIDs`. Teams messages are refused until one is configured. Teams sender emails are now resolved through `TeamsInfo.getMember` when the activity has none.
