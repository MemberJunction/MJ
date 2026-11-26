---
"@memberjunction/cli": patch
"@memberjunction/computer-use": patch
---

Builds no longer leave a package's source newer than its output, so `mj dev workspace doctor` stops reporting these packages stale right after a full build. MJCLI's `copy-regression-assets` now copies the citizen-builder template into `src/init-templates/` before `dist/`, and ComputerUse's `generate-prompt-parts` rewrites `prompt-parts.generated.ts` only when its content changed.
