---
'@memberjunction/public-pages-core': patch
'@memberjunction/ng-public-host': patch
'@memberjunction/ng-explorer-app': patch
---

Support bare-root (`/`) hostname-to-public-page routing in `TryStartPublicPage` and `StartExplorer` via optional `HostnameRoutes` and `HasCachedSession` options, with `BuildSignInURL({ ForceSignIn: true })` (`/?signin=1`) and OAuth callback detection so sign-in flows never loop back to `/p/<slug>`.
