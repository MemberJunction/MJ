# MJ Explorer Regression Tests

LLM-driven browser regression tests that exercise MJ Explorer end-to-end. Each test is a metadata record (`MJ: Tests` entity, TestType `Computer Use`) executed by the **ComputerUseTestDriver** — headless Chromium driven by an LLM controller, validated by an LLM judge plus deterministic oracles.

## Why this lives under `metadata-optional/`

These are **test-only** records. Like `metadata-optional/integration-test/`, the regression tests and their suite live in the opt-in `metadata-optional/` sibling root, **NOT** the default-pushed `metadata/` tree, so they never reach a base/production instance that only syncs `metadata/`. Seed them explicitly:

```bash
mj sync push --dir=metadata-optional/regression-test
```

The `Computer Use` TestType row itself stays in the normal `metadata/test-types/` tree (it is just a type definition, no test data). The pre-consolidation regression tests (the original `T01`–`T25` that shipped in `metadata/tests/regression/`) are removed from every instance by [`migrations/v6/V202609181937__v6.2.x__Prune_Pre_Consolidation_ComputerUse_Tests.sql`](../../migrations/v6/V202609181937__v6.2.x__Prune_Pre_Consolidation_ComputerUse_Tests.sql), which drops their suite memberships and then the test rows themselves. It is a migration rather than metadata delete records because a `deleteRecord` directive re-stamps `deletedAt` into its own file on every database where the row is still present, which leaves the committed tree dirty on every CI run.

## Quick Reference

```bash
# Run the full suite via Docker
mj test regression up

# Run only some tests of the suite via Docker (exact names; repeat --test)
mj test regression up --test "T001 - Login Smoke" --test "T002 - Data Explorer Open Record"

# Compare the two most recent runs
mj test regression compare

# Check the test files and suite members (no database)
pnpm run check:regression-suite

# Run a single test (against your local DB / dev stack)
mj test run --name "T001 - Login Smoke"
```

## Directory Layout

```
metadata-optional/regression-test/
├── .mj-sync.json                       # Root config (directoryOrder: tests → test-suites)
├── tests/
│   ├── .mj-sync.json                   # Entity: MJ: Tests (pull filter scopes to TestType 'Computer Use')
│   └── regression/
│       ├── .T001-login-smoke.json      # Test definition (one file per test)
│       ├── .T002-home-application-load.json
│       ├── ...
│       └── .T155-deep-link-app-url-navigation.json  # 155 tests, contiguous T001–T155
└── test-suites/
    ├── .mj-sync.json                   # Entity: MJ: Test Suites (+ MJ: Test Suite Tests members)
    ├── .regression-suite.json          # "MJ Explorer Regression Suite" + ordered member mappings
    └── context/
        └── mjexplorer-context.md       # Shared applicationContext (@file-referenced by the suite)
```

Tests process before suites (`directoryOrder` in the root `.mj-sync.json`) so the suite's `@lookup:MJ: Tests.Name=...` member references resolve.

## Anatomy of a Test Definition

Every test file has the same top-level shape (system fields like `primaryKey` and `sync` are auto-managed by `mj sync push` — never write them by hand):

```json
{
  "fields": {
    "TypeID": "@lookup:MJ: Test Types.Name=Computer Use",
    "Name": "T001 - Login Smoke",
    "Description": "What this test verifies, in one or two sentences.",
    "InputDefinition": { /* see below */ },
    "ExpectedOutcomes": { /* see below */ },
    "Configuration":   { /* see below */ },
    "Status": "Active",
    "Tags": "P0,regression,smoke"
  }
}
```

### `InputDefinition` — what the agent should do

```json
{
  "goal": "Plain-English description the LLM controller follows.",
  "startUrl": "http://localhost:4200",
  "allowedDomains": ["localhost", "*.auth0.com"],
  "auth": {
    "bindings": [{
      "domains": ["localhost", "*.auth0.com"],
      "method": {
        "Type": "Basic",
        "Username": "{{authUsername}}",
        "Password": "{{authPassword}}",
        "Strategy": "FormLogin"
      }
    }]
  }
}
```

- **`goal`**: the prompt the controller LLM follows. Be specific about the success state (e.g. "verify the dashboard renders with the user's apps visible") rather than the steps to take. The controller decides the steps.
- **`startUrl`**: where the browser opens.
- **`allowedDomains`**: hostnames the controller is allowed to navigate to (other domains get blocked). Always include `localhost` and `*.auth0.com` for login.
- **`auth.bindings`**: how to handle login pages. The `FormLogin` strategy fills `input[name=username]` / `input[name=password]` and clicks submit when it sees the configured domain.

### `ExpectedOutcomes` — what counts as success

```json
{
  "goalCompleted": true,
  "finalUrlPattern": "^http://localhost:4200(?!/login|/callback)",
  "minConfidence": 0.7,
  "maxSteps": 30,
  "judgeValidationCriteria": [
    "User is logged in and past the Auth0 login screen",
    "MJ Explorer application is visible with navigation elements"
  ]
}
```

- **`finalUrlPattern`**: regex the final browser URL must match. Used by the `url-match` oracle.
- **`minConfidence`**: minimum confidence the LLM judge must report for goal-completion to pass.
- **`maxSteps`**: hard cap on controller iterations. If the agent burns through this without succeeding, the test fails.
- **`judgeValidationCriteria`**: bullet points the judge LLM uses to decide whether the goal was met. Be concrete — these are evaluated against the final screenshot.

### `Configuration` — execution & scoring

```json
{
  "headless": true,
  "maxSteps": 30,
  "maxExecutionTime": 300000,
  "screenshotHistoryDepth": 3,
  "viewportWidth": 1280,
  "viewportHeight": 720,
  "controllerPromptName": "Computer Use - Controller",
  "judgePromptName":      "Computer Use - Judge",
  "judgeFrequency": "EveryNSteps:3",
  "oracles": [
    { "type": "goal-completion", "weight": 0.5, "config": { "minConfidence": 0.7 } },
    { "type": "url-match",       "weight": 0.3, "config": { "pattern": "^http://localhost:4200(?!/login|/callback)" } },
    { "type": "step-count",      "weight": 0.2, "config": { "maxSteps": 30 } }
  ],
  "scoringWeights": {
    "goal-completion": 0.5,
    "url-match":       0.3,
    "step-count":      0.2
  }
}
```

- **`maxExecutionTime`**: hard timeout in ms. If the test wall-clock exceeds this, it's killed.
- **`screenshotHistoryDepth`**: number of recent screenshots passed to the controller as visual context.
- **`judgeFrequency`**: how often the LLM judge re-evaluates progress. `EveryNSteps:3` runs the judge on steps 3, 6, 9, etc. Use `EveryStep` for short tests; `OnStagnation:N` for long ones.
- **`oracles`**: scoring functions. The three built-in ones (`goal-completion`, `url-match`, `step-count`) are usually enough.

## Tags & Priority

Tags drive reporting and (eventually) release-gating logic. The convention:

| Tag | Meaning | Required for release |
|---|---|---|
| `P0` | Critical path — login, navigation, basic CRUD | Yes |
| `P1` | Core functionality — workflows, admin, AI features | Yes |
| `P2` | Extended functionality — settings, lists, dashboards | No |
| `P3` | Resilience & edge cases | No |

Always add `regression` as a tag too. Other useful tags: `smoke`, `crud`, `auth`, `dashboard`.

## Adding a New Test

The `author-regression-test` Claude skill runs these steps from your branch's UI changes: it lists
the related tests, proposes new ones, and scaffolds them.

A PR does not run the regression suite. A test runs only when you invoke a skill:
`/author-regression-test` can run the new test and record its first replay script, and
`/regression-replay-pr` runs the suite for a branch. Without either, the next harvest records the
new test's script.

1. **Scaffold it.** The command picks the next free number, writes the test file, adds the suite member, and runs the parity check. It does not touch a database.
   ```bash
   pnpm mj test regression new --name "My new test" --priority P1 --tags my-area \
     --start-path /app/my-app --goal "What success looks like on screen." \
     --criteria "First visible proof" --criteria "Second visible proof"
   ```
   Add `--from T041` to copy the `Configuration` of a similar test (its replay scripts are not copied), and `--dry-run` to preview.
2. **Read the new file** and sharpen `goal`, `judgeValidationCriteria`, `finalUrlPattern`, and `maxSteps` (5 for a simple click, 15+ for multi-step workflows). Keep the generated `primaryKey`: every record needs one.
3. **Check the suite**: `pnpm run check:regression-suite`. CI runs the same check on every PR.
4. **If another PR takes the same number first**, the parity check fails after you rebase. Renumber the file, its `Name`, and its suite member.

## Replay Scripts

A passing run records the actions it took as a **replay script**, so a later run can re-drive the
test deterministically instead of paying for an LLM to rediscover the same path.

**30 MJ Core `ReplayScript` recordings are committed under `regression/scripts/`**, each verified end-to-end against a clean migrated MJ Core database (cold LLM recording + warm `replay-with-heal` verification with `0` LLM fallbacks and `%baseUrl%` parameterization). Tests without a committed script continue to run on the LLM tier until their scripts are recorded and verified.

Once recorded, scripts live in `regression/scripts/`, one file per test, referenced from the test's
`Configuration`:

```json
"Configuration": {
  "maxSteps": 35,
  "ReplayScript": "@file:regression/scripts/t001-login-smoke.json"
}
```

**The files are the source of truth, not the database.** The ephemeral docker DB is wiped between
runs, and the entrypoint pushes this folder on every startup — so a script that exists only in the
database is gone by the next run. Git is what makes a script durable, and it makes the diff
reviewable in a PR, which is where a change to how the suite drives the app belongs.

`tests/.mj-sync.json` is what wires this up:

```json
"externalizeFields": [
  { "field": "Configuration.ReplayScript", "pattern": "@file:regression/scripts/{Name}.json" },
  { "field": "Configuration.PendingReplayScript", "pattern": "@file:regression/scripts/{Name}.pending.json" }
]
```

The dotted path externalizes just that property, leaving the hand-authored `maxSteps` / `oracles` /
`judgeFrequency` keys inline and readable. Push resolves the reference on the way back in, so no
push-side configuration is needed.

Three things worth knowing:

- **A test that never recorded a script has no file and no `ReplayScript` key.** Pull skips absent
  properties entirely, so those test definitions stay byte-identical.
- **A re-derived script lands in `PendingReplayScript`, not `ReplayScript`.** Once a test has a
  promoted script, a run that produces a different one parks it in the review slot rather than
  silently rewriting how the suite drives the app. Use `mj test scripts` to see the drift, then
  `--promote` or `--discard`. `mj test scripts --format=md --output=drift.md` writes the drift
  report as markdown for a PR body (`--format=json` for scripts).
- **Pulling without those `externalizeFields` entries inlines every script.** Externalization is
  driven by the config, not by what the file already contains — so a pull with the entries removed
  writes the scripts into the test JSONs and orphans the files.

**Getting scripts into git.** The `regression-replay-pr` Claude skill (type `/regression-replay-pr`;
an agent does not start it on its own) runs the suite on your machine for any branch (usually `next`), pulls the scripts back into these files, checks that only script
files and their `ReplayScript`/`PendingReplayScript` references changed, and opens a PR. It does not
promote a pending script by itself: the PR body lists each pending script with its drift report,
for a person to promote or discard.

## Tuning Failing Tests

When a test fails, the first questions to ask:

1. **Did the controller hit `maxSteps`?** Check `report.md` step count vs limit. If the workflow legitimately needs more steps, raise `maxSteps` and `step-count` oracle's threshold.
2. **Did the URL match fail?** Look at the actual `finalUrl` in `results.json` — your `finalUrlPattern` regex may be too strict (escape `?` and `.`, allow trailing IDs, etc.).
3. **Did the judge fail with low confidence?** Read the `judgeReason` in the goal-completion oracle's `details`. Often the judge needs more specific `judgeValidationCriteria`.
4. **Is the test flaky?** Run it 3–5 times. If results vary wildly, the goal description is probably ambiguous — be more specific about what success looks like visually.

## Authentication

The test user (`computeruse@bluecypress.io`) is seeded into the Docker DB by `docker/regression/test-metadata/users/.users.json` with both `UI` and `Integration` roles. The `Integration` role is what gives the user permission to create/edit records (needed for the create/edit tests).

If you add a test that needs broader permissions, update `docker/regression/test-metadata/users/.users.json` to assign additional roles via the `MJ: User Roles` related entity.

## Where Results Go

After every Docker run, results land in `docker/regression/test-results/run-{TIMESTAMP}/`:

- `results.json` — full test outcomes (machine-readable, used by `mj test compare`)
- `report.md` — human-readable summary
- `screenshots/T001_Login_Smoke/step_01.png` — one screenshot per step

A `latest` symlink in `test-results/` always points at the most recent run. Runs **never** overwrite each other — the timestamped folders are permanent until you delete them.

## Related Docs

- [docker/regression/REGRESSION_TESTING.md](../../docker/regression/REGRESSION_TESTING.md) — running and debugging the Docker stack
- [docker/CLAUDE.md](../../docker/CLAUDE.md) — Docker environment overview (workbench + regression)
- [plans/regression-testing/plan.md](../../plans/regression-testing/plan.md) — original design doc
