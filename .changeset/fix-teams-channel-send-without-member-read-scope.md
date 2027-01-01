---
"@memberjunction/inbox-server": patch
---

Allow human replies and new posts to Microsoft Teams channels (including 1-message self-authored threads) when Graph `/members` returns HTTP 403 (`ChannelMember.Read.All` not granted) and no strict member-level recipient policy is active, falling back to a deterministic channel-level audience verified via `GET /teams/{teamId}/channels/{channelId}`. Preserves fail-closed enforcement with an actionable `ChannelMember.Read.All` error message whenever strict verification is required (autonomous agent sends, `RequireExternalSendConfirm`, or lower-tier `InternalDomains` locks), and completes `TeamsChannel` compose-target recognition across preview, draft, approval, and dispatch flows.
