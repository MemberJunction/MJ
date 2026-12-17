---
"@memberjunction/open-app-engine": minor
"@memberjunction/cli": minor
---

Add `--ref <branch|tag|sha>`, `--dep-ref <ref>`, and `--local-workspace` support to `mj app install` and `@memberjunction/open-app-engine`, enabling installation of Open Apps and transitive dependencies directly from unpublished git branches (such as `next`) and joined pnpm dev workspaces using `workspace:*` without failing npm registry preflight on locally present workspace packages.
