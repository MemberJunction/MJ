---
"@memberjunction/ng-auth-services": patch
"@memberjunction/ng-explorer-app": patch
---

Fix the login picker needing two clicks to switch provider (MJ #7633). `AuthProviderCatalog.Resolve()` is now a pure read, so the preload and `AuthServicesModule.ForRoot()` get the same answer on one page load. The new `AuthProviderCatalog.SettleStoredState()` consumes the one-shot auto-login request once, in `ForRoot`.
