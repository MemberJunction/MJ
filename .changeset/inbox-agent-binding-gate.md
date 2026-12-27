---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ai-agents": minor
"@memberjunction/inbox-server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/server": minor
"@memberjunction/core-actions": minor
"@memberjunction/server-bootstrap": minor
---

Enforce an unbypassable Entity-Layer Agent Inbox Binding Guard alongside the 2-Layer Inbox Action Binding Gate: add browser-safe ambient `AgentExecutionContext` (`@memberjunction/core`) backed by Node `AsyncLocalStorage` (`NodeAsyncAgentExecutionContextTracker` in `@memberjunction/generic-database-provider`) and wired into `BaseAgent.Execute` / `ExecuteSingleAction` / `StartBridgeRealtimeSession` / `AgentPreExecutionRAG.Execute` (`@memberjunction/ai-agents`), partition `ProviderBase.ComputeRunViewDedupContextScope` by active `AgentID`, and guard all 5 personal Inbox entities (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) across `BaseEntity.Load`/`InnerLoad`/`Save`/`Delete`, `PreRunView`/`PostRunView`, `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity` so unbound agents (e.g. `Sage` via `Scoped Search`, `Get Record`, `Get Records`, saved views, or `MJ: Record Changes`) fail closed with `AgentInboxBindingError` while human UI callers, background sync, and bound agents continue unaffected. Remove `IsEnabledForOrg` and `AllowMultiplePerUser` from `metadata/user-connected-account-types/.user-connected-account-types.json` so `mj sync push` never overwrites live org connector toggles, add Microsoft 365 delegated Graph scopes (`User.ReadBasic.All` default + `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Chat.ReadWrite`, `ChannelMessage.Send`, `ChatMessage.Send` optional) across metadata, catalogs, allowlists, and `guides/USER_CONNECTED_ACCOUNTS_GUIDE.md`, and restrict the external-recipient confirmation error suffix in `inbox-core` composers so it never appears on permission or provider dispatch errors.
