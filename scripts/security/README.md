# Live-Instance Multi-Principal Security Verification Harness

`scripts/security/live-security-verification.mjs` is a zero-dependency Node.js (22+) verification harness that validates authorization boundaries, transport restrictions, query/batch limits, error redaction, and HTTP surface posture against a running MemberJunction `MJAPI` (and optional `MJExplorer`) instance.

## Verified Boundaries

- **Anonymous & HTTP surface:** `/healthcheck` hygiene, GraphQL/REST unauthenticated refusal, CORS untrusted-origin posture, anonymous WebSocket rejection.
- **WebSocket transport boundary:** Verifies `graphql-ws` refuses GraphQL `query` and `mutation` operations even for authenticated principals (subscription-only enforcement) while accepting legitimate `statusUpdates` subscriptions.
- **Operation & batch ceilings:** Verifies GraphQL query depth ceiling (`> 15`), alias ceiling (`> 50`), oversized `RunViews` batch ceiling (`> 100`), and `VectorizeEntity` batch size ceiling (`> 500`).
- **Error redaction & encrypted fields:** Verifies unsafe filter errors never expose SQL driver text, table names, stack traces, or environment-variable names, and verifies credential payloads remain masked.
- **Multi-principal authorization:** Verifies `Standard`, `Restricted`, and `Developer` principals are refused on administrative resolvers (`RuntimeSchemaUpdateLogTail`, `IsTestRunning`, `VectorizeEntity`), integration mutations (`IntegrationToggleSchedule`, `IntegrationDeleteConnection`), restricted entity lifecycle writes (`MJ: Template Contents`, `MJ: MCP Servers`, cross-user `MJ: API Keys`), and out-of-scope REST calls, while confirming `Owner` retains legitimate read access.
- **Live schema & optional Open App surface audit:** Enumerates the live GraphQL surface and optionally probes installed Open App entities.

## Usage

```bash
node scripts/security/live-security-verification.mjs \
  --api-url http://127.0.0.1:4091 \
  --explorer-url http://127.0.0.1:4291 \
  --owner-key "$MJ_OWNER_API_KEY" \
  --standard-key "$MJ_STANDARD_API_KEY" \
  --restricted-key "$MJ_RESTRICTED_API_KEY" \
  --extra-entities "MJ: Entities" \
  --report-json /tmp/live-security-report.json \
  --report-md /tmp/live-security-report.md
```

Environment variables (`MJ_API_URL`, `MJ_EXPLORER_URL`, `MJ_OWNER_API_KEY`, `MJ_STANDARD_API_KEY`, `MJ_RESTRICTED_API_KEY`, `MJ_DEVELOPER_API_KEY`, `MJ_SECURITY_EXTRA_ENTITIES`, `MJ_SECURITY_REPORT_JSON`, `MJ_SECURITY_REPORT_MD`) are also supported.

Exits `0` when all executed checks pass and `1` if any check fails.

## Workflow setup

Create the `security-verification` environment, require reviewers, restrict deployments to trusted branches, and store the verification secrets in that environment. Remove duplicate repository secrets. Set `MJ_VERIFY_API_HOST` and, for an optional explorer, `MJ_VERIFY_EXPLORER_HOST` to the exact approved lowercase DNS names without a scheme or path. Use public HTTPS destinations on the default port. Base paths may contain letters, digits, underscores and hyphens. HTTP redirects are disabled.

User keys use only `x-api-key` on both transports. Bearer tokens use `Authorization`. The workflow does not pass system credentials; local runs may optionally pass `--system-key` / `MJ_SYSTEM_API_KEY` (sent via `x-mj-api-key`) solely to exercise administrative batch-limit ceilings and parent-ID lookups.

The workflow sets `MJ_SECURITY_SUMMARY_ONLY=true` with `--report-json` and uploads only total, passed, failed and skipped counts. Treat normal local reports and console output as sensitive.
