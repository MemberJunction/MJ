---
"@memberjunction/server": patch
"@memberjunction/ng-dashboards": patch
---

Fix Connected Accounts local dev loopback CORS, network error diagnostics, organization policy toggle feedback, and Explorer shell notifications:

- Allow any `http:` loopback origin (`localhost`, `127.0.0.1`, `[::1]`, any port) in `/oauth/connected-accounts/*` CORS and OAuth origin checks ONLY in local wildcard dev mode (`NODE_ENV !== 'production'`, loopback `publicUrl`, wildcard `cors.allowedOrigins`, and no explicit Explorer URL configured), while logging globally window-throttled warnings and cleanly terminating rejected `OPTIONS` preflights with HTTP 403 before downstream wildcard `cors()`.
- Keep `GET /oauth/connected-accounts/providers` `enabledForOrg` strictly aligned with `MJ: User Connected Account Types.IsEnabledForOrg` while exposing `policyAllowed` and sanitized `policyBlockedReason`, so toggling `Org Access` stays enabled and displays clear policy-blocked setup guidance when a communication provider policy still blocks user OAuth.
- Replace raw browser `TypeError: Failed to fetch` errors across Connected Accounts dashboard REST calls (`connected-accounts-api.ts` and `CompleteOAuthPendingConnection`) with actionable, token-redacted origin and MJAPI configuration guidance, and surface provider catalog fetch failures in a non-blocking alert banner.
- Replace custom inline green success banners in `ConnectedAccountsResourceComponent` and `AgentConnectedAccountsPanelComponent` with standard auto-hiding MJ Explorer shell toasts via `MJNotificationService`.
