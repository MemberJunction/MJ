---
paths:
  - "**/*.test.ts"
  - "**/*.spec.ts"
  - "**/__tests__/**"
---

# MemberJunction Unit Testing

MemberJunction uses **Vitest** as the standard unit testing framework across all packages. Jest is
deprecated and all packages have been migrated to Vitest.

> The *gate* — "no change is done until the package's unit tests AND integration tests pass" — lives
> in the root [`CLAUDE.md`](../../CLAUDE.md). While PR CI runs only the `$0` deterministic integration
> gate, **local developer/agent integration test runs MUST ALWAYS execute BOTH `"Integration Tests — Deterministic"`
> AND `"Integration Tests — Live Model"`** (with MJAPI up and `AI_VENDOR_API_KEY__*` loaded into both
> `.env` and `packages/MJAPI/.env` via script without printing secrets). This file is the how for Vitest.

## Running tests

```bash
npm test                                   # all tests from repo root (Turborepo)
cd packages/PackageName && npm run test    # one package
cd packages/PackageName && npm run test:watch
npx turbo run test --filter=...[HEAD~1]    # only changed packages
npm run test:coverage                      # with coverage
```

## Writing tests

- Test files live in `src/__tests__/` with a `.test.ts` extension
- One test file per source file (e.g. `ClassFactory.test.ts` tests `ClassFactory.ts`)
- Use descriptive test names that read as specifications
- Import from `vitest`: `import { describe, it, expect, vi, beforeEach } from 'vitest'`
- Use `@memberjunction/unit-testing` (`packages/UnitTesting`) for shared mocking utilities (singleton reset, mock entities, mock `RunView`)
- **No database connections in unit tests** — mock all external dependencies
- Tests must be deterministic and fast (< 5s per file)

## Test structure

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('ClassName', () => {
  beforeEach(() => {
    // Reset state between tests
  });

  describe('MethodName', () => {
    it('should handle the normal case', () => { ... });
    it('should handle edge case: empty input', () => { ... });
    it('should throw on invalid input', () => { ... });
  });
});
```

## Execution-backed seam & invariant testing

Happy-path unit tests miss the bugs that break production across module boundaries. When authoring or reviewing non-trivial changes, exercise the real changed modules with targeted in-memory probes across these four seam classes whenever applicable:

1. **Security & export boundaries** — Verify FLS/RLS enforcement across **both** display and export/materialization paths (PPTX, PDF, HTML, CSV, refresh/re-run). For signed payloads or tokens, sweep every signed field by mutating it and assert that **both** the verifier and downstream caches reject tampered inputs (including concurrent/async cache races).
2. **Schema → validator → consumer round-trips** — Feed `null`, wrong-type, undeclared-property, and legacy-alias inputs from schemas through validators directly into real engines, actions, or renderers rather than mocking away the boundary.
3. **Metamorphic & boundary invariants** — Test DST spring-forward/fall-back date arithmetic, synthetic-vs-real bucket collisions (e.g., an actual `"Other"` category alongside an overflow `"Other"` bucket), duplicate metric keys, case-sensitive non-UUID primary keys, and multi-field atomicity/rollback when a mid-sequence promise rejects.
4. **Async races & state cleanup** — Force out-of-order in-flight responses (stale response arriving after a newer request), tab/scope switches mid-`await`, and assert prior UI state (pins, active styles, selections, cached filters) clears cleanly on transition.

### Reviewer repro → permanent Vitest regression test

When a code review confirms a P0/P1 defect, emit a **minimal runnable Vitest repro snippet** demonstrating the failure against the real changed module. Before the finding can close, the author **must** commit that failing-first repro as a permanent regression test in the package's Vitest suite and prove it passes after the fix.

## Adding tests to a new package

Use the scaffold script — it creates the vitest config, test directory, a starter test, and
updates `package.json` scripts:

```bash
node scripts/scaffold-tests.mjs packages/YourPackage
```

## Keeping tests green is your job

When you change a package's source, **run its tests and fix whatever your change broke**. If tests
fail because the new behavior is correct, update the tests. If they fail for another reason, fix
them. Never leave broken tests behind — a broken test is as bad as a broken build.

Common causes of test drift, all of which you must fix:

- Renamed functions/methods that tests still reference by the old name
- Changed return values or formats that test assertions still expect
- New required parameters that test mocks don't provide
- Removed exports that tests still import

Never assume tests still pass after changing a function signature, renaming a method, changing a
return value, or modifying behavior.

## CI/CD integration

- **Every PR** must pass unit tests before merging (`.github/workflows/test.yml` gate; merges to `next` and a nightly cron re-run the full suite as a backstop)
- **Every release** is validated by `.github/workflows/release-test.yml` (full unit suite as a publish gate, plus a nightly Playwright e2e lane when secrets are configured) — the Docker regression stack is a local tool, not CI
- Tests are cached by Turborepo — unchanged packages skip test execution

## Related

- **Integration tests** (real DB + GraphQL + live LLMs: PR CI runs deterministic only; local runs MUST execute both `"Integration Tests — Deterministic"` and `"Integration Tests — Live Model"`) — [`guides/INTEGRATION_TESTING_QUICKSTART.md`](../../guides/INTEGRATION_TESTING_QUICKSTART.md)
- **Angular component tests** (class-level vs DOM-level, `TestBed`) — [`guides/ANGULAR_TESTING_GUIDE.md`](../../guides/ANGULAR_TESTING_GUIDE.md)
