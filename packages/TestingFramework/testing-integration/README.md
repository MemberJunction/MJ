# @memberjunction/testing-integration

Shippable, **content-free** integration testing and performance benchmarking framework for MemberJunction. Provides the `IntegrationCheckRegistry`, `IntegrationTestDriver`, dedicated-process instrumented cache (`InstrumentedLocalStorageProvider`), dual server/client bootstraps, RLS/FLS/AI verification fixtures, and the two-layer calibrated performance benchmarking engine (`ProviderCallProfiler` + `PerfBaselineStore`).

> **Why content-free?** MemberJunction's own repo-local integration check bundles and their heavy dependencies live in the private [`@memberjunction/integration-test-suite`](../integration-test-suite/README.md) package and are loaded at runtime via `mj.config.cjs` `testing.checkModules`. Keeping `@memberjunction/testing-integration` content-free lets MJ hosts, OpenApps, and external applications ship and reuse the exact same integration framework without pulling in MJ's internal test catalog.

> **Full Guides:** [Integration Testing Quickstart](../../../guides/INTEGRATION_TESTING_QUICKSTART.md) · [Reusable Performance Benchmarking Guide](./docs/perf-benchmarking-guide.md) · [Coverage Catalog (`CATALOG.md`)](./CATALOG.md) · [Testing Framework Guide](../../../guides/testing-framework/README.md)  
> **Related Packages:** [TestingFramework Root](../README.md) · [`Engine`](../Engine/README.md) · [`CLI`](../CLI/README.md) · [`integration-test-suite`](../integration-test-suite/README.md)

---

## Architecture

```mermaid
flowchart TD
    CLI["mj test run / mj test suite / mj test benchmark (MJ_INTEGRATION_TEST=1)"]
    CACHE["InstallInstrumentedCacheFirst (owns LocalCacheManager before provider boot)"]
    REG["IntegrationCheckRegistry (BaseSingleton)"]
    MOD["External / Repo Check Bundles (mj.config.cjs testing.checkModules or --checks-module)"]
    DRV["IntegrationTestDriver (@RegisterClass(BaseTestDriver, 'IntegrationTestDriver'))"]
    SRV["BootstrapIntegrationServer (SQL Server / PostgreSQL provider)"]
    CLNT["BootstrapIntegrationClient (@memberjunction/testing-integration/client -> MJAPI GraphQL)"]
    PERF["Performance Engine (ProviderCallProfiler, CaptureMachineProfile, PerfBaselineStore)"]

    CLI --> CACHE
    MOD -->|"Register(check) / RegisterLifecycle"| REG
    CLI --> DRV
    DRV --> REG
    DRV --> SRV
    DRV --> CLNT
    DRV --> PERF
```

---

## Subpath Exports

| Import Path | Purpose |
|---|---|
| `@memberjunction/testing-integration` | Full barrel: `IntegrationTestDriver`, `IntegrationCheckRegistry`, `TestRunner`, assertions, server & client bootstraps, instrumented cache, tier & skip-gate helpers, RLS/FLS/AI fixtures, performance profiler/harness/baseline store, and `LoadTestingIntegration()`. |
| `@memberjunction/testing-integration/client` | **Server-free** client bootstrap (`BootstrapIntegrationClient`) so client-transport check suites never pull in database providers or server packages. |
| `@memberjunction/testing-integration/registry` | Lightweight registry/contracts/runner/tiers subpath (`IntegrationCheckRegistry`, `NamedCheck`, `BundleLifecycle`, `TestRunner`, `IntegrationTier`) for check authoring packages. |
| `@memberjunction/testing-integration/checks/*` | Direct access to the permanent Phase-0 smoke check (`self-test.check`). |

---

## Core Capabilities

### 1. Check Registry & Driver (`IntegrationCheckRegistry` + `IntegrationTestDriver`)

- **`IntegrationCheckRegistry.Instance`:** Singleton registry holding `NamedCheck` entries (`Register`, `Get`, `GetBundle`, `GetBundleNames`), shared per-bundle fixture hooks (`RegisterLifecycle`, `GetLifecycle`), and explicitly justified skip allowlist entries (`AllowSkip`, `GetAllowedSkip`, `GetAllowedSkips`).
- **`IntegrationTestDriver`:** Registered with `@RegisterClass(BaseTestDriver, 'IntegrationTestDriver')` for the `"Integration Test"` `MJ: Test Types` row. Executes selected bundles through `TestEngine` (`mj test run` / `mj test suite`), enforces budget/skip gates (`EvaluateSkipGate`, `FormatSkipGateReport`), and records each check as a structured oracle outcome on `MJ: Test Runs`.
- **Assertions & Runner (`test-runner.ts`):** `TestRunner`, `Assert`, `AssertEqual`, `AssertDeepEqual`, `AssertRowShape`, `AssertKeysInclude`, `AssertKeysExclude`, `SkipCheck`, `IsCheckSkip`, `Settle`, `WriteOutcomesFile`, `EmitOutcomes`.

### 2. Dedicated-Process Instrumented Cache & Dual Bootstraps

- **First-caller invariant:** `InstallInstrumentedCacheFirst` installs `InstrumentedLocalStorageProvider` onto `LocalCacheManager` **before** provider initialization (activated by `MJ_INTEGRATION_TEST=1` in the CLI). `AssertOwnsProcess` refuses to run server-transport integration suites inside a live `MJAPI` server process.
- **`UniqueFilter(column, tag)`:** Generates deterministic cold-cache filters with zero database mutation.
- **Server bootstrap (`BootstrapIntegrationServer`):** Boots a real SQL Server or PostgreSQL provider using `LoadDbConfig` / `LoadEnv`.
- **Client bootstrap (`BootstrapIntegrationClient`):** Boots a real `GraphQLDataProvider` against a running MJAPI (`PreflightMJAPI`, `LoadClientConfig`) following the **client-first transport doctrine**.

### 3. Tiers & Environment Gating (`tiers.ts`)

| `IntegrationTier` | Environment Gate (`TIER_ENV_GATE`) | Cost / Behavior |
|---|---|---|
| `'deterministic'` | `null` (always enabled) | `$0`, read-only / self-cleaning, required PR CI gate. |
| `'mutation'` | `RUN_MUTATION_TESTS=1` | Exercises write/transaction/cloning/invalidation paths. |
| `'live-model'` | `RUN_AGENT_TESTS=1` | Exercises live LLM prompts, agents, compaction, and memory guards. |

Check gating programmatically via `IsTierEnabled(tier)`.

### 4. Security & AI Verification Fixtures

- **RLS Fixtures (`rls-fixture.ts`, `rls-census.ts`):** `DiscoverRlsFixture`, `DiscoverTokenFilter`, `DiscoverLivePair`, `ArmRLSStampingCensus` (`MJ_RLS_STAMPING_CENSUS`), seeded accounts (`it-rls-a@integration.test`, `it-rls-b@integration.test`, `it-nogrant@integration.test`).
- **FLS Fixtures (`fls-fixture.ts`):** `DiscoverFlsUsers`, seeded roles and accounts (`it-fls-reader@integration.test`, `it-fls-writer@integration.test`, `it-fls-multi@integration.test`) on `MJ: Employees`.
- **AI Run Verification (`ai-verify.ts`):** `VerifyAgentRun`, `VerifyPromptRun`, `VerifyActionLog` for asserting persisted `MJ: AI Agent Runs`, `MJ: AI Prompt Runs`, and `MJ: Action Execution Logs`.

### 5. Two-Layer Calibrated Performance Benchmarking

Backed by `perf-profiler.ts`, `machine-profile.ts`, `perf-baseline-store.ts`, `perf-harness.ts`, and `mj test benchmark` (full guide: **[Reusable Performance Benchmarking Guide](./docs/perf-benchmarking-guide.md)**):

- **Layer 1 — Structural Call Budgets (`ProviderCallProfiler`):** Captures deterministic SQL query counts, `RunView` roundtrips, and captured SQL entries (`PerfCallMetrics`, `PerfCallBudget`) — completely invariant to host hardware speed.
- **Layer 2 — Machine-Fingerprinted Calibrated Latency (`CaptureMachineProfile`, `ComputeMachineProfileKey`, `RunCpuCalibration`, `RunDbRoundtripCalibration`, `ComputeCalibratedRatio`):** Isolates baselines by CPU/OS/DB topology in multi-profile `baselines.json` and append-only `history.jsonl` via `PerfBaselineStore` and `PerfBenchmarkHarness`.

---

## Authoring a Custom Check Bundle (OpenApps & Custom MJ Apps)

```typescript
import {
    IntegrationCheckRegistry,
    Assert,
    AssertEqual,
    type NamedCheck,
} from '@memberjunction/testing-integration/registry';

const checks: NamedCheck[] = [
    {
        id: 'MYAPP_1',
        name: 'Orders view returns expected columns',
        bundle: 'myapp-orders',
        tier: 'deterministic',
        transport: 'client',
        run: async (ctx) => {
            Assert(Boolean(ctx.contextUser), 'Expected authenticated contextUser');
            AssertEqual(typeof ctx.contextUser.Email, 'string', 'Expected email on contextUser');
        },
    },
];

for (const check of checks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
```

Register your package in `mj.config.cjs` under `testing.checkModules` (or pass `--checks-module <package-or-path>` to `mj test run` / `mj test suite`), seed an `MJ: Tests` record targeting `IntegrationTestDriver`, and execute via `MJ_INTEGRATION_TEST=1 mj test run --name "..."`.

---

## Build & Test

```bash
cd packages/TestingFramework/testing-integration
pnpm run build
pnpm test
```

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
