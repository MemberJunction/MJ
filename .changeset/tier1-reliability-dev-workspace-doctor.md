---
"@memberjunction/cli": patch
"@memberjunction/global": patch
---

Add a `workspace globs` health check to `mj dev workspace doctor` so stale parent `pnpm-workspace.yaml` files that omit member packages/globs or retain stale exclusions fail loudly instead of silently falling back to registry installs, and exclude `RawSqlPoolCompliance.test.ts` from `@memberjunction/global`'s cached per-package unit task now that it runs uncached in `Source guards`.
