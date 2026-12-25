# `@memberjunction/inbox-server`

Core server engine for the MemberJunction Unified Inbox v3 primitive:

- 4 ClassFactory plugin registries (Channel Providers, Entity Link Resolvers, Promotion Sinks, Agent Extensions)
- 3-tier monotonic governance (`Organization -> Department / Role -> User`)
- Server Undo Outbox & Approval Dispatcher (`InboxOutboxDispatcher`)
- Deterministic zero-AI rules, keyed HMAC-SHA-256 `TextQuoteAnchor` / `AudienceHash`, and click-to-redact `Shared Snapshot` promotion
- Swappable fast AI triage & draft reply prompts (`AIPromptRunner`)
- RO-3 Remotable Operations and first-class `BaseAction` subclasses

## Required Configuration

| Environment Variable | Required | Purpose |
|---|---|---|
| `INBOX_HMAC_SECRET` | **Yes** | Secret key used for HMAC-SHA-256 canonical body digests, `TextQuoteAnchor` digests, `AudienceHash` TOCTOU tokens, and opaque key sealing. The engine fails closed if unset. |
| `MJ_MOCK_COMM_DIR` | Optional | Directory for `LocalJsonMultiSource` fixture mailboxes when not specified in `InboxAccount.SyncPolicyJSON.mockDir`. |

## Background Outbox & Approval Dispatch

Call `InboxOutboxDispatcher.Instance.Start(provider, discoveryUser, () => new InboxService())` during server startup (or invoke `RunOnce(...)` from a scheduled job / test harness) to flush elapsed `Queued Undo` messages and process resolved `MJ: AI Agent Requests` approvals per owning user.
