# Dependency Check Workflow

This workflow uses [Knip](https://knip.dev) to automatically detect missing and unused dependencies in the MemberJunction monorepo.

## What It Does

The `dependency-check.yml` workflow runs on every pull request and checks for:

1. **Missing Dependencies** - Packages imported in code but not declared in `package.json`
2. **Unused Dependencies** - Packages declared in `package.json` but never imported
3. **Transitive Dependency Issues** - Code relying on packages installed by other packages

## When It Runs

- Automatically on every PR to the `next` branch
- Only when the PR changes a JavaScript or TypeScript file, a `package.json`, the lockfile, `pnpm-workspace.yaml`, `knip.json` or the workflow itself

## What Happens

1. Knip analyzes all packages in the monorepo
2. Generates a report of dependency issues
3. Posts a comment on the PR with the results
4. Uploads the full report as an artifact
5. **⚠️ BLOCKS the PR** if missing dependencies are found (configuration hints are allowed) or if Knip does not finish

## How to Fix Issues

### Missing Dependencies (Blocks PRs)

If Knip reports missing dependencies, the workflow will **fail** and block the PR.

**Quick Fix (Recommended):**
```bash
# Automatically add all missing dependencies
npm run deps:fix-missing

# Preview changes first
npm run deps:fix-missing:dry
```

**Manual Fix:**
```bash
# Add the missing dependency to the package's package.json
cd packages/path/to/package
npm install @memberjunction/missing-package@2.122.1

# Or add it manually to package.json and run from repo root:
npm install
```

### Unused Dependencies (Informational Only)

If Knip reports unused dependencies (currently **does not block PRs**):

**Quick Fix (Recommended):**
```bash
# Automatically remove all unused dependencies
npm run deps:remove-unused

# Preview changes first
npm run deps:remove-unused:dry
```

**Manual Fix:**
```bash
# Remove from package.json and run from repo root:
npm install
```

**Note:** Unused dependencies are currently informational only and will not block PRs. This may change in the future once the backlog is cleaned up.

## Local Testing

Test dependency issues locally before pushing. Knip needs about 8 GB of memory for this repository, which is more than Node allows by default, so raise the limit first:

```bash
export NODE_OPTIONS=--max-old-space-size=12288

# Check for missing dependencies only
npm run deps:missing

# Check for unused dependencies
npm run deps:unused

# Full check (includes unused files, exports, etc.)
npm run deps:full
```

Do not run this in a checkout whose path contains a folder that `.gitignore` lists, such as `.claude/worktrees/` or `tmp/`. In such a checkout, Knip skips the files that a `package.json` names, so it can report less than CI does.

## Configuration

The Knip configuration is in `/knip.json`:

- Ignores: test files, dist folders, generated code
- Plugins: Angular and Turbo support enabled
- Entry points: Automatically detects Angular packages

## Why This Matters

### The Problem We Solve

In npm workspaces, packages can import from other packages via workspace linking. This means:

- ✅ **Local development works** - workspace links provide dependencies
- ❌ **Published packages fail** - consumers don't have those dependencies

**Example:**

```typescript
// packages/ng-dashboards/src/component.ts
import { BaseDashboard } from '@memberjunction/ng-shared';
```

If `ng-shared` is NOT in `ng-dashboards/package.json`:
- ✅ Works locally (workspace linking)
- ❌ Fails in consuming projects (missing dependency)

### The Solution

This workflow catches missing dependencies **before** they break consuming projects:

1. PR is created with new code
2. Workflow detects missing imports
3. Developer adds dependencies
4. Packages publish correctly

## Best Practices

1. **Always declare direct dependencies** - Don't rely on transitive dependencies
2. **Remove unused dependencies** - Keeps packages lean and fast
3. **Run locally before PR** - Use `npm run deps:missing` to catch issues early
4. **Review Knip comments** - Don't ignore the bot's feedback

## Comparison with Other Tools

| Tool | Missing Deps | Unused Deps | Monorepo | Angular | Active |
|------|--------------|-------------|----------|---------|--------|
| **Knip** | ✅ | ✅ | ✅ | ✅ | ✅ 2024 |
| depcheck | ✅ | ✅ | ⚠️ | ⚠️ | Last updated 2022 |
| ESLint import | ✅ | ❌ | ⚠️ | ✅ | Requires config |

## Troubleshooting

### False Positives

If Knip incorrectly reports an issue:

1. Check if it's a type-only import - these may not be detected
2. Add it to `ignoreDependencies` of that package, under `workspaces` in `knip.json`, with a comment that gives the reason
3. Verify the package is actually used (not dead code)

### Knip Does Not Finish

The check fails when Knip exits with a code other than 0 (no issues) or 1 (issues found), and when it exits with 1 but reports no issue. The log of the Knip step shows the error.

Exit codes 134 and 137 usually mean that Knip ran out of memory. Its memory use grows with the source code: a complete run needed about 8 GB in December 2026.

1. Raise `NODE_OPTIONS` in the Knip step of `dependency-check.yml`. It allows 12 GB, and the runner has 16 GB.
2. If that is not enough, add `--isolate-workspaces` to the Knip command. Knip then analyzes one package at a time and needs less than half of the memory. It also skips root files that only packages import, so list those files in `knip.json`:

   ```json
   "workspaces": { ".": { "entry": ["vitest.shared.ts", "vitest.dom.shared.ts", "vitest.dom.setup.ts"] } }
   ```

### Performance

If Knip is too slow:

1. Check the file filter in the `changes` job of `dependency-check.yml`
2. Limit to specific workspaces in `knip.json`
3. Increase the workflow timeout (currently 15 minutes)

## References

- [Knip Documentation](https://knip.dev)
- [Knip GitHub](https://github.com/webpro-nl/knip)
- [Monorepo Best Practices](https://knip.dev/guides/monorepos)
