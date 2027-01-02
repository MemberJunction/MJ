# Live-Instance White-Hat Security Verification Harness

`scripts/security/live-security-verification.mjs` is the CLI entry point for MemberJunction's extensible live-stack white-hat security verification harness. It shares the exact same `BaseSecurityProbe` `ClassFactory` registry, probe modules, and SHA-256 bound `SecurityScorecard` generator used by `SecurityRedTeamTestDriver` inside `@memberjunction/testing-engine` (zero duplication).

See [guides/WHITEHAT_SECURITY_VERIFICATION_GUIDE.md](../../guides/WHITEHAT_SECURITY_VERIFICATION_GUIDE.md) for the complete architecture, custom `BaseSecurityProbe` authoring tutorial, and `mj test suite` integration.

## Verified Boundaries

- **HTTP Surface & Anonymous Auth (`http-surface`):** `/healthcheck` hygiene, GraphQL/REST/WebSocket unauthenticated refusal, CORS untrusted-origin posture, forged unsigned `alg:none` JWT rejection, optional MJExplorer hygiene.
- **WebSocket & Operation Limits (`graphql-limits`):** `graphql-ws` subscription-only enforcement (refuses queries/mutations while accepting `statusUpdates` subscriptions), GraphQL depth (`> 15`), alias (`> 50`), and `RunViews` batch (`> 100`) ceilings, SQL subquery & stacked-statement error redaction.
- **Multi-Principal RLS/FLS & Impersonation (`rls-fls`):** `Standard`, `Restricted`, and `Developer` refusal on admin/integration resolvers, `MJ: Credentials` FLS/encryption masking, restricted entity writes (`MJ: Template Contents`, `MJ: MCP Servers`, cross-user `MJ: API Keys`), REST scope parity, spoofed impersonation header refusal, cross-user RLS isolation, `VectorizeEntity` ceiling, and live schema audit.
- **Isolated Remote Ops (`remote-ops`):** `/graphql/ops` schema & introspection confinement, internal-only operation refusal, `/api/v1/ops/:opName` anonymous refusal, authenticated `GET` `405`, non-JSON `415`, untrusted `Origin` CSRF `403`, and impersonation/magic-link refusal.
- **MJ Pages Passcode Gate (`pages-gate`):** `/pages/*` edge hygiene, missing/forged CSRF rejection on `/_unlock`, pre-auth HTML/canary non-leakage & `Cache-Control: no-store`, brute-force `429` lockout, and unlock cookie `HttpOnly` / `SameSite` / `Secure` attributes.
- **MCP & A2A Servers (`mcp-a2a`):** Unauthenticated & non-owner refusal on MJAPI MCP resolvers, optional live MCP `/mcp` auth & FLS checks, optional live A2A unauth & cross-user task IDOR isolation.
- **SSRF Guard & Nunjucks Sandbox (`ssrf-guard`):** Ephemeral loopback mock-IMDS & 302-redirect trap verifying `SSRFGuard` blocks private/link-local/IMDS/non-HTTP targets with 0 trap hits, plus `NunjucksSandbox` runtime & compile-time escape rejection.
- **BizApps Estate Discovery (`bizapps-estate`):** Activated with `--profile full-bizapps` (or `--extra-entities`). Dynamically discovers installed BizApps entities & remote operations while excluding configured demo schemas (`more-cheese`), verifying anonymous refusal, cross-org RLS, FLS masking, low-privilege write refusal, and remote-operation boundaries.

## Usage

Build `@memberjunction/testing-engine` once (already built in any compiled MJ workspace):

```bash
pnpm --filter @memberjunction/testing-engine... build
```

Run against an ephemeral local Docker target (`--allow-local-target` is required for HTTP/loopback/private hosts; public HTTPS is enforced strictly by default):

```bash
node scripts/security/live-security-verification.mjs \
  --api-url http://127.0.0.1:4091 \
  --allow-local-target \
  --profile mj-core \
  --db-engine sqlserver-2022 \
  --owner-key "$MJ_OWNER_API_KEY" \
  --standard-key "$MJ_STANDARD_API_KEY" \
  --restricted-key "$MJ_RESTRICTED_API_KEY" \
  --report-json /tmp/live-security-scorecard.json \
  --report-md /tmp/live-security-scorecard.md
```

Run against a full installed BizApps estate (explicitly excluding `more-cheese`):

```bash
node scripts/security/live-security-verification.mjs \
  --api-url http://127.0.0.1:4092 \
  --allow-local-target \
  --profile full-bizapps \
  --exclude-schemas "more_cheese,more-cheese,morecheese" \
  --owner-key "$MJ_OWNER_API_KEY" \
  --standard-key "$MJ_STANDARD_API_KEY" \
  --restricted-key "$MJ_RESTRICTED_API_KEY" \
  --report-json /tmp/bizapps-scorecard.json \
  --report-md /tmp/bizapps-scorecard.md
```

### Key CLI Options & Environment Variables

| CLI Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--api-url` | `MJ_API_URL` | *(required)* | Target MJAPI base URL. |
| `--allow-local-target` | `MJ_SECURITY_ALLOW_LOCAL_TARGET` | `false` | Explicit opt-in for ephemeral local HTTP / loopback / Docker targets. |
| `--profile` | `MJ_SECURITY_PROFILE` | `mj-core` | Target profile: `mj-core`, `full-bizapps`, `smoke`, or `custom`. |
| `--categories` | `MJ_SECURITY_CATEGORIES` | *(all)* | Comma-separated probe category allowlist. |
| `--exclude-schemas` | `MJ_SECURITY_EXCLUDED_SCHEMAS` | `more_cheese,more-cheese,morecheese` | Comma-separated schemas excluded from BizApps discovery. |
| `--severity-gate` | `MJ_SECURITY_SEVERITY_GATE` | `High` | Minimum failing severity that fails the exit code (`Critical`, `High`, `Medium`, `Low`, `Info`). |
| `--mcp-url` / `--a2a-url` | `MJ_MCP_SERVER_URL` / `MJ_A2A_SERVER_URL` | *(none)* | Optional live standalone MCP / A2A server URLs. |
| `--load-module` | *(CLI only, repeatable)* | *(none)* | Dynamic ESM module path(s) registering custom `@RegisterClass(BaseSecurityProbe, ...)` probes. **Operator trust note:** `--load-module` executes imported JavaScript in-process — only pass trusted, reviewed local build artifacts. |
| `--allow-state-changing-probes` | `MJ_SECURITY_ALLOW_STATE_CHANGING_PROBES` | `false` | Opt-in to invoke non-internal discovered BizApps remote operations; disabled by default so runs remain strictly non-mutating. |
| `--report-json` / `--report-md` | `MJ_SECURITY_REPORT_JSON` / `MJ_SECURITY_REPORT_MD` | *(none)* | Output paths for SHA-256 bound JSON scorecard and Markdown report. |
| `--summary-only` | `MJ_SECURITY_SUMMARY_ONLY=true` | `false` | Emits counts + `GatePassed` + `ScorecardSha256` only (safe for public CI artifacts). |

Exits `0` when `Scorecard.GatePassed` is `true` and `1` when any blocking failure occurs or zero checks execute.

## Workflow Setup

Create the `security-verification` environment in GitHub Actions, require reviewers, restrict deployments to trusted branches, and store the verification secrets (`MJ_VERIFY_OWNER_API_KEY`, `MJ_VERIFY_STANDARD_API_KEY`, `MJ_VERIFY_RESTRICTED_API_KEY`, `MJ_VERIFY_DEVELOPER_API_KEY`) in that environment. Set `MJ_VERIFY_API_HOST` (and optional `MJ_VERIFY_EXPLORER_HOST`) to approved public HTTPS DNS hostnames. The workflow never passes `--allow-local-target` and always sets `MJ_SECURITY_SUMMARY_ONLY=true`.
