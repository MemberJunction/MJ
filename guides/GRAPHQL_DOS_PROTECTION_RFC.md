# RFC: GraphQL DoS Protection & Hardening (`RF-01-RFC`)

- **Status:** Draft for team review (warn-only telemetry implemented; **no hard blocking enabled**)
- **Owner:** Release Fortress / Platform Security
- **Scope:** `@memberjunction/server` (`packages/MJServer`)

## Problem Statement

Today `MJServer` exposes its GraphQL endpoint without query-shape resource ceilings:

1. **Unbounded query depth & recursive fragments** allow deeply nested selection sets (or cyclic/diamond fragment expansions) to exhaust CPU and database connections.
2. **Unbounded field aliases** allow a single HTTP request to multiply resolver execution (`a1: RunView(...) a2: RunView(...) ... aN: RunView(...)`) while bypassing HTTP-level rate limits.
3. **Unbounded batching** allows array payloads to bundle many operations into a single HTTP request.
4. **Global `50mb` JSON body limit** (`packages/MJServer/src/index.ts:2242` and `packages/MJServer/src/context.ts:993`) applies broadly instead of scoping large limits strictly to upload/artifact routes.
5. **Missing baseline security headers (`helmet`)** on Express responses (currently only `app.disable('x-powered-by')` is configured).

## What Shipped Today (Warn-Only Telemetry)

An opt-in, strictly non-blocking Apollo Server plugin (`CreateGraphQLDosTelemetryPlugin`) and matching pre-Apollo Express middleware (`CreateGraphQLDosBatchMiddleware`) are available in `packages/MJServer/src/apolloServer/graphqlDosTelemetryPlugin.ts`:

- **Opt-in flag:** `GRAPHQL_DOS_TELEMETRY_ENABLED=true` (disabled by default; zero runtime overhead/behavior change when unset).
- **Guarantee:** NEVER rejects, blocks, throws, or mutates any request or response.
- **Metrics measured:**
  - Recursive selection-set depth (cycle-safe, introspection excluded by default)
  - Explicit alias count (memoized O(V+E), cycle-safe)
  - Weighted field complexity (memoized O(V+E) with safe saturation at `Number.MAX_SAFE_INTEGER`)
  - Request batch size and UTF-8 serialized payload byte size
  - Rolling in-memory latency percentiles (P50 / P95 / P99)
- **Batching reality in MJServer today:** `buildApolloServer` leaves Apollo Server's `allowBatchedHttpRequests` at its default (`false`), so HTTP batched array payloads are rejected with HTTP 400 (`Batching is not enabled`) before Apollo's plugin hooks (`requestDidStart`) execute — and even when batching is enabled, Apollo splits an array into individual `requestDidStart` calls where `request.http.body` is a single operation. `CreateGraphQLDosBatchMiddleware` runs in Express right after JSON body parsing and before `expressMiddleware(apolloServer, ...)` so it measures `Array.isArray(req.body) ? req.body.length : 1` pre-Apollo (emitting `gql.dos.batch_soft_limit_exceeded`).
- **Structured warning event:** `gql.dos.soft_limit_exceeded` (per-operation plugin) and `gql.dos.batch_soft_limit_exceeded` (pre-Apollo Express middleware) via `LogStatus` when any soft ceiling is crossed.

## Proposed Soft & Hard Ceilings

| Dimension | Env Override (Soft) | Proposed Soft Limit (Telemetry) | Proposed Hard Limit (Post-P99 Review) | Notes |
| --- | --- | --- | --- | --- |
| Query depth | `GRAPHQL_DOS_SOFT_DEPTH_LIMIT` | `12` | `15` (excluding introspection) | Introspection may use a separate rule when enabled |
| Alias count | `GRAPHQL_DOS_SOFT_ALIAS_LIMIT` | `25` | `40` | Targets alias amplification attacks |
| Weighted complexity | `GRAPHQL_DOS_SOFT_COMPLEXITY_LIMIT` | `500` | `1,000` (list/view fields weighted higher) | Exact weights tuned from Explorer + More Cheese traffic |
| Batch size | `GRAPHQL_DOS_SOFT_BATCH_SIZE_LIMIT` | `10` (pre-Apollo middleware) | Keep disabled (`allowBatchedHttpRequests: false`) or cap at `10` | MJServer currently leaves batching disabled; middleware observes attempted arrays and any future opt-in |
| GraphQL body size | `GRAPHQL_DOS_SOFT_PAYLOAD_BYTES_LIMIT` | `1 MiB` | `2 MiB` on `/graphql`; retain larger limit only on dedicated upload routes | Replaces blanket `50mb` JSON limit |
| HTTP security headers | — | — | `helmet` defaults with CSP tuned for Playground/Explorer | Audit CORS & embedded widget routes first |

## 3-Step Rollout Plan

1. **Step 1 — RFC Review & Alignment (Current)**
   - Team reviews proposed thresholds, field weights, and route-scoped body-size splits.
   - Resolve open decisions below before adding any blocking middleware.
2. **Step 2 — Warn-Only Telemetry Soak (Explorer + More Cheese)**
   - Enable `GRAPHQL_DOS_TELEMETRY_ENABLED=true` in staging/dogfood environments for Explorer and More Cheese.
   - Capture P50/P95/P99 latency, depth, alias count, complexity, batch size, and payload bytes across real user flows.
   - Adjust proposed hard ceilings with headroom (target: 0% false positives on legitimate queries).
3. **Step 3 — Team-Approved Enforcement + Bomb Regression Tests**
   - Ship opt-in → default-on validation rules (`depthLimit`, `aliasLimit`, `complexityLimit`), batch cap, route-scoped JSON body limits, and `helmet`.
   - Add `IT-MJ-DOS-*` deterministic integration tests verifying depth bombs, alias bombs, diamond fragment bombs, and oversized GraphQL bodies are rejected cleanly with safe error responses.

## Open Decisions for Team Review

1. **Field complexity weights:** Should `RunView`, `RunViews`, `RunQuery`, and `ExecuteRemoteOperation` carry explicit multiplier weights (e.g., `10×`–`25×`) from day one, or start uniform?
2. **GraphQL batching:** Do any first-party or Open App clients send batched GraphQL arrays? If not, should hard enforcement cap batch size at `1`?
3. **Upload / artifact body limits:** Which exact routes legitimately require `> 2 MiB` JSON bodies (vs streaming/multipart)?
4. **`helmet` CSP posture:** Which directives need exemptions for MJ Explorer dev mode, GraphQL Sandbox/Playground, and embedded realtime widgets?
5. **Telemetry sink:** Should `gql.dos.soft_limit_exceeded` remain JSON stdout logs or also emit metrics into MJ's `TelemetryManager` / OpenTelemetry pipeline?
6. **Per-user vs per-IP limits:** Should hard rejections include separate quotas for anonymous/magic-link endpoints vs authenticated sessions?
