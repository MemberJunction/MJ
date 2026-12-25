# Computer Use & Browser Regression Testing

> **Testing Framework Guide:** [Hub](README.md) · [Workbench & UI Tour](workbench-and-ui.md) · [Agent Evals & MJ Bench](agent-evals-and-mj-bench.md) · **Computer Use & Regression** · [Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)  
> **Packages:** [TestingFramework](../../packages/TestingFramework/README.md) · [`@memberjunction/testing-cli`](../../packages/TestingFramework/CLI/README.md) · [`@memberjunction/testing-engine`](../../packages/TestingFramework/Engine/README.md) · [MJ Explorer Regression Suite](../../metadata-optional/regression-test/README.md)

MemberJunction's browser E2E testing stack executes real **MJ Explorer** workflows inside headless Chromium via **`ComputerUseTestDriver`** (`@memberjunction/computer-use-engine`), pairing fast deterministic **replay scripts** with LLM-guided visual fallback and multi-oracle verification.

---

## 1. How `ComputerUseTestDriver` Works

- **Package:** `@memberjunction/computer-use-engine` (wrapping `@memberjunction/computer-use`)
- **`@RegisterClass` key:** `'ComputerUseTestDriver'`
- **`MJ: Test Types` row:** `Name: "Computer Use"` (`metadata/test-types/.computer-use-test-type.json`, ID `2CB270C8-98B2-48B8-B582-51B49FD97C50`)
- **`supportsCancellation()`:** `true` (stops browser cleanly via `engine.Stop()`)

### Execution Lifecycle

```mermaid
flowchart TD
    CFG["Merge config: defaults <- TestSuite.Configuration.computerUse <- Test.Configuration"]
    VARS["Substitute {{vars}} & apply baseUrl override (preserve canonicalGoal)"]
    HC["Pre-flight MJAPI /healthcheck probe"]
    TIER{"decideReplayTier (ReplayScript + GoalHash + APP_BUILD_HASH)"}
    REP["Replay Tier: engine.Replay(trace, params)"]
    PASS{"Replay passed?"}
    FALL{"AllowLLMFallback?"}
    LLM["LLM Tier: engine.Run(params) with element grounding"]
    ORA["Evaluate built-in & global oracles + 3-way divergence"]
    REC["Green LLM leg? Save ReplayScript or PendingReplayScript"]
    OUT["Persist MJ: Test Runs, screenshots, optional trace zip"]

    CFG --> VARS --> HC --> TIER
    TIER -->|"ReplayScript valid"| REP --> PASS
    PASS -->|"Yes"| ORA
    PASS -->|"No"| FALL
    FALL -->|"Yes (re-arm failsafe)"| LLM --> ORA
    FALL -->|"No"| ORA
    TIER -->|"No valid script / forced llm"| LLM
    ORA --> REC --> OUT
```

### Built-In Browser Oracles

`ComputerUseTestDriver` resolves five browser-specific oracles **ahead of** the global `TestEngine` oracle registry:

| Oracle `type` | Purpose | Default Gating |
|---|---|---|
| `'goal-completion'` | LLM judge evaluates goal satisfaction and `judgeValidationCriteria` against final state/screenshots (`minConfidence`). | Gating |
| `'url-match'` | Validates final URL against `ExpectedOutcomes.finalUrlPattern`. | Gating |
| `'step-count'` | Checks controller step count against `ExpectedOutcomes.maxSteps`. | **Advisory by default** |
| `'no-console-errors'` | Fails on unexpected browser console errors. | Gating |
| `'dom-assert'` | Verifies DOM assertions / checkpoint expectations. | Gating |

*(Inline `criteriaVerdicts` emit as `llm-judge (inline)` and remain **advisory** unless `gateInlineVerdicts: true` is set.)*

### Key Configuration Fields (`Test.Configuration`)

| Group | Fields & Defaults |
|---|---|
| **Browser & Timeouts** | `headless` (`true`), `maxSteps` (`30`), `maxExecutionTime` (`300000` ms; failsafe `Stop()` fires at `2×`), `viewportWidth` (`1280`), `viewportHeight` (`720`), `browserArgs`, `connect`, `connectType` (`'cdp' \| 'server' \| 'auto'`), `reuseExistingContext`, `browserSession` (actual code defaults to **`"new"`** isolated context with per-worker `storageState` auth replay, or **`"new-clean"`** when replay types a `%...password...%` variable), `healthcheckUrl`, `authStateFile`. |
| **Models & Prompts** | `controllerPromptName`, `judgePromptName`, `controllerModel` / `judgeModel` (`{ vendor, model, driverClass? }`), `judgeFrequency` (`"EveryStep"`, `"EveryNSteps:N"`, `"OnStagnation:N"`), `generation` / `judgeGeneration` (`{ temperature?, effortLevel? }`). |
| **Grounding & Replay** | `elementGrounding` (`true`), `recordReplayScript` (`true`), `replayHeal` (`'llm' \| 'deterministic' \| 'off'`, default `'llm'`), `forceTier` (`'replay' \| 'replay-with-heal' \| 'llm'`), `trace` (`'off' \| 'retain-on-failure' \| 'on'`, default `'off'`). |
| **Framework-Level Keys** | Stored on `MJTestEntity.ConfigurationObject`: `ReplayScript`, `PendingReplayScript`, `AllowLLMFallback` (`true`). |
| **App Profile (`appProfile`)** | `readinessBeacon` (default `'[data-mj-ready="true"]'`), `busyMarkers` (default `['mj-loading', '.mj-loading']`), `volatileParams` (`['state', 'code', 'nonce']`), `settle` (`maxWaitMs`, `pollMs`, `networkIdleCapMs`, `minWaitMs`), `auth` (`identityProviderPatterns`, `maxDetours`). |

### Environment Variable Overrides

| Env Var | Effect |
|---|---|
| `CU_FORCE_TIER` | Forces `'replay'`, `'replay-with-heal'`, or `'llm'` |
| `CU_REPLAY_HEAL` | Overrides `replayHeal` (`'llm'`, `'deterministic'`, `'off'`) |
| `CU_REPLAY_ALLOW_LLM_FALLBACK` | Overrides `AllowLLMFallback` |
| `CU_RECORD_REPLAY_SCRIPT` | Enables/disables replay script recording |
| `CU_LOG_LEVEL` | `'quiet'`, `'normal'` (default), or `'verbose'` |
| `APP_BUILD_HASH` | Build stamp checked by `decideReplayTier` |
| `MJ_TEST_AUTH_STATE_FILE` / `MJ_TEST_REFRESH_AUTH_STATE` | Playwright `storageState` auth caching |
| `MJ_RUNNING_IN_DOCKER` / `MJAPI_HEALTHCHECK_URL` | Controls pre-flight `/healthcheck` probe target |

### Supported JSON Auth Modes (`InputDefinition.auth.bindings`)

Each binding maps `domains: string[]` to a `method` with `Type`: `'Basic'` (`Strategy: 'HttpHeader' | 'FormLogin'`), `'Bearer'`, `'APIKey'`, `'OAuthClientCredentials'`, `'Cookie'`, or `'LocalStorage'`. (`CustomCallback` is code-only and not JSON-serializable.)

---

## 2. The MJ Explorer Regression Suite (`metadata-optional/regression-test/`)

The core browser regression suite lives under **`metadata-optional/regression-test/`** so test records never sync into base/production instances that push only `metadata/`.

### Current Inventory (Verified)

| Metric | Count / Value |
|---|---|
| **Test files** | **`192`** active tests under `tests/regression/` |
| **ID range** | **`T001`–`T193`** (1 gap: **`T039`**, removed) |
| **Priorities** | `P0`: `3` · `P1`: `95` · `P2`: `80` · `P3`: `14` |
| **Suite** | **`1`** (`"MJ Explorer Regression Suite"`, `192` ordered members) |
| **Promoted replay scripts** | **`174`** (`tests/regression/scripts/*.json`, lowercase kebab-case) |
| **Pending replay scripts** | **`0`** (`*.pending.json`) |
| **Explicitly non-scriptable** | **`8`** listed in `not-scriptable.json` (`T013`, `T027`, `T037`, `T047`, `T078`, `T081`, `T181`, `T182`) |
| **Other unscripted tests** | **`10`** (`T171`, `T175`, `T177`, `T178`, `T179`, `T180`, `T190`, `T191`, `T192`, `T193`) |
| **Registered OpenApps** | **`11`** in `open-apps.json` (`3` currently app-tagged tests: `T170`, `T172`, `T176`) |

### Directory Layout & Sync Rules

```text
metadata-optional/regression-test/
├── .mj-sync.json                         # directoryOrder: ["tests", "test-suites"]
├── open-apps.json                        # Registered OpenApps + EntityPrefix map
├── not-scriptable.json                   # Tests intentionally staying on LLM tier
├── tests/
│   ├── .mj-sync.json                     # Externalizes ReplayScript / PendingReplayScript via @file:
│   └── regression/
│       ├── .T001-login-smoke.json
│       ├── ...
│       ├── .T193-revised-test-and-test-suite-forms-with-rubrics.json
│       └── scripts/                      # 174 promoted replay script JSON files
└── test-suites/
    ├── .mj-sync.json                     # Pulls "MJ Explorer Regression Suite" + members
    ├── .regression-suite.json            # Suite Configuration + ordered member mappings
    └── context/mjexplorer-context.md     # Shared applicationContext (@file-referenced)
```

`tests/.mj-sync.json` automatically externalizes:
- `Configuration.ReplayScript` → `@file:regression/scripts/{Name}.json`
- `Configuration.PendingReplayScript` → `@file:regression/scripts/{Name}.pending.json`

### Running Tests Locally & in Docker / CI

```bash
# Push opt-in regression metadata to your local DB
mj sync push --dir=metadata-optional/regression-test

# Verify file <-> suite parity, unique numbers, @file refs, and OpenApp tags (no DB required)
pnpm run check:regression-suite

# Run a single test against your local dev stack
mj test run --name "T001 - Login Smoke"

# Run the full suite or selected tests in Docker
mj test regression up
mj test regression up --test "T001 - Login Smoke" --test "T002 - Data Explorer Open Record"

# Manage promoted vs. pending replay scripts
mj test scripts --test "T001 - Login Smoke"
mj test scripts --promote --test "T001 - Login Smoke" --yes
mj test scripts --discard --test "T001 - Login Smoke" --yes

# Compare the two most recent regression runs
mj test regression compare --diff-only
```

### Docker Stack Topology (`docker/regression/REGRESSION_TESTING.md`)

- **SQL Server (`host:11433`)** + **`db-setup`** (runs `mj migrate`, `mj codegen`, and OpenApps DB steps)
- **`mjapi` (`host:14000`, `/healthcheck`, `MJ_DEV_AUTH_ENABLED=true`)**
- **`dev-auth-proxy`** — runs inside `mjapi`'s network namespace and proxies `X-MJ-Dev-User: cu-t###@regression.test` to loopback `POST /auth/dev-login`, isolating every test with its own seeded user (fixtures live in `docker/regression/test-user-fixtures.json`)
- **`mjexplorer` (`host:4200`, `EXPLORER_AUTH_TYPE=local`)**
- **`test-runner`** — headless Chromium + `socat` forwarding `localhost:4200`
- First run snapshots `MemberJunction_Test_Clean`; `rerun-from-snapshot.sh` resets to clean state in ~20 seconds.
- Results land in immutable timestamped directories: `docker/regression/test-results/run-{TIMESTAMP}/` (`results.json`, `report.md`, `screenshots/`), with a `latest` symlink.

*(Note: Pull requests run `pnpm run check:regression-suite` (pure file gate) and do not run the Docker Chromium stack automatically; execute browser runs via `/author-regression-test` or `/regression-replay-pr`.)*

---

## 3. Authoring Regression Tests for OpenApps & Custom MJ Apps

OpenApp and custom MJ application teams reuse the exact same `ComputerUseTestDriver`, `mj test regression new`, and `check:regression-suite` infrastructure — zero custom harness required.

### Step 1: Register Your App in `open-apps.json` (if adding to core monorepo)

Add your app entry and `EntityPrefix` to `metadata-optional/regression-test/open-apps.json` (matching `docker/regression/open-apps.json`):

```json
{
  "Apps": {
    "my-custom-app": {
      "EntityPrefix": "MyApp"
    }
  }
}
```

### Step 2: Scaffold with `mj test regression new` (Never Hand-Copy!)

Hand-copying an existing test JSON reuses its `primaryKey` UUID and corrupts suite sync. Always scaffold with the CLI:

```bash
pnpm mj test regression new \
  --name "MyApp Order Approval Flow" \
  --goal "Open the Orders app, filter pending orders, select the seeded sample order, click Approve, and verify the status badge updates to Approved." \
  --criteria "Orders app renders with at least one pending order" \
  --criteria "Status badge reads Approved after clicking Approve" \
  --priority P1 \
  --apps my-custom-app \
  --tags "orders,approval" \
  --start-path "/app/orders" \
  --max-steps 25
```

- `--apps` emits `app:my-custom-app` tags in `Tags`.
- `--from T149` clones `Configuration` from an existing test without copying its replay scripts.
- `--dry-run` previews the generated JSON without writing files.

### Step 3: Follow Replay-Friendly Goal Writing Rules

To earn a fast, `$0`-after-recording promoted replay script:
1. Target controls with an ARIA role and label (avoid coordinate-only canvas clicks or hover-only icons).
2. Split sequential state-changing clicks into separate steps (e.g., *"open the dropdown as the only action of that step, then select the option on the next step"*).
3. Reference seeded deterministic records only — never depend on timestamps, counts, or records created by another test.
4. State a single unambiguous success outcome (never *"saves OR shows a validation error"*).

### Step 4: Validate, Run & Promote Script

```bash
# Pure file/tag/parity check (validates app:<name> and EntityPrefix coverage)
pnpm run check:regression-suite

# Run your test in Docker against the clean snapshot
mj test regression up --test "T194 - MyApp Order Approval Flow"

# After verifying the green run, promote its recorded replay script
mj test scripts --promote --test "T194 - MyApp Order Approval Flow" --yes
```

Next: **[Plugin Architecture & Custom Drivers](plugin-architecture-and-custom-drivers.md)** to build custom drivers and oracles for non-AI and specialized MJ workloads.
