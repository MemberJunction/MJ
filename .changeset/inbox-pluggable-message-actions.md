---
"@memberjunction/inbox-server": patch
"@memberjunction/inbox-core": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
---

Add Axis 5 pluggable downstream `BaseInboxMessageAction` and `InboxMessageActionRegistry` to `@memberjunction/inbox-server` with generic `Inbox.ListMessageActions` and `Inbox.ExecuteMessageAction` remotable operations (enforcing RLS, `#8324` `AgentExecutionContext` connected-account bindings, `TriggerEntityNames` fast-path filtering, per-plugin timeout/error isolation, and server-side eligibility re-evaluation). Surface contextual Suggested Actions with subtle App badges in the Inbox Connected Records right rail, message action dropdowns, and one shared generic typed input popover in `@memberjunction/inbox-core` and `@memberjunction/ng-inbox-workspace` with automatic Connected Records refresh and downstream action chaining.
