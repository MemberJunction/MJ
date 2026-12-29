---
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/communication-ms-graph": patch
"@memberjunction/communication-gmail": patch
"@memberjunction/core-actions": patch
"@memberjunction/ng-dashboards": patch
---

Add Calendly-style per-user delegated OAuth 2.0 connect/callback/disconnect routes (`/oauth/connected-accounts/*`) with PKCE S256, HMAC-SHA256 signed single-use state, org-level availability checks, and `System`-only encrypted vault storage in `MJ: User Connected Accounts` / `MJ: User Connected Account Tokens`. Add user-token-first delegated Bearer execution (`/v1.0/me` in `MSGraphProvider`, per-request `accessToken` in `GmailProvider`, and automatic refresh in `BaseUserScopedCommunicationAction`), and wire Connect/Disconnect buttons into the Chief of Staff What Is Followed surface.
