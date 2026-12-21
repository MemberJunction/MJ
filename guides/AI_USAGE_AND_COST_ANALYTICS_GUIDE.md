# AI Usage and Cost Analytics Guide

This guide establishes the architectural doctrine, fact-view model, saved-query surface, and invariants for AI usage, token, and cost analytics in MemberJunction (originating from MemberJunction/MJ#4396 and hardened through v6.2–v6.3).

Before writing queries, dashboards, or services that measure or report AI spend, understand the nine non-negotiable rules below. Violating them produces false metrics (double counting, hiding unpriced models, misattributing tenant spend, or creating circular dependencies).

---

## 1. Architecture Overview

AI cost analytics is built on a single normalized fact view—`vwAIUsageFacts`—at the **prompt-run grain**, backed by entity base views (`vwAIPromptRuns`, `vwAIAgentRunSteps`, `vwAIAgentRuns`) so row-level security applies consistently with `RunView`.

```mermaid
flowchart LR
    PR["vwAIPromptRuns (own Cost, tokens, RunType)"] --> F["vwAIUsageFacts (normalized fact view)"]
    ST["vwAIAgentRunSteps (TargetLogID link)"] --> F
    AR["vwAIAgentRuns (PrimaryScope, ConversationID)"] --> F
    F --> Q1["ai-usage-daily / hourly"]
    F --> Q2["ai-usage-by-model / user / scope"]
    F --> Q3["ai-usage-cache-efficiency / error-rate / unpriced-audit"]
    F --> Q4["calculate-ai-agent-run-cost (recursive CTE)"]
    Q1 & Q2 & Q3 & Q4 --> UI["AI Analytics Dashboards & Cost Reporting"]
```

### Why `vwAIUsageFacts` reads entity base views

Migration `migrations/v6/V202612132100__v6.3.x__AIUsageFacts_Read_Entity_Base_Views.sql` switched `vwAIUsageFacts` from base tables to entity base views (`vwAIPromptRuns`, `vwAIAgentRunSteps`, `vwAIAgentRuns`):

- **Row-level security (RLS)**: Sensitive-entity RLS applies through each entity's base view wrapper, matching `RunView` semantics. At startup, `GenericDatabaseProvider.RefreshDeclaredQueryRelationReferences` inspects `sys.sql_expression_dependencies` and admits `vwAIUsageFacts` only while its direct references remain entity base views.
- **Field-level security (FLS)**: Column `DENY`s on base views do not chain through a same-schema view that renames columns (e.g., `Cost` → `OwnCost`). Instead, `FieldSecuritySQLGate` enforces `AllowDeclaredRelations`: a saved query over `vwAIUsageFacts` runs only for users denied no field on the entities the view reads.
- **CodeGen safety**: `vwAIUsageFacts` is not an entity's `BaseView`, so CodeGen never drops or regenerates it. `spRecompileAllViews` refreshes it on every `mj migrate`.

---

## 2. Non-Negotiable Cost Basis Doctrine

These nine rules govern all AI usage and cost reporting across MemberJunction:

1. **The additive basis is own cost at the prompt-run grain: `AIPromptRun.Cost` (aliased `OwnCost` in `vwAIUsageFacts`).**
   Never `TotalCost` (= `Cost + DescendantCost`), never `AIAgentRun.TotalCost` (subtree-inclusive since `calculateTokenStats` adds sub-agent totals), never any `*Rollup` column (written only by task-graph settlement, NULL otherwise, and an output of `GetAgentRunTree` — reading it into an aggregate creates the feedback loop warned about in `metadata/queries/SQL/get-agent-run-tree.sql:21-32`). Rule 1 governs *aggregates*: displaying a single run's `TotalCost` (or `TotalCostRollup ?? TotalCost`) on a detail view or card is the correct representation for that individual run, but these inclusive columns must never be summed across runs.

2. **`Cost IS NULL` means unpriced, `Cost = 0` means free.**
   `BaseAIEngine.CalculateModelCost` (`packages/AI/BaseAIEngine/src/BaseAIEngine.ts:1538`) returns `null` when pricing metadata is missing or incomplete for exactly this reason. No consumer may coalesce `NULL` to `0` in an aggregate; every cost aggregate must carry an `UnpricedRuns` count beside every cost figure.

3. **A parallel parent has no own spend.**
   A parallel parent row carries `RunType='ParallelParent'`, `Cost = NULL`, and its execution arms are persisted as `ParallelChild` rows with their own `Cost`. "Parallel parent" means `RunType = 'ParallelParent'` and nothing else. Do **not** derive it from "has a child": `ParentID` is not parallel-only — the JSON-repair path (`AIPromptRunner.ts`) and embedding runs (`AIModelRunner`) set it on ordinary runs — so a has-a-child rule drops a real run's own cost from every sum while it still counts as priced. Parallel parents are excluded from both cost sums and unpriced counts (`IsParallelParent = 0`). No backfill of historical `RunType` is possible (the children were never written), so historical parents keep `Cost` = selected arm and are treated as ordinary single runs.

4. **Rollups are derived from the hierarchy at query time.**
   Agent-level cost = `SUM(OwnCost)` over prompt runs whose resolved agent run (`vwAIUsageFacts.AgentRunID`) is in the run's subtree (recursive CTE bounded at depth 20, matching `calculate-ai-agent-run-cost.sql`), never `SUM(AIAgentRun.TotalCost)` over a set that can contain both a parent and its child.

5. **Tenant dimension = the scope pair `AIAgentRun.PrimaryScopeEntityID` / `PrimaryScopeRecordID`.**
   Carried onto the fact row through the prompt run's agent run. `AIPromptRun` holds no agent-run key — the agent layer owns that link as `AIAgentRunStep.TargetLogID`, and `vwAIUsageFacts` resolves it at query time (the step targeting the run itself `s0`, else its parent `s1`, else its grandparent `s2`), seeking `IX_AIAgentRunStep_TargetLogID`. It cascades to sub-agents, is indexed (`IX_AIAgentRun_PrimaryScope`), and is the tenant key enforced by downstream products. `CompanyID` is kept as the memory-scoping key; sub-agents propagate it for memory scoping, and fact views expose it, without adding a duplicate tenant column to run tables.

6. **Application and environment are derived, not stored.**
   Derived from `SourceKind` (`Test`, `Scheduled`, `Conversation`, `Agent`, `Direct`) on the fact row plus `ConversationID` (resolving to `Conversation.EnvironmentID` where a consumer needs it). No `EnvironmentID` column is stored directly on run tables.

7. **Cost is frozen at save time.**
   `ShouldCalculateCost` short-circuits on `Cost > 0` (`MJAIPromptRunEntityServer.server.ts`) and that remains intact. A "price the NULLs" background job (first pricing, not repricing) is explicitly the one legitimate follow-up for runs completed when pricing metadata was missing.

8. **Precision is `decimal(19,8)` for every cost column on both run tables.**
   Prevents rounding errors on micro-cent model invocations and high-volume runs.

9. **Coverage is a first-class metric.**
   Every cost figure ships with `PricedRuns`, `UnpricedRuns`, and `UnmeasuredRuns` (non-token modalities with no units recorded). Action spend that lacks direct attribution is reported explicitly as `Unattributed`, never silently dropped.

---

## 3. Dual-Platform Saved Queries (`metadata/queries/SQL/`)

Every AI usage saved query ships with both SQL Server (`.sql`) and PostgreSQL (`.pg.sql`) definitions over `vwAIUsageFacts`:

| Query File | Purpose |
|---|---|
| `ai-usage-hourly.{sql,pg.sql}` | Hourly truncated UTC time-series (`HourBucket`) |
| `ai-usage-daily.{sql,pg.sql}` | Daily truncated UTC time-series (`DayBucket`) |
| `ai-usage-by-model.{sql,pg.sql}` | Spend, tokens, and coverage grouped by `ModelID` / `VendorID` |
| `ai-usage-by-user.{sql,pg.sql}` | Attribution grouped by `COALESCE(p.UserID, r.UserID)` |
| `ai-usage-by-scope.{sql,pg.sql}` | Tenant/scope spend grouped by `PrimaryScopeEntityID` / `PrimaryScopeRecordID` |
| `ai-usage-cache-efficiency.{sql,pg.sql}` | Prompt cache read/write ratios (`TokensCacheRead`, `TokensCacheWrite`) |
| `ai-usage-error-rate-by-model.{sql,pg.sql}` | Failure rates and `FailoverAttempts` by model |
| `ai-usage-unpriced-audit.{sql,pg.sql}` | Audit of `IsPriced = 0` and `IsUnmeasured = 1` runs |
| `calculate-ai-agent-run-cost.{sql,pg.sql}` | Recursive CTE (depth < 20) summing `OwnCost` across an agent run subtree |
| `get-agent-run-tree.{sql,pg.sql}` | Agent run hierarchy tree (outputs `*Rollup` values without reading them back into aggregates) |

### Reference Pattern: Subtree Cost Aggregation

From `metadata/queries/SQL/calculate-ai-agent-run-cost.sql`:

```sql
WITH AgentRunHierarchy AS (
  SELECT ID, AgentID, ParentRunID, 1 AS Level
  FROM [__mj].vwAIAgentRuns
  WHERE ID = TRY_CONVERT(uniqueidentifier, {{ AIAgentRunID | sqlString }})

  UNION ALL

  SELECT ar.ID, ar.AgentID, ar.ParentRunID, arh.Level + 1
  FROM [__mj].vwAIAgentRuns ar
  INNER JOIN AgentRunHierarchy arh ON ar.ParentRunID = arh.ID
  WHERE arh.Level < 20
)
SELECT
  {{ AIAgentRunID | sqlString }} AS AgentRunID,
  SUM(CASE WHEN f.IsPriced = 1 AND f.IsParallelParent = 0 THEN f.OwnCost END) AS TotalCost,
  SUM(CASE WHEN f.IsParallelParent = 0 THEN 1 ELSE 0 END) AS TotalPrompts,
  SUM(CASE WHEN f.IsParallelParent = 0 THEN f.TokensPrompt ELSE 0 END) AS TotalTokensInput,
  SUM(CASE WHEN f.IsParallelParent = 0 THEN f.TokensCompletion ELSE 0 END) AS TotalTokensOutput,
  SUM(CASE WHEN f.IsParallelParent = 0 THEN f.TokensPrompt + f.TokensCompletion ELSE 0 END) AS TotalTokens
FROM [__mj].vwAIUsageFacts f
INNER JOIN AgentRunHierarchy arh ON f.AgentRunID = arh.ID
WHERE f.IsCompleted = 1
```

---

## 4. Consumer Audit: How Each Layer Reads Cost

The following audit tracks how monorepo consumers read cost relative to the doctrine rules:

| Consumer File & Location | Current Access Pattern | Doctrine Status / Remediation |
|---|---|---|
| `ai-agent-run-cost.service.ts` | Executes `CalculateRunCost` (`metadata/queries/SQL/calculate-ai-agent-run-cost.sql`) | **Compliant** — saved query now sums `f.OwnCost` with `IsPriced = 1 AND IsParallelParent = 0` over `vwAIUsageFacts` |
| `ai-instrumentation.service.ts` | Coalesces cost with `|| 0`; reads agent-run `TotalCost` and rollup properties | **Rules 1, 2**: Migrate to `vwAIUsageFacts` / aggregate queries; count `UnpricedRuns` |
| `cost-budget.component.ts` | Uses `Cost ?? TotalCost ?? 0` across client-loaded prompt runs | **Rules 1, 2**: Consume `vwAIUsageFacts` / `ai-usage-hourly` / `ai-usage-daily` with explicit coverage counts |
| `agent-run-analysis.component.ts` | Reads `AIAgentRun.TotalCost` with no `ParentRunID IS NULL` filter | **Rules 1, 4**: Filter to root runs (`ParentRunID IS NULL`) or aggregate prompt-run own `Cost` via CTE |
| `model-performance.component.ts` | Sums prompt run costs directly, defaulting `NULL`s to `0` | **Rules 1, 2**: Use prompt-run `Cost` only; display `PricedRuns` vs `UnpricedRuns` |
| `usage-patterns.component.ts` | Requests `Cost` without reading it | Remove unused `Cost` projection; add `MaxRows` |
| `error-analysis.component.ts` | No cost reads | Compliant (needs `MaxRows` paging only) |
| `prompt-run-analysis.component.ts` | Sums `Cost` via `sumNullable(r => r.Cost)`; sort key coalesces `NULL` to `0` | Preserve unpriced sort ordering; add `MaxRows` paging |
| `ai-agent-run-analytics.component.ts` | Reads `TotalCost` across multiple agent run records | **Rules 1, 4**: Switch to hierarchical CTE aggregate query |
| `ai-prompt-form.component.ts` | Displays `TotalCost` on single prompt run | Single-run display — compliant; show `Cost` (own) and `DescendantCost` separately |
| `agent-execution-monitor.component.ts` | Reads `TotalCost` on agent run nodes | **Rules 1, 4**: Show node own cost vs query-derived subtree rollup |
| `agent-execution-node.component.ts` | Displays `TotalCost` on node | Single-run display — compliant |
| `message-item.component.ts` | Reads agent run `TotalCost` for chat turn spend | Single-run display — compliant |
| `scheduling-instrumentation.service.ts` | Coalesces agent run `TotalCost || 0` | **Rules 1, 2**: Read own `Cost` from prompt runs executed by job |
| `teams-card-builder.ts` / `slack-block-builder.ts` | Formats `TotalCost` into notifications | Single-run display — compliant |
| `ai-agent-session-form.component.ts` | Sums agent run `TotalCost` across session | **Rules 1, 4**: Sum prompt run `Cost` linked to session's agent runs |
| `MCPServer/src/Server.ts` | Returns `TotalCost` in tool outputs | Single-run display — compliant; optionally expose own `Cost` and query-derived total |

---

## 5. Existing Guard Tests and References

1. **`metadata/queries/SQL/get-agent-run-tree.sql:21-32`**:
   Documents why rollups are outputs of hierarchy traversals and why reading rollups back into aggregates creates circular feedback loops.
2. **`packages/AI/CorePlus/src/__tests__/agent-run-tree.test.ts:162-163`**:
   Unit test asserting that `TotalCostRollup` is never read by the tree (it is an output), protecting against circular feedback loops.
3. **`packages/TestingFramework/integration-test-suite/src/checks/workflow-demo-agents.checks.ts`**:
   Integration check ensuring multi-step and sub-agent workflows record verifiable prompt and agent run costs.
4. **`packages/TestingFramework/integration-test-suite/src/checks/ai-cost.checks.ts` (`AC6`, `AC7`, `AC8`)**:
   Regression checks enforcing that `TotalCost = Cost + DescendantCost`, priceable work is not silently uncosted, and parallel parents have `Cost IS NULL` / coverage reporting stays accurate.

---

## Related Guides & Package References

- [Agent Prompt Caching Guide](AGENT_PROMPT_CACHING_GUIDE.md) — Prompt cache read/write token mechanics measured by `ai-usage-cache-efficiency`
- [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md) — Operational monitoring, model pricing configuration, and budgets
- [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md) — `FieldSecuritySQLGate` and `AllowDeclaredRelations` governing views like `vwAIUsageFacts`
- [Native RLS Guide](NATIVE_RLS_GUIDE.md) — Row-level security enforcement on `vwAIPromptRuns`, `vwAIAgentRunSteps`, and `vwAIAgentRuns`
- [Workflow and Task Graph Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md) — Where `*Rollup` settlement columns are written
- [Diagnostic Bundles Guide](DIAGNOSTIC_BUNDLES_GUIDE.md) — Capturing runtime cost/execution telemetry for debugging
- [`packages/AI/BaseAIEngine/README.md`](../packages/AI/BaseAIEngine/README.md) — `BaseAIEngine.CalculateModelCost` pricing engine
- [`packages/AI/CorePlus/README.md`](../packages/AI/CorePlus/README.md) — Agent run tree types and unit tests
- [`packages/AI/Prompts/README.md`](../packages/AI/Prompts/README.md) — `AIPromptRunner` execution and JSON-repair parent linking
