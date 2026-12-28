---
"@memberjunction/communication-engine": patch
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Fix Unified Inbox `AudienceHash` verification and TOCTOU recovery for Microsoft Teams, Slack, and Email replies so preview, queue, draft send, and dispatch compute identical driver-classified hashes and surface actionable external confirmation when audiences change.
