# Mobile App — Live Integration Test Suite

These tests exercise the mobile app's **real** data/service layer
(`src/data/services/*` and `src/host/*`) against a **live MJAPI** (default
GraphQL at `http://localhost:4000/graphql`, configurable via
`EXPO_PUBLIC_MJ_GRAPHQL_URL` or `EXPO_PUBLIC_MJ_API_HOST` /
`EXPO_PUBLIC_MJ_API_PORT`). Unlike the unit suite (`src/__tests__/*.test.ts`),
which mocks `@memberjunction/core`, these boot the actual
`GraphQLDataProvider` and hit the backend + database.

## How it's gated & fail-fast preflight

`vitest.integration.config.ts` registers `global-setup.ts`, which calls
`RunLivePreflight()` from `preflight.ts` **before** any `*.itest.ts` file runs:

- **No `MJ_TEST_JWT`, `MJ_TEST_REQUIRE_LIVE` unset (default)** → logs a skip
  notice and skips all suites cleanly (exit 0).
- **No `MJ_TEST_JWT`, `MJ_TEST_REQUIRE_LIVE=1`** → fails immediately with an
  actionable diagnostic naming `MJ_TEST_JWT` and the target GraphQL URL.
- **`MJ_TEST_JWT` set, MJAPI unreachable / timeout / 502–504** → fails fast
  (within `5s`) with the attempted URL and error details instead of hanging for
  per-file `hookTimeout` (60s).
- **`MJ_TEST_JWT` set, MJAPI reachable** → boots `GraphQLDataProvider` once via
  `initLiveProvider()` and executes all active suites serially.

## Running

1. Ensure MJAPI is running locally (default GraphQL on `localhost:4000`) against a
   migrated MemberJunction database with seed data.
2. Mint a JWT for your test user (set `MJ_TEST_USER_EMAIL` if different from
   `alex.rivera@northstar-demo.example`).
3. Run:

   ```bash
   MJ_TEST_JWT='<jwt>' MJ_TEST_REQUIRE_LIVE=1 pnpm run test:integration
   ```

   (from `packages/MobileApp/`). The script is
   `vitest run --config vitest.integration.config.ts`.

## CI wiring

`.github/workflows/mobile-ci.yml` includes an opt-in / nightly non-blocking job
(`mobile-integration-nightly`, `continue-on-error: true`). It runs on the nightly
`schedule` or `workflow_dispatch` with `run_integration: true`, and only executes
when `secrets.MJ_MOBILE_TEST_JWT` and `MJ_MOBILE_TEST_GRAPHQL_URL` are
configured.

## What's covered

Test files use the `*.itest.ts` suffix (not `*.test.ts`) so the unit config's
`**/*.test.ts` include never collects them — only `vitest.integration.config.ts`
(whose include is `**/*.itest.ts`) runs them.

| File | Tests | Intent |
|------|-------|--------|
| `provider.itest.ts` | 3 | `initLiveProvider()` boots; `Metadata.Provider` is set; `Metadata.CurrentUser` matches `EXPECTED_USER_EMAIL`. |
| `explorer.itest.ts` | 6 | `LoadEntities()`, `EntityCount()`, `LoadEntityRecords()`, `LoadRecordDetail()`, readable AI Agents access, `LoadDashboards()`. |
| `queries.itest.ts` | 2 | `LoadQueries()` returns approved queries; `runQuery()` on the first returns a clean success/empty result. |
| `agents.itest.ts` | 3 | `LoadAgents()` includes seeded "Sage"; `ResolveTargetAgent('@sage hi')` resolves to Sage and falls back when unmentioned. |
| `conversations.itest.ts` | 2 | Self-seeding + teardown: `LoadConversations()` and `LoadConversation()` return user + AI thread and artifacts array. |
| `app-host.itest.ts` | 5 | `Metadata.Applications`, `LoadUserApplications()`, excludes retired apps, parses real `DefaultNavItems` metadata. |
| `attachments.itest.ts` | 6 | Self-seeding + teardown: inline PNG attachment write/read, `ModalityID` resolution, threshold/size refusal, error reporting. |
| `notifications.itest.ts` | 4 | Self-cleaning: per-install push token map persistence, replacement, empty-map unregister, malformed JSON recovery. |
| `agent-send.itest.ts` | 1 (`.skip`) | **Optional / slow (opt-in `.skip`):** real `CreateConversation` + `SendMessage` + poll for persisted Sage reply. |

Total: **32 integration tests across 9 files** (31 active when `MJ_TEST_JWT` is set, 1 opt-in `.skip`).

## Notes

- `preflight.ts` is pure Node (zero `react-native` imports) and unit-tested by
  `src/__tests__/integration-preflight.test.ts`.
- `setup-live.ts` owns `initLiveProvider()` (memoized boot + reachability check)
  and `hasToken()`.
- The config aliases `react-native` → the unit suite's `rn-stub.ts` so any
  service that transitively imports react-native still loads under Node.
- Integration files run serially (`fileParallelism: false`) since provider
  setup mutates process-global singletons.
