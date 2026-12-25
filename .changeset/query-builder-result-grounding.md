---
"@memberjunction/generic-database-provider": minor
"@memberjunction/ai-agents": minor
---

Enforce execution grounding on `QueryBuilderAgent` (and its `Query Strategist` sub-agent) so Data Artifact payloads cannot emit fabricated rows or synthetic `FROM (VALUES ...)` / literal-only SQL when database queries fail or return zero rows:

- Add `ClientClauseScreen.IsZeroRelationSyntheticSelect` to detect zero-relation literal and `VALUES`-only SELECT statements across SQL Server and PostgreSQL while permitting legitimate `VALUES` joins against real views and `{{query:"..."}}` composition macros.
- Validate in `QueryBuilderAgent.validateChatNextStep` and `validateSuccessNextStep` that any turn introducing or modifying non-empty `rows`/`tables[].rows` has at least one succeeded, non-synthetic query action (`Run Ad-hoc Query`, `Run Stored Query`, or `Get Query Data`) with non-empty results in the current turn (including child `SubAgentRun` steps), retrying with instructions up to `FinalPayloadValidationMaxRetries` before failing cleanly.
- Configure `Query Strategist` to run under `DriverClass: "QueryBuilderAgent"` and add explicit data-integrity and honest-failure guidance to the Query Builder and Query Strategist system prompts.
