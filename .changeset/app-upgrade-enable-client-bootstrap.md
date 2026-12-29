---
"@memberjunction/cli": patch
"@memberjunction/open-app-engine": patch
---

Finish #5517 by having `mj app enable` refresh the managed Open App client bootstrap block in MJExplorer's `class-registrations-manifest.ts` (and `public-pages.generated.ts`) from the freshly updated `mj.config.cjs`, restoring imports that were commented out while the app was Disabled. Also close two upgrade rollback gaps in `@memberjunction/open-app-engine`: snapshot Explorer's generated manifest/public-pages files alongside package files during upgrade, and catch `BumpPrefixedDependencies` errors in `HandlePackageInstallation` so written `package.json` files are rolled back cleanly.
