---
"@memberjunction/open-app-engine": patch
"@memberjunction/cli": patch
---

`mj app upgrade` can now run its package step and its database step separately, matching `mj app install` for Docker workflows. `--packages-only` updates only `package.json`, the lockfile, `mj.config.cjs`, and `angular.json` for the app and any required dependencies, opening no database connection (pass the app's repository URL or local folder, or `--source <url|folder>` alongside the app name). `--database-only` runs new migrations, updates the Open App record and dependency records, runs post-upgrade hooks, and records upgrade history without modifying any files or running a package manager. The two flags cannot be combined. The engine exports `UpgradeAppPackages` (taking `PackageStepContext`) and adds `PackagesOnly`, `DatabaseOnly`, `Source`, and `Subpath` to `UpgradeOptions`.
