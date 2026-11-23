---
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
"@memberjunction/ng-explorer-core": patch
---

Class-registration manifest generation no longer degrades silently.

- The lazy feature config is never written from an incomplete dependency tree: when any of the app's declared dependencies cannot be resolved from its directory (e.g. MJExplorer removed from a dev workspace with `mj dev workspace --drop`, so it has no `node_modules`), generation fails with the unresolved names and leaves the existing file untouched — previously it wrote a 1-entry config over the ~150-entry one and Explorer could lazy-load no dashboard. The eager manifest now warns (always, not only with `--verbose`) when app dependencies are not installed.
- The dependency walk honours Open App package roles: a package an app declares client-only (`mj-app.json` `packages.client`, not `server`/`shared`) is never entered through a package any app declares server-side. A server package that depends on its client bundle only to locate an asset (`@mj-biz-apps/forms-server` → `@mj-biz-apps/forms-ng`) no longer pulls Angular classes into MJAPI's manifest. Roles come from every `mj-app.json` found above a walked package and from mj.config `dynamicPackages` (passed by `mj codegen manifest`), which covers published installs.
