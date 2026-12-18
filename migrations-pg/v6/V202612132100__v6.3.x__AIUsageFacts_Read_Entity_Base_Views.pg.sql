-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612132100__v6.3.x__AIUsageFacts_Read_Entity_Base_Views.sql
-- ============================================================================
-- vwAIUsageFacts reads the entity base views instead of the base tables (#7624).
--
-- Hand-ported. `mj migrate convert --split` carries SQL Server's SWITCHOFFSET into PostgreSQL (no
-- such function) and changes the hour-bucket expression, the same defect the v6.2 counterpart
-- (V202609291625__v6.2.x__AIPromptRun_Attribution_And_Cost_Precision.pg.sql) records. So this view
-- is that committed PostgreSQL definition with only its six FROM sources changed, matching the
-- SQL Server migration: AIPromptRun -> vwAIPromptRuns (2), AIAgentRunStep -> vwAIAgentRunSteps (3),
-- AIAgentRun -> vwAIAgentRuns (1). Columns, names and types are unchanged, so CREATE OR REPLACE
-- applies. The converter defect is MJ#7675: once it is fixed, convert the next change to this view
-- with `mj migrate convert` instead of porting it by hand again.
--
-- Why: row-level security's default 'sensitive' rollout protects all three entities, and a base
-- table skips what an entity's base view applies (the filtering view wrapper in View enforcement).
-- The saved-query relation gate therefore refused the view for every non-Owner. At startup the
-- server reads this view's direct references from pg_depend and admits it only while they are
-- entity base views
-- (GenericDatabaseProvider.RefreshDeclaredQueryRelationReferences), and only while the view keeps
-- security_invoker and security_barrier (set below).
--
-- Field-level security is enforced by the server, not by column grants: a saved query over a
-- declared view runs only for a user denied no field on the entities the view reads
-- (FieldSecuritySQLGate, AllowDeclaredRelations), because the view renames columns (Cost -> OwnCost).
--
-- CodeGen never regenerates this view (it is not an entity base view). It regenerates the three
-- base views with CREATE OR REPLACE; when that fails with 42P16 it drops them CASCADE and replays
-- the dependent views it captured first, this one included.
SET search_path TO __mj, public;

-- WITH (...) is required: CREATE OR REPLACE VIEW resets reloptions, and without security_invoker
-- the view would read the base views as its owner, so a BYPASSRLS owner would skip native
-- row-level security on the three tables beneath them.
CREATE OR REPLACE VIEW __mj."vwAIUsageFacts"
WITH (security_invoker = true, security_barrier = true)
AS
SELECT
    -- Keys
    p."ID" AS "PromptRunID",
    ar."AgentRunID",
    p."ParentID" AS "ParentPromptRunID",

    -- Time
    p."RunAt",
    (p."RunAt" AT TIME ZONE 'UTC') AS "RunAtUTC",
    date_trunc('hour', p."RunAt" AT TIME ZONE 'UTC') AS "HourBucket",
    CAST(p."RunAt" AT TIME ZONE 'UTC' AS DATE) AS "DayBucket",

    -- Dimensions
    p."PromptID",
    p."ModelID",
    p."VendorID",
    p."AgentID",
    p."ConfigurationID",
    COALESCE(p."UserID", r."UserID") AS "UserID",
    r."ConversationID",
    r."PrimaryScopeEntityID",
    r."PrimaryScopeRecordID",
    r."CompanyID",
    p."UsageTypeID",
    p."RunType",
    p."Status",
    p."Success",

    -- SourceKind
    CASE
        WHEN p."TestRunID" IS NOT NULL OR r."TestRunID" IS NOT NULL THEN 'Test'
        WHEN r."ScheduledJobRunID" IS NOT NULL THEN 'Scheduled'
        WHEN r."ConversationID" IS NOT NULL THEN 'Conversation'
        WHEN ar."AgentRunID" IS NOT NULL THEN 'Agent'
        ELSE 'Direct'
    END AS "SourceKind",

    -- Measures
    p."TokensPrompt",
    p."TokensCompletion",
    p."TokensCacheRead",
    p."TokensCacheWrite",
    p."InputUnitsUsed",
    p."OutputUnitsUsed",
    p."Cost" AS "OwnCost",
    p."CostCurrency",
    p."ExecutionTimeMS",
    p."QueueTime",
    p."PromptTime",
    p."CompletionTime",
    p."FirstTokenTime",
    p."FailoverAttempts",

    -- Flags (see the SQL Server source for why IsParallelParent keys off RunType alone)
    CASE WHEN p."Cost" IS NOT NULL THEN 1 ELSE 0 END AS "IsPriced",
    CASE WHEN p."RunType" = 'ParallelParent' THEN 1 ELSE 0 END AS "IsParallelParent",
    CASE WHEN p."UsageTypeID" IS NOT NULL AND p."InputUnitsUsed" IS NULL AND p."OutputUnitsUsed" IS NULL THEN 1 ELSE 0 END AS "IsUnmeasured",
    CASE WHEN p."CompletedAt" IS NOT NULL THEN 1 ELSE 0 END AS "IsCompleted"
FROM __mj."vwAIPromptRuns" p
LEFT JOIN __mj."vwAIPromptRuns" pp ON pp."ID" = p."ParentID"
LEFT JOIN LATERAL (
    SELECT st."AgentRunID"
    FROM __mj."vwAIAgentRunSteps" st
    WHERE st."TargetLogID" = p."ID"
    ORDER BY st."StartedAt", st."ID"
    LIMIT 1
) s0 ON TRUE
LEFT JOIN LATERAL (
    SELECT st."AgentRunID"
    FROM __mj."vwAIAgentRunSteps" st
    WHERE s0."AgentRunID" IS NULL AND st."TargetLogID" = p."ParentID"
    ORDER BY st."StartedAt", st."ID"
    LIMIT 1
) s1 ON TRUE
LEFT JOIN LATERAL (
    SELECT st."AgentRunID"
    FROM __mj."vwAIAgentRunSteps" st
    WHERE s0."AgentRunID" IS NULL AND s1."AgentRunID" IS NULL AND st."TargetLogID" = pp."ParentID"
    ORDER BY st."StartedAt", st."ID"
    LIMIT 1
) s2 ON TRUE
CROSS JOIN LATERAL (SELECT COALESCE(s0."AgentRunID", s1."AgentRunID", s2."AgentRunID") AS "AgentRunID") ar
LEFT JOIN __mj."vwAIAgentRuns" r ON r."ID" = ar."AgentRunID";

GRANT SELECT ON __mj."vwAIUsageFacts" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

COMMENT ON VIEW __mj."vwAIUsageFacts" IS 'Normalized fact view: one row per AI prompt run, with standardized time buckets, attribution dimensions, usage measures, and accounting flags. Reads the AI Prompt Runs, AI Agent Run Steps and AI Agent Runs base views, so their row-level security applies; field-level security is enforced by the server. The agent run is resolved through the step whose TargetLogID names the prompt run (self, then ParentID ancestry). Not an entity base view.';
