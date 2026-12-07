---
"@memberjunction/cli": patch
---

`mj dev workspace doctor` no longer reports packages the parent `pnpm-workspace.yaml` negates (MJ's MJAPI, MJExplorer and Generated* shells under `--drop`) as not built. The negated globs are read into `WorkspaceStatus.ExcludedPackageGlobs` and the build-output census skips them.
