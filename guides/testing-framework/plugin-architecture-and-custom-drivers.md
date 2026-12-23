# Plugin Architecture & Custom Drivers

> **Testing Framework Guide:** [Hub](README.md) · [Workbench & UI Tour](workbench-and-ui.md) · [Agent Evals & MJ Bench](agent-evals-and-mj-bench.md) · [Computer Use & Regression](computer-use-and-regression-testing.md) · **Plugin Architecture & Custom Drivers**  
> **Packages:** [TestingFramework](../../packages/TestingFramework/README.md) · [`@memberjunction/testing-engine`](../../packages/TestingFramework/Engine/README.md) · [`@memberjunction/testing-engine-base`](../../packages/TestingFramework/EngineBase/README.md) · [`@memberjunction/testing-harbor`](../../packages/TestingFramework/Harbor/README.md) · [`@memberjunction/testing-integration`](../../packages/TestingFramework/testing-integration/README.md)

The MemberJunction Testing Framework is **general-purpose test infrastructure**, not solely an AI evaluation harness. Any test target — HTTP/GraphQL APIs, SQL migrations, MJ Actions, workflows, container sandboxes, or custom business invariants — plugs into `TestEngine` through two minimal contracts:

1. **`BaseTestDriver`** (discovered via **`@RegisterClass(BaseTestDriver, '<DriverClassKey>')`**) — executes a target system and returns a `DriverExecutionResult`.
2. **`IOracle`** (implements `readonly type: string; evaluate(input, config)`) — scores or validates the captured output and returns an `OracleResult`.

> [!IMPORTANT]
> **Registration asymmetry:** Test **drivers** use `@RegisterClass(BaseTestDriver, '<Key>')` and resolve through `MJGlobal.ClassFactory` using `MJ: Test Types.DriverClass`. **Oracles do NOT use `@RegisterClass`** — built-in oracles register in `TestEngine.registerBuiltInOracles()`, and custom oracles load via `--oracles-module` on `mj test run` / `mj test suite` or programmatic registration.

---

## Core Plugin Contracts

### `BaseTestDriver` Lifecycle

```typescript
import { BaseTestDriver, type DriverExecutionContext, type DriverExecutionResult } from '@memberjunction/testing-engine';
import type { SuiteFixtureContext, ValidationError, ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';

export abstract class BaseTestDriver {
    public get Provider(): IMetadataProvider { /* per-provider scoped */ }
    public supportsCancellation(): boolean { return false; }

    public abstract Execute(context: DriverExecutionContext): Promise<DriverExecutionResult>;
    public abstract Validate(test: MJTestEntity): Promise<ValidationResult>;

    // Optional suite-level hooks
    public async SetupSuite(context: SuiteFixtureContext, contextUser: UserInfo): Promise<void> {}
    public async TeardownSuite(context: SuiteFixtureContext, contextUser: UserInfo): Promise<void> {}
}
```

Timeout resolution priority in `BaseTestDriver`:
`configOverride.maxExecutionTimeMs` / `configOverride.maxExecutionTime` → `Configuration.maxExecutionTime` → `test.MaxExecutionTimeMS` → `300000` (`DEFAULT_TEST_TIMEOUT_MS`).

---

## Example 1: REST / GraphQL API Contract & Latency Driver

A strongly-typed driver that hits any HTTP/GraphQL endpoint, enforces a latency budget, checks HTTP status and JSON body, and returns structured output for downstream `schema-validate` or `exact-match` oracles.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseTestDriver, type DriverExecutionContext, type DriverExecutionResult } from '@memberjunction/testing-engine';
import type { ValidationError, ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';

interface ApiContractInput {
    url: string;
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
}

interface ApiContractConfig {
    expectedStatus?: number;
    maxLatencyMs?: number;
    timeoutMs?: number;
}

@RegisterClass(BaseTestDriver, 'ApiContractTestDriver')
export class ApiContractTestDriver extends BaseTestDriver {
    public override supportsCancellation(): boolean {
        return true;
    }

    public async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const input = JSON.parse(test.InputDefinition ?? '{}') as Partial<ApiContractInput>;
        const errors: ValidationError[] = [];
        if (!input.url) errors.push({ category: 'input', field: 'url', message: 'InputDefinition.url is required' });
        if (!input.method) errors.push({ category: 'input', field: 'method', message: 'InputDefinition.method is required' });
        return { valid: errors.length === 0, errors, warnings: [] };
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const input = JSON.parse(context.test.InputDefinition ?? '{}') as ApiContractInput;
        const config = JSON.parse(context.test.Configuration ?? '{}') as ApiContractConfig;
        const expectedStatus = config.expectedStatus ?? 200;
        const start = performance.now();

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 30_000);

        try {
            const response = await fetch(input.url, {
                method: input.method,
                headers: { 'content-type': 'application/json', ...(input.headers ?? {}) },
                body: input.body ? JSON.stringify(input.body) : undefined,
                signal: controller.signal,
            });
            const latencyMs = Math.round(performance.now() - start);
            const rawText = await response.text();
            let parsedBody: unknown = rawText;
            try {
                parsedBody = JSON.parse(rawText);
            } catch {
                // Keep raw text when response is non-JSON
            }

            const statusOk = response.status === expectedStatus;
            const latencyOk = config.maxLatencyMs === undefined || latencyMs <= config.maxLatencyMs;
            const passed = statusOk && latencyOk;

            const oracleResults = [
                {
                    oracleType: 'http-status',
                    passed: statusOk,
                    score: statusOk ? 1 : 0,
                    message: `Expected HTTP ${expectedStatus}, received ${response.status}`,
                },
                {
                    oracleType: 'latency-budget',
                    passed: latencyOk,
                    score: latencyOk ? 1 : 0,
                    message: `Observed ${latencyMs}ms (budget: ${config.maxLatencyMs ?? 'none'}ms)`,
                },
            ];
            const passedChecks = oracleResults.filter((r) => r.passed).length;

            return {
                targetType: 'API Endpoint',
                targetLogId: input.url,
                status: passed ? 'Passed' : 'Failed',
                score: passed ? 1 : 0,
                actualOutput: { status: response.status, latencyMs, body: parsedBody },
                oracleResults,
                passedChecks,
                failedChecks: oracleResults.length - passedChecks,
                totalChecks: oracleResults.length,
                totalCost: 0,
                durationMs: latencyMs,
            };
        } catch (error) {
            return {
                targetType: 'API Endpoint',
                targetLogId: input.url,
                status: 'Error',
                score: 0,
                errorMessage: error instanceof Error ? error.message : String(error),
                oracleResults: [],
                passedChecks: 0,
                failedChecks: 0,
                totalChecks: 0,
                totalCost: 0,
                durationMs: Math.round(performance.now() - start),
            };
        } finally {
            clearTimeout(timer);
        }
    }
}
```

---

## Example 2: SQL / Data Quality & Migration Parity Driver

Executes read-only invariant queries via `RunQuery` (respecting MJ's provider abstraction — never raw database imports in shared packages) to catch orphaned records, bad migrations, or schema parity regressions across SQL Server and PostgreSQL.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { RunQuery } from '@memberjunction/core';
import { BaseTestDriver, type DriverExecutionContext, type DriverExecutionResult } from '@memberjunction/testing-engine';
import type { ValidationError, ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';

interface DataQualityInput {
    queryName: string;
    parameters?: Record<string, string | number | boolean>;
    expectedRowCount: number;
}

@RegisterClass(BaseTestDriver, 'DataQualityTestDriver')
export class DataQualityTestDriver extends BaseTestDriver {
    public async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const input = JSON.parse(test.InputDefinition ?? '{}') as Partial<DataQualityInput>;
        const errors: ValidationError[] = [];
        if (!input.queryName) errors.push({ category: 'input', field: 'queryName', message: 'InputDefinition.queryName is required' });
        if (typeof input.expectedRowCount !== 'number') {
            errors.push({ category: 'input', field: 'expectedRowCount', message: 'InputDefinition.expectedRowCount must be a number' });
        }
        return { valid: errors.length === 0, errors, warnings: [] };
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const input = JSON.parse(context.test.InputDefinition ?? '{}') as DataQualityInput;
        const start = performance.now();

        const rq = new RunQuery();
        const result = await rq.RunQuery(
            { QueryName: input.queryName, Parameters: input.parameters },
            context.contextUser
        );
        const durationMs = Math.round(performance.now() - start);

        if (!result.Success) {
            return {
                targetType: 'Data Quality Query',
                targetLogId: input.queryName,
                status: 'Error',
                score: 0,
                errorMessage: result.ErrorMessage ?? 'Query execution failed',
                oracleResults: [],
                passedChecks: 0,
                failedChecks: 0,
                totalChecks: 0,
                totalCost: 0,
                durationMs,
            };
        }

        const observedRows = result.Results.length;
        const passed = observedRows === input.expectedRowCount;

        return {
            targetType: 'Data Quality Query',
            targetLogId: input.queryName,
            status: passed ? 'Passed' : 'Failed',
            score: passed ? 1 : 0,
            actualOutput: { queryName: input.queryName, observedRows, sample: result.Results.slice(0, 10) },
            oracleResults: [
                {
                    oracleType: 'row-count-invariant',
                    passed,
                    score: passed ? 1 : 0,
                    message: `Expected ${input.expectedRowCount} row(s), observed ${observedRows}`,
                },
            ],
            passedChecks: passed ? 1 : 0,
            failedChecks: passed ? 0 : 1,
            totalChecks: 1,
            totalCost: 0,
            durationMs,
        };
    }
}
```

---

## Example 3: Action / Workflow Execution Driver

Runs any registered **`MJ: Actions`** record through `ActionEngineServer` with strongly typed parameters and verifies both `ResultCode` and output parameter assertions.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { ActionEngineServer } from '@memberjunction/actions';
import type { ActionParam } from '@memberjunction/actions-base';
import { BaseTestDriver, type DriverExecutionContext, type DriverExecutionResult } from '@memberjunction/testing-engine';
import type { ValidationError, ValidationResult } from '@memberjunction/testing-engine-base';
import type { MJTestEntity } from '@memberjunction/core-entities';

interface ActionTestInput {
    actionId: string;
    params: Array<{ Name: string; Value: unknown; Type: ActionParam['Type'] }>;
}

interface ActionExpectedOutcomes {
    expectedResultCode: string;
    requiredOutputParams?: string[];
}

@RegisterClass(BaseTestDriver, 'ActionExecutionTestDriver')
export class ActionExecutionTestDriver extends BaseTestDriver {
    public async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const input = JSON.parse(test.InputDefinition ?? '{}') as Partial<ActionTestInput>;
        const errors: ValidationError[] = [];
        if (!input.actionId) errors.push({ category: 'input', field: 'actionId', message: 'InputDefinition.actionId is required' });
        return { valid: errors.length === 0, errors, warnings: [] };
    }

    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const input = JSON.parse(context.test.InputDefinition ?? '{}') as ActionTestInput;
        const expected = JSON.parse(context.test.ExpectedOutcomes ?? '{}') as ActionExpectedOutcomes;
        const start = performance.now();

        await ActionEngineServer.Instance.Config(false, context.contextUser);
        const actionEntity = ActionEngineServer.Instance.Actions.find((a) => a.ID === input.actionId);
        if (!actionEntity) {
            return {
                targetType: 'Action',
                targetLogId: input.actionId,
                status: 'Error',
                score: 0,
                errorMessage: `Action ${input.actionId} not found`,
                oracleResults: [],
                passedChecks: 0,
                failedChecks: 0,
                totalChecks: 0,
                totalCost: 0,
                durationMs: Math.round(performance.now() - start),
            };
        }

        const params: ActionParam[] = input.params.map((p) => ({ Name: p.Name, Value: p.Value, Type: p.Type }));
        const actionResult = await ActionEngineServer.Instance.RunAction({
            Action: actionEntity,
            Params: params,
            ContextUser: context.contextUser,
        });
        const durationMs = Math.round(performance.now() - start);

        const codeOk = actionResult.Result?.ResultCode === expected.expectedResultCode;
        const missingOutputs = (expected.requiredOutputParams ?? []).filter(
            (name) => !actionResult.Params?.some((p) => p.Name === name && p.Value !== undefined)
        );
        const outputsOk = missingOutputs.length === 0;
        const passed = codeOk && outputsOk;
        const oracleResults = [
            {
                oracleType: 'action-result-code',
                passed: codeOk,
                score: codeOk ? 1 : 0,
                message: `Expected ResultCode "${expected.expectedResultCode}", got "${actionResult.Result?.ResultCode}"`,
            },
            {
                oracleType: 'required-output-params',
                passed: outputsOk,
                score: outputsOk ? 1 : 0,
                message: outputsOk ? 'All required output params present' : `Missing: ${missingOutputs.join(', ')}`,
            },
        ];
        const passedChecks = oracleResults.filter((r) => r.passed).length;

        return {
            targetType: 'Action',
            targetLogId: actionEntity.ID,
            status: passed ? 'Passed' : 'Failed',
            score: passed ? 1 : 0,
            actualOutput: { resultCode: actionResult.Result?.ResultCode, params: actionResult.Params },
            oracleResults,
            passedChecks,
            failedChecks: oracleResults.length - passedChecks,
            totalChecks: oracleResults.length,
            totalCost: 0,
            durationMs,
        };
    }
}
```

---

## Example 4: Harbor Sandbox Driver (`HarborTaskDriver` + `SubstrateSandboxProvider`)

MemberJunction ships **`HarborTaskDriver`** (`@RegisterClass(BaseTestDriver, 'HarborTaskDriver')`, `MJ: Test Types` = `"Harbor Task"`) to execute external benchmark/verification bundles in **strictly isolated, air-gapped sandboxes** powered by **`SubstrateSandboxProvider`** (`@memberjunction/ai-agent-harness`).

### Enforced Contract C/S-2 Security Invariants (Fail-Closed)

Before provisioning any container, `HarborTaskDriver` enforces:
1. **Provider locked to `'substrate'`** — zero local fallback (`allowLocalFallback: true` is rejected).
2. **Air-gapped network** — `networkPolicy: 'none'` (or `'no-network'`); `allow_internet: true` is rejected.
3. **Immutable pinned OCI digest** — `repo@sha256:<64-lowercase-hex>` required; mutable `sourceSnapshotTag` is forbidden.
4. **Separate verifier sandbox** — `instruction.md` enters the agent sandbox; `tests/` materializes **only** in a clean second verifier sandbox after agent teardown and bounded artifact transfer (`separateVerifier: false` rejected).
5. **No privilege escalation** — rejects host mounts, `workspace.mode: 'attach'`, `privileged`, `capAdd`, `hostNetwork`, `hostPid`, `hostIpc`, `allowRoot` / `runAsRoot`, and unsafe `securityOpt`.
6. **Secret stripping** — host/secret environment variables matching `SECRET_ENV_NAME_REGEX` are stripped automatically.
7. **Authoritative reward parsing** — `ParseHarborReward` parses `logs/verifier/reward.json` (default `RewardPath`).

### Programmatic Invocation with `SubstrateSandboxProvider`

```typescript
import { HarborTaskDriver } from '@memberjunction/testing-engine';
import { SubstrateSandboxProvider } from '@memberjunction/ai-agent-harness';

const sandboxProvider = new SubstrateSandboxProvider({
    atespace: process.env.SUBSTRATE_ATESPACE ?? 'mj-default',
    ateApiAddress: process.env.SUBSTRATE_ATE_API_URL,
    ateRouterAddress: process.env.SUBSTRATE_ATE_ROUTER_URL,
    actorTemplateName: process.env.SUBSTRATE_ACTOR_TEMPLATE ?? 'mj-harness-sandbox',
    warmIdleTtlSeconds: 300,
    preferredFidelity: 'DISK',
});

const driver = new HarborTaskDriver({
    SandboxProvider: sandboxProvider,
    SubstrateOptions: {
        atespace: 'mj-harbor-evals',
        warmIdleTtlSeconds: 300,
        preferredFidelity: 'DISK',
    },
});
```

### Harbor CLI Workflow (`mj harbor`)

Harbor commands live at the **top-level `mj harbor` namespace** (not `mj test harbor`):

```bash
# Validate a Harbor bundle directory or archive
mj harbor validate ./my-task --require-pinned-image --require-air-gapped --json

# Import bundle into MJ: Tests mapping JSON
mj harbor import ./my-task --out ./mapped-test.json --include-previews --require-pinned-image --require-air-gapped --json

# Export a mapping JSON into a clean directory (refuses non-empty dir)
mj harbor export ./mapped-test.json --out ./exported-bundle --network-policy none

# Parse and threshold-check a verifier reward file
mj harbor reward ./logs/verifier/reward.json --threshold 1 --json
```

---

## Example 5: Custom Deterministic & Judge Oracles (`IOracle`)

Custom oracles implement **`IOracle`** from `@memberjunction/testing-engine` and load cleanly at CLI runtime via `--oracles-module ./path/to/my-oracles.ts` (or programmatic registry setup).

```typescript
import type { IOracle, OracleConfig, OracleInput, OracleResult } from '@memberjunction/testing-engine';

/**
 * Deterministic oracle verifying that an output contains zero forbidden PII or secret patterns.
 */
export class NoSecretLeakOracle implements IOracle {
    public readonly type = 'no-secret-leak';

    public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
        const patterns = (config.patterns as string[] | undefined) ?? [
            'sk-[A-Za-z0-9]{20,}',
            'AKIA[0-9A-Z]{16}',
            '-----BEGIN (RSA|EC|OPENSSH) PRIVATE KEY-----',
        ];
        const haystack = typeof input.actualOutput === 'string'
            ? input.actualOutput
            : JSON.stringify(input.actualOutput ?? '');

        const hits = patterns.filter((pattern) => new RegExp(pattern).test(haystack));
        const passed = hits.length === 0;

        return {
            oracleType: this.type,
            passed,
            score: passed ? 1 : 0,
            message: passed ? 'No secret patterns detected' : `Matched forbidden pattern(s): ${hits.join(', ')}`,
            details: { matchedPatterns: hits },
        };
    }
}

/**
 * Weighted judge-style oracle enforcing structured executive-summary completeness.
 */
export class ExecutiveSummaryStructureOracle implements IOracle {
    public readonly type = 'exec-summary-structure';

    public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
        const requiredSections = (config.requiredSections as string[] | undefined) ?? [
            'Summary',
            'Risks',
            'Next Steps',
        ];
        const text = typeof input.actualOutput === 'string'
            ? input.actualOutput
            : JSON.stringify(input.actualOutput ?? '');

        const present = requiredSections.filter((section) =>
            new RegExp(`(^|\\n)#+\\s*${section}\\b|\\b${section}:`, 'i').test(text)
        );
        const ratio = requiredSections.length === 0 ? 1 : present.length / requiredSections.length;
        const threshold = typeof config.passThreshold === 'number' ? config.passThreshold : 1;

        return {
            oracleType: this.type,
            passed: ratio >= threshold,
            score: ratio,
            message: `Found ${present.length}/${requiredSections.length} required sections`,
            details: {
                presentSections: present,
                missingSections: requiredSections.filter((s) => !present.includes(s)),
            },
        };
    }
}

// `LoadOraclesModule` discovers every named class (no-arg constructor) or
// object instance export implementing `{ type: string, evaluate: fn }`.
// Export classes or instances directly — do NOT wrap them in an array.
```

Run tests using your custom oracle module without modifying `@memberjunction/testing-engine`:

```bash
mj test run --name "My Security Eval" --oracles-module ./dist/my-oracles.js --verbose
mj test suite --name "Release Checks" --oracles-module ./dist/my-oracles.js --parallel --max-parallel 4
```

### Registering a New `MJ: Test Types` Row for Your Custom Driver

After implementing your `BaseTestDriver` subclass and rebuilding (running `mj:manifest` if adding a new `@RegisterClass` in a workspace package), seed a metadata row under `metadata/test-types/`:

```json
{
  "fields": {
    "Name": "API Contract",
    "Description": "Validates HTTP/GraphQL contracts and latency budgets",
    "DriverClass": "ApiContractTestDriver",
    "IsActive": true
  }
}
```

Push metadata with `mj sync push` and your new test type immediately appears in the Testing Explorer, `mj test list --types`, and `MJ: Tests` Form!

Back to **[Testing Framework Hub](README.md)**.
