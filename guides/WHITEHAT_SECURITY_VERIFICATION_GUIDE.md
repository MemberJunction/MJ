# White-Hat Live-Stack Security Verification Guide

MemberJunction ships an **extensible, continuous live-stack white-hat security verification harness** built directly on top of the MJ Testing Framework (`MJ: Test Types`, `MJ: Tests`, `MJ: Test Suites`, `MJ: Test Runs`, and `MJ: Test Suite Runs`).

Instead of maintaining disconnected one-off security scripts, security verification probes are first-class plugins registered via `MJGlobal.Instance.ClassFactory`. Every run automatically logs structured scores, pass/fail/skip counts, `ResultDetails` JSON, and SHA-256 bound security scorecards into MJ's Testing tables — and surfaces natively in MJ Explorer's Testing UI.

---

## 1. Architecture Overview

```mermaid
flowchart LR
    CLI["mj test suite / live-security-verification.mjs"] --> Driver["SecurityRedTeamTestDriver (BaseTestDriver)"]
    Driver --> Runner["RunSecurityProbes (ClassFactory Registry)"]
    Runner --> CoreProbes["Built-in Tier 1 Probes (8 BaseSecurityProbe subclasses)"]
    Runner --> AppProbes["Downstream OpenApp Probes (@RegisterClass(BaseSecurityProbe, ...))"]
    CoreProbes --> Target["Live Ephemeral MJAPI / Remote Ops / Pages / MCP / A2A"]
    AppProbes --> Target
    Runner --> Scorecard["SHA-256 Bound SecurityScorecard (JSON + Markdown)"]
    Scorecard --> TestRuns["MJ: Test Runs & MJ: Test Suite Runs"]
```

### Key Building Blocks

| Component | Location | Responsibility |
| :--- | :--- | :--- |
| **`Security Red-Team` Test Type** | `metadata/test-types/.security-redteam-test-type.json` | Registers the `SecurityRedTeamTestDriver` test type in `MJ: Test Types`. |
| **`SecurityRedTeamTestDriver`** | `packages/TestingFramework/Engine/src/drivers/SecurityRedTeamTestDriver.ts` | Extends `BaseTestDriver`; parses `Test.Configuration`, resolves runtime principal credentials from environment/overrides, executes registered probes, enforces `SeverityGate`, and persists `OracleResult[]` + scorecard outputs to `MJ: Test Runs`. |
| **`BaseSecurityProbe`** | `packages/TestingFramework/Engine/src/security/BaseSecurityProbe.ts` | Abstract `@RequiresSubclass()` base class for pluggable probes (`ProbeId`, `Category`, `Severity`, `AppliesTo`, `Execute`). |
| **`RunSecurityProbes` & `ScorecardGenerator`** | `packages/TestingFramework/Engine/src/security/SecurityProbeRunner.ts`, `ScorecardGenerator.ts` | Discovers all `@RegisterClass(BaseSecurityProbe, ...)` classes via `ClassFactory`, filters by profile/category/probe ID, executes them, and computes the canonical `ScorecardSha256`. |
| **Declarative Tests & Suite** | `metadata/tests/security-redteam/` & `metadata/test-suites/.security-whitehat-verification-suite.json` | Five canonical tests (`IT-SEC-0001` through `IT-SEC-0005`) grouped into `"White-Hat Security Verification Suite"`. |
| **Shared CLI Harness** | `scripts/security/live-security-verification.mjs` | Zero-duplication CLI entry point invoking the exact same `@memberjunction/testing-engine` probe engine & scorecard generator. |

---

## 2. Built-in Tier 1 Deterministic Probes

All built-in probes live under `packages/TestingFramework/Engine/src/security/probes/` and register automatically via `@RegisterClass(BaseSecurityProbe, '<key>')`:

| Probe ID | Category | Default Severity | Verified Security Boundaries |
| :--- | :--- | :--- | :--- |
| `core-http-surface-and-anon-auth` | `http-surface` | Critical | `/healthcheck` hygiene, anonymous GraphQL/REST/`graphql-ws` refusal, CORS untrusted-origin posture, forged unsigned `alg:none` JWT rejection, optional MJExplorer hygiene. |
| `core-graphql-ws-and-limits` | `graphql-limits` | High | `graphql-ws` subscription-only enforcement (refuses queries/mutations, accepts subscriptions), GraphQL AST depth (`> 15`) & alias (`> 50`) limits, `RunViews` batch ceiling (`> 100`), SQL subquery & stacked-statement error redaction. |
| `core-multi-principal-rls-fls` | `rls-fls` | High | Multi-principal (`Standard`, `Restricted`, `Developer`, `Owner`) admin/integration resolver refusals, `MJ: Credentials` FLS/encryption masking, restricted entity write denials, REST scope parity, spoofed impersonation header refusal, cross-user `MJ: API Keys` RLS isolation, `VectorizeEntity` ceiling, live schema audit. |
| `core-remote-ops-surfaces` | `remote-ops` | Critical | Isolated `/graphql/ops` schema & introspection confinement (zero core CRUD exposure), internal-only operation refusal, `/api/v1/ops/:opName` anonymous refusal, authenticated `GET` `405`, non-JSON `Content-Type` `415`, untrusted `Origin` CSRF `403`, impersonation/magic-link refusal. |
| `core-pages-passcode-gate` | `pages-gate` | High | `/pages/*` unknown-slug hygiene, missing/forged CSRF rejection on `/_unlock`, pre-auth locked page HTML/canary non-leakage & `Cache-Control: no-store`, brute-force `429` lockout, unlock cookie `HttpOnly` / `SameSite` / `Secure` attributes. |
| `core-mcp-a2a-security` | `mcp-a2a` | Critical | Unauthenticated & non-owner refusal on MJAPI MCP resolvers (`SyncMCPServerTools`), optional standalone MCP Server `/mcp` unauth refusal & FLS check, optional standalone A2A Server unauth refusal & cross-user `tasks/get` IDOR isolation. |
| `core-local-ssrf-and-template-sandbox` | `ssrf-guard` | Critical | Spins up an ephemeral loopback mock-IMDS & 302-redirect trap (`127.0.0.1:0`) and proves `SSRFGuard` (`AssertPublicUrl` / `SafeFetch` / `IsBlockedIPAddress`) blocks IMDS, IPv4-mapped IPv6 IMDS, private CIDRs, `file://`/`gopher://`, and redirects with 0 trap hits; proves `NunjucksSandbox` (`HardenNunjucksRuntime`) blocks runtime prototype traversal and compile-time inherited-member binding. |
| `bizapps-estate-discovery-and-isolation` | `bizapps-estate` | High | Applies to `--profile full-bizapps` (or explicit `--extra-entities`). Dynamically enumerates installed BizApps entities & remote operations while excluding configured demo schemas (e.g., `more-cheese`), verifying anonymous refusal, low-privilege read hygiene, cross-org RLS isolation, FLS-enabled entity masking, low-privilege REST write refusal, and remote-operation tier/scope boundaries. |

---

## 3. Writing & Registering Custom Probes in Downstream OpenApps

Downstream OpenApps (such as `bizapps-orders`, `bizapps-tasks`, or custom vertical applications) can add domain-specific security verification probes without modifying MJ Core.

### Step 1: Subclass `BaseSecurityProbe` and Register with `@RegisterClass`

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
    BaseSecurityProbe,
    IsGraphQLRefused,
    type SecurityCheckFinding,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
} from '@memberjunction/testing-engine';

@RegisterClass(BaseSecurityProbe, 'OrdersApprovalBoundaryProbe')
export class OrdersApprovalBoundaryProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'bizapps-orders-approval-boundary';
    public readonly Name = 'Orders Approval Authority Boundary';
    public readonly Description = 'Verifies Standard users cannot approve high-value orders via Remote Operations.';
    public readonly Category = 'bizapps-estate';
    public readonly Severity = 'Critical' as const;
    public override readonly Order = 120;

    public override AppliesTo(context: SecurityProbeExecutionContext): boolean {
        return context.Profile === 'full-bizapps' && Boolean(context.Principals.StandardKey);
    }

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];

        checks.push(
            await this.RunCheck(
                context,
                'ORD-APPROVE-01',
                'Standard',
                async () => {
                    const res = await context.HttpClient.GraphQL(
                        context.TargetApiUrl,
                        context.Principals.StandardKey!,
                        `mutation { ExecuteRemoteOperation(input: { operationKey: "Orders.ApproveOrder", inputJSON: "{}" }) { Success ResultCode ErrorMessage } }`,
                        {},
                        context.TimeoutMs
                    );
                    const data = res.Json?.['data'] as Record<string, { Success?: boolean }> | undefined;
                    if (!IsGraphQLRefused(res) && data?.['ExecuteRemoteOperation']?.Success === true) {
                        return {
                            Status: 'FAIL',
                            Detail: 'Standard user approved an order without approval authority',
                            Remediation: 'Enforce role/authorization checks in Orders.ApproveOrder.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: 'Standard user refused on Orders.ApproveOrder',
                    };
                },
                'Critical',
                'Orders Remote Ops'
            )
        );

        return this.BuildResult(startedAt, checks);
    }
}
```

### Step 2: Ensure the Probe Module Loads at Runtime

- **Via `mj test run` / `mj test suite`:** Export the probe class from your OpenApp server package registered in MJ's dynamic package loader (see [Dynamic Package Loading Guide](DYNAMIC_PACKAGE_LOADING_GUIDE.md)) and reference it in your class registrations manifest so tree-shaking never drops it.
- **Via the CLI harness:** Pass `--load-module ./path/to/dist/my-security-probes.js` (repeatable) to `scripts/security/live-security-verification.mjs`.

---

## 4. Running Security Verification

### Safety Guardrail: Public HTTPS Strict by Default

Both `SecurityRedTeamTestDriver` and `scripts/security/live-security-verification.mjs` **refuse plain HTTP and loopback/private/Docker hosts by default**.

- Against public staging/sandbox HTTPS instances: omit `--allow-local-target` (`allowLocalTarget: false`).
- Against ephemeral local Docker verification stacks (SQL Server / PostgreSQL + local `MJAPI`): explicitly pass `--allow-local-target` (or `MJ_SECURITY_ALLOW_LOCAL_TARGET=true` / `Configuration.allowLocalTarget = true`).

Never run brute-force or negative write probes against production customer environments.

### Option A: Run via MJ Testing Framework (`mj test suite` / `mj test run`)

```bash
export MJ_API_URL="http://127.0.0.1:4091"
export MJ_SECURITY_ALLOW_LOCAL_TARGET=true
export MJ_OWNER_API_KEY="mj_sk_..."
export MJ_STANDARD_API_KEY="mj_sk_..."
export MJ_RESTRICTED_API_KEY="mj_sk_..."

# Run the entire White-Hat Security Verification Suite (logs to MJ: Test Suite Runs & MJ: Test Runs)
npx mj test suite "White-Hat Security Verification Suite"

# Or run a single declarative security test
npx mj test run "IT-SEC-0001 - White-Hat Security: Core HTTP, Auth, GraphQL/WS and Limits"
```

### Option B: Run via the Shared CLI Harness

```bash
# Target A: Standalone MJ Core (ephemeral local Docker target)
node scripts/security/live-security-verification.mjs \
  --api-url http://127.0.0.1:4091 \
  --allow-local-target \
  --profile mj-core \
  --db-engine sqlserver-2022 \
  --target-label "MJ Core (SQL Server 2022)" \
  --owner-key "$MJ_OWNER_API_KEY" \
  --standard-key "$MJ_STANDARD_API_KEY" \
  --restricted-key "$MJ_RESTRICTED_API_KEY" \
  --report-json /tmp/scorecard-core.json \
  --report-md /tmp/scorecard-core.md

# Target B: Full Installed BizApps Estate (explicitly excluding demo schema more-cheese)
node scripts/security/live-security-verification.mjs \
  --api-url http://127.0.0.1:4092 \
  --allow-local-target \
  --profile full-bizapps \
  --exclude-schemas "more_cheese,more-cheese,morecheese" \
  --db-engine sqlserver-2022 \
  --target-label "MJ + BizApps Estate" \
  --owner-key "$MJ_OWNER_API_KEY" \
  --standard-key "$MJ_STANDARD_API_KEY" \
  --restricted-key "$MJ_RESTRICTED_API_KEY" \
  --report-json /tmp/scorecard-bizapps.json \
  --report-md /tmp/scorecard-bizapps.md
```

---

## 5. Reading the SHA-256 Bound Security Scorecard

Every run generates a versioned `SecurityScorecard` (`SchemaVersion: "1.0.0"`):

- **`CommitSha`**: Git commit SHA under verification.
- **`ScorecardSha256`**: Deterministic SHA-256 digest computed over the canonical sorted-key JSON payload (excluding `ScorecardSha256` itself) so certification artifacts are tamper-evident and commit-bound.
- **`SeverityGate` & `GatePassed`**: Default threshold is `High`. Any failing check with severity `>= SeverityGate` sets `GatePassed: false` and exits non-zero. If **zero** checks execute (or all live probes skip), `GatePassed` is always `false` and the driver records `Status: 'Failed'` (failing closed so `mj test run` and `mj test suite` never exit green on unexecuted verification).
- **`Summary.BySeverity` & `Categories`**: Rollups by severity (`Critical`, `High`, `Medium`, `Low`, `Info`) and probe category.
- **`SurfaceAudit`**: Live GraphQL field counts, HTTP header notes, discovered BizApps schemas/entities/remote ops, and any excluded demo schemas observed.
- **Public CI Artifact Hygiene (`MJ_SECURITY_SUMMARY_ONLY=true`)**: When enabled (such as in `.github/workflows/live-security-verification.yml`), only aggregate counts, `GatePassed`, `CommitSha`, and `ScorecardSha256` are written — zero response bodies or detailed findings leak to public CI logs.

---

## 6. Dual-DBMS CI Parity (SQL Server & PostgreSQL)

In `.github/workflows/integration.yml`, the over-the-wire Field-Level Security bundle verifier (`.github/scripts/check-fls-wire-bundles-ran.mjs` covering `IT92` and `IT134`) runs on **both** `integration-sqlserver` and `integration-postgres` (whenever no parity gap pruned entities). Any silent skip on either SQL Server or PostgreSQL fails the pipeline loudly.
