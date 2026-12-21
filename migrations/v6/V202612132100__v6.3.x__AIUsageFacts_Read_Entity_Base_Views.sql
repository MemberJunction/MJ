-- vwAIUsageFacts reads the entity base views instead of the base tables (#7624).
--
-- The view backs the MJ/AI/AIUsage* saved queries and CalculateRunCost (AI > Analytics). Its first
-- version (V202609291625) read AIPromptRun, AIAgentRunStep and AIAgentRun directly. Row-level
-- security's default 'sensitive' rollout protects all three entities, and a base table skips what
-- an entity's base view applies: the filtering view wrapper in View enforcement. So the saved-query
-- relation gate refused the view for every non-Owner, and AI Analytics showed nothing for them.
--
-- Reading vwAIPromptRuns, vwAIAgentRunSteps and vwAIAgentRuns makes each read go through the same
-- row-level security a RunView on those entities gets. At startup the server reads this view's direct
-- references from sys.sql_expression_dependencies and admits it only while they are entity base
-- views (GenericDatabaseProvider.RefreshDeclaredQueryRelationReferences).
--
-- Field-level security is not what makes this safe. The column DENYs CodeGen puts on the base views
-- do not reach through vwAIUsageFacts: it shares their schema and owner, so ownership chaining checks
-- SELECT on vwAIUsageFacts alone, and the view renames columns (Cost -> OwnCost). The server
-- enforces it instead: a saved query over a declared view runs only for a user denied no field on
-- the entities the view reads (FieldSecuritySQLGate, AllowDeclaredRelations).
--
-- Only the FROM sources change. Columns, joins and the agent-run resolution are as before:
-- s0 (self), s1 (parent) and s2 (grandparent) resolve the agent run through the step whose
-- TargetLogID names the prompt run, TOP 1 over (StartedAt, ID).
--
-- The view is still not an entity base view, so CodeGen never regenerates it. CodeGen does drop
-- and re-create the three base views; a view that is not schema-bound keeps working across that,
-- and spRecompileAllViews refreshes it on every mj migrate. CREATE OR ALTER keeps the existing
-- grants; the grant is restated below, and the MS_Description that V202609291625 added is updated
-- to say the view now reads base views.
CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAIUsageFacts]
AS
SELECT
    -- Keys
    p.[ID] AS [PromptRunID],
    ar.[AgentRunID],
    p.[ParentID] AS [ParentPromptRunID],

    -- Time. Buckets are taken from the full-precision UTC instant and TRUNCATED. A DATETIME2(0) cast
    -- rounds, which put a run at 22:59:59.7 into the 23:00 bucket and one at 23:59:59.7 into the next
    -- day; the DATETIME2(0) base literal also keeps DATEADD in DATETIME2 rather than DATETIME.
    p.[RunAt],
    CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7)) AS [RunAtUTC],
    DATEADD(hour,
            DATEDIFF(hour, CAST('2000-01-01' AS DATETIME2(0)), CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7))),
            CAST('2000-01-01' AS DATETIME2(0))) AS [HourBucket],
    CAST(CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7)) AS DATE) AS [DayBucket],

    -- Dimensions
    p.[PromptID],
    p.[ModelID],
    p.[VendorID],
    p.[AgentID],
    p.[ConfigurationID],
    COALESCE(p.[UserID], r.[UserID]) AS [UserID],
    r.[ConversationID],
    r.[PrimaryScopeEntityID],
    r.[PrimaryScopeRecordID],
    r.[CompanyID],
    p.[UsageTypeID],
    p.[RunType],
    p.[Status],
    p.[Success],

    -- SourceKind
    CASE
        WHEN p.[TestRunID] IS NOT NULL OR r.[TestRunID] IS NOT NULL THEN 'Test'
        WHEN r.[ScheduledJobRunID] IS NOT NULL THEN 'Scheduled'
        WHEN r.[ConversationID] IS NOT NULL THEN 'Conversation'
        WHEN ar.[AgentRunID] IS NOT NULL THEN 'Agent'
        ELSE 'Direct'
    END AS [SourceKind],

    -- Measures
    p.[TokensPrompt],
    p.[TokensCompletion],
    p.[TokensCacheRead],
    p.[TokensCacheWrite],
    p.[InputUnitsUsed],
    p.[OutputUnitsUsed],
    p.[Cost] AS [OwnCost],
    p.[CostCurrency],
    p.[ExecutionTimeMS],
    p.[QueueTime],
    p.[PromptTime],
    p.[CompletionTime],
    p.[FirstTokenTime],
    p.[FailoverAttempts],

    -- Flags
    CASE WHEN p.[Cost] IS NOT NULL THEN 1 ELSE 0 END AS [IsPriced],
    -- A parallel parent, and ONLY a parallel parent. An earlier revision also flagged any run
    -- with a child, which is wrong: ParentID is not parallel-only. AIPromptRunner's JSON-repair
    -- path sets it on an ordinary run (AIPromptRunner.ts, `parentPromptRunId: currentPromptRun.ID`)
    -- and AIModelRunner sets it from EmbeddingRunParams.ParentRunID. Under the old expression a
    -- $0.42 run that triggered a $0.01 repair was flagged as a parent and dropped from every
    -- `IsParallelParent = 0` cost sum — the total reported $0.01, while the run still counted as
    -- priced, so coverage read 100% with the money missing.
    CASE WHEN p.[RunType] = 'ParallelParent' THEN 1 ELSE 0 END AS [IsParallelParent],
    CASE WHEN p.[UsageTypeID] IS NOT NULL AND p.[InputUnitsUsed] IS NULL AND p.[OutputUnitsUsed] IS NULL THEN 1 ELSE 0 END AS [IsUnmeasured],
    CASE WHEN p.[CompletedAt] IS NOT NULL THEN 1 ELSE 0 END AS [IsCompleted]
FROM [${flyway:defaultSchema}].[vwAIPromptRuns] p
LEFT JOIN [${flyway:defaultSchema}].[vwAIPromptRuns] pp ON pp.[ID] = p.[ParentID]
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE st.[TargetLogID] = p.[ID]
    ORDER BY st.[StartedAt], st.[ID]
) s0
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE s0.[AgentRunID] IS NULL AND st.[TargetLogID] = p.[ParentID]
    ORDER BY st.[StartedAt], st.[ID]
) s1
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE s0.[AgentRunID] IS NULL AND s1.[AgentRunID] IS NULL AND st.[TargetLogID] = pp.[ParentID]
    ORDER BY st.[StartedAt], st.[ID]
) s2
CROSS APPLY (SELECT COALESCE(s0.[AgentRunID], s1.[AgentRunID], s2.[AgentRunID]) AS [AgentRunID]) ar
LEFT JOIN [${flyway:defaultSchema}].[vwAIAgentRuns] r ON r.[ID] = ar.[AgentRunID];
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIUsageFacts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];
GO

EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Normalized fact view: one row per AI prompt run, with standardized time buckets, attribution dimensions, usage measures, and accounting flags. Reads the AI Prompt Runs, AI Agent Run Steps and AI Agent Runs base views, so their row-level security applies; field-level security is enforced by the server, because column DENYs on those views do not reach through this one. The agent run is resolved through the step whose TargetLogID names the prompt run (self, then ParentID ancestry). Not an entity base view.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'VIEW',   @level1name = N'vwAIUsageFacts';
GO
