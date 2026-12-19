---
"@memberjunction/cli": patch
---

Add a `workspace globs` health check to `mj dev workspace doctor` so stale parent `pnpm-workspace.yaml` files missing member repos' nested globs fail loudly instead of silently falling back to registry installs.
