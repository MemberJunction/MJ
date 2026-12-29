---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Enforce database query execution grounding across `QueryBuilderAgent` (including `Query Strategist`), the shared `CheckAdhocSQL` action gate, and agent prompts/skills so agents cannot fabricate query rows or run synthetic zero-relation `VALUES` / literal-only SQL when database queries fail or return zero rows:

- Add `ClientClauseScreen.IsZeroRelationSyntheticSelect` to detect zero-relation literal, standalone `VALUES`, `AS [NOT] MATERIALIZED` CTE `VALUES`, and literal row-generator (`OPENJSON`, `generate_series`, `unnest`, etc.) SELECT statements across SQL Server and PostgreSQL while permitting legitimate `VALUES` joins against real views, user table-valued functions, scalar `FROM` expressions (`EXTRACT`/`TRIM`/`SUBSTRING`), and real `{{query:"..."}}` composition macros in relation slots.
- Enforce `IsZeroRelationSyntheticSelect` inside `CheckAdhocSQL` (`@memberjunction/core-actions`) so `Run Ad-hoc Query` and `Create List From Query` block zero-relation synthetic SQL for every agent (including Sage, Research Agent, and skill-based callers).
- Validate in `QueryBuilderAgent.validateChatNextStep` and `validateSuccessNextStep` that any turn introducing or modifying non-empty `rows`/`tables[].rows` has at least one succeeded, non-synthetic query execution (`Run Ad-hoc Query` or `Run Stored Query`, directly or inside `Sub-Agent` / `Pipeline` steps) with non-empty results and no failed/synthetic payload SQL; roll back ungrounded payload mutations and discard held completion changes on retry/failure, forward `chatHandlingOption`, populate `stepEntity.SubAgentRun` uniformly across child/related/parallel sub-agent paths, and surface rejection feedback on native-tool payload-only retries.
- Configure `Query Strategist` to run under `DriverClass: "QueryBuilderAgent"` and add explicit data-integrity and honest-failure rules to Query Builder, Query Strategist, Database Research Agent, Sage, and the shared Data Analysis & Queries skill.
