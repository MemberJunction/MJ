---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ai-core-plus": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Block zero-relation synthetic SQL across all agents and enforce database query execution grounding on `QueryBuilderAgent` (including `Query Strategist`) and shared agent prompts/skills so agents cannot run fabricated `VALUES` / literal-only SQL or emit ungrounded Data Artifact rows when database queries fail or return zero rows:

- Add `ClientClauseScreen.IsZeroRelationSyntheticSelect` to detect zero-relation literal, standalone `VALUES`, `AS [NOT] MATERIALIZED` CTE `VALUES`, and literal row-generator (`OPENJSON`, `generate_series`, `unnest`, etc.) SELECT statements across SQL Server and PostgreSQL while permitting legitimate `VALUES` joins against real views, user table-valued functions, scalar `FROM` expressions (`EXTRACT`/`TRIM`/`SUBSTRING`), and real `{{query:"..."}}` composition macros in relation slots.
- Enforce `IsZeroRelationSyntheticSelect` inside `CheckAdhocSQL` (`@memberjunction/core-actions`) so `Run Ad-hoc Query` and `Create List From Query` block zero-relation synthetic SQL for every agent (including Sage, Research Agent, and skill-based callers).
- Add declarative `BaseAgentNextStep.discardHeldCompletionChange` (`@memberjunction/ai-core-plus`) so step validators can instruct the loop runtime to discard pending/held completion payload changes and report native payload tool calls as rejected (`isError: true`), including when paired with `ask_user` or replaced by execution guardrails.
- Validate in `QueryBuilderAgent.validateChatNextStep` and `validateSuccessNextStep` that any turn introducing or modifying non-empty `rows`/`tables[].rows`, `computations`, or positive `metadata.rowCount` has at least one succeeded, non-synthetic query execution (`Run Ad-hoc Query`, `Run Stored Query`, or subclass overrides via `QueryBuilderAgent.GetQueryExecutionActionNames()`, directly or inside `Sub-Agent` / `Pipeline` steps) with non-empty results and no failed/synthetic payload SQL; roll back ungrounded payload mutations on retry/failure, forward `chatHandlingOption`, and populate `stepEntity.SubAgentRun` uniformly across child/related/parallel sub-agent paths.
- Configure `Query Strategist` to run under `DriverClass: "QueryBuilderAgent"` and add explicit data-integrity and honest-failure rules to Query Builder, Query Strategist, Database Research Agent, Sage, and the shared Data Analysis & Queries skill.
