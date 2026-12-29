---
"@memberjunction/open-app-engine": patch
"@memberjunction/cli": patch
---

Check already-installed dependent apps' recorded version ranges before upgrading an Open App, refusing the upgrade without `--force` and emitting a warning when `--force` is specified. Added `--force` flag to `mj app upgrade` to match `mj app remove`.
