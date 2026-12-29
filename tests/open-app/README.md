# MJ Open App System - Test Suite

Manual smoke and E2E scripts for the MJ Open App install/upgrade/remove system.

## Directory Structure

```
tests/open-app/
├── README.md                           # This file
├── sample-app-repo/                    # Sample app to push to GitHub for E2E testing
│   ├── mj-app.json                    # App manifest
│   ├── package.json                   # Repo root package.json
│   ├── migrations/                    # SQL migrations
│   │   ├── V202602120001__v1.0.0_Initial_Schema.sql
│   │   └── V202602120002__v1.0.1_Seed_Data.sql
│   └── packages/
│       └── sample-app-server/         # Server bootstrap package
│           ├── package.json
│           ├── tsconfig.json
│           └── src/index.ts
├── test-cli-smoke.sh                   # CLI --help smoke tests
└── test-e2e-install.sh                 # Full lifecycle E2E test
```

## Running Tests

### Prerequisites

- Node.js 18+
- Build `@memberjunction/open-app-engine` and `@memberjunction/cli`:
  ```bash
  cd packages/OpenApp/Engine && pnpm run build
  cd packages/MJCLI && pnpm run build
  ```

### Unit Tests (no database required)

Unit tests for manifest validation, dependency resolution, version checking, and the install orchestrator live in `packages/OpenApp/Engine/src/__tests__/` (`manifest-validation.test.ts`, `dependency-resolver.test.ts`, `version-checker.test.ts`, and related suites) and run via Vitest:

```bash
cd packages/OpenApp/Engine && pnpm test
```

### CLI Smoke Test

Requires `@memberjunction/cli` (`packages/MJCLI`) to be built (or `mj` on `PATH`):
```bash
cd packages/MJCLI && pnpm run build
bash tests/open-app/test-cli-smoke.sh
```

### E2E Install Test

Full lifecycle test against a real database. Requires:
1. Push the `sample-app-repo/` folder to a GitHub repository
2. Configure `mj.config.cjs` with valid DB credentials
3. Have a fresh MJ database with migrations applied

```bash
bash tests/open-app/test-e2e-install.sh https://github.com/<your-org>/mj-sample-open-app
```

## Sample App

The `sample-app-repo/` directory is a complete, minimal MJ Open App. To use it for E2E testing:

1. Create a new GitHub repository (e.g., `mj-sample-open-app`)
2. Copy the contents of `sample-app-repo/` to the new repo
3. Push to GitHub
4. Run the E2E test with the repo URL

The sample app creates a `sample_app` schema with a single `SampleRecord` table.
