---
'@memberjunction/public-pages-core': patch
'@memberjunction/ng-public-host': patch
'@memberjunction/ng-explorer-app': patch
---

Support bare-root (`/`) hostname-to-public-page routing in `TryStartPublicPage` and `StartExplorer` via optional `HostnameRoutes` and `HasCachedSession` options. On a routed hostname, `PublicPageContext.StartSignIn()` opens `/?signin=1` so sign-in never loops back to `/p/<slug>`, OAuth callbacks are left at the root, and a route's optional `AppPath` sends a `?signin=1` or cached-session root visit to that Explorer path.
