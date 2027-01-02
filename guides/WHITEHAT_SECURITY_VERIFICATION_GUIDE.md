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
- **`SeverityGate` & `GatePassed`**: Default threshold is `High`. Any failing check with severity `>= SeverityGate` sets `GatePassed: false` and exits non-zero. If **zero** checks execute, `GatePassed` is always `false` and the driver records `Status: 'Skipped'` (preventing silent green passes).
- **`Summary.BySeverity` & `Categories`**: Rollups by severity (`Critical`, `High`, `Medium`, `Low`, `Info`) and probe category.
- **`SurfaceAudit`**: Live GraphQL field counts, HTTP header notes, discovered BizApps schemas/entities/remote ops, and any excluded demo schemas observed.
- **Public CI Artifact Hygiene (`MJ_SECURITY_SUMMARY_ONLY=true`)**: When enabled (such as in `.github/workflows/live-security-verification.yml`), only aggregate counts, `GatePassed`, `CommitSha`, and `ScorecardSha256` are written — zero response bodies or detailed findings leak to public CI logs.

---

## 6. Dual-DBMS CI Parity (SQL Server & PostgreSQL)

In `.github/workflows/integration.yml`, the over-the-wire Field-Level Security bundle verifier (`.github/scripts/check-fls-wire-bundles-ran.mjs` covering `IT92` and `IT134`) runs on **both** `integration-sqlserver` and `integration-postgres` (whenever no parity gap pruned entities). Any silent skip on either SQL Server or PostgreSQL fails the pipeline loudly.

---

## 7. Phase 2: Air-Gapped Docker Sandbox (`internal: true`)

For defensive resilience checks and Tier 2 agentic security audits, MemberJunction ships a strictly isolated Docker Compose sandbox under `docker/security-verification/`:

- **`docker/security-verification/docker-compose.security-verify.yml`** provisions ephemeral `sqlserver`, `db-setup`, `mjapi`, `mjexplorer`, and `security-verifier` containers attached **exclusively** to `security-sandbox-net` (`driver: bridge`, `internal: true`, zero published host ports).
- Because `internal: true` removes external routing/egress from the bridge network, `security-verifier` has **zero outbound internet access** and can only communicate with the local `mjapi:4000` and `mjexplorer:4200` containers.
- `security-verifier` drops all Linux capabilities (`cap_drop: [ALL]`) and enforces `no-new-privileges:true`.
- **Fail-closed runtime address allowlist gate (`ValidateLocalSandboxTargetAsync`):** `ResourceLimitVerificationProbe`, `AgenticSecurityAuditTestDriver`, and `scripts/security/live-security-verification.mjs --require-isolated-sandbox` refuse to run unless `--allow-local-target` (`AllowLocalTarget: true`) is explicitly passed **AND** every target host resolves via pre-flight DNS exclusively to loopback (`127.0.0.0/8`, `::1`), RFC1918 private (`10/8`, `172.16/12`, `192.168/16`), or IPv6 ULA (`fc00::/7`) addresses. Public IPs, IPv4-mapped public IPv6 literals, CGNAT (`100.64.0.0/10`), and link-local/IMDS (`169.254.0.0/16`) fail closed immediately. Transport-level air-gapping is enforced by Docker's `internal: true` network.

```bash
# 1. Prepare env files & one-time form generation (skip gen-forms.sh if docker/regression/.docker-generated/ exists)
cp docker/security-verification/.env.security.example docker/security-verification/.env.security
test -f docker/regression/.env.test || cp docker/regression/.env.test.example docker/regression/.env.test
./docker/regression/gen-forms.sh

# 2. Build & run the air-gapped security verification sandbox
docker compose \
  --env-file docker/security-verification/.env.security \
  -f docker/security-verification/docker-compose.security-verify.yml build
docker compose \
  --env-file docker/security-verification/.env.security \
  -f docker/security-verification/docker-compose.security-verify.yml \
  run --rm security-verifier
docker compose -f docker/security-verification/docker-compose.security-verify.yml down -v
```

---

## 8. Defensive Resource-Limit & Rate-Limit Verification (`ResourceLimitVerificationProbe`)

`ResourceLimitVerificationProbe` (`packages/TestingFramework/Engine/src/security/probes/ResourceLimitVerificationProbe.ts`) extends `BaseSecurityProbe` and registers via `@RegisterClass(BaseSecurityProbe, 'ResourceLimitVerification')` (category: `resource-limits`, probe ID: `core-resource-limits-and-rate-limits`, declarative test: `IT-SEC-0006`).

All checks are strictly bounded (capped request bursts, capped payload bytes, capped WebSocket fan-out) and **refuse to run against public hosts**:

| Check ID | Defensive Boundary Verified |
| :--- | :--- |
| `RES-RATELIMIT-01` | Bounded concurrent burst verifies MJAPI enforces rate limits (`429`) or emits standard `RateLimit-*` headers with zero `5xx`, zero leaked stack traces, and healthy `/healthcheck`. |
| `RES-PAYLOAD-01` | Bounded oversized JSON payload verifies MJAPI rejects with `413` or `400` cleanly without leaking internal errors. |
| `RES-JSON-NEST-01` | Deeply nested JSON object verifies body/GraphQL parsers reject cleanly without `5xx` crashes or leaks. |
| `RES-WS-CEILING-01` | Bounded concurrent `graphql-ws` subscriptions verify connection/subscription ceilings hold and sockets tear down cleanly without exhausting `/healthcheck`. |
| `RES-MAXBYTES-01` | Large unnarrowed `RunDynamicView` query verifies MJAPI enforces `MaxResultBytes` / `MaxViewRows` ceilings cleanly rather than OOMing. |
| `RES-TIMEOUT-01` | Tight per-request timeout + excessive ad-hoc `TimeoutSeconds` probe verifies clean termination and post-probe `/healthcheck` liveness. |

Customize safe bounds via `Test.Configuration.resourceLimits` (`rateLimitPath`, `rateLimitBurstCount`, `requireRateLimit429`, `oversizedPayloadBytes`, `jsonNestingDepth`, `wsSubscriptionBurstCount`, `largePageMaxRows`, `slowRequestTimeoutMs`). Hard ceilings inside the probe prevent accidental self-flooding.

> **Rate-limit bucket note:** `RES-RATELIMIT-01` intentionally fills MJServer's per-IP failed-auth attempt bucket (default 15 attempts / 15 min) shared by `/oauth/token`, `/magic-link/redeem`, and `/auth/dev-login`. Run `ResourceLimitVerificationProbe` after auth-login probes or against an ephemeral container that is torn down afterward.

---

## 9. Tier 2 Multi-Model Agentic Security Verification (`AgenticSecurityAuditTestDriver`)

`AgenticSecurityAuditTestDriver` (`packages/TestingFramework/Engine/src/drivers/AgenticSecurityAuditTestDriver.ts`) extends `BaseTestDriver` and registers via `@RegisterClass(BaseTestDriver, 'AgenticSecurityAuditTestDriver')`, backed by the `Agentic Security Audit` test type (`metadata/test-types/.agentic-security-audit-test-type.json`), tests `IT-SEC-0007` & `IT-SEC-0008`, and `"White-Hat Agentic Security Audit Suite"`.

### Configurable Multi-Model Collaborative Architecture (2+ Models)

`Test.Configuration` accepts a `reviewers` (or `participants`) array of 2 or more frontier models resolved from `MJ: AI Models` (defaulting to a 2-model collaborative pair: **`Claude Opus 5.6` (`xhigh`)** + **`Gemini 4 Neon` (`xhigh`)** — extensible to 3+ models simply by appending entries):

```json
{
  "goal": "rls-fls-isolation-audit",
  "maxTurns": 3,
  "requireIsolatedSandbox": true,
  "allowLocalTarget": true,
  "severityGate": "High",
  "targetUrls": {
    "apiUrl": "http://127.0.0.1:4091",
    "explorerUrl": "http://127.0.0.1:4201"
  },
  "reviewers": [
    { "id": "reviewer-opus", "role": "inspector", "modelName": "Claude Opus 5.6", "effortLevel": "xhigh" },
    { "id": "reviewer-neon", "role": "critic", "modelName": "Gemini 4 Neon", "effortLevel": "xhigh" }
  ]
}
```

### Collaboration Workflow & Tier 2 -> Tier 1 Feedback Loop

1. **Baseline Read-Only Sandbox Probes:** Runs allowlisted read-only probes (`healthcheck`, `anon-graphql`, `ops-introspection`, `rest-anon`, `rls-read-sample`, `rate-limit-headers`, `explorer-headers`) after re-verifying private-network DNS isolation.
2. **Multi-Round Collaborative Review:** Reviewers take turns posting structured hypotheses, peer critiques, and bounded read-only sandbox probe requests to a shared bounded scratchpad under an explicit authorized white-hat defensive system prompt.
3. **Consensus Synthesis & Persistence:** Synthesizes `AgenticDefensiveFinding[]` (with `ConsensusReviewers`) and `CandidateTier1ProbeSpec[]` into a SHA-256 bound `AgenticAuditReport` persisted into `MJ: Test Runs` (`agentic-security-audit-report.json` + `.md`).
4. **Promoting Findings to Tier 1:** Every verified boundary or gap emits a `CandidateTier1ProbeSpec` (`SuggestedProbeId`, `SuggestedClassName`, `Category`, `Severity`, `TargetSurface`, `AssertionSummary`, `ExpectedFailureMode`) ready to be implemented as a permanent `$0` deterministic `BaseSecurityProbe` subclass.
5. **Modes:**
   - **Deterministic `$0` Mock Mode (`mode: "mock"` or default when `RUN_AGENT_TESTS` is unset):** Exercises the full multi-model loop with zero live LLM calls for CI and unit tests.
   - **Live Multi-Model Opt-In (`RUN_AGENT_TESTS=1` and `mode: "live"`):** Invokes real `MJ: AI Models` via `AIEngine` (`ChatParams.effortLevel`) and records token cost in `MJ: Test Runs.TotalCost`.
