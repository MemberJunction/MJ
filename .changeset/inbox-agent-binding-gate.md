---
"@memberjunction/core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/server": minor
"@memberjunction/core-actions": minor
---

Enforce a 2-Layer Agent Inbox Binding Gate across `InboxService` and all Inbox `MJ: Actions` (`ResolveAgentAccessibleInboxAccounts`, fail-closed `AGENT_NOT_BOUND` with `#8302`/`#8305`-compatible `BindingRequestJSON`, `StructuredErrorJSON`, and `ActionableCommandJSON` payloads, zero leakage for unbound/paused/out-of-scope agents while keeping human UI callers and native `MJCollaboration` accounts unaffected), add `ChatMessage.Send` (`Teams Chats & DMs (Send & React)`) to Microsoft 365's OAuth scope catalog/allowlist/metadata and non-mailbox Teams scope filter, and restrict the external-recipient confirmation error suffix in `inbox-core` composers so it never appears on permission or provider dispatch errors.
