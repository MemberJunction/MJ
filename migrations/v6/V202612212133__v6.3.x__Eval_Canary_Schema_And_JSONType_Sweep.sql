-- ============================================================================
-- Migration: V202612212133__v6.3.x__Eval_Canary_Schema_And_JSONType_Sweep.sql
-- Purpose:
--   Contract 1 (B/S-1) of Unified MJ Evaluation, Replay, Live AI Canaries &
--   Harbor Interoperability (PLAN_V5_LOCKED.md §2–§3).
--   Additive schema changes only:
--     1. New table: SplitTestRunObservation (per-invocation live AI canary rows)
--     2. New table: SplitTestRunScore (async per-goal scoring rows, fenced claims)
--     3. Additive columns on existing tables:
--        - SplitTestSnapshot: EvaluatedDenominator INT NULL, Configuration NVARCHAR(MAX) NULL
--        - SplitTestAssignment: Configuration NVARCHAR(MAX) NULL
--        - TestRun: Configuration NVARCHAR(MAX) NULL
--        - TestRunFeedback: Configuration NVARCHAR(MAX) NULL
--        - TestRunOutput: Configuration NVARCHAR(MAX) NULL
-- ============================================================================

CREATE TABLE ${flyway:defaultSchema}.SplitTestRunObservation (
    ID UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_SplitTestRunObservation_ID DEFAULT NEWSEQUENTIALID(),
    SplitTestID UNIQUEIDENTIFIER NOT NULL,
    SplitTestAssignmentID UNIQUEIDENTIFIER NOT NULL,
    SplitTestVariantID UNIQUEIDENTIFIER NOT NULL,
    InvocationID UNIQUEIDENTIFIER NOT NULL,
    UserID UNIQUEIDENTIFIER NULL,
    CompanyID UNIQUEIDENTIFIER NULL,
    ConversationID UNIQUEIDENTIFIER NULL,
    AgentRunID UNIQUEIDENTIFIER NULL,
    PromptRunID UNIQUEIDENTIFIER NULL,
    ConfigurationHash NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    EffectiveConfiguration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    SamplingDisposition NVARCHAR(24) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_SplitTestRunObservation_SamplingDisposition DEFAULT N'Full Cohort',
    IsPrimarySubjectObservation BIT NOT NULL CONSTRAINT DF_SplitTestRunObservation_IsPrimarySubject DEFAULT 0,
    Status NVARCHAR(24) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_SplitTestRunObservation_Status DEFAULT N'Reserved',
    AssignedAt DATETIMEOFFSET(7) NOT NULL,
    ExposedAt DATETIMEOFFSET(7) NULL,
    CompletedAt DATETIMEOFFSET(7) NULL,
    DurationMS BIGINT NULL,
    CostUSD DECIMAL(19,8) NULL,
    ErrorCode NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT PK_SplitTestRunObservation PRIMARY KEY CLUSTERED (ID),
    CONSTRAINT UQ_SplitTestRunObservation_Test_Invocation UNIQUE (SplitTestID, InvocationID),
    CONSTRAINT FK_SplitTestRunObservation_SplitTest FOREIGN KEY (SplitTestID) REFERENCES ${flyway:defaultSchema}.SplitTest(ID),
    CONSTRAINT FK_SplitTestRunObservation_Assignment FOREIGN KEY (SplitTestAssignmentID) REFERENCES ${flyway:defaultSchema}.SplitTestAssignment(ID),
    CONSTRAINT FK_SplitTestRunObservation_Variant FOREIGN KEY (SplitTestVariantID) REFERENCES ${flyway:defaultSchema}.SplitTestVariant(ID),
    CONSTRAINT FK_SplitTestRunObservation_User FOREIGN KEY (UserID) REFERENCES ${flyway:defaultSchema}.[User](ID),
    CONSTRAINT FK_SplitTestRunObservation_Company FOREIGN KEY (CompanyID) REFERENCES ${flyway:defaultSchema}.Company(ID),
    CONSTRAINT FK_SplitTestRunObservation_Conversation FOREIGN KEY (ConversationID) REFERENCES ${flyway:defaultSchema}.Conversation(ID),
    CONSTRAINT FK_SplitTestRunObservation_AgentRun FOREIGN KEY (AgentRunID) REFERENCES ${flyway:defaultSchema}.AIAgentRun(ID),
    CONSTRAINT FK_SplitTestRunObservation_PromptRun FOREIGN KEY (PromptRunID) REFERENCES ${flyway:defaultSchema}.AIPromptRun(ID),
    CONSTRAINT CK_SplitTestRunObservation_SamplingDisposition CHECK (SamplingDisposition IN (N'Full Cohort', N'Sampled', N'Not Sampled', N'Excluded')),
    CONSTRAINT CK_SplitTestRunObservation_Status CHECK (Status IN (N'Reserved', N'Exposed', N'Completed', N'Failed', N'Cancelled', N'Unresolved')),
    CONSTRAINT CK_SplitTestRunObservation_SingleRunTarget CHECK (AgentRunID IS NULL OR PromptRunID IS NULL),
    CONSTRAINT CK_SplitTestRunObservation_CompletedHasRun CHECK (Status <> N'Completed' OR (AgentRunID IS NOT NULL OR PromptRunID IS NOT NULL)),
    CONSTRAINT CK_SplitTestRunObservation_PrimaryRequiresExposure CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL),
    CONSTRAINT CK_SplitTestRunObservation_DurationMS CHECK (DurationMS >= 0),
    CONSTRAINT CK_SplitTestRunObservation_CostUSD CHECK (CostUSD >= 0)
);
GO

CREATE UNIQUE NONCLUSTERED INDEX UX_SplitTestRunObservation_Test_AgentRun
    ON ${flyway:defaultSchema}.SplitTestRunObservation (SplitTestID, AgentRunID)
    WHERE AgentRunID IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX UX_SplitTestRunObservation_Test_PromptRun
    ON ${flyway:defaultSchema}.SplitTestRunObservation (SplitTestID, PromptRunID)
    WHERE PromptRunID IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX UX_SplitTestRunObservation_PrimarySubject
    ON ${flyway:defaultSchema}.SplitTestRunObservation (SplitTestID, SplitTestAssignmentID)
    WHERE IsPrimarySubjectObservation = 1;
GO

CREATE NONCLUSTERED INDEX IX_SplitTestRunObservation_Test_Variant_Status
    ON ${flyway:defaultSchema}.SplitTestRunObservation (SplitTestID, SplitTestVariantID, Status)
    INCLUDE (SamplingDisposition, IsPrimarySubjectObservation, DurationMS, CostUSD);
GO

CREATE NONCLUSTERED INDEX IX_SplitTestRunObservation_Conversation
    ON ${flyway:defaultSchema}.SplitTestRunObservation (SplitTestID, ConversationID)
    WHERE ConversationID IS NOT NULL;
GO

CREATE TABLE ${flyway:defaultSchema}.SplitTestRunScore (
    ID UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_SplitTestRunScore_ID DEFAULT NEWSEQUENTIALID(),
    ObservationID UNIQUEIDENTIFIER NOT NULL,
    SplitTestGoalID UNIQUEIDENTIFIER NOT NULL,
    ScorerHash NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    Status NVARCHAR(24) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_SplitTestRunScore_Status DEFAULT N'Pending',
    ClaimToken UNIQUEIDENTIFIER NULL,
    ClaimedAt DATETIMEOFFSET(7) NULL,
    Passed BIT NULL,
    Score DECIMAL(19,8) NULL,
    RawValue DECIMAL(28,10) NULL,
    RubricEvaluationID UNIQUEIDENTIFIER NULL,
    JudgePromptRunID UNIQUEIDENTIFIER NULL,
    JudgeCostUSD DECIMAL(19,8) NULL,
    AttemptCount INT NOT NULL CONSTRAINT DF_SplitTestRunScore_AttemptCount DEFAULT 0,
    ScoredAt DATETIMEOFFSET(7) NULL,
    Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    Details NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    ErrorCode NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT PK_SplitTestRunScore PRIMARY KEY CLUSTERED (ID),
    CONSTRAINT UQ_SplitTestRunScore_Observation_Goal UNIQUE (ObservationID, SplitTestGoalID),
    CONSTRAINT FK_SplitTestRunScore_Observation FOREIGN KEY (ObservationID) REFERENCES ${flyway:defaultSchema}.SplitTestRunObservation(ID),
    CONSTRAINT FK_SplitTestRunScore_Goal FOREIGN KEY (SplitTestGoalID) REFERENCES ${flyway:defaultSchema}.SplitTestGoal(ID),
    CONSTRAINT FK_SplitTestRunScore_RubricEvaluation FOREIGN KEY (RubricEvaluationID) REFERENCES ${flyway:defaultSchema}.RubricEvaluation(ID),
    CONSTRAINT FK_SplitTestRunScore_JudgePromptRun FOREIGN KEY (JudgePromptRunID) REFERENCES ${flyway:defaultSchema}.AIPromptRun(ID),
    CONSTRAINT CK_SplitTestRunScore_Status CHECK (Status IN (N'Pending', N'Running', N'Scored', N'Failed', N'Unavailable', N'Excluded')),
    CONSTRAINT CK_SplitTestRunScore_ScoreRange CHECK (Score >= 0 AND Score <= 1),
    CONSTRAINT CK_SplitTestRunScore_JudgeCostUSD CHECK (JudgeCostUSD >= 0),
    CONSTRAINT CK_SplitTestRunScore_AttemptCount CHECK (AttemptCount >= 0)
);
GO

CREATE NONCLUSTERED INDEX IX_SplitTestRunScore_Goal_Status
    ON ${flyway:defaultSchema}.SplitTestRunScore (SplitTestGoalID, Status, ObservationID)
    INCLUDE (Passed, Score, RawValue, JudgeCostUSD);
GO

CREATE NONCLUSTERED INDEX IX_SplitTestRunScore_StaleClaim
    ON ${flyway:defaultSchema}.SplitTestRunScore (Status, ClaimedAt)
    WHERE Status = N'Running';
GO

ALTER TABLE ${flyway:defaultSchema}.SplitTestSnapshot
ADD EvaluatedDenominator INT NULL,
    Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT CK_SplitTestSnapshot_EvaluatedDenominator CHECK (EvaluatedDenominator >= 0);
GO

ALTER TABLE ${flyway:defaultSchema}.SplitTestAssignment
ADD Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE ${flyway:defaultSchema}.TestRun
ADD Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE ${flyway:defaultSchema}.TestRunFeedback
ADD Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE ${flyway:defaultSchema}.TestRunOutput
ADD Configuration NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

-- ============================================================================
-- Extended Properties (MS_Description)
-- ============================================================================

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Per-invocation live AI canary observation linked to a split test assignment and variant. Written strictly via server-authorized operations.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Unique client/server invocation identifier used for idempotent observation recording within a split test.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'InvocationID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 hash of the effective experiment configuration snapshot evaluated for this invocation.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'ConfigurationHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for routing, execution, and sampling metadata (ISplitTestRunObservationConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Sanitized effective configuration pointers and digests applied to this invocation.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'EffectiveConfiguration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Sampling disposition for this observation: Full Cohort, Sampled, Not Sampled, or Excluded.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'SamplingDisposition';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'True for the first qualifying confirmed exposure representing the assignment primary subject observation.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'IsPrimarySubjectObservation';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Observation lifecycle status: Reserved, Exposed, Completed, Failed, Cancelled, or Unresolved.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Timestamp when the split test assignment was resolved for this invocation.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'AssignedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Timestamp when the variant exposure was confirmed. Required before marking IsPrimarySubjectObservation = 1.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'ExposedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Timestamp when the observed execution reached a terminal state.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'CompletedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Execution duration in milliseconds (non-negative).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'DurationMS';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Observed execution cost in USD (non-negative).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'CostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional sanitized error code recorded when the observed execution failed or was cancelled.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunObservation', @level2type = N'COLUMN', @level2name = N'ErrorCode';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Asynchronous per-goal evaluation score for a live AI canary observation, protected by fenced ClaimToken leases and ServerOperationOnly write authority.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'SHA-256 hash identifying the scorer configuration and rubric version applied.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'ScorerHash';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Scoring job lifecycle status: Pending, Running, Scored, Failed, Unavailable, or Excluded.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Fencing token assigned when a worker atomically claims this score row from Pending to Running.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'ClaimToken';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Timestamp when the current ClaimToken lease was acquired.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'ClaimedAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Boolean pass/fail outcome for binary goals when scoring completed.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'Passed';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Normalized score in the inclusive range [0, 1].', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'Score';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Unnormalized metric value (for example latency in ms or cost in USD) before normalization.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'RawValue';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Cost in USD incurred by the judge/evaluator invocation (non-negative).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'JudgeCostUSD';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Number of scoring attempts performed for this observation-goal pair.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'AttemptCount';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Timestamp when scoring finished with a terminal result.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'ScoredAt';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for evaluator, timing, reconciliation, and evidence metadata (ISplitTestRunScoreConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Sanitized summary details returned by the scorer.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'Details';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional sanitized error code recorded when scoring failed or became unavailable.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestRunScore', @level2type = N'COLUMN', @level2name = N'ErrorCode';

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional evaluated denominator count for sampled AI canary snapshots; NULL preserves default ExposedCount/AssignedCount behavior.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestSnapshot', @level2type = N'COLUMN', @level2name = N'EvaluatedDenominator';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for snapshot denominator policy, SRM, and AI metrics (ISplitTestSnapshotConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestSnapshot', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for assignment stickiness, reason, and eligibility metadata (ISplitTestAssignmentConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'SplitTestAssignment', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for test run trial, replay, sandbox, disagreement, and attribution metadata (ITestRunConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'TestRun', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for test run feedback provenance, taxonomy, severity, and promotion links (ITestRunFeedbackConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'TestRunFeedback', @level2type = N'COLUMN', @level2name = N'Configuration';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Structured typed JSON configuration for test run output artifact kind, storage, redaction, and retention metadata (ITestRunOutputConfiguration).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'TestRunOutput', @level2type = N'COLUMN', @level2name = N'Configuration';
GO























































/* ==========================================================================
   CODEGEN OUTPUT — DO NOT EDIT BY HAND
   --------------------------------------------------------------------------
   Generated by MemberJunction CodeGen (`mj codegen --skipfiles`) against an
   isolated SQL Server database (MJ_EVAL_BS1_20261221) at origin/next
   (2ad4f9958f). Scoped strictly to the 7 tables touched by this migration
   (SplitTestRunObservation, SplitTestRunScore, SplitTestSnapshot,
   SplitTestAssignment, TestRun, TestRunFeedback, TestRunOutput) plus the
   3 cascade-delete procedures updated by new FKs (spDeleteRubricEvaluation,
   spDeleteAIAgentRun, spDeleteAIPromptRun). Contains Entity/EntityField/
   EntityFieldValue/EntityUniqueKey/EntityIndex/EntityRelationship metadata,
   FK auto-indexes, regenerated base views, CRUD stored procedures, and
   permission grants. Unrelated fresh-install regenerations were excluded.
   ========================================================================== */

/* SQL generated to create new entity MJ: Split Test Run Observations */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         'a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24',
         'MJ: Split Test Run Observations',
         'Split Test Run Observations',
         'Per-invocation live AI canary observation linked to a split test assignment and variant. Written strictly via server-authorized operations.',
         NULL,
         'SplitTestRunObservation',
         'vwSplitTestRunObservations',
         '${flyway:defaultSchema}',
         1,
         1,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Split Test Run Observations to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Split Test Run Observations for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Split Test Run Observations for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Split Test Run Observations for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('a3198da9-30f0-4cf1-bc9f-9f4b5afd6c24' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Split Test Run Scores */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '71ebf72e-0e38-45aa-aca7-d78e96037dc5',
         'MJ: Split Test Run Scores',
         'Split Test Run Scores',
         'Asynchronous per-goal evaluation score for a live AI canary observation, protected by fenced ClaimToken leases and ServerOperationOnly write authority.',
         NULL,
         'SplitTestRunScore',
         'vwSplitTestRunScores',
         '${flyway:defaultSchema}',
         1,
         1,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Split Test Run Scores to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '71ebf72e-0e38-45aa-aca7-d78e96037dc5', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Split Test Run Scores for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Split Test Run Scores for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Split Test Run Scores for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('71ebf72e-0e38-45aa-aca7-d78e96037dc5' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
UPDATE [${flyway:defaultSchema}].[SplitTestRunObservation] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ADD CONSTRAINT [DF___mj_SplitTestRunObservation___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
UPDATE [${flyway:defaultSchema}].[SplitTestRunObservation] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunObservation */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunObservation] ADD CONSTRAINT [DF___mj_SplitTestRunObservation___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
UPDATE [${flyway:defaultSchema}].[SplitTestRunScore] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ADD CONSTRAINT [DF___mj_SplitTestRunScore___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
UPDATE [${flyway:defaultSchema}].[SplitTestRunScore] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SplitTestRunScore */
ALTER TABLE [${flyway:defaultSchema}].[SplitTestRunScore] ADD CONSTRAINT [DF___mj_SplitTestRunScore___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 50 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd20a2233-32fb-4d3f-8ed3-d6a3432318a8' OR (EntityID = '99B00220-BABA-4C42-BC7C-00E1EE14651C' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd20a2233-32fb-4d3f-8ed3-d6a3432318a8',
            '99B00220-BABA-4C42-BC7C-00E1EE14651C', -- Entity: MJ: Test Run Feedbacks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '99B00220-BABA-4C42-BC7C-00E1EE14651C'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for test run feedback provenance, taxonomy, severity, and promotion links (ITestRunFeedbackConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '37d33b79-5e6b-4b13-b610-3cd5105fbd28' OR (EntityID = '51BC27F7-DC57-4372-8812-3F219FA762B4' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '37d33b79-5e6b-4b13-b610-3cd5105fbd28',
            '51BC27F7-DC57-4372-8812-3F219FA762B4', -- Entity: MJ: Test Run Outputs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '51BC27F7-DC57-4372-8812-3F219FA762B4'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for test run output artifact kind, storage, redaction, and retention metadata (ITestRunOutputConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5cdc6211-7113-4af0-8e17-32b11c2790c7' OR (EntityID = '5DFD821D-E23E-43D3-8A41-60A7D36AE1BA' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5cdc6211-7113-4af0-8e17-32b11c2790c7',
            '5DFD821D-E23E-43D3-8A41-60A7D36AE1BA', -- Entity: MJ: Test Runs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '5DFD821D-E23E-43D3-8A41-60A7D36AE1BA'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for test run trial, replay, sandbox, disagreement, and attribution metadata (ITestRunConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '55ad8265-247f-4a0e-a901-bd7a7f30c122' OR (EntityID = 'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B' AND Name = 'EvaluatedDenominator')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '55ad8265-247f-4a0e-a901-bd7a7f30c122',
            'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B', -- Entity: MJ: Split Test Snapshots
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B'),
            'EvaluatedDenominator',
            'Evaluated Denominator',
            'Optional evaluated denominator count for sampled AI canary snapshots; NULL preserves default ExposedCount/AssignedCount behavior.',
            'int',
            4,
            10,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4dbf232d-4040-4547-af36-2133b0825d6a' OR (EntityID = 'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4dbf232d-4040-4547-af36-2133b0825d6a',
            'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B', -- Entity: MJ: Split Test Snapshots
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4AF6F32-109B-4F3D-A1EB-61A4C2DD745B'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for snapshot denominator policy, SRM, and AI metrics (ISplitTestSnapshotConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e170d438-2f1c-4e49-b75a-1780a51c25a6' OR (EntityID = 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e170d438-2f1c-4e49-b75a-1780a51c25a6',
            'EB7B7D64-8329-46F0-BB27-85B7E30C88E3', -- Entity: MJ: Split Test Assignments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for assignment stickiness, reason, and eligibility metadata (ISplitTestAssignmentConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eed41e9f-7cf8-4747-9be6-b60c9c047a71' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'eed41e9f-7cf8-4747-9be6-b60c9c047a71',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c335d56-f3c8-4362-96b9-5bebaf7cc0b0' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTestID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7c335d56-f3c8-4362-96b9-5bebaf7cc0b0',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTestID',
            'Split Test ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'F9A0D516-797D-493A-9B77-8CAA85ED8306',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6334c546-cc2e-47af-bf4d-9ea5648264e9' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTestAssignmentID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6334c546-cc2e-47af-bf4d-9ea5648264e9',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTestAssignmentID',
            'Split Test Assignment ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'EB7B7D64-8329-46F0-BB27-85B7E30C88E3',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '130f98c1-4025-4dca-97bf-f0949dd0a76b' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTestVariantID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '130f98c1-4025-4dca-97bf-f0949dd0a76b',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTestVariantID',
            'Split Test Variant ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            '771BEB65-4ED1-44B3-AF54-295EF0A1FFAD',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9975b08f-33eb-4ab7-9f6b-86beec9acf48' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'InvocationID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9975b08f-33eb-4ab7-9f6b-86beec9acf48',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'InvocationID',
            'Invocation ID',
            'Unique client/server invocation identifier used for idempotent observation recording within a split test.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '28afaef7-3bba-4dd6-8f47-596bc1edb3d4' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'UserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '28afaef7-3bba-4dd6-8f47-596bc1edb3d4',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'UserID',
            'User ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'E1238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '72ca8756-d9d8-48ce-901d-2705364329ff' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'CompanyID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '72ca8756-d9d8-48ce-901d-2705364329ff',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'CompanyID',
            'Company ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'D4238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'afa1896e-0bcc-4e96-9289-fd2a5b6a4e85' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'ConversationID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'afa1896e-0bcc-4e96-9289-fd2a5b6a4e85',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'ConversationID',
            'Conversation ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '13248F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5003f572-6978-4004-8b1e-d16d3a4e11b2' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'AgentRunID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5003f572-6978-4004-8b1e-d16d3a4e11b2',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'AgentRunID',
            'Agent Run ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '5190AF93-4C39-4429-BDAA-0AEB492A0256',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3e6d470c-60b1-47a7-a163-217b079fe0ae' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'PromptRunID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3e6d470c-60b1-47a7-a163-217b079fe0ae',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'PromptRunID',
            'Prompt Run ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '7C1C98D0-3978-4CE8-8E3F-C90301E59767',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4dbec78-fab4-4a65-b356-7065b127b5c6' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'ConfigurationHash')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b4dbec78-fab4-4a65-b356-7065b127b5c6',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'ConfigurationHash',
            'Configuration Hash',
            'SHA-256 hash of the effective experiment configuration snapshot evaluated for this invocation.',
            'nvarchar',
            128,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6a27ab22-7552-4ba7-8547-3e196badd973' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6a27ab22-7552-4ba7-8547-3e196badd973',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for routing, execution, and sampling metadata (ISplitTestRunObservationConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ecfe4875-3100-43d8-834d-ea72c02a31d6' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'EffectiveConfiguration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ecfe4875-3100-43d8-834d-ea72c02a31d6',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'EffectiveConfiguration',
            'Effective Configuration',
            'Sanitized effective configuration pointers and digests applied to this invocation.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb083b87-5bff-4157-91df-0f1b60f8dc40' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SamplingDisposition')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fb083b87-5bff-4157-91df-0f1b60f8dc40',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SamplingDisposition',
            'Sampling Disposition',
            'Sampling disposition for this observation: Full Cohort, Sampled, Not Sampled, or Excluded.',
            'nvarchar',
            48,
            0,
            0,
            0,
            'Full Cohort',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '81b9e348-37d0-4af2-8efa-33eed8151e49' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'IsPrimarySubjectObservation')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '81b9e348-37d0-4af2-8efa-33eed8151e49',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'IsPrimarySubjectObservation',
            'Is Primary Subject Observation',
            'True for the first qualifying confirmed exposure representing the assignment primary subject observation.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '217352fb-42d0-42fc-b687-4d39054a6643' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Status')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '217352fb-42d0-42fc-b687-4d39054a6643',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Status',
            'Status',
            'Observation lifecycle status: Reserved, Exposed, Completed, Failed, Cancelled, or Unresolved.',
            'nvarchar',
            48,
            0,
            0,
            0,
            'Reserved',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '365baedd-4e91-462c-a60a-e5b119214c44' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'AssignedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '365baedd-4e91-462c-a60a-e5b119214c44',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'AssignedAt',
            'Assigned At',
            'Timestamp when the split test assignment was resolved for this invocation.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e2219598-bbc1-4155-8cfa-164e6b899e7d' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'ExposedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e2219598-bbc1-4155-8cfa-164e6b899e7d',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'ExposedAt',
            'Exposed At',
            'Timestamp when the variant exposure was confirmed. Required before marking IsPrimarySubjectObservation = 1.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ee4ed7dc-8278-44c9-b6af-982a74b2fb6d' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'CompletedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ee4ed7dc-8278-44c9-b6af-982a74b2fb6d',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'CompletedAt',
            'Completed At',
            'Timestamp when the observed execution reached a terminal state.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '38fc743e-02de-4e01-86a3-a0e72c787699' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'DurationMS')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '38fc743e-02de-4e01-86a3-a0e72c787699',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'DurationMS',
            'Duration MS',
            'Execution duration in milliseconds (non-negative).',
            'bigint',
            8,
            19,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '23ba1347-4b60-4ab8-a318-8fc5bed32c89' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'CostUSD')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '23ba1347-4b60-4ab8-a318-8fc5bed32c89',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'CostUSD',
            'Cost USD',
            'Observed execution cost in USD (non-negative).',
            'decimal',
            9,
            19,
            8,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ebe4dd56-481b-475b-92e4-32ec788c34c6' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'ErrorCode')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ebe4dd56-481b-475b-92e4-32ec788c34c6',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'ErrorCode',
            'Error Code',
            'Optional sanitized error code recorded when the observed execution failed or was cancelled.',
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a8904e8b-0e0e-4851-86d1-05a32ed32fc0' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a8904e8b-0e0e-4851-86d1-05a32ed32fc0',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '99187cd1-44bd-49bf-ba10-49ab0710d404' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '99187cd1-44bd-49bf-ba10-49ab0710d404',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a2c08915-2387-48f8-8cd3-17fba04e5e76' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a2c08915-2387-48f8-8cd3-17fba04e5e76',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eb3cd61d-0b5f-4b29-9a89-54fb9ab28991' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ObservationID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'eb3cd61d-0b5f-4b29-9a89-54fb9ab28991',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ObservationID',
            'Observation ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c92cbde2-fe3d-481b-a32f-2b1c29c506cf' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'SplitTestGoalID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c92cbde2-fe3d-481b-a32f-2b1c29c506cf',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'SplitTestGoalID',
            'Split Test Goal ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E77F5555-451C-410C-AF4A-6090F7C60C7F',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '088e1f05-da4d-46cb-b72c-93d949b3e7db' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ScorerHash')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '088e1f05-da4d-46cb-b72c-93d949b3e7db',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ScorerHash',
            'Scorer Hash',
            'SHA-256 hash identifying the scorer configuration and rubric version applied.',
            'nvarchar',
            128,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '29cc5139-099c-4950-a6fd-cf62b7344759' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'Status')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '29cc5139-099c-4950-a6fd-cf62b7344759',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'Status',
            'Status',
            'Scoring job lifecycle status: Pending, Running, Scored, Failed, Unavailable, or Excluded.',
            'nvarchar',
            48,
            0,
            0,
            0,
            'Pending',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '60e7b546-a374-4bd3-807f-a9f7abd74609' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ClaimToken')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '60e7b546-a374-4bd3-807f-a9f7abd74609',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ClaimToken',
            'Claim Token',
            'Fencing token assigned when a worker atomically claims this score row from Pending to Running.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '06bc2de0-de21-47fa-ab29-85c03608fc14' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ClaimedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '06bc2de0-de21-47fa-ab29-85c03608fc14',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ClaimedAt',
            'Claimed At',
            'Timestamp when the current ClaimToken lease was acquired.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '21b2042c-4722-4154-a0c7-820f10f590fe' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'Passed')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '21b2042c-4722-4154-a0c7-820f10f590fe',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'Passed',
            'Passed',
            'Boolean pass/fail outcome for binary goals when scoring completed.',
            'bit',
            1,
            1,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd640218a-1917-4b81-993e-12b63d2f65ab' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'Score')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd640218a-1917-4b81-993e-12b63d2f65ab',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'Score',
            'Score',
            'Normalized score in the inclusive range [0, 1].',
            'decimal',
            9,
            19,
            8,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df640e4b-daa0-448c-b10e-0df0d33ecec4' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'RawValue')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'df640e4b-daa0-448c-b10e-0df0d33ecec4',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'RawValue',
            'Raw Value',
            'Unnormalized metric value (for example latency in ms or cost in USD) before normalization.',
            'decimal',
            13,
            28,
            10,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '057266c7-cb19-4c29-a46b-1fb1ea72c8ee' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'RubricEvaluationID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '057266c7-cb19-4c29-a46b-1fb1ea72c8ee',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'RubricEvaluationID',
            'Rubric Evaluation ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '7FAA091D-C1A3-48A7-82D2-3D17729470F9',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7fc7eb2e-ae77-48ab-9b18-adc53163969c' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'JudgePromptRunID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7fc7eb2e-ae77-48ab-9b18-adc53163969c',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'JudgePromptRunID',
            'Judge Prompt Run ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '7C1C98D0-3978-4CE8-8E3F-C90301E59767',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '469987ee-e5bf-42be-a058-2148916bac67' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'JudgeCostUSD')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '469987ee-e5bf-42be-a058-2148916bac67',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'JudgeCostUSD',
            'Judge Cost USD',
            'Cost in USD incurred by the judge/evaluator invocation (non-negative).',
            'decimal',
            9,
            19,
            8,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e397d9d1-27f8-44bd-99b1-6184cdd3be29' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'AttemptCount')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e397d9d1-27f8-44bd-99b1-6184cdd3be29',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'AttemptCount',
            'Attempt Count',
            'Number of scoring attempts performed for this observation-goal pair.',
            'int',
            4,
            10,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8f069fce-f45a-436c-a079-eb7eb4bbed3e' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ScoredAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8f069fce-f45a-436c-a079-eb7eb4bbed3e',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ScoredAt',
            'Scored At',
            'Timestamp when scoring finished with a terminal result.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5a8c1978-b792-48db-aead-6bb176323d1b' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'Configuration')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5a8c1978-b792-48db-aead-6bb176323d1b',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'Configuration',
            'Configuration',
            'Structured typed JSON configuration for evaluator, timing, reconciliation, and evidence metadata (ISplitTestRunScoreConfiguration).',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '29f15d89-10f7-4e14-824c-2f3c36ab8091' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'Details')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '29f15d89-10f7-4e14-824c-2f3c36ab8091',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'Details',
            'Details',
            'Sanitized summary details returned by the scorer.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '849411a9-ee6a-478e-98c7-163def10adfb' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'ErrorCode')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '849411a9-ee6a-478e-98c7-163def10adfb',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'ErrorCode',
            'Error Code',
            'Optional sanitized error code recorded when scoring failed or became unavailable.',
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a41c3702-a701-41ae-b5ec-04180530c870' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a41c3702-a701-41ae-b5ec-04180530c870',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ad276634-7802-4d0a-939b-b4f17721f7a3' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ad276634-7802-4d0a-939b-b4f17721f7a3',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

/* SQL text to sync entity unique keys (5 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('674b2099-b640-4314-b383-72064fe6d731', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'UQ_SplitTestRunScore_Observation_Goal', 'ObservationID,SplitTestGoalID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('5eb6202b-357c-459b-8889-c647da0512a3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UQ_SplitTestRunObservation_Test_Invocation', 'SplitTestID,InvocationID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('7187ebae-3941-4977-958e-c33dd463cb4a', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_PrimarySubject', 'SplitTestID,SplitTestAssignmentID', '([IsPrimarySubjectObservation]=(1))');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('5c06ee27-f6d0-45d7-a416-b3ddc0aa7c64', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_Test_AgentRun', 'SplitTestID,AgentRunID', '([AgentRunID] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('080ba06b-e0e5-4f86-9fd6-cf2aba24d206', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_Test_PromptRun', 'SplitTestID,PromptRunID', '([PromptRunID] IS NOT NULL)');


/* SQL text to sync entity indexes for new SplitTestRunObservation / SplitTestRunScore entities */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd1df88aa-8810-4a01-a67a-d9b66b6ad0eb', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IX_SplitTestRunScore_Goal_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IX_SplitTestRunScore_Goal_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2523f43b-471d-4f84-b664-5e63cbeb45a0', ei.[ID], 'C92CBDE2-FE3D-481B-A32F-2B1C29C506CF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '26298530-0472-4d4a-b5bd-dd222ec734dc', ei.[ID], '29CC5139-099C-4950-A6FD-CF62B7344759', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7efb695f-345a-4cec-acc2-c84e543b733e', ei.[ID], 'EB3CD61D-0B5F-4B29-9A89-54FB9AB28991', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '19218b01-f838-486b-9619-a530866fbd76', ei.[ID], '21B2042C-4722-4154-A0C7-820F10F590FE', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2ac45e3a-1efb-4c4b-b61e-600c4962e2ab', ei.[ID], 'D640218A-1917-4B81-993E-12B63D2F65AB', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b2b928f1-9374-4a4f-b6b0-c4ab45cce243', ei.[ID], 'DF640E4B-DAA0-448C-B10E-0DF0D33ECEC4', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd67e1697-75cd-4149-8368-752d7f14fa73', ei.[ID], '469987EE-E5BF-42BE-A058-2148916BAC67', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_Goal_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5f4f7dcf-7ffa-448a-9446-5f853973f90e', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IX_SplitTestRunScore_StaleClaim', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([Status]=N''Running'')', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IX_SplitTestRunScore_StaleClaim');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a5bf4137-21ee-4d09-98c5-91065d4614c5', ei.[ID], '29CC5139-099C-4950-A6FD-CF62B7344759', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_StaleClaim' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cb354bb6-6f87-40a4-a99b-e5770641b2d6', ei.[ID], '06BC2DE0-DE21-47FA-AB29-85C03608FC14', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IX_SplitTestRunScore_StaleClaim' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '84d05de3-940b-4396-b3ee-1845152ab0e9', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'PK_SplitTestRunScore', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'PK_SplitTestRunScore');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4b689ee8-4b2a-435b-b429-c8a0214deefa', ei.[ID], 'A2C08915-2387-48F8-8CD3-17FBA04E5E76', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'PK_SplitTestRunScore' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6c059ea5-14e0-4425-bd4e-a47310af6fa8', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'UQ_SplitTestRunScore_Observation_Goal', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'UQ_SplitTestRunScore_Observation_Goal');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2b4b96d0-4796-4912-a58a-51560522c191', ei.[ID], 'EB3CD61D-0B5F-4B29-9A89-54FB9AB28991', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'UQ_SplitTestRunScore_Observation_Goal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bf0a4fae-6175-4933-b95a-52dcca5cfd5a', ei.[ID], 'C92CBDE2-FE3D-481B-A32F-2B1C29C506CF', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'UQ_SplitTestRunScore_Observation_Goal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '726868bc-0af3-4b4c-bb61-92d6da1438f5', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IX_SplitTestRunObservation_Conversation', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([ConversationID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IX_SplitTestRunObservation_Conversation');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bd3ea57c-d870-44a9-ba7e-c64a0c13286d', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Conversation' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2ff9a37c-6541-4a25-869c-4d175b3ffe39', ei.[ID], 'AFA1896E-0BCC-4E96-9289-FD2A5B6A4E85', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Conversation' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '345487ab-d43b-4cb5-a9b7-8961d504be7c', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IX_SplitTestRunObservation_Test_Variant_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3323695f-e908-4935-83cd-508b57eccc3a', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ab8d36b1-9718-43ea-93bf-034709e97d29', ei.[ID], '130F98C1-4025-4DCA-97BF-F0949DD0A76B', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '53382909-5760-45ac-b021-042f4d7aaf01', ei.[ID], '217352FB-42D0-42FC-B687-4D39054A6643', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e34b28cb-ea60-4067-8731-310f20746120', ei.[ID], 'FB083B87-5BFF-4157-91DF-0F1B60F8DC40', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3e422f86-85a9-4514-b8be-7e3d4108013c', ei.[ID], '81B9E348-37D0-4AF2-8EFA-33EED8151E49', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '56eca288-82bb-405c-84c9-c914e97b2756', ei.[ID], '38FC743E-02DE-4E01-86A3-A0E72C787699', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '73936cf1-b338-48f1-873c-c8bbd012d900', ei.[ID], '23BA1347-4B60-4AB8-A318-8FC5BED32C89', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IX_SplitTestRunObservation_Test_Variant_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2302c2ed-91b9-4006-a84d-a70aaa1f7ed1', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'PK_SplitTestRunObservation', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'PK_SplitTestRunObservation');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e95cab76-91bd-4fa0-aa0a-8ed2021c2e18', ei.[ID], 'EED41E9F-7CF8-4747-9BE6-B60C9C047A71', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'PK_SplitTestRunObservation' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bcf2d6f1-72a5-4fc7-b609-df6ed8eaebcb', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UQ_SplitTestRunObservation_Test_Invocation', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'UQ_SplitTestRunObservation_Test_Invocation');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '10ec95ae-c01f-426c-b802-cfdfcdaad121', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UQ_SplitTestRunObservation_Test_Invocation' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b137b007-39c1-4ca1-ba2a-b658c08d54b1', ei.[ID], '9975B08F-33EB-4AB7-9F6B-86BEEC9ACF48', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UQ_SplitTestRunObservation_Test_Invocation' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '39d4ebee-f96e-4708-a7e0-05f19b965ac2', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_PrimarySubject', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([IsPrimarySubjectObservation]=(1))', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'UX_SplitTestRunObservation_PrimarySubject');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '26820d9f-0058-4910-b4aa-0ff557b50e51', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_PrimarySubject' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd7a3d248-f2e0-4b8f-a865-7c4171328af4', ei.[ID], '6334C546-CC2E-47AF-BF4D-9EA5648264E9', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_PrimarySubject' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'fa8f81c4-9643-4224-a349-272800b2d466', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_Test_AgentRun', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([AgentRunID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'UX_SplitTestRunObservation_Test_AgentRun');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dad40c8e-6351-476c-a17e-9e706315fc1d', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_Test_AgentRun' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7a80e313-f8e7-44bd-b0f1-713cd6802219', ei.[ID], '5003F572-6978-4004-8B1E-D16D3A4E11B2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_Test_AgentRun' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9c1c8c27-ebd7-4d38-a539-563bf7030109', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UX_SplitTestRunObservation_Test_PromptRun', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([PromptRunID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'UX_SplitTestRunObservation_Test_PromptRun');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'aa70dfe9-d9ce-4423-b04b-068e452dd4ab', ei.[ID], '7C335D56-F3C8-4362-96B9-5BEBAF7CC0B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_Test_PromptRun' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7f3d05e4-42fd-4590-a1ec-aab3596282c5', ei.[ID], '3E6D470C-60B1-47A7-A163-217B079FE0AE', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'UX_SplitTestRunObservation_Test_PromptRun' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

/* SQL text to sync 4 entity field value row(s) for entity field ID FB083B87-5BFF-4157-91DF-0F1B60F8DC40 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3e8a85b4-ee35-49ae-8850-7cc9a034bd6c', 'FB083B87-5BFF-4157-91DF-0F1B60F8DC40', 1, 'Excluded', 'Excluded', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6c3598c3-e2b7-4655-9e36-d53d590b4e75', 'FB083B87-5BFF-4157-91DF-0F1B60F8DC40', 2, 'Full Cohort', 'Full Cohort', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('66ed31e4-e7ac-4b89-8578-90b3bae610f3', 'FB083B87-5BFF-4157-91DF-0F1B60F8DC40', 3, 'Not Sampled', 'Not Sampled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('325106fe-60f9-4df8-84d9-f190bf32b35d', 'FB083B87-5BFF-4157-91DF-0F1B60F8DC40', 4, 'Sampled', 'Sampled', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID FB083B87-5BFF-4157-91DF-0F1B60F8DC40 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='FB083B87-5BFF-4157-91DF-0F1B60F8DC40';

/* SQL text to sync 6 entity field value row(s) for entity field ID 217352FB-42D0-42FC-B687-4D39054A6643 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('998ec11e-e914-4aae-b5c6-b1a74e51cf32', '217352FB-42D0-42FC-B687-4D39054A6643', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('61a48caa-cde9-42c1-be46-e913c0f1335d', '217352FB-42D0-42FC-B687-4D39054A6643', 2, 'Completed', 'Completed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c4e045c6-c409-4d5a-92fd-4af665ec97be', '217352FB-42D0-42FC-B687-4D39054A6643', 3, 'Exposed', 'Exposed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('777b6fe1-b36e-4208-bbed-cb027b41501a', '217352FB-42D0-42FC-B687-4D39054A6643', 4, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2bd6af4c-d19f-40d5-98e5-8b7db500a6d0', '217352FB-42D0-42FC-B687-4D39054A6643', 5, 'Reserved', 'Reserved', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e60f1889-a9f0-41f4-847c-fdaa55627fed', '217352FB-42D0-42FC-B687-4D39054A6643', 6, 'Unresolved', 'Unresolved', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 217352FB-42D0-42FC-B687-4D39054A6643 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='217352FB-42D0-42FC-B687-4D39054A6643';

/* SQL text to sync 6 entity field value row(s) for entity field ID 29CC5139-099C-4950-A6FD-CF62B7344759 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2a6dae9c-41cb-446d-88b0-22b3e1505430', '29CC5139-099C-4950-A6FD-CF62B7344759', 1, 'Excluded', 'Excluded', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9c59fc14-f4ec-4f5a-9cec-e704c172b0d1', '29CC5139-099C-4950-A6FD-CF62B7344759', 2, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aa94675a-1f06-4f6d-b2a6-0c67bc7f721d', '29CC5139-099C-4950-A6FD-CF62B7344759', 3, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('11b9f540-be5b-4ba6-b5e3-89ac0bc516cb', '29CC5139-099C-4950-A6FD-CF62B7344759', 4, 'Running', 'Running', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('92bf9e41-a46f-4295-907f-9b086a9cc1dc', '29CC5139-099C-4950-A6FD-CF62B7344759', 5, 'Scored', 'Scored', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8deb0605-f57b-43aa-a882-cc190a5bcc4c', '29CC5139-099C-4950-A6FD-CF62B7344759', 6, 'Unavailable', 'Unavailable', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 29CC5139-099C-4950-A6FD-CF62B7344759 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='29CC5139-099C-4950-A6FD-CF62B7344759';


/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Split Test Run Observations (One To Many via AgentRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd43d9341-eb95-4ffa-a608-7941122aef3e' OR ([EntityID] = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'AgentRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d43d9341-eb95-4ffa-a608-7941122aef3e', '5190AF93-4C39-4429-BDAA-0AEB492A0256', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'AgentRunID', 'One To Many', 1, 1, 23, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Split Test Variants -> MJ: Split Test Run Observations (One To Many via SplitTestVariantID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c479e7b0-ff3a-443a-89dd-150b6b763c39' OR ([EntityID] = '771BEB65-4ED1-44B3-AF54-295EF0A1FFAD' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'SplitTestVariantID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c479e7b0-ff3a-443a-89dd-150b6b763c39', '771BEB65-4ED1-44B3-AF54-295EF0A1FFAD', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'SplitTestVariantID', 'One To Many', 1, 1, 5, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Rubric Evaluations -> MJ: Split Test Run Scores (One To Many via RubricEvaluationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'fee367d0-6b91-4ba3-b55f-f658ca617e5c' OR ([EntityID] = '7FAA091D-C1A3-48A7-82D2-3D17729470F9' AND [RelatedEntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND [RelatedEntityJoinField] = 'RubricEvaluationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('fee367d0-6b91-4ba3-b55f-f658ca617e5c', '7FAA091D-C1A3-48A7-82D2-3D17729470F9', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'RubricEvaluationID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Companies -> MJ: Split Test Run Observations (One To Many via CompanyID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0a9c664c-938d-455f-8c40-9b63b4020571' OR ([EntityID] = 'D4238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'CompanyID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0a9c664c-938d-455f-8c40-9b63b4020571', 'D4238F34-2837-EF11-86D4-6045BDEE16E6', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'CompanyID', 'One To Many', 1, 1, 13, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Split Test Run Observations (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '51c0ba4e-454b-42d2-8cc4-8574c48d492c' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('51c0ba4e-454b-42d2-8cc4-8574c48d492c', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'UserID', 'One To Many', 1, 1, 178, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Conversations -> MJ: Split Test Run Observations (One To Many via ConversationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '6d1cc5ea-2f7f-4b44-8493-cf537bc2d0b2' OR ([EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'ConversationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('6d1cc5ea-2f7f-4b44-8493-cf537bc2d0b2', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'ConversationID', 'One To Many', 1, 1, 16, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Split Test Goals -> MJ: Split Test Run Scores (One To Many via SplitTestGoalID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '02070073-9b3c-4935-9ae7-59b9d448fffb' OR ([EntityID] = 'E77F5555-451C-410C-AF4A-6090F7C60C7F' AND [RelatedEntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND [RelatedEntityJoinField] = 'SplitTestGoalID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('02070073-9b3c-4935-9ae7-59b9d448fffb', 'E77F5555-451C-410C-AF4A-6090F7C60C7F', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'SplitTestGoalID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Split Test Assignments -> MJ: Split Test Run Observations (One To Many via SplitTestAssignmentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '01ff9dd1-3d32-414b-bd33-c7d525a06f7c' OR ([EntityID] = 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'SplitTestAssignmentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('01ff9dd1-3d32-414b-bd33-c7d525a06f7c', 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'SplitTestAssignmentID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Split Tests -> MJ: Split Test Run Observations (One To Many via SplitTestID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'e14ceff6-0396-4aed-838e-b7e0c9e478fa' OR ([EntityID] = 'F9A0D516-797D-493A-9B77-8CAA85ED8306' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'SplitTestID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('e14ceff6-0396-4aed-838e-b7e0c9e478fa', 'F9A0D516-797D-493A-9B77-8CAA85ED8306', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'SplitTestID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Split Test Run Observations -> MJ: Split Test Run Scores (One To Many via ObservationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b75d7783-fd94-4beb-9551-30fd827d5007' OR ([EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND [RelatedEntityJoinField] = 'ObservationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b75d7783-fd94-4beb-9551-30fd827d5007', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'ObservationID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Prompt Runs -> MJ: Split Test Run Observations (One To Many via PromptRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '53f879b5-effe-43e9-aeeb-dc7bfcc015dc' OR ([EntityID] = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND [RelatedEntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND [RelatedEntityJoinField] = 'PromptRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('53f879b5-effe-43e9-aeeb-dc7bfcc015dc', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'PromptRunID', 'One To Many', 1, 1, 17, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Prompt Runs -> MJ: Split Test Run Scores (One To Many via JudgePromptRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '797f5a82-cf64-48a7-953d-16389da6938d' OR ([EntityID] = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND [RelatedEntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND [RelatedEntityJoinField] = 'JudgePromptRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('797f5a82-cf64-48a7-953d-16389da6938d', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'JudgePromptRunID', 'One To Many', 1, 1, 18, GETUTCDATE(), GETUTCDATE())
   END;


/* FK auto-indexes generated by CodeGen for SplitTestRunObservation */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SplitTestID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SplitTestID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([SplitTestID]);

-- Index for foreign key SplitTestAssignmentID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SplitTestAssignmentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([SplitTestAssignmentID]);

-- Index for foreign key SplitTestVariantID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SplitTestVariantID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([SplitTestVariantID]);

-- Index for foreign key UserID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([UserID]);

-- Index for foreign key CompanyID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CompanyID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([CompanyID]);

-- Index for foreign key ConversationID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([ConversationID]);

-- Index for foreign key AgentRunID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([AgentRunID]);

-- Index for foreign key PromptRunID in table SplitTestRunObservation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunObservation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PromptRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID ON [${flyway:defaultSchema}].[SplitTestRunObservation] ([PromptRunID]);

/* Base View SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: vwSplitTestRunObservations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Run Observations
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestRunObservation
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestRunObservations]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestRunObservations];
GO


/* FK auto-indexes generated by CodeGen for SplitTestRunScore */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ObservationID in table SplitTestRunScore
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_ObservationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ObservationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunScore_ObservationID ON [${flyway:defaultSchema}].[SplitTestRunScore] ([ObservationID]);

-- Index for foreign key SplitTestGoalID in table SplitTestRunScore
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_SplitTestGoalID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SplitTestGoalID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunScore_SplitTestGoalID ON [${flyway:defaultSchema}].[SplitTestRunScore] ([SplitTestGoalID]);

-- Index for foreign key RubricEvaluationID in table SplitTestRunScore
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RubricEvaluationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID ON [${flyway:defaultSchema}].[SplitTestRunScore] ([RubricEvaluationID]);

-- Index for foreign key JudgePromptRunID in table SplitTestRunScore
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SplitTestRunScore]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'JudgePromptRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID ON [${flyway:defaultSchema}].[SplitTestRunScore] ([JudgePromptRunID]);

/* Base View SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: vwSplitTestRunScores
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Run Scores
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestRunScore
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestRunScores]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestRunScores];
GO


/* Base View SQL for MJ: Split Test Assignments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Assignments
-- Item: vwSplitTestAssignments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Assignments
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestAssignment
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestAssignments]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestAssignments];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSplitTestAssignments]
AS
SELECT
    s.*,
    MJSplitTest_SplitTestID.[Name] AS [SplitTest],
    MJSplitTestVariant_SplitTestVariantID.[Name] AS [SplitTestVariant],
    MJSplitTestGroup_SplitTestGroupID.[Name] AS [SplitTestGroup],
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[SplitTestAssignment] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTest] AS MJSplitTest_SplitTestID
  ON
    [s].[SplitTestID] = MJSplitTest_SplitTestID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestVariant] AS MJSplitTestVariant_SplitTestVariantID
  ON
    [s].[SplitTestVariantID] = MJSplitTestVariant_SplitTestVariantID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestGroup] AS MJSplitTestGroup_SplitTestGroupID
  ON
    [s].[SplitTestGroupID] = MJSplitTestGroup_SplitTestGroupID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [s].[EntityID] = MJEntity_EntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Split Test Assignments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Assignments
-- Item: Permissions for vwSplitTestAssignments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestAssignments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Split Test Assignments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Assignments
-- Item: spCreateSplitTestAssignment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SplitTestAssignment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSplitTestAssignment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestAssignment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestAssignment]
    @ID uniqueidentifier = NULL,
    @SplitTestID uniqueidentifier,
    @SplitTestVariantID uniqueidentifier,
    @SplitTestGroupID_Clear bit = 0,
    @SplitTestGroupID uniqueidentifier = NULL,
    @SubjectKind nvarchar(20),
    @EntityID_Clear bit = 0,
    @EntityID uniqueidentifier = NULL,
    @RecordID_Clear bit = 0,
    @RecordID nvarchar(450) = NULL,
    @VisitorID_Clear bit = 0,
    @VisitorID uniqueidentifier = NULL,
    @SubjectKey nvarchar(512),
    @AssignmentSource nvarchar(30),
    @PromotedFromVisitorID_Clear bit = 0,
    @PromotedFromVisitorID uniqueidentifier = NULL,
    @AssignedAt datetimeoffset = NULL,
    @FirstExposedAt_Clear bit = 0,
    @FirstExposedAt datetimeoffset = NULL,
    @LastExposedAt_Clear bit = 0,
    @LastExposedAt datetimeoffset = NULL,
    @ExposureCount int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SplitTestAssignment]
            (
                [ID],
                [SplitTestID],
                [SplitTestVariantID],
                [SplitTestGroupID],
                [SubjectKind],
                [EntityID],
                [RecordID],
                [VisitorID],
                [SubjectKey],
                [AssignmentSource],
                [PromotedFromVisitorID],
                [AssignedAt],
                [FirstExposedAt],
                [LastExposedAt],
                [ExposureCount],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SplitTestID,
                @SplitTestVariantID,
                CASE WHEN @SplitTestGroupID_Clear = 1 THEN NULL ELSE ISNULL(@SplitTestGroupID, NULL) END,
                @SubjectKind,
                CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, NULL) END,
                CASE WHEN @RecordID_Clear = 1 THEN NULL ELSE ISNULL(@RecordID, NULL) END,
                CASE WHEN @VisitorID_Clear = 1 THEN NULL ELSE ISNULL(@VisitorID, NULL) END,
                @SubjectKey,
                @AssignmentSource,
                CASE WHEN @PromotedFromVisitorID_Clear = 1 THEN NULL ELSE ISNULL(@PromotedFromVisitorID, NULL) END,
                ISNULL(@AssignedAt, sysdatetimeoffset()),
                CASE WHEN @FirstExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstExposedAt, NULL) END,
                CASE WHEN @LastExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastExposedAt, NULL) END,
                ISNULL(@ExposureCount, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SplitTestAssignment]
            (
                [SplitTestID],
                [SplitTestVariantID],
                [SplitTestGroupID],
                [SubjectKind],
                [EntityID],
                [RecordID],
                [VisitorID],
                [SubjectKey],
                [AssignmentSource],
                [PromotedFromVisitorID],
                [AssignedAt],
                [FirstExposedAt],
                [LastExposedAt],
                [ExposureCount],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SplitTestID,
                @SplitTestVariantID,
                CASE WHEN @SplitTestGroupID_Clear = 1 THEN NULL ELSE ISNULL(@SplitTestGroupID, NULL) END,
                @SubjectKind,
                CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, NULL) END,
                CASE WHEN @RecordID_Clear = 1 THEN NULL ELSE ISNULL(@RecordID, NULL) END,
                CASE WHEN @VisitorID_Clear = 1 THEN NULL ELSE ISNULL(@VisitorID, NULL) END,
                @SubjectKey,
                @AssignmentSource,
                CASE WHEN @PromotedFromVisitorID_Clear = 1 THEN NULL ELSE ISNULL(@PromotedFromVisitorID, NULL) END,
                ISNULL(@AssignedAt, sysdatetimeoffset()),
                CASE WHEN @FirstExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstExposedAt, NULL) END,
                CASE WHEN @LastExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastExposedAt, NULL) END,
                ISNULL(@ExposureCount, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSplitTestAssignments] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Split Test Assignments */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestAssignment] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Split Test Assignments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Assignments
-- Item: spUpdateSplitTestAssignment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SplitTestAssignment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSplitTestAssignment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestAssignment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestAssignment]
    @ID uniqueidentifier,
    @SplitTestID uniqueidentifier = NULL,
    @SplitTestVariantID uniqueidentifier = NULL,
    @SplitTestGroupID_Clear bit = 0,
    @SplitTestGroupID uniqueidentifier = NULL,
    @SubjectKind nvarchar(20) = NULL,
    @EntityID_Clear bit = 0,
    @EntityID uniqueidentifier = NULL,
    @RecordID_Clear bit = 0,
    @RecordID nvarchar(450) = NULL,
    @VisitorID_Clear bit = 0,
    @VisitorID uniqueidentifier = NULL,
    @SubjectKey nvarchar(512) = NULL,
    @AssignmentSource nvarchar(30) = NULL,
    @PromotedFromVisitorID_Clear bit = 0,
    @PromotedFromVisitorID uniqueidentifier = NULL,
    @AssignedAt datetimeoffset = NULL,
    @FirstExposedAt_Clear bit = 0,
    @FirstExposedAt datetimeoffset = NULL,
    @LastExposedAt_Clear bit = 0,
    @LastExposedAt datetimeoffset = NULL,
    @ExposureCount int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SplitTestAssignment]
    SET
        [SplitTestID] = ISNULL(@SplitTestID, [SplitTestID]),
        [SplitTestVariantID] = ISNULL(@SplitTestVariantID, [SplitTestVariantID]),
        [SplitTestGroupID] = CASE WHEN @SplitTestGroupID_Clear = 1 THEN NULL ELSE ISNULL(@SplitTestGroupID, [SplitTestGroupID]) END,
        [SubjectKind] = ISNULL(@SubjectKind, [SubjectKind]),
        [EntityID] = CASE WHEN @EntityID_Clear = 1 THEN NULL ELSE ISNULL(@EntityID, [EntityID]) END,
        [RecordID] = CASE WHEN @RecordID_Clear = 1 THEN NULL ELSE ISNULL(@RecordID, [RecordID]) END,
        [VisitorID] = CASE WHEN @VisitorID_Clear = 1 THEN NULL ELSE ISNULL(@VisitorID, [VisitorID]) END,
        [SubjectKey] = ISNULL(@SubjectKey, [SubjectKey]),
        [AssignmentSource] = ISNULL(@AssignmentSource, [AssignmentSource]),
        [PromotedFromVisitorID] = CASE WHEN @PromotedFromVisitorID_Clear = 1 THEN NULL ELSE ISNULL(@PromotedFromVisitorID, [PromotedFromVisitorID]) END,
        [AssignedAt] = ISNULL(@AssignedAt, [AssignedAt]),
        [FirstExposedAt] = CASE WHEN @FirstExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@FirstExposedAt, [FirstExposedAt]) END,
        [LastExposedAt] = CASE WHEN @LastExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastExposedAt, [LastExposedAt]) END,
        [ExposureCount] = ISNULL(@ExposureCount, [ExposureCount]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSplitTestAssignments] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSplitTestAssignments]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SplitTestAssignment table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSplitTestAssignment]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSplitTestAssignment];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSplitTestAssignment
ON [${flyway:defaultSchema}].[SplitTestAssignment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SplitTestAssignment]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SplitTestAssignment] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Split Test Assignments */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestAssignment] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Split Test Assignments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Assignments
-- Item: spDeleteSplitTestAssignment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SplitTestAssignment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSplitTestAssignment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestAssignment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestAssignment]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SplitTestAssignment]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Split Test Assignments */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestAssignment] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: vwSplitTestRunObservations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Run Observations
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestRunObservation
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestRunObservations]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestRunObservations];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSplitTestRunObservations]
AS
SELECT
    s.*,
    MJSplitTest_SplitTestID.[Name] AS [SplitTest],
    MJSplitTestVariant_SplitTestVariantID.[Name] AS [SplitTestVariant],
    MJUser_UserID.[Name] AS [User],
    MJCompany_CompanyID.[Name] AS [Company],
    MJConversation_ConversationID.[Name] AS [Conversation],
    MJAIAgentRun_AgentRunID.[RunName] AS [AgentRun],
    MJAIPromptRun_PromptRunID.[RunName] AS [PromptRun]
FROM
    [${flyway:defaultSchema}].[SplitTestRunObservation] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTest] AS MJSplitTest_SplitTestID
  ON
    [s].[SplitTestID] = MJSplitTest_SplitTestID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestVariant] AS MJSplitTestVariant_SplitTestVariantID
  ON
    [s].[SplitTestVariantID] = MJSplitTestVariant_SplitTestVariantID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [s].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Company] AS MJCompany_CompanyID
  ON
    [s].[CompanyID] = MJCompany_CompanyID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_ConversationID
  ON
    [s].[ConversationID] = MJConversation_ConversationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgentRun] AS MJAIAgentRun_AgentRunID
  ON
    [s].[AgentRunID] = MJAIAgentRun_AgentRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPromptRun] AS MJAIPromptRun_PromptRunID
  ON
    [s].[PromptRunID] = MJAIPromptRun_PromptRunID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestRunObservations] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: Permissions for vwSplitTestRunObservations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestRunObservations] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: spCreateSplitTestRunObservation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SplitTestRunObservation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSplitTestRunObservation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestRunObservation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestRunObservation]
    @ID uniqueidentifier = NULL,
    @SplitTestID uniqueidentifier,
    @SplitTestAssignmentID uniqueidentifier,
    @SplitTestVariantID uniqueidentifier,
    @InvocationID uniqueidentifier,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CompanyID_Clear bit = 0,
    @CompanyID uniqueidentifier = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @AgentRunID_Clear bit = 0,
    @AgentRunID uniqueidentifier = NULL,
    @PromptRunID_Clear bit = 0,
    @PromptRunID uniqueidentifier = NULL,
    @ConfigurationHash nvarchar(64),
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @EffectiveConfiguration_Clear bit = 0,
    @EffectiveConfiguration nvarchar(MAX) = NULL,
    @SamplingDisposition nvarchar(24) = NULL,
    @IsPrimarySubjectObservation bit = NULL,
    @Status nvarchar(24) = NULL,
    @AssignedAt datetimeoffset,
    @ExposedAt_Clear bit = 0,
    @ExposedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @DurationMS_Clear bit = 0,
    @DurationMS bigint = NULL,
    @CostUSD_Clear bit = 0,
    @CostUSD decimal(19, 8) = NULL,
    @ErrorCode_Clear bit = 0,
    @ErrorCode nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SplitTestRunObservation]
            (
                [ID],
                [SplitTestID],
                [SplitTestAssignmentID],
                [SplitTestVariantID],
                [InvocationID],
                [UserID],
                [CompanyID],
                [ConversationID],
                [AgentRunID],
                [PromptRunID],
                [ConfigurationHash],
                [Configuration],
                [EffectiveConfiguration],
                [SamplingDisposition],
                [IsPrimarySubjectObservation],
                [Status],
                [AssignedAt],
                [ExposedAt],
                [CompletedAt],
                [DurationMS],
                [CostUSD],
                [ErrorCode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SplitTestID,
                @SplitTestAssignmentID,
                @SplitTestVariantID,
                @InvocationID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, NULL) END,
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, NULL) END,
                CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, NULL) END,
                @ConfigurationHash,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @EffectiveConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@EffectiveConfiguration, NULL) END,
                ISNULL(@SamplingDisposition, 'Full Cohort'),
                ISNULL(@IsPrimarySubjectObservation, 0),
                ISNULL(@Status, 'Reserved'),
                @AssignedAt,
                CASE WHEN @ExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@ExposedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @DurationMS_Clear = 1 THEN NULL ELSE ISNULL(@DurationMS, NULL) END,
                CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, NULL) END,
                CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SplitTestRunObservation]
            (
                [SplitTestID],
                [SplitTestAssignmentID],
                [SplitTestVariantID],
                [InvocationID],
                [UserID],
                [CompanyID],
                [ConversationID],
                [AgentRunID],
                [PromptRunID],
                [ConfigurationHash],
                [Configuration],
                [EffectiveConfiguration],
                [SamplingDisposition],
                [IsPrimarySubjectObservation],
                [Status],
                [AssignedAt],
                [ExposedAt],
                [CompletedAt],
                [DurationMS],
                [CostUSD],
                [ErrorCode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SplitTestID,
                @SplitTestAssignmentID,
                @SplitTestVariantID,
                @InvocationID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, NULL) END,
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, NULL) END,
                CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, NULL) END,
                @ConfigurationHash,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @EffectiveConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@EffectiveConfiguration, NULL) END,
                ISNULL(@SamplingDisposition, 'Full Cohort'),
                ISNULL(@IsPrimarySubjectObservation, 0),
                ISNULL(@Status, 'Reserved'),
                @AssignedAt,
                CASE WHEN @ExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@ExposedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @DurationMS_Clear = 1 THEN NULL ELSE ISNULL(@DurationMS, NULL) END,
                CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, NULL) END,
                CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSplitTestRunObservations] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Split Test Run Observations */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: spUpdateSplitTestRunObservation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SplitTestRunObservation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSplitTestRunObservation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestRunObservation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestRunObservation]
    @ID uniqueidentifier,
    @SplitTestID uniqueidentifier = NULL,
    @SplitTestAssignmentID uniqueidentifier = NULL,
    @SplitTestVariantID uniqueidentifier = NULL,
    @InvocationID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @CompanyID_Clear bit = 0,
    @CompanyID uniqueidentifier = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @AgentRunID_Clear bit = 0,
    @AgentRunID uniqueidentifier = NULL,
    @PromptRunID_Clear bit = 0,
    @PromptRunID uniqueidentifier = NULL,
    @ConfigurationHash nvarchar(64) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @EffectiveConfiguration_Clear bit = 0,
    @EffectiveConfiguration nvarchar(MAX) = NULL,
    @SamplingDisposition nvarchar(24) = NULL,
    @IsPrimarySubjectObservation bit = NULL,
    @Status nvarchar(24) = NULL,
    @AssignedAt datetimeoffset = NULL,
    @ExposedAt_Clear bit = 0,
    @ExposedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @DurationMS_Clear bit = 0,
    @DurationMS bigint = NULL,
    @CostUSD_Clear bit = 0,
    @CostUSD decimal(19, 8) = NULL,
    @ErrorCode_Clear bit = 0,
    @ErrorCode nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SplitTestRunObservation]
    SET
        [SplitTestID] = ISNULL(@SplitTestID, [SplitTestID]),
        [SplitTestAssignmentID] = ISNULL(@SplitTestAssignmentID, [SplitTestAssignmentID]),
        [SplitTestVariantID] = ISNULL(@SplitTestVariantID, [SplitTestVariantID]),
        [InvocationID] = ISNULL(@InvocationID, [InvocationID]),
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [CompanyID] = CASE WHEN @CompanyID_Clear = 1 THEN NULL ELSE ISNULL(@CompanyID, [CompanyID]) END,
        [ConversationID] = CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, [ConversationID]) END,
        [AgentRunID] = CASE WHEN @AgentRunID_Clear = 1 THEN NULL ELSE ISNULL(@AgentRunID, [AgentRunID]) END,
        [PromptRunID] = CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, [PromptRunID]) END,
        [ConfigurationHash] = ISNULL(@ConfigurationHash, [ConfigurationHash]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [EffectiveConfiguration] = CASE WHEN @EffectiveConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@EffectiveConfiguration, [EffectiveConfiguration]) END,
        [SamplingDisposition] = ISNULL(@SamplingDisposition, [SamplingDisposition]),
        [IsPrimarySubjectObservation] = ISNULL(@IsPrimarySubjectObservation, [IsPrimarySubjectObservation]),
        [Status] = ISNULL(@Status, [Status]),
        [AssignedAt] = ISNULL(@AssignedAt, [AssignedAt]),
        [ExposedAt] = CASE WHEN @ExposedAt_Clear = 1 THEN NULL ELSE ISNULL(@ExposedAt, [ExposedAt]) END,
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [DurationMS] = CASE WHEN @DurationMS_Clear = 1 THEN NULL ELSE ISNULL(@DurationMS, [DurationMS]) END,
        [CostUSD] = CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, [CostUSD]) END,
        [ErrorCode] = CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, [ErrorCode]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSplitTestRunObservations] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSplitTestRunObservations]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SplitTestRunObservation table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSplitTestRunObservation]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSplitTestRunObservation];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSplitTestRunObservation
ON [${flyway:defaultSchema}].[SplitTestRunObservation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SplitTestRunObservation]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SplitTestRunObservation] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Split Test Run Observations */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Split Test Run Observations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Observations
-- Item: spDeleteSplitTestRunObservation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SplitTestRunObservation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSplitTestRunObservation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SplitTestRunObservation]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Split Test Run Observations */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: vwSplitTestRunScores
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Run Scores
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestRunScore
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestRunScores]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestRunScores];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSplitTestRunScores]
AS
SELECT
    s.*,
    MJSplitTestGoal_SplitTestGoalID.[Name] AS [SplitTestGoal],
    MJAIPromptRun_JudgePromptRunID.[RunName] AS [JudgePromptRun]
FROM
    [${flyway:defaultSchema}].[SplitTestRunScore] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestGoal] AS MJSplitTestGoal_SplitTestGoalID
  ON
    [s].[SplitTestGoalID] = MJSplitTestGoal_SplitTestGoalID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPromptRun] AS MJAIPromptRun_JudgePromptRunID
  ON
    [s].[JudgePromptRunID] = MJAIPromptRun_JudgePromptRunID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestRunScores] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: Permissions for vwSplitTestRunScores
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestRunScores] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: spCreateSplitTestRunScore
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SplitTestRunScore
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSplitTestRunScore]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestRunScore];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestRunScore]
    @ID uniqueidentifier = NULL,
    @ObservationID uniqueidentifier,
    @SplitTestGoalID uniqueidentifier,
    @ScorerHash nvarchar(64),
    @Status nvarchar(24) = NULL,
    @ClaimToken_Clear bit = 0,
    @ClaimToken uniqueidentifier = NULL,
    @ClaimedAt_Clear bit = 0,
    @ClaimedAt datetimeoffset = NULL,
    @Passed_Clear bit = 0,
    @Passed bit = NULL,
    @Score_Clear bit = 0,
    @Score decimal(19, 8) = NULL,
    @RawValue_Clear bit = 0,
    @RawValue decimal(28, 10) = NULL,
    @RubricEvaluationID_Clear bit = 0,
    @RubricEvaluationID uniqueidentifier = NULL,
    @JudgePromptRunID_Clear bit = 0,
    @JudgePromptRunID uniqueidentifier = NULL,
    @JudgeCostUSD_Clear bit = 0,
    @JudgeCostUSD decimal(19, 8) = NULL,
    @AttemptCount int = NULL,
    @ScoredAt_Clear bit = 0,
    @ScoredAt datetimeoffset = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @Details_Clear bit = 0,
    @Details nvarchar(MAX) = NULL,
    @ErrorCode_Clear bit = 0,
    @ErrorCode nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SplitTestRunScore]
            (
                [ID],
                [ObservationID],
                [SplitTestGoalID],
                [ScorerHash],
                [Status],
                [ClaimToken],
                [ClaimedAt],
                [Passed],
                [Score],
                [RawValue],
                [RubricEvaluationID],
                [JudgePromptRunID],
                [JudgeCostUSD],
                [AttemptCount],
                [ScoredAt],
                [Configuration],
                [Details],
                [ErrorCode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ObservationID,
                @SplitTestGoalID,
                @ScorerHash,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @ClaimToken_Clear = 1 THEN NULL ELSE ISNULL(@ClaimToken, NULL) END,
                CASE WHEN @ClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@ClaimedAt, NULL) END,
                CASE WHEN @Passed_Clear = 1 THEN NULL ELSE ISNULL(@Passed, NULL) END,
                CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, NULL) END,
                CASE WHEN @RawValue_Clear = 1 THEN NULL ELSE ISNULL(@RawValue, NULL) END,
                CASE WHEN @RubricEvaluationID_Clear = 1 THEN NULL ELSE ISNULL(@RubricEvaluationID, NULL) END,
                CASE WHEN @JudgePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@JudgePromptRunID, NULL) END,
                CASE WHEN @JudgeCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@JudgeCostUSD, NULL) END,
                ISNULL(@AttemptCount, 0),
                CASE WHEN @ScoredAt_Clear = 1 THEN NULL ELSE ISNULL(@ScoredAt, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @Details_Clear = 1 THEN NULL ELSE ISNULL(@Details, NULL) END,
                CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SplitTestRunScore]
            (
                [ObservationID],
                [SplitTestGoalID],
                [ScorerHash],
                [Status],
                [ClaimToken],
                [ClaimedAt],
                [Passed],
                [Score],
                [RawValue],
                [RubricEvaluationID],
                [JudgePromptRunID],
                [JudgeCostUSD],
                [AttemptCount],
                [ScoredAt],
                [Configuration],
                [Details],
                [ErrorCode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ObservationID,
                @SplitTestGoalID,
                @ScorerHash,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @ClaimToken_Clear = 1 THEN NULL ELSE ISNULL(@ClaimToken, NULL) END,
                CASE WHEN @ClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@ClaimedAt, NULL) END,
                CASE WHEN @Passed_Clear = 1 THEN NULL ELSE ISNULL(@Passed, NULL) END,
                CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, NULL) END,
                CASE WHEN @RawValue_Clear = 1 THEN NULL ELSE ISNULL(@RawValue, NULL) END,
                CASE WHEN @RubricEvaluationID_Clear = 1 THEN NULL ELSE ISNULL(@RubricEvaluationID, NULL) END,
                CASE WHEN @JudgePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@JudgePromptRunID, NULL) END,
                CASE WHEN @JudgeCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@JudgeCostUSD, NULL) END,
                ISNULL(@AttemptCount, 0),
                CASE WHEN @ScoredAt_Clear = 1 THEN NULL ELSE ISNULL(@ScoredAt, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @Details_Clear = 1 THEN NULL ELSE ISNULL(@Details, NULL) END,
                CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSplitTestRunScores] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestRunScore] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Split Test Run Scores */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestRunScore] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: spUpdateSplitTestRunScore
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SplitTestRunScore
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSplitTestRunScore]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestRunScore];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestRunScore]
    @ID uniqueidentifier,
    @ObservationID uniqueidentifier = NULL,
    @SplitTestGoalID uniqueidentifier = NULL,
    @ScorerHash nvarchar(64) = NULL,
    @Status nvarchar(24) = NULL,
    @ClaimToken_Clear bit = 0,
    @ClaimToken uniqueidentifier = NULL,
    @ClaimedAt_Clear bit = 0,
    @ClaimedAt datetimeoffset = NULL,
    @Passed_Clear bit = 0,
    @Passed bit = NULL,
    @Score_Clear bit = 0,
    @Score decimal(19, 8) = NULL,
    @RawValue_Clear bit = 0,
    @RawValue decimal(28, 10) = NULL,
    @RubricEvaluationID_Clear bit = 0,
    @RubricEvaluationID uniqueidentifier = NULL,
    @JudgePromptRunID_Clear bit = 0,
    @JudgePromptRunID uniqueidentifier = NULL,
    @JudgeCostUSD_Clear bit = 0,
    @JudgeCostUSD decimal(19, 8) = NULL,
    @AttemptCount int = NULL,
    @ScoredAt_Clear bit = 0,
    @ScoredAt datetimeoffset = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @Details_Clear bit = 0,
    @Details nvarchar(MAX) = NULL,
    @ErrorCode_Clear bit = 0,
    @ErrorCode nvarchar(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SplitTestRunScore]
    SET
        [ObservationID] = ISNULL(@ObservationID, [ObservationID]),
        [SplitTestGoalID] = ISNULL(@SplitTestGoalID, [SplitTestGoalID]),
        [ScorerHash] = ISNULL(@ScorerHash, [ScorerHash]),
        [Status] = ISNULL(@Status, [Status]),
        [ClaimToken] = CASE WHEN @ClaimToken_Clear = 1 THEN NULL ELSE ISNULL(@ClaimToken, [ClaimToken]) END,
        [ClaimedAt] = CASE WHEN @ClaimedAt_Clear = 1 THEN NULL ELSE ISNULL(@ClaimedAt, [ClaimedAt]) END,
        [Passed] = CASE WHEN @Passed_Clear = 1 THEN NULL ELSE ISNULL(@Passed, [Passed]) END,
        [Score] = CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, [Score]) END,
        [RawValue] = CASE WHEN @RawValue_Clear = 1 THEN NULL ELSE ISNULL(@RawValue, [RawValue]) END,
        [RubricEvaluationID] = CASE WHEN @RubricEvaluationID_Clear = 1 THEN NULL ELSE ISNULL(@RubricEvaluationID, [RubricEvaluationID]) END,
        [JudgePromptRunID] = CASE WHEN @JudgePromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@JudgePromptRunID, [JudgePromptRunID]) END,
        [JudgeCostUSD] = CASE WHEN @JudgeCostUSD_Clear = 1 THEN NULL ELSE ISNULL(@JudgeCostUSD, [JudgeCostUSD]) END,
        [AttemptCount] = ISNULL(@AttemptCount, [AttemptCount]),
        [ScoredAt] = CASE WHEN @ScoredAt_Clear = 1 THEN NULL ELSE ISNULL(@ScoredAt, [ScoredAt]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [Details] = CASE WHEN @Details_Clear = 1 THEN NULL ELSE ISNULL(@Details, [Details]) END,
        [ErrorCode] = CASE WHEN @ErrorCode_Clear = 1 THEN NULL ELSE ISNULL(@ErrorCode, [ErrorCode]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSplitTestRunScores] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSplitTestRunScores]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestRunScore] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SplitTestRunScore table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSplitTestRunScore]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSplitTestRunScore];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSplitTestRunScore
ON [${flyway:defaultSchema}].[SplitTestRunScore]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SplitTestRunScore]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SplitTestRunScore] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Split Test Run Scores */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestRunScore] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Split Test Run Scores */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Run Scores
-- Item: spDeleteSplitTestRunScore
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SplitTestRunScore
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSplitTestRunScore]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestRunScore];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestRunScore]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SplitTestRunScore]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestRunScore] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Split Test Run Scores */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestRunScore] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Split Test Snapshots */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Snapshots
-- Item: vwSplitTestSnapshots
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Split Test Snapshots
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SplitTestSnapshot
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSplitTestSnapshots]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSplitTestSnapshots];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSplitTestSnapshots]
AS
SELECT
    s.*,
    MJSplitTest_SplitTestID.[Name] AS [SplitTest],
    MJSplitTestVariant_SplitTestVariantID.[Name] AS [SplitTestVariant],
    MJSplitTestGoal_SplitTestGoalID.[Name] AS [SplitTestGoal]
FROM
    [${flyway:defaultSchema}].[SplitTestSnapshot] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTest] AS MJSplitTest_SplitTestID
  ON
    [s].[SplitTestID] = MJSplitTest_SplitTestID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestVariant] AS MJSplitTestVariant_SplitTestVariantID
  ON
    [s].[SplitTestVariantID] = MJSplitTestVariant_SplitTestVariantID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SplitTestGoal] AS MJSplitTestGoal_SplitTestGoalID
  ON
    [s].[SplitTestGoalID] = MJSplitTestGoal_SplitTestGoalID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Split Test Snapshots */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Snapshots
-- Item: Permissions for vwSplitTestSnapshots
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwSplitTestSnapshots] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Split Test Snapshots */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Snapshots
-- Item: spCreateSplitTestSnapshot
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SplitTestSnapshot
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSplitTestSnapshot]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestSnapshot];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSplitTestSnapshot]
    @ID uniqueidentifier = NULL,
    @SplitTestID uniqueidentifier,
    @SplitTestVariantID uniqueidentifier,
    @SplitTestGoalID uniqueidentifier,
    @AssignedCount int = NULL,
    @ExposedCount int = NULL,
    @ConversionsCount int = NULL,
    @ValueSum decimal(18, 4) = NULL,
    @ConversionRate decimal(9, 6) = NULL,
    @BayesianProbBeatBest_Clear bit = 0,
    @BayesianProbBeatBest decimal(9, 6) = NULL,
    @FrequentistPValue_Clear bit = 0,
    @FrequentistPValue decimal(9, 6) = NULL,
    @CredibleIntervalLow_Clear bit = 0,
    @CredibleIntervalLow decimal(9, 6) = NULL,
    @CredibleIntervalHigh_Clear bit = 0,
    @CredibleIntervalHigh decimal(9, 6) = NULL,
    @SnapshotAt datetimeoffset = NULL,
    @EvaluatedDenominator_Clear bit = 0,
    @EvaluatedDenominator int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SplitTestSnapshot]
            (
                [ID],
                [SplitTestID],
                [SplitTestVariantID],
                [SplitTestGoalID],
                [AssignedCount],
                [ExposedCount],
                [ConversionsCount],
                [ValueSum],
                [ConversionRate],
                [BayesianProbBeatBest],
                [FrequentistPValue],
                [CredibleIntervalLow],
                [CredibleIntervalHigh],
                [SnapshotAt],
                [EvaluatedDenominator],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SplitTestID,
                @SplitTestVariantID,
                @SplitTestGoalID,
                ISNULL(@AssignedCount, 0),
                ISNULL(@ExposedCount, 0),
                ISNULL(@ConversionsCount, 0),
                ISNULL(@ValueSum, 0),
                ISNULL(@ConversionRate, 0),
                CASE WHEN @BayesianProbBeatBest_Clear = 1 THEN NULL ELSE ISNULL(@BayesianProbBeatBest, NULL) END,
                CASE WHEN @FrequentistPValue_Clear = 1 THEN NULL ELSE ISNULL(@FrequentistPValue, NULL) END,
                CASE WHEN @CredibleIntervalLow_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalLow, NULL) END,
                CASE WHEN @CredibleIntervalHigh_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalHigh, NULL) END,
                ISNULL(@SnapshotAt, sysdatetimeoffset()),
                CASE WHEN @EvaluatedDenominator_Clear = 1 THEN NULL ELSE ISNULL(@EvaluatedDenominator, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SplitTestSnapshot]
            (
                [SplitTestID],
                [SplitTestVariantID],
                [SplitTestGoalID],
                [AssignedCount],
                [ExposedCount],
                [ConversionsCount],
                [ValueSum],
                [ConversionRate],
                [BayesianProbBeatBest],
                [FrequentistPValue],
                [CredibleIntervalLow],
                [CredibleIntervalHigh],
                [SnapshotAt],
                [EvaluatedDenominator],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SplitTestID,
                @SplitTestVariantID,
                @SplitTestGoalID,
                ISNULL(@AssignedCount, 0),
                ISNULL(@ExposedCount, 0),
                ISNULL(@ConversionsCount, 0),
                ISNULL(@ValueSum, 0),
                ISNULL(@ConversionRate, 0),
                CASE WHEN @BayesianProbBeatBest_Clear = 1 THEN NULL ELSE ISNULL(@BayesianProbBeatBest, NULL) END,
                CASE WHEN @FrequentistPValue_Clear = 1 THEN NULL ELSE ISNULL(@FrequentistPValue, NULL) END,
                CASE WHEN @CredibleIntervalLow_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalLow, NULL) END,
                CASE WHEN @CredibleIntervalHigh_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalHigh, NULL) END,
                ISNULL(@SnapshotAt, sysdatetimeoffset()),
                CASE WHEN @EvaluatedDenominator_Clear = 1 THEN NULL ELSE ISNULL(@EvaluatedDenominator, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSplitTestSnapshots] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Split Test Snapshots */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Split Test Snapshots */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Snapshots
-- Item: spUpdateSplitTestSnapshot
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SplitTestSnapshot
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSplitTestSnapshot]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot]
    @ID uniqueidentifier,
    @SplitTestID uniqueidentifier = NULL,
    @SplitTestVariantID uniqueidentifier = NULL,
    @SplitTestGoalID uniqueidentifier = NULL,
    @AssignedCount int = NULL,
    @ExposedCount int = NULL,
    @ConversionsCount int = NULL,
    @ValueSum decimal(18, 4) = NULL,
    @ConversionRate decimal(9, 6) = NULL,
    @BayesianProbBeatBest_Clear bit = 0,
    @BayesianProbBeatBest decimal(9, 6) = NULL,
    @FrequentistPValue_Clear bit = 0,
    @FrequentistPValue decimal(9, 6) = NULL,
    @CredibleIntervalLow_Clear bit = 0,
    @CredibleIntervalLow decimal(9, 6) = NULL,
    @CredibleIntervalHigh_Clear bit = 0,
    @CredibleIntervalHigh decimal(9, 6) = NULL,
    @SnapshotAt datetimeoffset = NULL,
    @EvaluatedDenominator_Clear bit = 0,
    @EvaluatedDenominator int = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SplitTestSnapshot]
    SET
        [SplitTestID] = ISNULL(@SplitTestID, [SplitTestID]),
        [SplitTestVariantID] = ISNULL(@SplitTestVariantID, [SplitTestVariantID]),
        [SplitTestGoalID] = ISNULL(@SplitTestGoalID, [SplitTestGoalID]),
        [AssignedCount] = ISNULL(@AssignedCount, [AssignedCount]),
        [ExposedCount] = ISNULL(@ExposedCount, [ExposedCount]),
        [ConversionsCount] = ISNULL(@ConversionsCount, [ConversionsCount]),
        [ValueSum] = ISNULL(@ValueSum, [ValueSum]),
        [ConversionRate] = ISNULL(@ConversionRate, [ConversionRate]),
        [BayesianProbBeatBest] = CASE WHEN @BayesianProbBeatBest_Clear = 1 THEN NULL ELSE ISNULL(@BayesianProbBeatBest, [BayesianProbBeatBest]) END,
        [FrequentistPValue] = CASE WHEN @FrequentistPValue_Clear = 1 THEN NULL ELSE ISNULL(@FrequentistPValue, [FrequentistPValue]) END,
        [CredibleIntervalLow] = CASE WHEN @CredibleIntervalLow_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalLow, [CredibleIntervalLow]) END,
        [CredibleIntervalHigh] = CASE WHEN @CredibleIntervalHigh_Clear = 1 THEN NULL ELSE ISNULL(@CredibleIntervalHigh, [CredibleIntervalHigh]) END,
        [SnapshotAt] = ISNULL(@SnapshotAt, [SnapshotAt]),
        [EvaluatedDenominator] = CASE WHEN @EvaluatedDenominator_Clear = 1 THEN NULL ELSE ISNULL(@EvaluatedDenominator, [EvaluatedDenominator]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSplitTestSnapshots] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSplitTestSnapshots]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SplitTestSnapshot table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSplitTestSnapshot]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSplitTestSnapshot];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSplitTestSnapshot
ON [${flyway:defaultSchema}].[SplitTestSnapshot]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SplitTestSnapshot]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SplitTestSnapshot] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Split Test Snapshots */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Split Test Snapshots */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Split Test Snapshots
-- Item: spDeleteSplitTestSnapshot
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SplitTestSnapshot
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSplitTestSnapshot]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SplitTestSnapshot]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Split Test Snapshots */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSplitTestSnapshot] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Test Run Feedbacks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Feedbacks
-- Item: vwTestRunFeedbacks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Test Run Feedbacks
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TestRunFeedback
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTestRunFeedbacks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTestRunFeedbacks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTestRunFeedbacks]
AS
SELECT
    t.*,
    MJTestRun_TestRunID.[Test] AS [TestRun],
    MJUser_ReviewerUserID.[Name] AS [ReviewerUser]
FROM
    [${flyway:defaultSchema}].[TestRunFeedback] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwTestRuns] AS MJTestRun_TestRunID
  ON
    [t].[TestRunID] = MJTestRun_TestRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_ReviewerUserID
  ON
    [t].[ReviewerUserID] = MJUser_ReviewerUserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Test Run Feedbacks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Feedbacks
-- Item: Permissions for vwTestRunFeedbacks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRunFeedbacks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Test Run Feedbacks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Feedbacks
-- Item: spCreateTestRunFeedback
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TestRunFeedback
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTestRunFeedback]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTestRunFeedback];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTestRunFeedback]
    @ID uniqueidentifier = NULL,
    @TestRunID uniqueidentifier,
    @ReviewerUserID uniqueidentifier,
    @Rating_Clear bit = 0,
    @Rating int = NULL,
    @IsCorrect_Clear bit = 0,
    @IsCorrect bit = NULL,
    @CorrectionSummary_Clear bit = 0,
    @CorrectionSummary nvarchar(MAX) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @ReviewedAt datetimeoffset = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TestRunFeedback]
            (
                [ID],
                [TestRunID],
                [ReviewerUserID],
                [Rating],
                [IsCorrect],
                [CorrectionSummary],
                [Comments],
                [ReviewedAt],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @TestRunID,
                @ReviewerUserID,
                CASE WHEN @Rating_Clear = 1 THEN NULL ELSE ISNULL(@Rating, NULL) END,
                CASE WHEN @IsCorrect_Clear = 1 THEN NULL ELSE ISNULL(@IsCorrect, NULL) END,
                CASE WHEN @CorrectionSummary_Clear = 1 THEN NULL ELSE ISNULL(@CorrectionSummary, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@ReviewedAt, sysdatetimeoffset()),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TestRunFeedback]
            (
                [TestRunID],
                [ReviewerUserID],
                [Rating],
                [IsCorrect],
                [CorrectionSummary],
                [Comments],
                [ReviewedAt],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @TestRunID,
                @ReviewerUserID,
                CASE WHEN @Rating_Clear = 1 THEN NULL ELSE ISNULL(@Rating, NULL) END,
                CASE WHEN @IsCorrect_Clear = 1 THEN NULL ELSE ISNULL(@IsCorrect, NULL) END,
                CASE WHEN @CorrectionSummary_Clear = 1 THEN NULL ELSE ISNULL(@CorrectionSummary, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                ISNULL(@ReviewedAt, sysdatetimeoffset()),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTestRunFeedbacks] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Test Run Feedbacks */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunFeedback] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Test Run Feedbacks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Feedbacks
-- Item: spUpdateTestRunFeedback
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TestRunFeedback
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTestRunFeedback]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRunFeedback];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRunFeedback]
    @ID uniqueidentifier,
    @TestRunID uniqueidentifier = NULL,
    @ReviewerUserID uniqueidentifier = NULL,
    @Rating_Clear bit = 0,
    @Rating int = NULL,
    @IsCorrect_Clear bit = 0,
    @IsCorrect bit = NULL,
    @CorrectionSummary_Clear bit = 0,
    @CorrectionSummary nvarchar(MAX) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @ReviewedAt datetimeoffset = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TestRunFeedback]
    SET
        [TestRunID] = ISNULL(@TestRunID, [TestRunID]),
        [ReviewerUserID] = ISNULL(@ReviewerUserID, [ReviewerUserID]),
        [Rating] = CASE WHEN @Rating_Clear = 1 THEN NULL ELSE ISNULL(@Rating, [Rating]) END,
        [IsCorrect] = CASE WHEN @IsCorrect_Clear = 1 THEN NULL ELSE ISNULL(@IsCorrect, [IsCorrect]) END,
        [CorrectionSummary] = CASE WHEN @CorrectionSummary_Clear = 1 THEN NULL ELSE ISNULL(@CorrectionSummary, [CorrectionSummary]) END,
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [ReviewedAt] = ISNULL(@ReviewedAt, [ReviewedAt]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTestRunFeedbacks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTestRunFeedbacks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TestRunFeedback table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTestRunFeedback]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTestRunFeedback];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTestRunFeedback
ON [${flyway:defaultSchema}].[TestRunFeedback]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TestRunFeedback]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TestRunFeedback] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Test Run Feedbacks */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunFeedback] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Test Run Feedbacks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Feedbacks
-- Item: spDeleteTestRunFeedback
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TestRunFeedback
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTestRunFeedback]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRunFeedback];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRunFeedback]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TestRunFeedback]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Test Run Feedbacks */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunFeedback] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Test Run Outputs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Outputs
-- Item: vwTestRunOutputs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Test Run Outputs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TestRunOutput
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTestRunOutputs]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTestRunOutputs];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTestRunOutputs]
AS
SELECT
    t.*,
    MJTestRun_TestRunID.[Test] AS [TestRun],
    MJTestRunOutputType_OutputTypeID.[Name] AS [OutputType]
FROM
    [${flyway:defaultSchema}].[TestRunOutput] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwTestRuns] AS MJTestRun_TestRunID
  ON
    [t].[TestRunID] = MJTestRun_TestRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[TestRunOutputType] AS MJTestRunOutputType_OutputTypeID
  ON
    [t].[OutputTypeID] = MJTestRunOutputType_OutputTypeID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Test Run Outputs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Outputs
-- Item: Permissions for vwTestRunOutputs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRunOutputs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Test Run Outputs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Outputs
-- Item: spCreateTestRunOutput
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TestRunOutput
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTestRunOutput]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTestRunOutput];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTestRunOutput]
    @ID uniqueidentifier = NULL,
    @TestRunID uniqueidentifier,
    @OutputTypeID uniqueidentifier,
    @Sequence int = NULL,
    @StepNumber_Clear bit = 0,
    @StepNumber int = NULL,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @MimeType_Clear bit = 0,
    @MimeType nvarchar(100) = NULL,
    @InlineData_Clear bit = 0,
    @InlineData nvarchar(MAX) = NULL,
    @FileSizeBytes_Clear bit = 0,
    @FileSizeBytes int = NULL,
    @Width_Clear bit = 0,
    @Width int = NULL,
    @Height_Clear bit = 0,
    @Height int = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @Metadata_Clear bit = 0,
    @Metadata nvarchar(MAX) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TestRunOutput]
            (
                [ID],
                [TestRunID],
                [OutputTypeID],
                [Sequence],
                [StepNumber],
                [Name],
                [Description],
                [MimeType],
                [InlineData],
                [FileSizeBytes],
                [Width],
                [Height],
                [DurationSeconds],
                [Metadata],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @TestRunID,
                @OutputTypeID,
                ISNULL(@Sequence, 0),
                CASE WHEN @StepNumber_Clear = 1 THEN NULL ELSE ISNULL(@StepNumber, NULL) END,
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, NULL) END,
                CASE WHEN @InlineData_Clear = 1 THEN NULL ELSE ISNULL(@InlineData, NULL) END,
                CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, NULL) END,
                CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, NULL) END,
                CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TestRunOutput]
            (
                [TestRunID],
                [OutputTypeID],
                [Sequence],
                [StepNumber],
                [Name],
                [Description],
                [MimeType],
                [InlineData],
                [FileSizeBytes],
                [Width],
                [Height],
                [DurationSeconds],
                [Metadata],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @TestRunID,
                @OutputTypeID,
                ISNULL(@Sequence, 0),
                CASE WHEN @StepNumber_Clear = 1 THEN NULL ELSE ISNULL(@StepNumber, NULL) END,
                CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, NULL) END,
                CASE WHEN @InlineData_Clear = 1 THEN NULL ELSE ISNULL(@InlineData, NULL) END,
                CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, NULL) END,
                CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, NULL) END,
                CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRunOutput] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Test Run Outputs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRunOutput] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Test Run Outputs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Outputs
-- Item: spUpdateTestRunOutput
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TestRunOutput
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTestRunOutput]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRunOutput];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRunOutput]
    @ID uniqueidentifier,
    @TestRunID uniqueidentifier = NULL,
    @OutputTypeID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @StepNumber_Clear bit = 0,
    @StepNumber int = NULL,
    @Name_Clear bit = 0,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @MimeType_Clear bit = 0,
    @MimeType nvarchar(100) = NULL,
    @InlineData_Clear bit = 0,
    @InlineData nvarchar(MAX) = NULL,
    @FileSizeBytes_Clear bit = 0,
    @FileSizeBytes int = NULL,
    @Width_Clear bit = 0,
    @Width int = NULL,
    @Height_Clear bit = 0,
    @Height int = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @Metadata_Clear bit = 0,
    @Metadata nvarchar(MAX) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TestRunOutput]
    SET
        [TestRunID] = ISNULL(@TestRunID, [TestRunID]),
        [OutputTypeID] = ISNULL(@OutputTypeID, [OutputTypeID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [StepNumber] = CASE WHEN @StepNumber_Clear = 1 THEN NULL ELSE ISNULL(@StepNumber, [StepNumber]) END,
        [Name] = CASE WHEN @Name_Clear = 1 THEN NULL ELSE ISNULL(@Name, [Name]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [MimeType] = CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, [MimeType]) END,
        [InlineData] = CASE WHEN @InlineData_Clear = 1 THEN NULL ELSE ISNULL(@InlineData, [InlineData]) END,
        [FileSizeBytes] = CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, [FileSizeBytes]) END,
        [Width] = CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, [Width]) END,
        [Height] = CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, [Height]) END,
        [DurationSeconds] = CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, [DurationSeconds]) END,
        [Metadata] = CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, [Metadata]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRunOutput] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRunOutput] WHERE [ID] = @ID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TestRunOutput table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTestRunOutput]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTestRunOutput];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTestRunOutput
ON [${flyway:defaultSchema}].[TestRunOutput]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TestRunOutput]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TestRunOutput] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Test Run Outputs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRunOutput] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Test Run Outputs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Run Outputs
-- Item: spDeleteTestRunOutput
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TestRunOutput
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTestRunOutput]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRunOutput];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRunOutput]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TestRunOutput]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Test Run Outputs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRunOutput] TO [cdp_Developer], [cdp_Integration];


/* Base View SQL for MJ: Test Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Runs
-- Item: vwTestRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Test Runs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TestRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTestRuns]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTestRuns];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTestRuns]
AS
SELECT
    t.*,
    MJTest_TestID.[Name] AS [Test],
    MJTestSuiteRun_TestSuiteRunID.[Suite] AS [TestSuiteRun],
    MJUser_RunByUserID.[Name] AS [RunByUser],
    MJEntity_TargetLogEntityID.[Name] AS [TargetLogEntity]
FROM
    [${flyway:defaultSchema}].[TestRun] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Test] AS MJTest_TestID
  ON
    [t].[TestID] = MJTest_TestID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwTestSuiteRuns] AS MJTestSuiteRun_TestSuiteRunID
  ON
    [t].[TestSuiteRunID] = MJTestSuiteRun_TestSuiteRunID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RunByUserID
  ON
    [t].[RunByUserID] = MJUser_RunByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_TargetLogEntityID
  ON
    [t].[TargetLogEntityID] = MJEntity_TargetLogEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Test Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Runs
-- Item: Permissions for vwTestRuns
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestRuns] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestRuns] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Test Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Runs
-- Item: spCreateTestRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TestRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTestRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTestRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTestRun]
    @ID uniqueidentifier = NULL,
    @TestID uniqueidentifier,
    @TestSuiteRunID_Clear bit = 0,
    @TestSuiteRunID uniqueidentifier = NULL,
    @RunByUserID uniqueidentifier,
    @Sequence_Clear bit = 0,
    @Sequence int = NULL,
    @TargetType_Clear bit = 0,
    @TargetType nvarchar(100) = NULL,
    @TargetLogID_Clear bit = 0,
    @TargetLogID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @InputData_Clear bit = 0,
    @InputData nvarchar(MAX) = NULL,
    @ExpectedOutputData_Clear bit = 0,
    @ExpectedOutputData nvarchar(MAX) = NULL,
    @ActualOutputData_Clear bit = 0,
    @ActualOutputData nvarchar(MAX) = NULL,
    @PassedChecks_Clear bit = 0,
    @PassedChecks int = NULL,
    @FailedChecks_Clear bit = 0,
    @FailedChecks int = NULL,
    @TotalChecks_Clear bit = 0,
    @TotalChecks int = NULL,
    @Score_Clear bit = 0,
    @Score decimal(5, 4) = NULL,
    @CostUSD_Clear bit = 0,
    @CostUSD decimal(10, 6) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @ResultDetails_Clear bit = 0,
    @ResultDetails nvarchar(MAX) = NULL,
    @Log_Clear bit = 0,
    @Log nvarchar(MAX) = NULL,
    @Tags_Clear bit = 0,
    @Tags nvarchar(MAX) = NULL,
    @MachineName_Clear bit = 0,
    @MachineName nvarchar(255) = NULL,
    @MachineID_Clear bit = 0,
    @MachineID nvarchar(255) = NULL,
    @RunByUserName_Clear bit = 0,
    @RunByUserName nvarchar(255) = NULL,
    @RunByUserEmail_Clear bit = 0,
    @RunByUserEmail nvarchar(255) = NULL,
    @RunContextDetails_Clear bit = 0,
    @RunContextDetails nvarchar(MAX) = NULL,
    @TargetLogEntityID_Clear bit = 0,
    @TargetLogEntityID uniqueidentifier = NULL,
    @ResolvedVariables_Clear bit = 0,
    @ResolvedVariables nvarchar(MAX) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TestRun]
            (
                [ID],
                [TestID],
                [TestSuiteRunID],
                [RunByUserID],
                [Sequence],
                [TargetType],
                [TargetLogID],
                [Status],
                [StartedAt],
                [CompletedAt],
                [DurationSeconds],
                [InputData],
                [ExpectedOutputData],
                [ActualOutputData],
                [PassedChecks],
                [FailedChecks],
                [TotalChecks],
                [Score],
                [CostUSD],
                [ErrorMessage],
                [ResultDetails],
                [Log],
                [Tags],
                [MachineName],
                [MachineID],
                [RunByUserName],
                [RunByUserEmail],
                [RunContextDetails],
                [TargetLogEntityID],
                [ResolvedVariables],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @TestID,
                CASE WHEN @TestSuiteRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestSuiteRunID, NULL) END,
                @RunByUserID,
                CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, NULL) END,
                CASE WHEN @TargetType_Clear = 1 THEN NULL ELSE ISNULL(@TargetType, NULL) END,
                CASE WHEN @TargetLogID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @InputData_Clear = 1 THEN NULL ELSE ISNULL(@InputData, NULL) END,
                CASE WHEN @ExpectedOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ExpectedOutputData, NULL) END,
                CASE WHEN @ActualOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ActualOutputData, NULL) END,
                CASE WHEN @PassedChecks_Clear = 1 THEN NULL ELSE ISNULL(@PassedChecks, NULL) END,
                CASE WHEN @FailedChecks_Clear = 1 THEN NULL ELSE ISNULL(@FailedChecks, NULL) END,
                CASE WHEN @TotalChecks_Clear = 1 THEN NULL ELSE ISNULL(@TotalChecks, NULL) END,
                CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, NULL) END,
                CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ResultDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResultDetails, NULL) END,
                CASE WHEN @Log_Clear = 1 THEN NULL ELSE ISNULL(@Log, NULL) END,
                CASE WHEN @Tags_Clear = 1 THEN NULL ELSE ISNULL(@Tags, NULL) END,
                CASE WHEN @MachineName_Clear = 1 THEN NULL ELSE ISNULL(@MachineName, NULL) END,
                CASE WHEN @MachineID_Clear = 1 THEN NULL ELSE ISNULL(@MachineID, NULL) END,
                CASE WHEN @RunByUserName_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserName, NULL) END,
                CASE WHEN @RunByUserEmail_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserEmail, NULL) END,
                CASE WHEN @RunContextDetails_Clear = 1 THEN NULL ELSE ISNULL(@RunContextDetails, NULL) END,
                CASE WHEN @TargetLogEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogEntityID, NULL) END,
                CASE WHEN @ResolvedVariables_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedVariables, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TestRun]
            (
                [TestID],
                [TestSuiteRunID],
                [RunByUserID],
                [Sequence],
                [TargetType],
                [TargetLogID],
                [Status],
                [StartedAt],
                [CompletedAt],
                [DurationSeconds],
                [InputData],
                [ExpectedOutputData],
                [ActualOutputData],
                [PassedChecks],
                [FailedChecks],
                [TotalChecks],
                [Score],
                [CostUSD],
                [ErrorMessage],
                [ResultDetails],
                [Log],
                [Tags],
                [MachineName],
                [MachineID],
                [RunByUserName],
                [RunByUserEmail],
                [RunContextDetails],
                [TargetLogEntityID],
                [ResolvedVariables],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @TestID,
                CASE WHEN @TestSuiteRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestSuiteRunID, NULL) END,
                @RunByUserID,
                CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, NULL) END,
                CASE WHEN @TargetType_Clear = 1 THEN NULL ELSE ISNULL(@TargetType, NULL) END,
                CASE WHEN @TargetLogID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogID, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @InputData_Clear = 1 THEN NULL ELSE ISNULL(@InputData, NULL) END,
                CASE WHEN @ExpectedOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ExpectedOutputData, NULL) END,
                CASE WHEN @ActualOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ActualOutputData, NULL) END,
                CASE WHEN @PassedChecks_Clear = 1 THEN NULL ELSE ISNULL(@PassedChecks, NULL) END,
                CASE WHEN @FailedChecks_Clear = 1 THEN NULL ELSE ISNULL(@FailedChecks, NULL) END,
                CASE WHEN @TotalChecks_Clear = 1 THEN NULL ELSE ISNULL(@TotalChecks, NULL) END,
                CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, NULL) END,
                CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @ResultDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResultDetails, NULL) END,
                CASE WHEN @Log_Clear = 1 THEN NULL ELSE ISNULL(@Log, NULL) END,
                CASE WHEN @Tags_Clear = 1 THEN NULL ELSE ISNULL(@Tags, NULL) END,
                CASE WHEN @MachineName_Clear = 1 THEN NULL ELSE ISNULL(@MachineName, NULL) END,
                CASE WHEN @MachineID_Clear = 1 THEN NULL ELSE ISNULL(@MachineID, NULL) END,
                CASE WHEN @RunByUserName_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserName, NULL) END,
                CASE WHEN @RunByUserEmail_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserEmail, NULL) END,
                CASE WHEN @RunContextDetails_Clear = 1 THEN NULL ELSE ISNULL(@RunContextDetails, NULL) END,
                CASE WHEN @TargetLogEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogEntityID, NULL) END,
                CASE WHEN @ResolvedVariables_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedVariables, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRun] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Test Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestRun] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Test Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Runs
-- Item: spUpdateTestRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TestRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTestRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTestRun]
    @ID uniqueidentifier,
    @TestID uniqueidentifier = NULL,
    @TestSuiteRunID_Clear bit = 0,
    @TestSuiteRunID uniqueidentifier = NULL,
    @RunByUserID uniqueidentifier = NULL,
    @Sequence_Clear bit = 0,
    @Sequence int = NULL,
    @TargetType_Clear bit = 0,
    @TargetType nvarchar(100) = NULL,
    @TargetLogID_Clear bit = 0,
    @TargetLogID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @InputData_Clear bit = 0,
    @InputData nvarchar(MAX) = NULL,
    @ExpectedOutputData_Clear bit = 0,
    @ExpectedOutputData nvarchar(MAX) = NULL,
    @ActualOutputData_Clear bit = 0,
    @ActualOutputData nvarchar(MAX) = NULL,
    @PassedChecks_Clear bit = 0,
    @PassedChecks int = NULL,
    @FailedChecks_Clear bit = 0,
    @FailedChecks int = NULL,
    @TotalChecks_Clear bit = 0,
    @TotalChecks int = NULL,
    @Score_Clear bit = 0,
    @Score decimal(5, 4) = NULL,
    @CostUSD_Clear bit = 0,
    @CostUSD decimal(10, 6) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @ResultDetails_Clear bit = 0,
    @ResultDetails nvarchar(MAX) = NULL,
    @Log_Clear bit = 0,
    @Log nvarchar(MAX) = NULL,
    @Tags_Clear bit = 0,
    @Tags nvarchar(MAX) = NULL,
    @MachineName_Clear bit = 0,
    @MachineName nvarchar(255) = NULL,
    @MachineID_Clear bit = 0,
    @MachineID nvarchar(255) = NULL,
    @RunByUserName_Clear bit = 0,
    @RunByUserName nvarchar(255) = NULL,
    @RunByUserEmail_Clear bit = 0,
    @RunByUserEmail nvarchar(255) = NULL,
    @RunContextDetails_Clear bit = 0,
    @RunContextDetails nvarchar(MAX) = NULL,
    @TargetLogEntityID_Clear bit = 0,
    @TargetLogEntityID uniqueidentifier = NULL,
    @ResolvedVariables_Clear bit = 0,
    @ResolvedVariables nvarchar(MAX) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TestRun]
    SET
        [TestID] = ISNULL(@TestID, [TestID]),
        [TestSuiteRunID] = CASE WHEN @TestSuiteRunID_Clear = 1 THEN NULL ELSE ISNULL(@TestSuiteRunID, [TestSuiteRunID]) END,
        [RunByUserID] = ISNULL(@RunByUserID, [RunByUserID]),
        [Sequence] = CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, [Sequence]) END,
        [TargetType] = CASE WHEN @TargetType_Clear = 1 THEN NULL ELSE ISNULL(@TargetType, [TargetType]) END,
        [TargetLogID] = CASE WHEN @TargetLogID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogID, [TargetLogID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [StartedAt] = CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, [StartedAt]) END,
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [DurationSeconds] = CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, [DurationSeconds]) END,
        [InputData] = CASE WHEN @InputData_Clear = 1 THEN NULL ELSE ISNULL(@InputData, [InputData]) END,
        [ExpectedOutputData] = CASE WHEN @ExpectedOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ExpectedOutputData, [ExpectedOutputData]) END,
        [ActualOutputData] = CASE WHEN @ActualOutputData_Clear = 1 THEN NULL ELSE ISNULL(@ActualOutputData, [ActualOutputData]) END,
        [PassedChecks] = CASE WHEN @PassedChecks_Clear = 1 THEN NULL ELSE ISNULL(@PassedChecks, [PassedChecks]) END,
        [FailedChecks] = CASE WHEN @FailedChecks_Clear = 1 THEN NULL ELSE ISNULL(@FailedChecks, [FailedChecks]) END,
        [TotalChecks] = CASE WHEN @TotalChecks_Clear = 1 THEN NULL ELSE ISNULL(@TotalChecks, [TotalChecks]) END,
        [Score] = CASE WHEN @Score_Clear = 1 THEN NULL ELSE ISNULL(@Score, [Score]) END,
        [CostUSD] = CASE WHEN @CostUSD_Clear = 1 THEN NULL ELSE ISNULL(@CostUSD, [CostUSD]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [ResultDetails] = CASE WHEN @ResultDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResultDetails, [ResultDetails]) END,
        [Log] = CASE WHEN @Log_Clear = 1 THEN NULL ELSE ISNULL(@Log, [Log]) END,
        [Tags] = CASE WHEN @Tags_Clear = 1 THEN NULL ELSE ISNULL(@Tags, [Tags]) END,
        [MachineName] = CASE WHEN @MachineName_Clear = 1 THEN NULL ELSE ISNULL(@MachineName, [MachineName]) END,
        [MachineID] = CASE WHEN @MachineID_Clear = 1 THEN NULL ELSE ISNULL(@MachineID, [MachineID]) END,
        [RunByUserName] = CASE WHEN @RunByUserName_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserName, [RunByUserName]) END,
        [RunByUserEmail] = CASE WHEN @RunByUserEmail_Clear = 1 THEN NULL ELSE ISNULL(@RunByUserEmail, [RunByUserEmail]) END,
        [RunContextDetails] = CASE WHEN @RunContextDetails_Clear = 1 THEN NULL ELSE ISNULL(@RunContextDetails, [RunContextDetails]) END,
        [TargetLogEntityID] = CASE WHEN @TargetLogEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetLogEntityID, [TargetLogEntityID]) END,
        [ResolvedVariables] = CASE WHEN @ResolvedVariables_Clear = 1 THEN NULL ELSE ISNULL(@ResolvedVariables, [ResolvedVariables]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRun] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[TestRun] WHERE [ID] = @ID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TestRun table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTestRun]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTestRun];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTestRun
ON [${flyway:defaultSchema}].[TestRun]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TestRun]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TestRun] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Test Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestRun] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Test Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Runs
-- Item: spDeleteTestRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TestRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTestRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTestRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TestRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Test Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestRun] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: Rubric Evaluations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Evaluations
-- Item: spDeleteRubricEvaluation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RubricEvaluation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRubricEvaluation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRubricEvaluation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRubricEvaluation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade delete from RubricEvaluationScore using cursor to call spDeleteRubricEvaluationScore
    DECLARE @MJRubricEvaluationScores_EvaluationIDID uniqueidentifier
    DECLARE cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[RubricEvaluationScore]
        WHERE [EvaluationID] = @ID
    
    OPEN cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor
    FETCH NEXT FROM cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor INTO @MJRubricEvaluationScores_EvaluationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteRubricEvaluationScore] @ID = @MJRubricEvaluationScores_EvaluationIDID
        
        FETCH NEXT FROM cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor INTO @MJRubricEvaluationScores_EvaluationIDID
    END
    
    CLOSE cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor
    DEALLOCATE cascade_delete_MJRubricEvaluationScores_EvaluationID_cursor
    
    -- Cascade update on RubricEvaluation using cursor to call spUpdateRubricEvaluation
    DECLARE @MJRubricEvaluations_SupersedesEvaluationIDID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_RubricVersionID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_SubjectEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_SubjectRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ContextEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ContextRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorType nvarchar(20)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorUserID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_AIPromptRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_AIAgentRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorName nvarchar(255)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Status nvarchar(20)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_SupersedesEvaluationID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_SubmittedAt datetimeoffset
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_PassThresholdApplied decimal(9, 6)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_NormalizedScore decimal(9, 6)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Passed bit
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Outcome nvarchar(30)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_BandID uniqueidentifier
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_GateFailed bit
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Completeness decimal(9, 6)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ScoredCriteriaCount int
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ApplicableCriteriaCount int
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_TotalCriteriaCount int
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Confidence decimal(9, 6)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Narrative nvarchar(MAX)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ErrorMessage nvarchar(MAX)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_ScoringEngineVersion nvarchar(20)
    DECLARE @MJRubricEvaluations_SupersedesEvaluationID_Metadata nvarchar(MAX)
    DECLARE cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor CURSOR FOR
        SELECT [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [ContextEntityID], [ContextRecordID], [EvaluatorType], [EvaluatorUserID], [AIPromptRunID], [AIAgentRunID], [EvaluatorName], [Status], [SupersedesEvaluationID], [SubmittedAt], [PassThresholdApplied], [NormalizedScore], [Passed], [Outcome], [BandID], [GateFailed], [Completeness], [ScoredCriteriaCount], [ApplicableCriteriaCount], [TotalCriteriaCount], [Confidence], [Narrative], [ErrorMessage], [ScoringEngineVersion], [Metadata]
        FROM [${flyway:defaultSchema}].[RubricEvaluation]
        WHERE [SupersedesEvaluationID] = @ID

    OPEN cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor
    FETCH NEXT FROM cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor INTO @MJRubricEvaluations_SupersedesEvaluationIDID, @MJRubricEvaluations_SupersedesEvaluationID_RubricVersionID, @MJRubricEvaluations_SupersedesEvaluationID_SubjectEntityID, @MJRubricEvaluations_SupersedesEvaluationID_SubjectRecordID, @MJRubricEvaluations_SupersedesEvaluationID_ContextEntityID, @MJRubricEvaluations_SupersedesEvaluationID_ContextRecordID, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorType, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorUserID, @MJRubricEvaluations_SupersedesEvaluationID_AIPromptRunID, @MJRubricEvaluations_SupersedesEvaluationID_AIAgentRunID, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorName, @MJRubricEvaluations_SupersedesEvaluationID_Status, @MJRubricEvaluations_SupersedesEvaluationID_SupersedesEvaluationID, @MJRubricEvaluations_SupersedesEvaluationID_SubmittedAt, @MJRubricEvaluations_SupersedesEvaluationID_PassThresholdApplied, @MJRubricEvaluations_SupersedesEvaluationID_NormalizedScore, @MJRubricEvaluations_SupersedesEvaluationID_Passed, @MJRubricEvaluations_SupersedesEvaluationID_Outcome, @MJRubricEvaluations_SupersedesEvaluationID_BandID, @MJRubricEvaluations_SupersedesEvaluationID_GateFailed, @MJRubricEvaluations_SupersedesEvaluationID_Completeness, @MJRubricEvaluations_SupersedesEvaluationID_ScoredCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_ApplicableCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_TotalCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_Confidence, @MJRubricEvaluations_SupersedesEvaluationID_Narrative, @MJRubricEvaluations_SupersedesEvaluationID_ErrorMessage, @MJRubricEvaluations_SupersedesEvaluationID_ScoringEngineVersion, @MJRubricEvaluations_SupersedesEvaluationID_Metadata

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRubricEvaluations_SupersedesEvaluationID_SupersedesEvaluationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRubricEvaluation] @ID = @MJRubricEvaluations_SupersedesEvaluationIDID, @RubricVersionID = @MJRubricEvaluations_SupersedesEvaluationID_RubricVersionID, @SubjectEntityID = @MJRubricEvaluations_SupersedesEvaluationID_SubjectEntityID, @SubjectRecordID = @MJRubricEvaluations_SupersedesEvaluationID_SubjectRecordID, @ContextEntityID = @MJRubricEvaluations_SupersedesEvaluationID_ContextEntityID, @ContextRecordID = @MJRubricEvaluations_SupersedesEvaluationID_ContextRecordID, @EvaluatorType = @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorType, @EvaluatorUserID = @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorUserID, @AIPromptRunID = @MJRubricEvaluations_SupersedesEvaluationID_AIPromptRunID, @AIAgentRunID = @MJRubricEvaluations_SupersedesEvaluationID_AIAgentRunID, @EvaluatorName = @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorName, @Status = @MJRubricEvaluations_SupersedesEvaluationID_Status, @SupersedesEvaluationID_Clear = 1, @SupersedesEvaluationID = @MJRubricEvaluations_SupersedesEvaluationID_SupersedesEvaluationID, @SubmittedAt = @MJRubricEvaluations_SupersedesEvaluationID_SubmittedAt, @PassThresholdApplied = @MJRubricEvaluations_SupersedesEvaluationID_PassThresholdApplied, @NormalizedScore = @MJRubricEvaluations_SupersedesEvaluationID_NormalizedScore, @Passed = @MJRubricEvaluations_SupersedesEvaluationID_Passed, @Outcome = @MJRubricEvaluations_SupersedesEvaluationID_Outcome, @BandID = @MJRubricEvaluations_SupersedesEvaluationID_BandID, @GateFailed = @MJRubricEvaluations_SupersedesEvaluationID_GateFailed, @Completeness = @MJRubricEvaluations_SupersedesEvaluationID_Completeness, @ScoredCriteriaCount = @MJRubricEvaluations_SupersedesEvaluationID_ScoredCriteriaCount, @ApplicableCriteriaCount = @MJRubricEvaluations_SupersedesEvaluationID_ApplicableCriteriaCount, @TotalCriteriaCount = @MJRubricEvaluations_SupersedesEvaluationID_TotalCriteriaCount, @Confidence = @MJRubricEvaluations_SupersedesEvaluationID_Confidence, @Narrative = @MJRubricEvaluations_SupersedesEvaluationID_Narrative, @ErrorMessage = @MJRubricEvaluations_SupersedesEvaluationID_ErrorMessage, @ScoringEngineVersion = @MJRubricEvaluations_SupersedesEvaluationID_ScoringEngineVersion, @Metadata = @MJRubricEvaluations_SupersedesEvaluationID_Metadata

        FETCH NEXT FROM cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor INTO @MJRubricEvaluations_SupersedesEvaluationIDID, @MJRubricEvaluations_SupersedesEvaluationID_RubricVersionID, @MJRubricEvaluations_SupersedesEvaluationID_SubjectEntityID, @MJRubricEvaluations_SupersedesEvaluationID_SubjectRecordID, @MJRubricEvaluations_SupersedesEvaluationID_ContextEntityID, @MJRubricEvaluations_SupersedesEvaluationID_ContextRecordID, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorType, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorUserID, @MJRubricEvaluations_SupersedesEvaluationID_AIPromptRunID, @MJRubricEvaluations_SupersedesEvaluationID_AIAgentRunID, @MJRubricEvaluations_SupersedesEvaluationID_EvaluatorName, @MJRubricEvaluations_SupersedesEvaluationID_Status, @MJRubricEvaluations_SupersedesEvaluationID_SupersedesEvaluationID, @MJRubricEvaluations_SupersedesEvaluationID_SubmittedAt, @MJRubricEvaluations_SupersedesEvaluationID_PassThresholdApplied, @MJRubricEvaluations_SupersedesEvaluationID_NormalizedScore, @MJRubricEvaluations_SupersedesEvaluationID_Passed, @MJRubricEvaluations_SupersedesEvaluationID_Outcome, @MJRubricEvaluations_SupersedesEvaluationID_BandID, @MJRubricEvaluations_SupersedesEvaluationID_GateFailed, @MJRubricEvaluations_SupersedesEvaluationID_Completeness, @MJRubricEvaluations_SupersedesEvaluationID_ScoredCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_ApplicableCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_TotalCriteriaCount, @MJRubricEvaluations_SupersedesEvaluationID_Confidence, @MJRubricEvaluations_SupersedesEvaluationID_Narrative, @MJRubricEvaluations_SupersedesEvaluationID_ErrorMessage, @MJRubricEvaluations_SupersedesEvaluationID_ScoringEngineVersion, @MJRubricEvaluations_SupersedesEvaluationID_Metadata
    END

    CLOSE cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor
    DEALLOCATE cascade_update_MJRubricEvaluations_SupersedesEvaluationID_cursor
    
    -- Cascade update on SplitTestRunScore using cursor to call spUpdateSplitTestRunScore
    DECLARE @MJSplitTestRunScores_RubricEvaluationIDID uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ObservationID uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_SplitTestGoalID uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ScorerHash nvarchar(64)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_Status nvarchar(24)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ClaimToken uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ClaimedAt datetimeoffset
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_Passed bit
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_Score decimal(19, 8)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_RawValue decimal(28, 10)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_RubricEvaluationID uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_JudgePromptRunID uniqueidentifier
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_JudgeCostUSD decimal(19, 8)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_AttemptCount int
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ScoredAt datetimeoffset
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_Configuration nvarchar(MAX)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_Details nvarchar(MAX)
    DECLARE @MJSplitTestRunScores_RubricEvaluationID_ErrorCode nvarchar(100)
    DECLARE cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor CURSOR FOR
        SELECT [ID], [ObservationID], [SplitTestGoalID], [ScorerHash], [Status], [ClaimToken], [ClaimedAt], [Passed], [Score], [RawValue], [RubricEvaluationID], [JudgePromptRunID], [JudgeCostUSD], [AttemptCount], [ScoredAt], [Configuration], [Details], [ErrorCode]
        FROM [${flyway:defaultSchema}].[SplitTestRunScore]
        WHERE [RubricEvaluationID] = @ID

    OPEN cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor
    FETCH NEXT FROM cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor INTO @MJSplitTestRunScores_RubricEvaluationIDID, @MJSplitTestRunScores_RubricEvaluationID_ObservationID, @MJSplitTestRunScores_RubricEvaluationID_SplitTestGoalID, @MJSplitTestRunScores_RubricEvaluationID_ScorerHash, @MJSplitTestRunScores_RubricEvaluationID_Status, @MJSplitTestRunScores_RubricEvaluationID_ClaimToken, @MJSplitTestRunScores_RubricEvaluationID_ClaimedAt, @MJSplitTestRunScores_RubricEvaluationID_Passed, @MJSplitTestRunScores_RubricEvaluationID_Score, @MJSplitTestRunScores_RubricEvaluationID_RawValue, @MJSplitTestRunScores_RubricEvaluationID_RubricEvaluationID, @MJSplitTestRunScores_RubricEvaluationID_JudgePromptRunID, @MJSplitTestRunScores_RubricEvaluationID_JudgeCostUSD, @MJSplitTestRunScores_RubricEvaluationID_AttemptCount, @MJSplitTestRunScores_RubricEvaluationID_ScoredAt, @MJSplitTestRunScores_RubricEvaluationID_Configuration, @MJSplitTestRunScores_RubricEvaluationID_Details, @MJSplitTestRunScores_RubricEvaluationID_ErrorCode

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJSplitTestRunScores_RubricEvaluationID_RubricEvaluationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateSplitTestRunScore] @ID = @MJSplitTestRunScores_RubricEvaluationIDID, @ObservationID = @MJSplitTestRunScores_RubricEvaluationID_ObservationID, @SplitTestGoalID = @MJSplitTestRunScores_RubricEvaluationID_SplitTestGoalID, @ScorerHash = @MJSplitTestRunScores_RubricEvaluationID_ScorerHash, @Status = @MJSplitTestRunScores_RubricEvaluationID_Status, @ClaimToken = @MJSplitTestRunScores_RubricEvaluationID_ClaimToken, @ClaimedAt = @MJSplitTestRunScores_RubricEvaluationID_ClaimedAt, @Passed = @MJSplitTestRunScores_RubricEvaluationID_Passed, @Score = @MJSplitTestRunScores_RubricEvaluationID_Score, @RawValue = @MJSplitTestRunScores_RubricEvaluationID_RawValue, @RubricEvaluationID_Clear = 1, @RubricEvaluationID = @MJSplitTestRunScores_RubricEvaluationID_RubricEvaluationID, @JudgePromptRunID = @MJSplitTestRunScores_RubricEvaluationID_JudgePromptRunID, @JudgeCostUSD = @MJSplitTestRunScores_RubricEvaluationID_JudgeCostUSD, @AttemptCount = @MJSplitTestRunScores_RubricEvaluationID_AttemptCount, @ScoredAt = @MJSplitTestRunScores_RubricEvaluationID_ScoredAt, @Configuration = @MJSplitTestRunScores_RubricEvaluationID_Configuration, @Details = @MJSplitTestRunScores_RubricEvaluationID_Details, @ErrorCode = @MJSplitTestRunScores_RubricEvaluationID_ErrorCode

        FETCH NEXT FROM cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor INTO @MJSplitTestRunScores_RubricEvaluationIDID, @MJSplitTestRunScores_RubricEvaluationID_ObservationID, @MJSplitTestRunScores_RubricEvaluationID_SplitTestGoalID, @MJSplitTestRunScores_RubricEvaluationID_ScorerHash, @MJSplitTestRunScores_RubricEvaluationID_Status, @MJSplitTestRunScores_RubricEvaluationID_ClaimToken, @MJSplitTestRunScores_RubricEvaluationID_ClaimedAt, @MJSplitTestRunScores_RubricEvaluationID_Passed, @MJSplitTestRunScores_RubricEvaluationID_Score, @MJSplitTestRunScores_RubricEvaluationID_RawValue, @MJSplitTestRunScores_RubricEvaluationID_RubricEvaluationID, @MJSplitTestRunScores_RubricEvaluationID_JudgePromptRunID, @MJSplitTestRunScores_RubricEvaluationID_JudgeCostUSD, @MJSplitTestRunScores_RubricEvaluationID_AttemptCount, @MJSplitTestRunScores_RubricEvaluationID_ScoredAt, @MJSplitTestRunScores_RubricEvaluationID_Configuration, @MJSplitTestRunScores_RubricEvaluationID_Details, @MJSplitTestRunScores_RubricEvaluationID_ErrorCode
    END

    CLOSE cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor
    DEALLOCATE cascade_update_MJSplitTestRunScores_RubricEvaluationID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[RubricEvaluation]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Rubric Evaluations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricEvaluation] TO [cdp_Developer], [cdp_Integration];


/* spDelete SQL for MJ: AI Agent Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Runs
-- Item: spDeleteAIAgentRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentContextItem using cursor to call spUpdateAIAgentContextItem
    DECLARE @MJAIAgentContextItems_AgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_EventType nvarchar(20)
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemType nvarchar(30)
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentNoteID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_AgentExampleID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_SkillID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_GraphConceptID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemEntityID uniqueidentifier
    DECLARE @MJAIAgentContextItems_AgentRunID_ItemRecordID nvarchar(450)
    DECLARE @MJAIAgentContextItems_AgentRunID_ShortID nvarchar(10)
    DECLARE @MJAIAgentContextItems_AgentRunID_Rank int
    DECLARE @MJAIAgentContextItems_AgentRunID_Similarity decimal(5, 4)
    DECLARE @MJAIAgentContextItems_AgentRunID_Details nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentContextItems_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentRunID], [AgentRunStepID], [AgentSessionID], [ConversationDetailID], [EventType], [ItemType], [AgentNoteID], [AgentExampleID], [SkillID], [GraphConceptID], [ScopedPromptPartID], [ItemEntityID], [ItemRecordID], [ShortID], [Rank], [Similarity], [Details]
        FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentContextItems_AgentRunID_cursor INTO @MJAIAgentContextItems_AgentRunIDID, @MJAIAgentContextItems_AgentRunID_AgentRunID, @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @MJAIAgentContextItems_AgentRunID_AgentSessionID, @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @MJAIAgentContextItems_AgentRunID_EventType, @MJAIAgentContextItems_AgentRunID_ItemType, @MJAIAgentContextItems_AgentRunID_AgentNoteID, @MJAIAgentContextItems_AgentRunID_AgentExampleID, @MJAIAgentContextItems_AgentRunID_SkillID, @MJAIAgentContextItems_AgentRunID_GraphConceptID, @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @MJAIAgentContextItems_AgentRunID_ItemEntityID, @MJAIAgentContextItems_AgentRunID_ItemRecordID, @MJAIAgentContextItems_AgentRunID_ShortID, @MJAIAgentContextItems_AgentRunID_Rank, @MJAIAgentContextItems_AgentRunID_Similarity, @MJAIAgentContextItems_AgentRunID_Details

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentContextItems_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentContextItem] @ID = @MJAIAgentContextItems_AgentRunIDID, @AgentRunID_Clear = 1, @AgentRunID = @MJAIAgentContextItems_AgentRunID_AgentRunID, @AgentRunStepID = @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @AgentSessionID = @MJAIAgentContextItems_AgentRunID_AgentSessionID, @ConversationDetailID = @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @EventType = @MJAIAgentContextItems_AgentRunID_EventType, @ItemType = @MJAIAgentContextItems_AgentRunID_ItemType, @AgentNoteID = @MJAIAgentContextItems_AgentRunID_AgentNoteID, @AgentExampleID = @MJAIAgentContextItems_AgentRunID_AgentExampleID, @SkillID = @MJAIAgentContextItems_AgentRunID_SkillID, @GraphConceptID = @MJAIAgentContextItems_AgentRunID_GraphConceptID, @ScopedPromptPartID = @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @ItemEntityID = @MJAIAgentContextItems_AgentRunID_ItemEntityID, @ItemRecordID = @MJAIAgentContextItems_AgentRunID_ItemRecordID, @ShortID = @MJAIAgentContextItems_AgentRunID_ShortID, @Rank = @MJAIAgentContextItems_AgentRunID_Rank, @Similarity = @MJAIAgentContextItems_AgentRunID_Similarity, @Details = @MJAIAgentContextItems_AgentRunID_Details

        FETCH NEXT FROM cascade_update_MJAIAgentContextItems_AgentRunID_cursor INTO @MJAIAgentContextItems_AgentRunIDID, @MJAIAgentContextItems_AgentRunID_AgentRunID, @MJAIAgentContextItems_AgentRunID_AgentRunStepID, @MJAIAgentContextItems_AgentRunID_AgentSessionID, @MJAIAgentContextItems_AgentRunID_ConversationDetailID, @MJAIAgentContextItems_AgentRunID_EventType, @MJAIAgentContextItems_AgentRunID_ItemType, @MJAIAgentContextItems_AgentRunID_AgentNoteID, @MJAIAgentContextItems_AgentRunID_AgentExampleID, @MJAIAgentContextItems_AgentRunID_SkillID, @MJAIAgentContextItems_AgentRunID_GraphConceptID, @MJAIAgentContextItems_AgentRunID_ScopedPromptPartID, @MJAIAgentContextItems_AgentRunID_ItemEntityID, @MJAIAgentContextItems_AgentRunID_ItemRecordID, @MJAIAgentContextItems_AgentRunID_ShortID, @MJAIAgentContextItems_AgentRunID_Rank, @MJAIAgentContextItems_AgentRunID_Similarity, @MJAIAgentContextItems_AgentRunID_Details
    END

    CLOSE cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentContextItems_AgentRunID_cursor
    
    -- Cascade update on AIAgentExample using cursor to call spUpdateAIAgentExample
    DECLARE @MJAIAgentExamples_SourceAIAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Type nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated bit
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore decimal(5, 2)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_AccessCount int
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [UserID], [CompanyID], [Type], [ExampleInput], [ExampleOutput], [IsAutoGenerated], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [SuccessScore], [Comments], [Status], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [EmbeddingVectorBinary]
        FROM [${flyway:defaultSchema}].[AIAgentExample]
        WHERE [SourceAIAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor INTO @MJAIAgentExamples_SourceAIAgentRunIDID, @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @MJAIAgentExamples_SourceAIAgentRunID_UserID, @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @MJAIAgentExamples_SourceAIAgentRunID_Type, @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @MJAIAgentExamples_SourceAIAgentRunID_Comments, @MJAIAgentExamples_SourceAIAgentRunID_Status, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentExample] @ID = @MJAIAgentExamples_SourceAIAgentRunIDID, @AgentID = @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @UserID = @MJAIAgentExamples_SourceAIAgentRunID_UserID, @CompanyID = @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @Type = @MJAIAgentExamples_SourceAIAgentRunID_Type, @ExampleInput = @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @ExampleOutput = @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @IsAutoGenerated = @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @SourceConversationID = @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @SourceAIAgentRunID_Clear = 1, @SourceAIAgentRunID = @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @SuccessScore = @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @Comments = @MJAIAgentExamples_SourceAIAgentRunID_Comments, @Status = @MJAIAgentExamples_SourceAIAgentRunID_Status, @EmbeddingVector = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @LastAccessedAt = @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @AccessCount = @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @ExpiresAt = @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @EmbeddingVectorBinary = @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary

        FETCH NEXT FROM cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor INTO @MJAIAgentExamples_SourceAIAgentRunIDID, @MJAIAgentExamples_SourceAIAgentRunID_AgentID, @MJAIAgentExamples_SourceAIAgentRunID_UserID, @MJAIAgentExamples_SourceAIAgentRunID_CompanyID, @MJAIAgentExamples_SourceAIAgentRunID_Type, @MJAIAgentExamples_SourceAIAgentRunID_ExampleInput, @MJAIAgentExamples_SourceAIAgentRunID_ExampleOutput, @MJAIAgentExamples_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationID, @MJAIAgentExamples_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentExamples_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentExamples_SourceAIAgentRunID_SuccessScore, @MJAIAgentExamples_SourceAIAgentRunID_Comments, @MJAIAgentExamples_SourceAIAgentRunID_Status, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentExamples_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentExamples_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentExamples_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentExamples_SourceAIAgentRunID_AccessCount, @MJAIAgentExamples_SourceAIAgentRunID_ExpiresAt, @MJAIAgentExamples_SourceAIAgentRunID_EmbeddingVectorBinary
    END

    CLOSE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentExamples_SourceAIAgentRunID_cursor
    
    -- Cascade update on AIAgentLearningCycleProposalSource using cursor to call spUpdateAIAgentLearningCycleProposalSource
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role nvarchar(40)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot nvarchar(30)
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID uniqueidentifier
    DECLARE @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID nvarchar(450)
    DECLARE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ProposalID], [Role], [TrustTierAtSnapshot], [SourceNoteID], [SourceAgentRunID], [SourceConversationDetailID], [SourceGraphConceptID], [SourceGraphEdgeID], [SourceEntityID], [SourceRecordID]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycleProposalSource] @ID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @ProposalID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @Role = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @TrustTierAtSnapshot = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @SourceNoteID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @SourceAgentRunID_Clear = 1, @SourceAgentRunID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @SourceConversationDetailID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @SourceGraphConceptID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @SourceGraphEdgeID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @SourceEntityID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @SourceRecordID = @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor INTO @MJAIAgentLearningCycleProposalSources_SourceAgentRunIDID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_ProposalID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_Role, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_TrustTierAtSnapshot, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceNoteID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceAgentRunID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceConversationDetailID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphConceptID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceGraphEdgeID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceEntityID, @MJAIAgentLearningCycleProposalSources_SourceAgentRunID_SourceRecordID
    END

    CLOSE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycleProposalSources_SourceAgentRunID_cursor
    
    -- Cascade update on AIAgentLearningCycle using cursor to call spUpdateAIAgentLearningCycle
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt datetimeoffset
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary nvarchar(MAX)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType nvarchar(30)
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID uniqueidentifier
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied int
    DECLARE @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD decimal(10, 4)
    DECLARE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [StartedAt], [EndedAt], [Status], [AgentSummary], [CycleType], [CompanyID], [ExecutedByAgentRunID], [ProposalsGenerated], [ProposalsVerified], [ProposalsApplied], [TotalCostUSD]
        FROM [${flyway:defaultSchema}].[AIAgentLearningCycle]
        WHERE [ExecutedByAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor INTO @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentLearningCycle] @ID = @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @AgentID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @StartedAt = @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @EndedAt = @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @Status = @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @AgentSummary = @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @CycleType = @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @CompanyID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @ExecutedByAgentRunID_Clear = 1, @ExecutedByAgentRunID = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @ProposalsGenerated = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @ProposalsVerified = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @ProposalsApplied = @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @TotalCostUSD = @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD

        FETCH NEXT FROM cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor INTO @MJAIAgentLearningCycles_ExecutedByAgentRunIDID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_StartedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_EndedAt, @MJAIAgentLearningCycles_ExecutedByAgentRunID_Status, @MJAIAgentLearningCycles_ExecutedByAgentRunID_AgentSummary, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CycleType, @MJAIAgentLearningCycles_ExecutedByAgentRunID_CompanyID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ExecutedByAgentRunID, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsGenerated, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsVerified, @MJAIAgentLearningCycles_ExecutedByAgentRunID_ProposalsApplied, @MJAIAgentLearningCycles_ExecutedByAgentRunID_TotalCostUSD
    END

    CLOSE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentLearningCycles_ExecutedByAgentRunID_cursor
    
    -- Cascade update on AIAgentNote using cursor to call spUpdateAIAgentNote
    DECLARE @MJAIAgentNotes_SourceAIAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Note nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Type nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated bit
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AccessCount int
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount int
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs nvarchar(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore decimal(5, 2)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_AuthorType nvarchar(20)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary varbinary(MAX)
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical bit
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID uniqueidentifier
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt datetimeoffset
    DECLARE @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID uniqueidentifier
    DECLARE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [AgentNoteTypeID], [Note], [UserID], [Type], [IsAutoGenerated], [Comments], [Status], [SourceConversationID], [SourceConversationDetailID], [SourceAIAgentRunID], [CompanyID], [EmbeddingVector], [EmbeddingModelID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [LastAccessedAt], [AccessCount], [ExpiresAt], [ConsolidatedIntoNoteID], [ConsolidationCount], [DerivedFromNoteIDs], [ProtectionTier], [ImportanceScore], [AuthorType], [EmbeddingVectorBinary], [IsCanonical], [CanonApprovedByUserID], [CanonApprovedAt], [OriginProposalID]
        FROM [${flyway:defaultSchema}].[AIAgentNote]
        WHERE [SourceAIAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor INTO @MJAIAgentNotes_SourceAIAgentRunIDID, @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @MJAIAgentNotes_SourceAIAgentRunID_Note, @MJAIAgentNotes_SourceAIAgentRunID_UserID, @MJAIAgentNotes_SourceAIAgentRunID_Type, @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentNotes_SourceAIAgentRunID_Comments, @MJAIAgentNotes_SourceAIAgentRunID_Status, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentNote] @ID = @MJAIAgentNotes_SourceAIAgentRunIDID, @AgentID = @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @AgentNoteTypeID = @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @Note = @MJAIAgentNotes_SourceAIAgentRunID_Note, @UserID = @MJAIAgentNotes_SourceAIAgentRunID_UserID, @Type = @MJAIAgentNotes_SourceAIAgentRunID_Type, @IsAutoGenerated = @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @Comments = @MJAIAgentNotes_SourceAIAgentRunID_Comments, @Status = @MJAIAgentNotes_SourceAIAgentRunID_Status, @SourceConversationID = @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @SourceConversationDetailID = @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @SourceAIAgentRunID_Clear = 1, @SourceAIAgentRunID = @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @CompanyID = @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @EmbeddingVector = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @EmbeddingModelID = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @PrimaryScopeEntityID = @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @LastAccessedAt = @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @AccessCount = @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @ExpiresAt = @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @ConsolidatedIntoNoteID = @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @ConsolidationCount = @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @DerivedFromNoteIDs = @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @ProtectionTier = @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @ImportanceScore = @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @AuthorType = @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @EmbeddingVectorBinary = @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @IsCanonical = @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @CanonApprovedByUserID = @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @CanonApprovedAt = @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @OriginProposalID = @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID

        FETCH NEXT FROM cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor INTO @MJAIAgentNotes_SourceAIAgentRunIDID, @MJAIAgentNotes_SourceAIAgentRunID_AgentID, @MJAIAgentNotes_SourceAIAgentRunID_AgentNoteTypeID, @MJAIAgentNotes_SourceAIAgentRunID_Note, @MJAIAgentNotes_SourceAIAgentRunID_UserID, @MJAIAgentNotes_SourceAIAgentRunID_Type, @MJAIAgentNotes_SourceAIAgentRunID_IsAutoGenerated, @MJAIAgentNotes_SourceAIAgentRunID_Comments, @MJAIAgentNotes_SourceAIAgentRunID_Status, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationID, @MJAIAgentNotes_SourceAIAgentRunID_SourceConversationDetailID, @MJAIAgentNotes_SourceAIAgentRunID_SourceAIAgentRunID, @MJAIAgentNotes_SourceAIAgentRunID_CompanyID, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVector, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingModelID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeEntityID, @MJAIAgentNotes_SourceAIAgentRunID_PrimaryScopeRecordID, @MJAIAgentNotes_SourceAIAgentRunID_SecondaryScopes, @MJAIAgentNotes_SourceAIAgentRunID_LastAccessedAt, @MJAIAgentNotes_SourceAIAgentRunID_AccessCount, @MJAIAgentNotes_SourceAIAgentRunID_ExpiresAt, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidatedIntoNoteID, @MJAIAgentNotes_SourceAIAgentRunID_ConsolidationCount, @MJAIAgentNotes_SourceAIAgentRunID_DerivedFromNoteIDs, @MJAIAgentNotes_SourceAIAgentRunID_ProtectionTier, @MJAIAgentNotes_SourceAIAgentRunID_ImportanceScore, @MJAIAgentNotes_SourceAIAgentRunID_AuthorType, @MJAIAgentNotes_SourceAIAgentRunID_EmbeddingVectorBinary, @MJAIAgentNotes_SourceAIAgentRunID_IsCanonical, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedByUserID, @MJAIAgentNotes_SourceAIAgentRunID_CanonApprovedAt, @MJAIAgentNotes_SourceAIAgentRunID_OriginProposalID
    END

    CLOSE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentNotes_SourceAIAgentRunID_cursor
    
    -- Cascade update on AIAgentRequest using cursor to call spUpdateAIAgentRequest
    DECLARE @MJAIAgentRequests_OriginatingAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Request nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Response nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseData nvarchar(MAX)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_Priority int
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource nvarchar(20)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID uniqueidentifier
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider nvarchar(100)
    DECLARE @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference nvarchar(500)
    DECLARE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [RequestedAt], [RequestForUserID], [Status], [Request], [Response], [ResponseByUserID], [RespondedAt], [Comments], [RequestTypeID], [ResponseSchema], [ResponseData], [Priority], [ExpiresAt], [OriginatingAgentRunID], [OriginatingAgentRunStepID], [ResumingAgentRunID], [ResponseSource], [OriginatingTaskID], [HumanTaskProvider], [HumanTaskExternalReference]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [OriginatingAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor INTO @MJAIAgentRequests_OriginatingAgentRunIDID, @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @MJAIAgentRequests_OriginatingAgentRunID_Status, @MJAIAgentRequests_OriginatingAgentRunID_Request, @MJAIAgentRequests_OriginatingAgentRunID_Response, @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @MJAIAgentRequests_OriginatingAgentRunID_Comments, @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @MJAIAgentRequests_OriginatingAgentRunID_Priority, @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRequest] @ID = @MJAIAgentRequests_OriginatingAgentRunIDID, @AgentID = @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @RequestedAt = @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @RequestForUserID = @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @Status = @MJAIAgentRequests_OriginatingAgentRunID_Status, @Request = @MJAIAgentRequests_OriginatingAgentRunID_Request, @Response = @MJAIAgentRequests_OriginatingAgentRunID_Response, @ResponseByUserID = @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @RespondedAt = @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @Comments = @MJAIAgentRequests_OriginatingAgentRunID_Comments, @RequestTypeID = @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @ResponseSchema = @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @ResponseData = @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @Priority = @MJAIAgentRequests_OriginatingAgentRunID_Priority, @ExpiresAt = @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @OriginatingAgentRunID_Clear = 1, @OriginatingAgentRunID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @OriginatingAgentRunStepID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @ResumingAgentRunID = @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @ResponseSource = @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @OriginatingTaskID = @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @HumanTaskProvider = @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @HumanTaskExternalReference = @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference

        FETCH NEXT FROM cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor INTO @MJAIAgentRequests_OriginatingAgentRunIDID, @MJAIAgentRequests_OriginatingAgentRunID_AgentID, @MJAIAgentRequests_OriginatingAgentRunID_RequestedAt, @MJAIAgentRequests_OriginatingAgentRunID_RequestForUserID, @MJAIAgentRequests_OriginatingAgentRunID_Status, @MJAIAgentRequests_OriginatingAgentRunID_Request, @MJAIAgentRequests_OriginatingAgentRunID_Response, @MJAIAgentRequests_OriginatingAgentRunID_ResponseByUserID, @MJAIAgentRequests_OriginatingAgentRunID_RespondedAt, @MJAIAgentRequests_OriginatingAgentRunID_Comments, @MJAIAgentRequests_OriginatingAgentRunID_RequestTypeID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSchema, @MJAIAgentRequests_OriginatingAgentRunID_ResponseData, @MJAIAgentRequests_OriginatingAgentRunID_Priority, @MJAIAgentRequests_OriginatingAgentRunID_ExpiresAt, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_OriginatingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_OriginatingAgentRunID_ResponseSource, @MJAIAgentRequests_OriginatingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_OriginatingAgentRunID_HumanTaskExternalReference
    END

    CLOSE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRequests_OriginatingAgentRunID_cursor
    
    -- Cascade update on AIAgentRequest using cursor to call spUpdateAIAgentRequest
    DECLARE @MJAIAgentRequests_ResumingAgentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestedAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Status nvarchar(20)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Request nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Response nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RespondedAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseData nvarchar(MAX)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_Priority int
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt datetimeoffset
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_ResponseSource nvarchar(20)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID uniqueidentifier
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider nvarchar(100)
    DECLARE @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference nvarchar(500)
    DECLARE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [RequestedAt], [RequestForUserID], [Status], [Request], [Response], [ResponseByUserID], [RespondedAt], [Comments], [RequestTypeID], [ResponseSchema], [ResponseData], [Priority], [ExpiresAt], [OriginatingAgentRunID], [OriginatingAgentRunStepID], [ResumingAgentRunID], [ResponseSource], [OriginatingTaskID], [HumanTaskProvider], [HumanTaskExternalReference]
        FROM [${flyway:defaultSchema}].[AIAgentRequest]
        WHERE [ResumingAgentRunID] = @ID

    OPEN cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor INTO @MJAIAgentRequests_ResumingAgentRunIDID, @MJAIAgentRequests_ResumingAgentRunID_AgentID, @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @MJAIAgentRequests_ResumingAgentRunID_Status, @MJAIAgentRequests_ResumingAgentRunID_Request, @MJAIAgentRequests_ResumingAgentRunID_Response, @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @MJAIAgentRequests_ResumingAgentRunID_Comments, @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @MJAIAgentRequests_ResumingAgentRunID_Priority, @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRequest] @ID = @MJAIAgentRequests_ResumingAgentRunIDID, @AgentID = @MJAIAgentRequests_ResumingAgentRunID_AgentID, @RequestedAt = @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @RequestForUserID = @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @Status = @MJAIAgentRequests_ResumingAgentRunID_Status, @Request = @MJAIAgentRequests_ResumingAgentRunID_Request, @Response = @MJAIAgentRequests_ResumingAgentRunID_Response, @ResponseByUserID = @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @RespondedAt = @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @Comments = @MJAIAgentRequests_ResumingAgentRunID_Comments, @RequestTypeID = @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @ResponseSchema = @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @ResponseData = @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @Priority = @MJAIAgentRequests_ResumingAgentRunID_Priority, @ExpiresAt = @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @OriginatingAgentRunID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @OriginatingAgentRunStepID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @ResumingAgentRunID_Clear = 1, @ResumingAgentRunID = @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @ResponseSource = @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @OriginatingTaskID = @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @HumanTaskProvider = @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @HumanTaskExternalReference = @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference

        FETCH NEXT FROM cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor INTO @MJAIAgentRequests_ResumingAgentRunIDID, @MJAIAgentRequests_ResumingAgentRunID_AgentID, @MJAIAgentRequests_ResumingAgentRunID_RequestedAt, @MJAIAgentRequests_ResumingAgentRunID_RequestForUserID, @MJAIAgentRequests_ResumingAgentRunID_Status, @MJAIAgentRequests_ResumingAgentRunID_Request, @MJAIAgentRequests_ResumingAgentRunID_Response, @MJAIAgentRequests_ResumingAgentRunID_ResponseByUserID, @MJAIAgentRequests_ResumingAgentRunID_RespondedAt, @MJAIAgentRequests_ResumingAgentRunID_Comments, @MJAIAgentRequests_ResumingAgentRunID_RequestTypeID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSchema, @MJAIAgentRequests_ResumingAgentRunID_ResponseData, @MJAIAgentRequests_ResumingAgentRunID_Priority, @MJAIAgentRequests_ResumingAgentRunID_ExpiresAt, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_OriginatingAgentRunStepID, @MJAIAgentRequests_ResumingAgentRunID_ResumingAgentRunID, @MJAIAgentRequests_ResumingAgentRunID_ResponseSource, @MJAIAgentRequests_ResumingAgentRunID_OriginatingTaskID, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskProvider, @MJAIAgentRequests_ResumingAgentRunID_HumanTaskExternalReference
    END

    CLOSE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRequests_ResumingAgentRunID_cursor
    
    -- Cascade delete from AIAgentRunMedia using cursor to call spDeleteAIAgentRunMedia
    DECLARE @MJAIAgentRunMedias_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRunMedia]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor INTO @MJAIAgentRunMedias_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRunMedia] @ID = @MJAIAgentRunMedias_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor INTO @MJAIAgentRunMedias_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRunMedias_AgentRunID_cursor
    
    -- Cascade delete from AIAgentRunStep using cursor to call spDeleteAIAgentRunStep
    DECLARE @MJAIAgentRunSteps_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentRunStep]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor INTO @MJAIAgentRunSteps_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentRunStep] @ID = @MJAIAgentRunSteps_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor INTO @MJAIAgentRunSteps_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAIAgentRunSteps_AgentRunID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_ParentRunIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_ParentRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_Success bit
    DECLARE @MJAIAgentRuns_ParentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_ParentRunID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_ParentRunID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_ParentRunID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_ParentRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_Verbose bit
    DECLARE @MJAIAgentRuns_ParentRunID_EffortLevel int
    DECLARE @MJAIAgentRuns_ParentRunID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_ParentRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_ParentRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_ParentRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_ParentRunID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_ParentRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_ParentRunID_PlanMode bit
    DECLARE @MJAIAgentRuns_ParentRunID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_ParentRunID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_ParentRunID_BoundActionParams nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed int
    DECLARE cascade_update_MJAIAgentRuns_ParentRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams], [TotalThinkingTokensUsed]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ParentRunID] = @ID

    OPEN cascade_update_MJAIAgentRuns_ParentRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_ParentRunID_cursor INTO @MJAIAgentRuns_ParentRunIDID, @MJAIAgentRuns_ParentRunID_AgentID, @MJAIAgentRuns_ParentRunID_ParentRunID, @MJAIAgentRuns_ParentRunID_Status, @MJAIAgentRuns_ParentRunID_StartedAt, @MJAIAgentRuns_ParentRunID_CompletedAt, @MJAIAgentRuns_ParentRunID_Success, @MJAIAgentRuns_ParentRunID_ErrorMessage, @MJAIAgentRuns_ParentRunID_ConversationID, @MJAIAgentRuns_ParentRunID_UserID, @MJAIAgentRuns_ParentRunID_Result, @MJAIAgentRuns_ParentRunID_AgentState, @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCost, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCostRollup, @MJAIAgentRuns_ParentRunID_ConversationDetailID, @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @MJAIAgentRuns_ParentRunID_CancellationReason, @MJAIAgentRuns_ParentRunID_FinalStep, @MJAIAgentRuns_ParentRunID_FinalPayload, @MJAIAgentRuns_ParentRunID_Message, @MJAIAgentRuns_ParentRunID_LastRunID, @MJAIAgentRuns_ParentRunID_StartingPayload, @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @MJAIAgentRuns_ParentRunID_ConfigurationID, @MJAIAgentRuns_ParentRunID_OverrideModelID, @MJAIAgentRuns_ParentRunID_OverrideVendorID, @MJAIAgentRuns_ParentRunID_Data, @MJAIAgentRuns_ParentRunID_Verbose, @MJAIAgentRuns_ParentRunID_EffortLevel, @MJAIAgentRuns_ParentRunID_RunName, @MJAIAgentRuns_ParentRunID_Comments, @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @MJAIAgentRuns_ParentRunID_TestRunID, @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @MJAIAgentRuns_ParentRunID_SecondaryScopes, @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @MJAIAgentRuns_ParentRunID_CompanyID, @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @MJAIAgentRuns_ParentRunID_AgentSessionID, @MJAIAgentRuns_ParentRunID_PlanMode, @MJAIAgentRuns_ParentRunID_ExternalSessionID, @MJAIAgentRuns_ParentRunID_ContinuationDepth, @MJAIAgentRuns_ParentRunID_BoundActionParams, @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_ParentRunID_ParentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_ParentRunIDID, @AgentID = @MJAIAgentRuns_ParentRunID_AgentID, @ParentRunID_Clear = 1, @ParentRunID = @MJAIAgentRuns_ParentRunID_ParentRunID, @Status = @MJAIAgentRuns_ParentRunID_Status, @StartedAt = @MJAIAgentRuns_ParentRunID_StartedAt, @CompletedAt = @MJAIAgentRuns_ParentRunID_CompletedAt, @Success = @MJAIAgentRuns_ParentRunID_Success, @ErrorMessage = @MJAIAgentRuns_ParentRunID_ErrorMessage, @ConversationID = @MJAIAgentRuns_ParentRunID_ConversationID, @UserID = @MJAIAgentRuns_ParentRunID_UserID, @Result = @MJAIAgentRuns_ParentRunID_Result, @AgentState = @MJAIAgentRuns_ParentRunID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_ParentRunID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_ParentRunID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_ParentRunID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_ParentRunID_CancellationReason, @FinalStep = @MJAIAgentRuns_ParentRunID_FinalStep, @FinalPayload = @MJAIAgentRuns_ParentRunID_FinalPayload, @Message = @MJAIAgentRuns_ParentRunID_Message, @LastRunID = @MJAIAgentRuns_ParentRunID_LastRunID, @StartingPayload = @MJAIAgentRuns_ParentRunID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_ParentRunID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_ParentRunID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_ParentRunID_OverrideVendorID, @Data = @MJAIAgentRuns_ParentRunID_Data, @Verbose = @MJAIAgentRuns_ParentRunID_Verbose, @EffortLevel = @MJAIAgentRuns_ParentRunID_EffortLevel, @RunName = @MJAIAgentRuns_ParentRunID_RunName, @Comments = @MJAIAgentRuns_ParentRunID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_ParentRunID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_ParentRunID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_ParentRunID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_ParentRunID_AgentSessionID, @PlanMode = @MJAIAgentRuns_ParentRunID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_ParentRunID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_ParentRunID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_ParentRunID_BoundActionParams, @TotalThinkingTokensUsed = @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_ParentRunID_cursor INTO @MJAIAgentRuns_ParentRunIDID, @MJAIAgentRuns_ParentRunID_AgentID, @MJAIAgentRuns_ParentRunID_ParentRunID, @MJAIAgentRuns_ParentRunID_Status, @MJAIAgentRuns_ParentRunID_StartedAt, @MJAIAgentRuns_ParentRunID_CompletedAt, @MJAIAgentRuns_ParentRunID_Success, @MJAIAgentRuns_ParentRunID_ErrorMessage, @MJAIAgentRuns_ParentRunID_ConversationID, @MJAIAgentRuns_ParentRunID_UserID, @MJAIAgentRuns_ParentRunID_Result, @MJAIAgentRuns_ParentRunID_AgentState, @MJAIAgentRuns_ParentRunID_TotalTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCost, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_ParentRunID_TotalTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ParentRunID_TotalCostRollup, @MJAIAgentRuns_ParentRunID_ConversationDetailID, @MJAIAgentRuns_ParentRunID_ConversationDetailSequence, @MJAIAgentRuns_ParentRunID_CancellationReason, @MJAIAgentRuns_ParentRunID_FinalStep, @MJAIAgentRuns_ParentRunID_FinalPayload, @MJAIAgentRuns_ParentRunID_Message, @MJAIAgentRuns_ParentRunID_LastRunID, @MJAIAgentRuns_ParentRunID_StartingPayload, @MJAIAgentRuns_ParentRunID_TotalPromptIterations, @MJAIAgentRuns_ParentRunID_ConfigurationID, @MJAIAgentRuns_ParentRunID_OverrideModelID, @MJAIAgentRuns_ParentRunID_OverrideVendorID, @MJAIAgentRuns_ParentRunID_Data, @MJAIAgentRuns_ParentRunID_Verbose, @MJAIAgentRuns_ParentRunID_EffortLevel, @MJAIAgentRuns_ParentRunID_RunName, @MJAIAgentRuns_ParentRunID_Comments, @MJAIAgentRuns_ParentRunID_ScheduledJobRunID, @MJAIAgentRuns_ParentRunID_TestRunID, @MJAIAgentRuns_ParentRunID_PrimaryScopeEntityID, @MJAIAgentRuns_ParentRunID_PrimaryScopeRecordID, @MJAIAgentRuns_ParentRunID_SecondaryScopes, @MJAIAgentRuns_ParentRunID_ExternalReferenceID, @MJAIAgentRuns_ParentRunID_CompanyID, @MJAIAgentRuns_ParentRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ParentRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ParentRunID_LastHeartbeatAt, @MJAIAgentRuns_ParentRunID_AgentSessionID, @MJAIAgentRuns_ParentRunID_PlanMode, @MJAIAgentRuns_ParentRunID_ExternalSessionID, @MJAIAgentRuns_ParentRunID_ContinuationDepth, @MJAIAgentRuns_ParentRunID_BoundActionParams, @MJAIAgentRuns_ParentRunID_TotalThinkingTokensUsed
    END

    CLOSE cascade_update_MJAIAgentRuns_ParentRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_ParentRunID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_LastRunIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_LastRunID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_Success bit
    DECLARE @MJAIAgentRuns_LastRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_LastRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_LastRunID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_LastRunID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_LastRunID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_LastRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_Verbose bit
    DECLARE @MJAIAgentRuns_LastRunID_EffortLevel int
    DECLARE @MJAIAgentRuns_LastRunID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_LastRunID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_LastRunID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_LastRunID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_LastRunID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_LastRunID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_LastRunID_PlanMode bit
    DECLARE @MJAIAgentRuns_LastRunID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_LastRunID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_LastRunID_BoundActionParams nvarchar(MAX)
    DECLARE @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed int
    DECLARE cascade_update_MJAIAgentRuns_LastRunID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams], [TotalThinkingTokensUsed]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [LastRunID] = @ID

    OPEN cascade_update_MJAIAgentRuns_LastRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_LastRunID_cursor INTO @MJAIAgentRuns_LastRunIDID, @MJAIAgentRuns_LastRunID_AgentID, @MJAIAgentRuns_LastRunID_ParentRunID, @MJAIAgentRuns_LastRunID_Status, @MJAIAgentRuns_LastRunID_StartedAt, @MJAIAgentRuns_LastRunID_CompletedAt, @MJAIAgentRuns_LastRunID_Success, @MJAIAgentRuns_LastRunID_ErrorMessage, @MJAIAgentRuns_LastRunID_ConversationID, @MJAIAgentRuns_LastRunID_UserID, @MJAIAgentRuns_LastRunID_Result, @MJAIAgentRuns_LastRunID_AgentState, @MJAIAgentRuns_LastRunID_TotalTokensUsed, @MJAIAgentRuns_LastRunID_TotalCost, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCostRollup, @MJAIAgentRuns_LastRunID_ConversationDetailID, @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @MJAIAgentRuns_LastRunID_CancellationReason, @MJAIAgentRuns_LastRunID_FinalStep, @MJAIAgentRuns_LastRunID_FinalPayload, @MJAIAgentRuns_LastRunID_Message, @MJAIAgentRuns_LastRunID_LastRunID, @MJAIAgentRuns_LastRunID_StartingPayload, @MJAIAgentRuns_LastRunID_TotalPromptIterations, @MJAIAgentRuns_LastRunID_ConfigurationID, @MJAIAgentRuns_LastRunID_OverrideModelID, @MJAIAgentRuns_LastRunID_OverrideVendorID, @MJAIAgentRuns_LastRunID_Data, @MJAIAgentRuns_LastRunID_Verbose, @MJAIAgentRuns_LastRunID_EffortLevel, @MJAIAgentRuns_LastRunID_RunName, @MJAIAgentRuns_LastRunID_Comments, @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @MJAIAgentRuns_LastRunID_TestRunID, @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @MJAIAgentRuns_LastRunID_SecondaryScopes, @MJAIAgentRuns_LastRunID_ExternalReferenceID, @MJAIAgentRuns_LastRunID_CompanyID, @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @MJAIAgentRuns_LastRunID_AgentSessionID, @MJAIAgentRuns_LastRunID_PlanMode, @MJAIAgentRuns_LastRunID_ExternalSessionID, @MJAIAgentRuns_LastRunID_ContinuationDepth, @MJAIAgentRuns_LastRunID_BoundActionParams, @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_LastRunID_LastRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_LastRunIDID, @AgentID = @MJAIAgentRuns_LastRunID_AgentID, @ParentRunID = @MJAIAgentRuns_LastRunID_ParentRunID, @Status = @MJAIAgentRuns_LastRunID_Status, @StartedAt = @MJAIAgentRuns_LastRunID_StartedAt, @CompletedAt = @MJAIAgentRuns_LastRunID_CompletedAt, @Success = @MJAIAgentRuns_LastRunID_Success, @ErrorMessage = @MJAIAgentRuns_LastRunID_ErrorMessage, @ConversationID = @MJAIAgentRuns_LastRunID_ConversationID, @UserID = @MJAIAgentRuns_LastRunID_UserID, @Result = @MJAIAgentRuns_LastRunID_Result, @AgentState = @MJAIAgentRuns_LastRunID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_LastRunID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_LastRunID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_LastRunID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_LastRunID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_LastRunID_CancellationReason, @FinalStep = @MJAIAgentRuns_LastRunID_FinalStep, @FinalPayload = @MJAIAgentRuns_LastRunID_FinalPayload, @Message = @MJAIAgentRuns_LastRunID_Message, @LastRunID_Clear = 1, @LastRunID = @MJAIAgentRuns_LastRunID_LastRunID, @StartingPayload = @MJAIAgentRuns_LastRunID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_LastRunID_TotalPromptIterations, @ConfigurationID = @MJAIAgentRuns_LastRunID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_LastRunID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_LastRunID_OverrideVendorID, @Data = @MJAIAgentRuns_LastRunID_Data, @Verbose = @MJAIAgentRuns_LastRunID_Verbose, @EffortLevel = @MJAIAgentRuns_LastRunID_EffortLevel, @RunName = @MJAIAgentRuns_LastRunID_RunName, @Comments = @MJAIAgentRuns_LastRunID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_LastRunID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_LastRunID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_LastRunID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_LastRunID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_LastRunID_AgentSessionID, @PlanMode = @MJAIAgentRuns_LastRunID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_LastRunID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_LastRunID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_LastRunID_BoundActionParams, @TotalThinkingTokensUsed = @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_LastRunID_cursor INTO @MJAIAgentRuns_LastRunIDID, @MJAIAgentRuns_LastRunID_AgentID, @MJAIAgentRuns_LastRunID_ParentRunID, @MJAIAgentRuns_LastRunID_Status, @MJAIAgentRuns_LastRunID_StartedAt, @MJAIAgentRuns_LastRunID_CompletedAt, @MJAIAgentRuns_LastRunID_Success, @MJAIAgentRuns_LastRunID_ErrorMessage, @MJAIAgentRuns_LastRunID_ConversationID, @MJAIAgentRuns_LastRunID_UserID, @MJAIAgentRuns_LastRunID_Result, @MJAIAgentRuns_LastRunID_AgentState, @MJAIAgentRuns_LastRunID_TotalTokensUsed, @MJAIAgentRuns_LastRunID_TotalCost, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsed, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsed, @MJAIAgentRuns_LastRunID_TotalTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_LastRunID_TotalCostRollup, @MJAIAgentRuns_LastRunID_ConversationDetailID, @MJAIAgentRuns_LastRunID_ConversationDetailSequence, @MJAIAgentRuns_LastRunID_CancellationReason, @MJAIAgentRuns_LastRunID_FinalStep, @MJAIAgentRuns_LastRunID_FinalPayload, @MJAIAgentRuns_LastRunID_Message, @MJAIAgentRuns_LastRunID_LastRunID, @MJAIAgentRuns_LastRunID_StartingPayload, @MJAIAgentRuns_LastRunID_TotalPromptIterations, @MJAIAgentRuns_LastRunID_ConfigurationID, @MJAIAgentRuns_LastRunID_OverrideModelID, @MJAIAgentRuns_LastRunID_OverrideVendorID, @MJAIAgentRuns_LastRunID_Data, @MJAIAgentRuns_LastRunID_Verbose, @MJAIAgentRuns_LastRunID_EffortLevel, @MJAIAgentRuns_LastRunID_RunName, @MJAIAgentRuns_LastRunID_Comments, @MJAIAgentRuns_LastRunID_ScheduledJobRunID, @MJAIAgentRuns_LastRunID_TestRunID, @MJAIAgentRuns_LastRunID_PrimaryScopeEntityID, @MJAIAgentRuns_LastRunID_PrimaryScopeRecordID, @MJAIAgentRuns_LastRunID_SecondaryScopes, @MJAIAgentRuns_LastRunID_ExternalReferenceID, @MJAIAgentRuns_LastRunID_CompanyID, @MJAIAgentRuns_LastRunID_TotalCacheReadTokensUsed, @MJAIAgentRuns_LastRunID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_LastRunID_LastHeartbeatAt, @MJAIAgentRuns_LastRunID_AgentSessionID, @MJAIAgentRuns_LastRunID_PlanMode, @MJAIAgentRuns_LastRunID_ExternalSessionID, @MJAIAgentRuns_LastRunID_ContinuationDepth, @MJAIAgentRuns_LastRunID_BoundActionParams, @MJAIAgentRuns_LastRunID_TotalThinkingTokensUsed
    END

    CLOSE cascade_update_MJAIAgentRuns_LastRunID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_LastRunID_cursor
    
    -- Cascade delete from AgentDecisionLog using cursor to call spDeleteAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_SessionRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [SessionRunID] = @ID
    
    OPEN cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor INTO @MJAgentDecisionLogs_SessionRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentDecisionLog] @ID = @MJAgentDecisionLogs_SessionRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor INTO @MJAgentDecisionLogs_SessionRunIDID
    END
    
    CLOSE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    DEALLOCATE cascade_delete_MJAgentDecisionLogs_SessionRunID_cursor
    
    -- Cascade delete from AgentDecisionLog using cursor to call spDeleteAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor INTO @MJAgentDecisionLogs_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAgentDecisionLog] @ID = @MJAgentDecisionLogs_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor INTO @MJAgentDecisionLogs_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJAgentDecisionLogs_AgentRunID_cursor
    
    -- Cascade update on ConversationSkill using cursor to call spUpdateConversationSkill
    DECLARE @MJConversationSkills_ActivatedByRunIDID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_ConversationID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_SkillID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_Status nvarchar(20)
    DECLARE @MJConversationSkills_ActivatedByRunID_ActivatedByRunID uniqueidentifier
    DECLARE @MJConversationSkills_ActivatedByRunID_EndedAt datetimeoffset
    DECLARE cascade_update_MJConversationSkills_ActivatedByRunID_cursor CURSOR FOR
        SELECT [ID], [ConversationID], [SkillID], [Status], [ActivatedByRunID], [EndedAt]
        FROM [${flyway:defaultSchema}].[ConversationSkill]
        WHERE [ActivatedByRunID] = @ID

    OPEN cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    FETCH NEXT FROM cascade_update_MJConversationSkills_ActivatedByRunID_cursor INTO @MJConversationSkills_ActivatedByRunIDID, @MJConversationSkills_ActivatedByRunID_ConversationID, @MJConversationSkills_ActivatedByRunID_SkillID, @MJConversationSkills_ActivatedByRunID_Status, @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @MJConversationSkills_ActivatedByRunID_EndedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversationSkills_ActivatedByRunID_ActivatedByRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversationSkill] @ID = @MJConversationSkills_ActivatedByRunIDID, @ConversationID = @MJConversationSkills_ActivatedByRunID_ConversationID, @SkillID = @MJConversationSkills_ActivatedByRunID_SkillID, @Status = @MJConversationSkills_ActivatedByRunID_Status, @ActivatedByRunID_Clear = 1, @ActivatedByRunID = @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @EndedAt = @MJConversationSkills_ActivatedByRunID_EndedAt

        FETCH NEXT FROM cascade_update_MJConversationSkills_ActivatedByRunID_cursor INTO @MJConversationSkills_ActivatedByRunIDID, @MJConversationSkills_ActivatedByRunID_ConversationID, @MJConversationSkills_ActivatedByRunID_SkillID, @MJConversationSkills_ActivatedByRunID_Status, @MJConversationSkills_ActivatedByRunID_ActivatedByRunID, @MJConversationSkills_ActivatedByRunID_EndedAt
    END

    CLOSE cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    DEALLOCATE cascade_update_MJConversationSkills_ActivatedByRunID_cursor
    
    -- Cascade update on DuplicateRunDetailMatch using cursor to call spUpdateDuplicateRunDetailMatch
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunIDID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_Action nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap nvarchar(MAX)
    DECLARE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [DuplicateRunDetailID], [MatchSource], [MatchRecordID], [MatchProbability], [MatchedAt], [Action], [ApprovalStatus], [RecordMergeLogID], [MergeStatus], [MergedAt], [RecordMetadata], [AIAgentRunID], [AIPromptRunID], [LLMRecommendation], [LLMConfidence], [LLMReasoning], [LLMProposedSurvivorRecordID], [LLMProposedFieldMap]
        FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor INTO @MJDuplicateRunDetailMatches_AIAgentRunIDID, @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDuplicateRunDetailMatch] @ID = @MJDuplicateRunDetailMatches_AIAgentRunIDID, @DuplicateRunDetailID = @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MatchSource = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MatchRecordID = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MatchProbability = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MatchedAt = @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @Action = @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @ApprovalStatus = @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @RecordMergeLogID = @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MergeStatus = @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MergedAt = @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @RecordMetadata = @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @AIPromptRunID = @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @LLMRecommendation = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @LLMConfidence = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @LLMReasoning = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @LLMProposedSurvivorRecordID = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @LLMProposedFieldMap = @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap

        FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor INTO @MJDuplicateRunDetailMatches_AIAgentRunIDID, @MJDuplicateRunDetailMatches_AIAgentRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchSource, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIAgentRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_Action, @MJDuplicateRunDetailMatches_AIAgentRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIAgentRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIAgentRunID_MergedAt, @MJDuplicateRunDetailMatches_AIAgentRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIAgentRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIAgentRunID_LLMProposedFieldMap
    END

    CLOSE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJDuplicateRunDetailMatches_AIAgentRunID_cursor
    
    -- Cascade update on ExperimentSessionIteration using cursor to call spUpdateExperimentSessionIteration
    DECLARE @MJExperimentSessionIterations_AIAgentRunIDID uniqueidentifier
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID uniqueidentifier
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Sequence int
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Label nvarchar(255)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Score decimal(18, 6)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_ComputeCost decimal(18, 6)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_TokensUsed int
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_Rationale nvarchar(MAX)
    DECLARE @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ExperimentSessionID], [Sequence], [Label], [Status], [Score], [ComputeCost], [TokensUsed], [Rationale], [AIAgentRunID]
        FROM [${flyway:defaultSchema}].[ExperimentSessionIteration]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor INTO @MJExperimentSessionIterations_AIAgentRunIDID, @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @MJExperimentSessionIterations_AIAgentRunID_Sequence, @MJExperimentSessionIterations_AIAgentRunID_Label, @MJExperimentSessionIterations_AIAgentRunID_Status, @MJExperimentSessionIterations_AIAgentRunID_Score, @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @MJExperimentSessionIterations_AIAgentRunID_Rationale, @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateExperimentSessionIteration] @ID = @MJExperimentSessionIterations_AIAgentRunIDID, @ExperimentSessionID = @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @Sequence = @MJExperimentSessionIterations_AIAgentRunID_Sequence, @Label = @MJExperimentSessionIterations_AIAgentRunID_Label, @Status = @MJExperimentSessionIterations_AIAgentRunID_Status, @Score = @MJExperimentSessionIterations_AIAgentRunID_Score, @ComputeCost = @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @TokensUsed = @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @Rationale = @MJExperimentSessionIterations_AIAgentRunID_Rationale, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID

        FETCH NEXT FROM cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor INTO @MJExperimentSessionIterations_AIAgentRunIDID, @MJExperimentSessionIterations_AIAgentRunID_ExperimentSessionID, @MJExperimentSessionIterations_AIAgentRunID_Sequence, @MJExperimentSessionIterations_AIAgentRunID_Label, @MJExperimentSessionIterations_AIAgentRunID_Status, @MJExperimentSessionIterations_AIAgentRunID_Score, @MJExperimentSessionIterations_AIAgentRunID_ComputeCost, @MJExperimentSessionIterations_AIAgentRunID_TokensUsed, @MJExperimentSessionIterations_AIAgentRunID_Rationale, @MJExperimentSessionIterations_AIAgentRunID_AIAgentRunID
    END

    CLOSE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJExperimentSessionIterations_AIAgentRunID_cursor
    
    -- Cascade update on ExperimentSession using cursor to call spUpdateExperimentSession
    DECLARE @MJExperimentSessions_AgentRunIDID uniqueidentifier
    DECLARE @MJExperimentSessions_AgentRunID_ExperimentID uniqueidentifier
    DECLARE @MJExperimentSessions_AgentRunID_Name nvarchar(255)
    DECLARE @MJExperimentSessions_AgentRunID_Goal nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Budget nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Status nvarchar(20)
    DECLARE @MJExperimentSessions_AgentRunID_PlanSpec nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_Leaderboard nvarchar(MAX)
    DECLARE @MJExperimentSessions_AgentRunID_AgentRunID uniqueidentifier
    DECLARE cascade_update_MJExperimentSessions_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [ExperimentID], [Name], [Goal], [Budget], [Status], [PlanSpec], [Leaderboard], [AgentRunID]
        FROM [${flyway:defaultSchema}].[ExperimentSession]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJExperimentSessions_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJExperimentSessions_AgentRunID_cursor INTO @MJExperimentSessions_AgentRunIDID, @MJExperimentSessions_AgentRunID_ExperimentID, @MJExperimentSessions_AgentRunID_Name, @MJExperimentSessions_AgentRunID_Goal, @MJExperimentSessions_AgentRunID_Budget, @MJExperimentSessions_AgentRunID_Status, @MJExperimentSessions_AgentRunID_PlanSpec, @MJExperimentSessions_AgentRunID_Leaderboard, @MJExperimentSessions_AgentRunID_AgentRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJExperimentSessions_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateExperimentSession] @ID = @MJExperimentSessions_AgentRunIDID, @ExperimentID = @MJExperimentSessions_AgentRunID_ExperimentID, @Name = @MJExperimentSessions_AgentRunID_Name, @Goal = @MJExperimentSessions_AgentRunID_Goal, @Budget = @MJExperimentSessions_AgentRunID_Budget, @Status = @MJExperimentSessions_AgentRunID_Status, @PlanSpec = @MJExperimentSessions_AgentRunID_PlanSpec, @Leaderboard = @MJExperimentSessions_AgentRunID_Leaderboard, @AgentRunID_Clear = 1, @AgentRunID = @MJExperimentSessions_AgentRunID_AgentRunID

        FETCH NEXT FROM cascade_update_MJExperimentSessions_AgentRunID_cursor INTO @MJExperimentSessions_AgentRunIDID, @MJExperimentSessions_AgentRunID_ExperimentID, @MJExperimentSessions_AgentRunID_Name, @MJExperimentSessions_AgentRunID_Goal, @MJExperimentSessions_AgentRunID_Budget, @MJExperimentSessions_AgentRunID_Status, @MJExperimentSessions_AgentRunID_PlanSpec, @MJExperimentSessions_AgentRunID_Leaderboard, @MJExperimentSessions_AgentRunID_AgentRunID
    END

    CLOSE cascade_update_MJExperimentSessions_AgentRunID_cursor
    DEALLOCATE cascade_update_MJExperimentSessions_AgentRunID_cursor
    
    -- Cascade delete from MLBuildApprovalClaim using cursor to call spDeleteMLBuildApprovalClaim
    DECLARE @MJMLBuildApprovalClaims_ClaimingAgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MLBuildApprovalClaim]
        WHERE [ClaimingAgentRunID] = @ID
    
    OPEN cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor INTO @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMLBuildApprovalClaim] @ID = @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor INTO @MJMLBuildApprovalClaims_ClaimingAgentRunIDID
    END
    
    CLOSE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    DEALLOCATE cascade_delete_MJMLBuildApprovalClaims_ClaimingAgentRunID_cursor
    
    -- Cascade update on ProcessRunDetail using cursor to call spUpdateProcessRunDetail
    DECLARE @MJProcessRunDetails_AIAgentRunIDID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_ProcessRunID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_EntityID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_RecordID nvarchar(450)
    DECLARE @MJProcessRunDetails_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJProcessRunDetails_AIAgentRunID_StartedAt datetimeoffset
    DECLARE @MJProcessRunDetails_AIAgentRunID_CompletedAt datetimeoffset
    DECLARE @MJProcessRunDetails_AIAgentRunID_DurationMs int
    DECLARE @MJProcessRunDetails_AIAgentRunID_AttemptCount int
    DECLARE @MJProcessRunDetails_AIAgentRunID_ResultPayload nvarchar(MAX)
    DECLARE @MJProcessRunDetails_AIAgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJProcessRunDetails_AIAgentRunID_Warnings nvarchar(MAX)
    DECLARE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [ProcessRunID], [EntityID], [RecordID], [Status], [StartedAt], [CompletedAt], [DurationMs], [AttemptCount], [ResultPayload], [ErrorMessage], [ActionExecutionLogID], [AIAgentRunID], [Warnings]
        FROM [${flyway:defaultSchema}].[ProcessRunDetail]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJProcessRunDetails_AIAgentRunID_cursor INTO @MJProcessRunDetails_AIAgentRunIDID, @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @MJProcessRunDetails_AIAgentRunID_EntityID, @MJProcessRunDetails_AIAgentRunID_RecordID, @MJProcessRunDetails_AIAgentRunID_Status, @MJProcessRunDetails_AIAgentRunID_StartedAt, @MJProcessRunDetails_AIAgentRunID_CompletedAt, @MJProcessRunDetails_AIAgentRunID_DurationMs, @MJProcessRunDetails_AIAgentRunID_AttemptCount, @MJProcessRunDetails_AIAgentRunID_ResultPayload, @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @MJProcessRunDetails_AIAgentRunID_Warnings

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJProcessRunDetails_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateProcessRunDetail] @ID = @MJProcessRunDetails_AIAgentRunIDID, @ProcessRunID = @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @EntityID = @MJProcessRunDetails_AIAgentRunID_EntityID, @RecordID = @MJProcessRunDetails_AIAgentRunID_RecordID, @Status = @MJProcessRunDetails_AIAgentRunID_Status, @StartedAt = @MJProcessRunDetails_AIAgentRunID_StartedAt, @CompletedAt = @MJProcessRunDetails_AIAgentRunID_CompletedAt, @DurationMs = @MJProcessRunDetails_AIAgentRunID_DurationMs, @AttemptCount = @MJProcessRunDetails_AIAgentRunID_AttemptCount, @ResultPayload = @MJProcessRunDetails_AIAgentRunID_ResultPayload, @ErrorMessage = @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @ActionExecutionLogID = @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @Warnings = @MJProcessRunDetails_AIAgentRunID_Warnings

        FETCH NEXT FROM cascade_update_MJProcessRunDetails_AIAgentRunID_cursor INTO @MJProcessRunDetails_AIAgentRunIDID, @MJProcessRunDetails_AIAgentRunID_ProcessRunID, @MJProcessRunDetails_AIAgentRunID_EntityID, @MJProcessRunDetails_AIAgentRunID_RecordID, @MJProcessRunDetails_AIAgentRunID_Status, @MJProcessRunDetails_AIAgentRunID_StartedAt, @MJProcessRunDetails_AIAgentRunID_CompletedAt, @MJProcessRunDetails_AIAgentRunID_DurationMs, @MJProcessRunDetails_AIAgentRunID_AttemptCount, @MJProcessRunDetails_AIAgentRunID_ResultPayload, @MJProcessRunDetails_AIAgentRunID_ErrorMessage, @MJProcessRunDetails_AIAgentRunID_ActionExecutionLogID, @MJProcessRunDetails_AIAgentRunID_AIAgentRunID, @MJProcessRunDetails_AIAgentRunID_Warnings
    END

    CLOSE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJProcessRunDetails_AIAgentRunID_cursor
    
    -- Cascade update on RubricEvaluation using cursor to call spUpdateRubricEvaluation
    DECLARE @MJRubricEvaluations_AIAgentRunIDID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_RubricVersionID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubjectEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubjectRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ContextEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_ContextRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorType nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_EvaluatorName nvarchar(255)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Status nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_SubmittedAt datetimeoffset
    DECLARE @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_NormalizedScore decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Passed bit
    DECLARE @MJRubricEvaluations_AIAgentRunID_Outcome nvarchar(30)
    DECLARE @MJRubricEvaluations_AIAgentRunID_BandID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIAgentRunID_GateFailed bit
    DECLARE @MJRubricEvaluations_AIAgentRunID_Completeness decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount int
    DECLARE @MJRubricEvaluations_AIAgentRunID_Confidence decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Narrative nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion nvarchar(20)
    DECLARE @MJRubricEvaluations_AIAgentRunID_Metadata nvarchar(MAX)
    DECLARE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor CURSOR FOR
        SELECT [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [ContextEntityID], [ContextRecordID], [EvaluatorType], [EvaluatorUserID], [AIPromptRunID], [AIAgentRunID], [EvaluatorName], [Status], [SupersedesEvaluationID], [SubmittedAt], [PassThresholdApplied], [NormalizedScore], [Passed], [Outcome], [BandID], [GateFailed], [Completeness], [ScoredCriteriaCount], [ApplicableCriteriaCount], [TotalCriteriaCount], [Confidence], [Narrative], [ErrorMessage], [ScoringEngineVersion], [Metadata]
        FROM [${flyway:defaultSchema}].[RubricEvaluation]
        WHERE [AIAgentRunID] = @ID

    OPEN cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIAgentRunID_cursor INTO @MJRubricEvaluations_AIAgentRunIDID, @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @MJRubricEvaluations_AIAgentRunID_Status, @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @MJRubricEvaluations_AIAgentRunID_Passed, @MJRubricEvaluations_AIAgentRunID_Outcome, @MJRubricEvaluations_AIAgentRunID_BandID, @MJRubricEvaluations_AIAgentRunID_GateFailed, @MJRubricEvaluations_AIAgentRunID_Completeness, @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @MJRubricEvaluations_AIAgentRunID_Confidence, @MJRubricEvaluations_AIAgentRunID_Narrative, @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @MJRubricEvaluations_AIAgentRunID_Metadata

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRubricEvaluations_AIAgentRunID_AIAgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRubricEvaluation] @ID = @MJRubricEvaluations_AIAgentRunIDID, @RubricVersionID = @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @SubjectEntityID = @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @SubjectRecordID = @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @ContextEntityID = @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @ContextRecordID = @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @EvaluatorType = @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @EvaluatorUserID = @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @AIPromptRunID = @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @AIAgentRunID_Clear = 1, @AIAgentRunID = @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @EvaluatorName = @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @Status = @MJRubricEvaluations_AIAgentRunID_Status, @SupersedesEvaluationID = @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @SubmittedAt = @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @PassThresholdApplied = @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @NormalizedScore = @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @Passed = @MJRubricEvaluations_AIAgentRunID_Passed, @Outcome = @MJRubricEvaluations_AIAgentRunID_Outcome, @BandID = @MJRubricEvaluations_AIAgentRunID_BandID, @GateFailed = @MJRubricEvaluations_AIAgentRunID_GateFailed, @Completeness = @MJRubricEvaluations_AIAgentRunID_Completeness, @ScoredCriteriaCount = @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @ApplicableCriteriaCount = @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @TotalCriteriaCount = @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @Confidence = @MJRubricEvaluations_AIAgentRunID_Confidence, @Narrative = @MJRubricEvaluations_AIAgentRunID_Narrative, @ErrorMessage = @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @ScoringEngineVersion = @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @Metadata = @MJRubricEvaluations_AIAgentRunID_Metadata

        FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIAgentRunID_cursor INTO @MJRubricEvaluations_AIAgentRunIDID, @MJRubricEvaluations_AIAgentRunID_RubricVersionID, @MJRubricEvaluations_AIAgentRunID_SubjectEntityID, @MJRubricEvaluations_AIAgentRunID_SubjectRecordID, @MJRubricEvaluations_AIAgentRunID_ContextEntityID, @MJRubricEvaluations_AIAgentRunID_ContextRecordID, @MJRubricEvaluations_AIAgentRunID_EvaluatorType, @MJRubricEvaluations_AIAgentRunID_EvaluatorUserID, @MJRubricEvaluations_AIAgentRunID_AIPromptRunID, @MJRubricEvaluations_AIAgentRunID_AIAgentRunID, @MJRubricEvaluations_AIAgentRunID_EvaluatorName, @MJRubricEvaluations_AIAgentRunID_Status, @MJRubricEvaluations_AIAgentRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIAgentRunID_SubmittedAt, @MJRubricEvaluations_AIAgentRunID_PassThresholdApplied, @MJRubricEvaluations_AIAgentRunID_NormalizedScore, @MJRubricEvaluations_AIAgentRunID_Passed, @MJRubricEvaluations_AIAgentRunID_Outcome, @MJRubricEvaluations_AIAgentRunID_BandID, @MJRubricEvaluations_AIAgentRunID_GateFailed, @MJRubricEvaluations_AIAgentRunID_Completeness, @MJRubricEvaluations_AIAgentRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIAgentRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIAgentRunID_TotalCriteriaCount, @MJRubricEvaluations_AIAgentRunID_Confidence, @MJRubricEvaluations_AIAgentRunID_Narrative, @MJRubricEvaluations_AIAgentRunID_ErrorMessage, @MJRubricEvaluations_AIAgentRunID_ScoringEngineVersion, @MJRubricEvaluations_AIAgentRunID_Metadata
    END

    CLOSE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    DEALLOCATE cascade_update_MJRubricEvaluations_AIAgentRunID_cursor
    
    -- Cascade delete from SplitTestRunObservation using cursor to call spDeleteSplitTestRunObservation
    DECLARE @MJSplitTestRunObservations_AgentRunIDID uniqueidentifier
    DECLARE cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[SplitTestRunObservation]
        WHERE [AgentRunID] = @ID
    
    OPEN cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor
    FETCH NEXT FROM cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor INTO @MJSplitTestRunObservations_AgentRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation] @ID = @MJSplitTestRunObservations_AgentRunIDID
        
        FETCH NEXT FROM cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor INTO @MJSplitTestRunObservations_AgentRunIDID
    END
    
    CLOSE cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor
    DEALLOCATE cascade_delete_MJSplitTestRunObservations_AgentRunID_cursor
    
    -- Cascade update on Task using cursor to call spUpdateTask
    DECLARE @MJTasks_AgentRunIDID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ParentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Name nvarchar(255)
    DECLARE @MJTasks_AgentRunID_Description nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_TypeID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_EnvironmentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ProjectID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ConversationDetailID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_UserID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_AgentID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Status nvarchar(50)
    DECLARE @MJTasks_AgentRunID_PercentComplete int
    DECLARE @MJTasks_AgentRunID_DueAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_StartedAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_CompletedAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_InputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_OutputPayload nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_ClaimedBy nvarchar(100)
    DECLARE @MJTasks_AgentRunID_ClaimExpiresAt datetimeoffset
    DECLARE @MJTasks_AgentRunID_ActionID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_StepType nvarchar(20)
    DECLARE @MJTasks_AgentRunID_PromptID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_Configuration nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_SecurityEnvelope nvarchar(MAX)
    DECLARE @MJTasks_AgentRunID_CompensatesTaskID uniqueidentifier
    DECLARE @MJTasks_AgentRunID_CorrelationKey nvarchar(400)
    DECLARE @MJTasks_AgentRunID_AttemptCount int
    DECLARE @MJTasks_AgentRunID_NextAttemptAt datetimeoffset
    DECLARE cascade_update_MJTasks_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [ParentID], [Name], [Description], [TypeID], [EnvironmentID], [ProjectID], [ConversationDetailID], [UserID], [AgentID], [Status], [PercentComplete], [DueAt], [StartedAt], [CompletedAt], [InputPayload], [OutputPayload], [ErrorMessage], [AgentRunID], [ClaimedBy], [ClaimExpiresAt], [ActionID], [StepType], [PromptID], [Configuration], [SecurityEnvelope], [CompensatesTaskID], [CorrelationKey], [AttemptCount], [NextAttemptAt]
        FROM [${flyway:defaultSchema}].[Task]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJTasks_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJTasks_AgentRunID_cursor INTO @MJTasks_AgentRunIDID, @MJTasks_AgentRunID_ParentID, @MJTasks_AgentRunID_Name, @MJTasks_AgentRunID_Description, @MJTasks_AgentRunID_TypeID, @MJTasks_AgentRunID_EnvironmentID, @MJTasks_AgentRunID_ProjectID, @MJTasks_AgentRunID_ConversationDetailID, @MJTasks_AgentRunID_UserID, @MJTasks_AgentRunID_AgentID, @MJTasks_AgentRunID_Status, @MJTasks_AgentRunID_PercentComplete, @MJTasks_AgentRunID_DueAt, @MJTasks_AgentRunID_StartedAt, @MJTasks_AgentRunID_CompletedAt, @MJTasks_AgentRunID_InputPayload, @MJTasks_AgentRunID_OutputPayload, @MJTasks_AgentRunID_ErrorMessage, @MJTasks_AgentRunID_AgentRunID, @MJTasks_AgentRunID_ClaimedBy, @MJTasks_AgentRunID_ClaimExpiresAt, @MJTasks_AgentRunID_ActionID, @MJTasks_AgentRunID_StepType, @MJTasks_AgentRunID_PromptID, @MJTasks_AgentRunID_Configuration, @MJTasks_AgentRunID_SecurityEnvelope, @MJTasks_AgentRunID_CompensatesTaskID, @MJTasks_AgentRunID_CorrelationKey, @MJTasks_AgentRunID_AttemptCount, @MJTasks_AgentRunID_NextAttemptAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTasks_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTask] @ID = @MJTasks_AgentRunIDID, @ParentID = @MJTasks_AgentRunID_ParentID, @Name = @MJTasks_AgentRunID_Name, @Description = @MJTasks_AgentRunID_Description, @TypeID = @MJTasks_AgentRunID_TypeID, @EnvironmentID = @MJTasks_AgentRunID_EnvironmentID, @ProjectID = @MJTasks_AgentRunID_ProjectID, @ConversationDetailID = @MJTasks_AgentRunID_ConversationDetailID, @UserID = @MJTasks_AgentRunID_UserID, @AgentID = @MJTasks_AgentRunID_AgentID, @Status = @MJTasks_AgentRunID_Status, @PercentComplete = @MJTasks_AgentRunID_PercentComplete, @DueAt = @MJTasks_AgentRunID_DueAt, @StartedAt = @MJTasks_AgentRunID_StartedAt, @CompletedAt = @MJTasks_AgentRunID_CompletedAt, @InputPayload = @MJTasks_AgentRunID_InputPayload, @OutputPayload = @MJTasks_AgentRunID_OutputPayload, @ErrorMessage = @MJTasks_AgentRunID_ErrorMessage, @AgentRunID_Clear = 1, @AgentRunID = @MJTasks_AgentRunID_AgentRunID, @ClaimedBy = @MJTasks_AgentRunID_ClaimedBy, @ClaimExpiresAt = @MJTasks_AgentRunID_ClaimExpiresAt, @ActionID = @MJTasks_AgentRunID_ActionID, @StepType = @MJTasks_AgentRunID_StepType, @PromptID = @MJTasks_AgentRunID_PromptID, @Configuration = @MJTasks_AgentRunID_Configuration, @SecurityEnvelope = @MJTasks_AgentRunID_SecurityEnvelope, @CompensatesTaskID = @MJTasks_AgentRunID_CompensatesTaskID, @CorrelationKey = @MJTasks_AgentRunID_CorrelationKey, @AttemptCount = @MJTasks_AgentRunID_AttemptCount, @NextAttemptAt = @MJTasks_AgentRunID_NextAttemptAt

        FETCH NEXT FROM cascade_update_MJTasks_AgentRunID_cursor INTO @MJTasks_AgentRunIDID, @MJTasks_AgentRunID_ParentID, @MJTasks_AgentRunID_Name, @MJTasks_AgentRunID_Description, @MJTasks_AgentRunID_TypeID, @MJTasks_AgentRunID_EnvironmentID, @MJTasks_AgentRunID_ProjectID, @MJTasks_AgentRunID_ConversationDetailID, @MJTasks_AgentRunID_UserID, @MJTasks_AgentRunID_AgentID, @MJTasks_AgentRunID_Status, @MJTasks_AgentRunID_PercentComplete, @MJTasks_AgentRunID_DueAt, @MJTasks_AgentRunID_StartedAt, @MJTasks_AgentRunID_CompletedAt, @MJTasks_AgentRunID_InputPayload, @MJTasks_AgentRunID_OutputPayload, @MJTasks_AgentRunID_ErrorMessage, @MJTasks_AgentRunID_AgentRunID, @MJTasks_AgentRunID_ClaimedBy, @MJTasks_AgentRunID_ClaimExpiresAt, @MJTasks_AgentRunID_ActionID, @MJTasks_AgentRunID_StepType, @MJTasks_AgentRunID_PromptID, @MJTasks_AgentRunID_Configuration, @MJTasks_AgentRunID_SecurityEnvelope, @MJTasks_AgentRunID_CompensatesTaskID, @MJTasks_AgentRunID_CorrelationKey, @MJTasks_AgentRunID_AttemptCount, @MJTasks_AgentRunID_NextAttemptAt
    END

    CLOSE cascade_update_MJTasks_AgentRunID_cursor
    DEALLOCATE cascade_update_MJTasks_AgentRunID_cursor
    
    -- Cascade update on UserRoutineRun using cursor to call spUpdateUserRoutineRun
    DECLARE @MJUserRoutineRuns_AgentRunIDID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_RoutineID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_StartedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_AgentRunID_CompletedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_AgentRunID_Status nvarchar(20)
    DECLARE @MJUserRoutineRuns_AgentRunID_AgentRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_PromptRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJUserRoutineRuns_AgentRunID_ResultSummary nvarchar(MAX)
    DECLARE @MJUserRoutineRuns_AgentRunID_ResultHash nvarchar(100)
    DECLARE @MJUserRoutineRuns_AgentRunID_NotificationSent bit
    DECLARE @MJUserRoutineRuns_AgentRunID_ErrorMessage nvarchar(MAX)
    DECLARE cascade_update_MJUserRoutineRuns_AgentRunID_cursor CURSOR FOR
        SELECT [ID], [RoutineID], [StartedAt], [CompletedAt], [Status], [AgentRunID], [PromptRunID], [ActionExecutionLogID], [ResultSummary], [ResultHash], [NotificationSent], [ErrorMessage]
        FROM [${flyway:defaultSchema}].[UserRoutineRun]
        WHERE [AgentRunID] = @ID

    OPEN cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutineRuns_AgentRunID_cursor INTO @MJUserRoutineRuns_AgentRunIDID, @MJUserRoutineRuns_AgentRunID_RoutineID, @MJUserRoutineRuns_AgentRunID_StartedAt, @MJUserRoutineRuns_AgentRunID_CompletedAt, @MJUserRoutineRuns_AgentRunID_Status, @MJUserRoutineRuns_AgentRunID_AgentRunID, @MJUserRoutineRuns_AgentRunID_PromptRunID, @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @MJUserRoutineRuns_AgentRunID_ResultSummary, @MJUserRoutineRuns_AgentRunID_ResultHash, @MJUserRoutineRuns_AgentRunID_NotificationSent, @MJUserRoutineRuns_AgentRunID_ErrorMessage

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutineRuns_AgentRunID_AgentRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutineRun] @ID = @MJUserRoutineRuns_AgentRunIDID, @RoutineID = @MJUserRoutineRuns_AgentRunID_RoutineID, @StartedAt = @MJUserRoutineRuns_AgentRunID_StartedAt, @CompletedAt = @MJUserRoutineRuns_AgentRunID_CompletedAt, @Status = @MJUserRoutineRuns_AgentRunID_Status, @AgentRunID_Clear = 1, @AgentRunID = @MJUserRoutineRuns_AgentRunID_AgentRunID, @PromptRunID = @MJUserRoutineRuns_AgentRunID_PromptRunID, @ActionExecutionLogID = @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @ResultSummary = @MJUserRoutineRuns_AgentRunID_ResultSummary, @ResultHash = @MJUserRoutineRuns_AgentRunID_ResultHash, @NotificationSent = @MJUserRoutineRuns_AgentRunID_NotificationSent, @ErrorMessage = @MJUserRoutineRuns_AgentRunID_ErrorMessage

        FETCH NEXT FROM cascade_update_MJUserRoutineRuns_AgentRunID_cursor INTO @MJUserRoutineRuns_AgentRunIDID, @MJUserRoutineRuns_AgentRunID_RoutineID, @MJUserRoutineRuns_AgentRunID_StartedAt, @MJUserRoutineRuns_AgentRunID_CompletedAt, @MJUserRoutineRuns_AgentRunID_Status, @MJUserRoutineRuns_AgentRunID_AgentRunID, @MJUserRoutineRuns_AgentRunID_PromptRunID, @MJUserRoutineRuns_AgentRunID_ActionExecutionLogID, @MJUserRoutineRuns_AgentRunID_ResultSummary, @MJUserRoutineRuns_AgentRunID_ResultHash, @MJUserRoutineRuns_AgentRunID_NotificationSent, @MJUserRoutineRuns_AgentRunID_ErrorMessage
    END

    CLOSE cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    DEALLOCATE cascade_update_MJUserRoutineRuns_AgentRunID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: AI Agent Runs */;


/* spDelete SQL for MJ: AI Prompt Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Prompt Runs
-- Item: spDeleteAIPromptRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIPromptRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIPromptRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIPromptRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIPromptRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade delete from AIPromptRunMedia using cursor to call spDeleteAIPromptRunMedia
    DECLARE @MJAIPromptRunMedias_PromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIPromptRunMedia]
        WHERE [PromptRunID] = @ID
    
    OPEN cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor INTO @MJAIPromptRunMedias_PromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIPromptRunMedia] @ID = @MJAIPromptRunMedias_PromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor INTO @MJAIPromptRunMedias_PromptRunIDID
    END
    
    CLOSE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    DEALLOCATE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_ParentIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_ParentID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TokensUsed int
    DECLARE @MJAIPromptRuns_ParentID_TokensPrompt int
    DECLARE @MJAIPromptRuns_ParentID_TokensCompletion int
    DECLARE @MJAIPromptRuns_ParentID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_Success bit
    DECLARE @MJAIPromptRuns_ParentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_ParentID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_ParentID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_ParentID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_ParentID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_TopK int
    DECLARE @MJAIPromptRuns_ParentID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_Seed int
    DECLARE @MJAIPromptRuns_ParentID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_LogProbs bit
    DECLARE @MJAIPromptRuns_ParentID_TopLogProbs int
    DECLARE @MJAIPromptRuns_ParentID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_ParentID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_ParentID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_ParentID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_ParentID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_ParentID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_ParentID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_ParentID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_ParentID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_ParentID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_ParentID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_Cancelled bit
    DECLARE @MJAIPromptRuns_ParentID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_ParentID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_CacheHit bit
    DECLARE @MJAIPromptRuns_ParentID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_ParentID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_ParentID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_ParentID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_ParentID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_ParentID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_QueueTime int
    DECLARE @MJAIPromptRuns_ParentID_PromptTime int
    DECLARE @MJAIPromptRuns_ParentID_CompletionTime int
    DECLARE @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_EffortLevel int
    DECLARE @MJAIPromptRuns_ParentID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_ParentID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_ParentID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_ParentID_UserID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_TokensThinking int
    DECLARE @MJAIPromptRuns_ParentID_TokensThinkingRollup int
    DECLARE cascade_update_MJAIPromptRuns_ParentID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID], [TokensThinking], [TokensThinkingRollup]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJAIPromptRuns_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_ParentID_cursor INTO @MJAIPromptRuns_ParentIDID, @MJAIPromptRuns_ParentID_PromptID, @MJAIPromptRuns_ParentID_ModelID, @MJAIPromptRuns_ParentID_VendorID, @MJAIPromptRuns_ParentID_AgentID, @MJAIPromptRuns_ParentID_ConfigurationID, @MJAIPromptRuns_ParentID_RunAt, @MJAIPromptRuns_ParentID_CompletedAt, @MJAIPromptRuns_ParentID_ExecutionTimeMS, @MJAIPromptRuns_ParentID_Messages, @MJAIPromptRuns_ParentID_Result, @MJAIPromptRuns_ParentID_TokensUsed, @MJAIPromptRuns_ParentID_TokensPrompt, @MJAIPromptRuns_ParentID_TokensCompletion, @MJAIPromptRuns_ParentID_TotalCost, @MJAIPromptRuns_ParentID_Success, @MJAIPromptRuns_ParentID_ErrorMessage, @MJAIPromptRuns_ParentID_ParentID, @MJAIPromptRuns_ParentID_RunType, @MJAIPromptRuns_ParentID_ExecutionOrder, @MJAIPromptRuns_ParentID_Cost, @MJAIPromptRuns_ParentID_CostCurrency, @MJAIPromptRuns_ParentID_TokensUsedRollup, @MJAIPromptRuns_ParentID_TokensPromptRollup, @MJAIPromptRuns_ParentID_TokensCompletionRollup, @MJAIPromptRuns_ParentID_Temperature, @MJAIPromptRuns_ParentID_TopP, @MJAIPromptRuns_ParentID_TopK, @MJAIPromptRuns_ParentID_MinP, @MJAIPromptRuns_ParentID_FrequencyPenalty, @MJAIPromptRuns_ParentID_PresencePenalty, @MJAIPromptRuns_ParentID_Seed, @MJAIPromptRuns_ParentID_StopSequences, @MJAIPromptRuns_ParentID_ResponseFormat, @MJAIPromptRuns_ParentID_LogProbs, @MJAIPromptRuns_ParentID_TopLogProbs, @MJAIPromptRuns_ParentID_DescendantCost, @MJAIPromptRuns_ParentID_ValidationAttemptCount, @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @MJAIPromptRuns_ParentID_FinalValidationPassed, @MJAIPromptRuns_ParentID_ValidationBehavior, @MJAIPromptRuns_ParentID_RetryStrategy, @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @MJAIPromptRuns_ParentID_FinalValidationError, @MJAIPromptRuns_ParentID_ValidationErrorCount, @MJAIPromptRuns_ParentID_CommonValidationError, @MJAIPromptRuns_ParentID_FirstAttemptAt, @MJAIPromptRuns_ParentID_LastAttemptAt, @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @MJAIPromptRuns_ParentID_ValidationAttempts, @MJAIPromptRuns_ParentID_ValidationSummary, @MJAIPromptRuns_ParentID_FailoverAttempts, @MJAIPromptRuns_ParentID_FailoverErrors, @MJAIPromptRuns_ParentID_FailoverDurations, @MJAIPromptRuns_ParentID_OriginalModelID, @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @MJAIPromptRuns_ParentID_TotalFailoverDuration, @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @MJAIPromptRuns_ParentID_ModelSelection, @MJAIPromptRuns_ParentID_Status, @MJAIPromptRuns_ParentID_Cancelled, @MJAIPromptRuns_ParentID_CancellationReason, @MJAIPromptRuns_ParentID_ModelPowerRank, @MJAIPromptRuns_ParentID_SelectionStrategy, @MJAIPromptRuns_ParentID_CacheHit, @MJAIPromptRuns_ParentID_CacheKey, @MJAIPromptRuns_ParentID_JudgeID, @MJAIPromptRuns_ParentID_JudgeScore, @MJAIPromptRuns_ParentID_WasSelectedResult, @MJAIPromptRuns_ParentID_StreamingEnabled, @MJAIPromptRuns_ParentID_FirstTokenTime, @MJAIPromptRuns_ParentID_ErrorDetails, @MJAIPromptRuns_ParentID_ChildPromptID, @MJAIPromptRuns_ParentID_QueueTime, @MJAIPromptRuns_ParentID_PromptTime, @MJAIPromptRuns_ParentID_CompletionTime, @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @MJAIPromptRuns_ParentID_EffortLevel, @MJAIPromptRuns_ParentID_RunName, @MJAIPromptRuns_ParentID_Comments, @MJAIPromptRuns_ParentID_TestRunID, @MJAIPromptRuns_ParentID_AssistantPrefill, @MJAIPromptRuns_ParentID_TokensCacheRead, @MJAIPromptRuns_ParentID_TokensCacheWrite, @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @MJAIPromptRuns_ParentID_InputUnitsUsed, @MJAIPromptRuns_ParentID_OutputUnitsUsed, @MJAIPromptRuns_ParentID_UsageTypeID, @MJAIPromptRuns_ParentID_ToolCallingMode, @MJAIPromptRuns_ParentID_UserID, @MJAIPromptRuns_ParentID_TokensThinking, @MJAIPromptRuns_ParentID_TokensThinkingRollup

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_ParentIDID, @PromptID = @MJAIPromptRuns_ParentID_PromptID, @ModelID = @MJAIPromptRuns_ParentID_ModelID, @VendorID = @MJAIPromptRuns_ParentID_VendorID, @AgentID = @MJAIPromptRuns_ParentID_AgentID, @ConfigurationID = @MJAIPromptRuns_ParentID_ConfigurationID, @RunAt = @MJAIPromptRuns_ParentID_RunAt, @CompletedAt = @MJAIPromptRuns_ParentID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_ParentID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_ParentID_Messages, @Result = @MJAIPromptRuns_ParentID_Result, @TokensUsed = @MJAIPromptRuns_ParentID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_ParentID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_ParentID_TokensCompletion, @TotalCost = @MJAIPromptRuns_ParentID_TotalCost, @Success = @MJAIPromptRuns_ParentID_Success, @ErrorMessage = @MJAIPromptRuns_ParentID_ErrorMessage, @ParentID_Clear = 1, @ParentID = @MJAIPromptRuns_ParentID_ParentID, @RunType = @MJAIPromptRuns_ParentID_RunType, @ExecutionOrder = @MJAIPromptRuns_ParentID_ExecutionOrder, @Cost = @MJAIPromptRuns_ParentID_Cost, @CostCurrency = @MJAIPromptRuns_ParentID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_ParentID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_ParentID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_ParentID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_ParentID_Temperature, @TopP = @MJAIPromptRuns_ParentID_TopP, @TopK = @MJAIPromptRuns_ParentID_TopK, @MinP = @MJAIPromptRuns_ParentID_MinP, @FrequencyPenalty = @MJAIPromptRuns_ParentID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_ParentID_PresencePenalty, @Seed = @MJAIPromptRuns_ParentID_Seed, @StopSequences = @MJAIPromptRuns_ParentID_StopSequences, @ResponseFormat = @MJAIPromptRuns_ParentID_ResponseFormat, @LogProbs = @MJAIPromptRuns_ParentID_LogProbs, @TopLogProbs = @MJAIPromptRuns_ParentID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_ParentID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_ParentID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_ParentID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_ParentID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_ParentID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_ParentID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_ParentID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_ParentID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_ParentID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_ParentID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_ParentID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_ParentID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_ParentID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_ParentID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_ParentID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_ParentID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_ParentID_TotalFailoverDuration, @RerunFromPromptRunID = @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_ParentID_ModelSelection, @Status = @MJAIPromptRuns_ParentID_Status, @Cancelled = @MJAIPromptRuns_ParentID_Cancelled, @CancellationReason = @MJAIPromptRuns_ParentID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_ParentID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_ParentID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_ParentID_CacheHit, @CacheKey = @MJAIPromptRuns_ParentID_CacheKey, @JudgeID = @MJAIPromptRuns_ParentID_JudgeID, @JudgeScore = @MJAIPromptRuns_ParentID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_ParentID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_ParentID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_ParentID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_ParentID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_ParentID_ChildPromptID, @QueueTime = @MJAIPromptRuns_ParentID_QueueTime, @PromptTime = @MJAIPromptRuns_ParentID_PromptTime, @CompletionTime = @MJAIPromptRuns_ParentID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_ParentID_EffortLevel, @RunName = @MJAIPromptRuns_ParentID_RunName, @Comments = @MJAIPromptRuns_ParentID_Comments, @TestRunID = @MJAIPromptRuns_ParentID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_ParentID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_ParentID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_ParentID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_ParentID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_ParentID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_ParentID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_ParentID_ToolCallingMode, @UserID = @MJAIPromptRuns_ParentID_UserID, @TokensThinking = @MJAIPromptRuns_ParentID_TokensThinking, @TokensThinkingRollup = @MJAIPromptRuns_ParentID_TokensThinkingRollup

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_ParentID_cursor INTO @MJAIPromptRuns_ParentIDID, @MJAIPromptRuns_ParentID_PromptID, @MJAIPromptRuns_ParentID_ModelID, @MJAIPromptRuns_ParentID_VendorID, @MJAIPromptRuns_ParentID_AgentID, @MJAIPromptRuns_ParentID_ConfigurationID, @MJAIPromptRuns_ParentID_RunAt, @MJAIPromptRuns_ParentID_CompletedAt, @MJAIPromptRuns_ParentID_ExecutionTimeMS, @MJAIPromptRuns_ParentID_Messages, @MJAIPromptRuns_ParentID_Result, @MJAIPromptRuns_ParentID_TokensUsed, @MJAIPromptRuns_ParentID_TokensPrompt, @MJAIPromptRuns_ParentID_TokensCompletion, @MJAIPromptRuns_ParentID_TotalCost, @MJAIPromptRuns_ParentID_Success, @MJAIPromptRuns_ParentID_ErrorMessage, @MJAIPromptRuns_ParentID_ParentID, @MJAIPromptRuns_ParentID_RunType, @MJAIPromptRuns_ParentID_ExecutionOrder, @MJAIPromptRuns_ParentID_Cost, @MJAIPromptRuns_ParentID_CostCurrency, @MJAIPromptRuns_ParentID_TokensUsedRollup, @MJAIPromptRuns_ParentID_TokensPromptRollup, @MJAIPromptRuns_ParentID_TokensCompletionRollup, @MJAIPromptRuns_ParentID_Temperature, @MJAIPromptRuns_ParentID_TopP, @MJAIPromptRuns_ParentID_TopK, @MJAIPromptRuns_ParentID_MinP, @MJAIPromptRuns_ParentID_FrequencyPenalty, @MJAIPromptRuns_ParentID_PresencePenalty, @MJAIPromptRuns_ParentID_Seed, @MJAIPromptRuns_ParentID_StopSequences, @MJAIPromptRuns_ParentID_ResponseFormat, @MJAIPromptRuns_ParentID_LogProbs, @MJAIPromptRuns_ParentID_TopLogProbs, @MJAIPromptRuns_ParentID_DescendantCost, @MJAIPromptRuns_ParentID_ValidationAttemptCount, @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @MJAIPromptRuns_ParentID_FinalValidationPassed, @MJAIPromptRuns_ParentID_ValidationBehavior, @MJAIPromptRuns_ParentID_RetryStrategy, @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @MJAIPromptRuns_ParentID_FinalValidationError, @MJAIPromptRuns_ParentID_ValidationErrorCount, @MJAIPromptRuns_ParentID_CommonValidationError, @MJAIPromptRuns_ParentID_FirstAttemptAt, @MJAIPromptRuns_ParentID_LastAttemptAt, @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @MJAIPromptRuns_ParentID_ValidationAttempts, @MJAIPromptRuns_ParentID_ValidationSummary, @MJAIPromptRuns_ParentID_FailoverAttempts, @MJAIPromptRuns_ParentID_FailoverErrors, @MJAIPromptRuns_ParentID_FailoverDurations, @MJAIPromptRuns_ParentID_OriginalModelID, @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @MJAIPromptRuns_ParentID_TotalFailoverDuration, @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @MJAIPromptRuns_ParentID_ModelSelection, @MJAIPromptRuns_ParentID_Status, @MJAIPromptRuns_ParentID_Cancelled, @MJAIPromptRuns_ParentID_CancellationReason, @MJAIPromptRuns_ParentID_ModelPowerRank, @MJAIPromptRuns_ParentID_SelectionStrategy, @MJAIPromptRuns_ParentID_CacheHit, @MJAIPromptRuns_ParentID_CacheKey, @MJAIPromptRuns_ParentID_JudgeID, @MJAIPromptRuns_ParentID_JudgeScore, @MJAIPromptRuns_ParentID_WasSelectedResult, @MJAIPromptRuns_ParentID_StreamingEnabled, @MJAIPromptRuns_ParentID_FirstTokenTime, @MJAIPromptRuns_ParentID_ErrorDetails, @MJAIPromptRuns_ParentID_ChildPromptID, @MJAIPromptRuns_ParentID_QueueTime, @MJAIPromptRuns_ParentID_PromptTime, @MJAIPromptRuns_ParentID_CompletionTime, @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @MJAIPromptRuns_ParentID_EffortLevel, @MJAIPromptRuns_ParentID_RunName, @MJAIPromptRuns_ParentID_Comments, @MJAIPromptRuns_ParentID_TestRunID, @MJAIPromptRuns_ParentID_AssistantPrefill, @MJAIPromptRuns_ParentID_TokensCacheRead, @MJAIPromptRuns_ParentID_TokensCacheWrite, @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @MJAIPromptRuns_ParentID_InputUnitsUsed, @MJAIPromptRuns_ParentID_OutputUnitsUsed, @MJAIPromptRuns_ParentID_UsageTypeID, @MJAIPromptRuns_ParentID_ToolCallingMode, @MJAIPromptRuns_ParentID_UserID, @MJAIPromptRuns_ParentID_TokensThinking, @MJAIPromptRuns_ParentID_TokensThinkingRollup
    END

    CLOSE cascade_update_MJAIPromptRuns_ParentID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_ParentID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_RerunFromPromptRunIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Success bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopK int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Seed int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_LogProbs bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Cancelled bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CacheHit bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_QueueTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PromptTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_UserID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensThinking int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensThinkingRollup int
    DECLARE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID], [TokensThinking], [TokensThinkingRollup]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [RerunFromPromptRunID] = @ID

    OPEN cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor INTO @MJAIPromptRuns_RerunFromPromptRunIDID, @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @MJAIPromptRuns_RerunFromPromptRunID_Messages, @MJAIPromptRuns_RerunFromPromptRunID_Result, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @MJAIPromptRuns_RerunFromPromptRunID_Success, @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @MJAIPromptRuns_RerunFromPromptRunID_RunType, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @MJAIPromptRuns_RerunFromPromptRunID_Cost, @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @MJAIPromptRuns_RerunFromPromptRunID_TopP, @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MJAIPromptRuns_RerunFromPromptRunID_MinP, @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @MJAIPromptRuns_RerunFromPromptRunID_Seed, @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @MJAIPromptRuns_RerunFromPromptRunID_Status, @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @MJAIPromptRuns_RerunFromPromptRunID_RunName, @MJAIPromptRuns_RerunFromPromptRunID_Comments, @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @MJAIPromptRuns_RerunFromPromptRunID_UserID, @MJAIPromptRuns_RerunFromPromptRunID_TokensThinking, @MJAIPromptRuns_RerunFromPromptRunID_TokensThinkingRollup

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_RerunFromPromptRunIDID, @PromptID = @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @ModelID = @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @VendorID = @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @AgentID = @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @ConfigurationID = @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @RunAt = @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @CompletedAt = @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_RerunFromPromptRunID_Messages, @Result = @MJAIPromptRuns_RerunFromPromptRunID_Result, @TokensUsed = @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @TotalCost = @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @Success = @MJAIPromptRuns_RerunFromPromptRunID_Success, @ErrorMessage = @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @ParentID = @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @RunType = @MJAIPromptRuns_RerunFromPromptRunID_RunType, @ExecutionOrder = @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @Cost = @MJAIPromptRuns_RerunFromPromptRunID_Cost, @CostCurrency = @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @TopP = @MJAIPromptRuns_RerunFromPromptRunID_TopP, @TopK = @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MinP = @MJAIPromptRuns_RerunFromPromptRunID_MinP, @FrequencyPenalty = @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @Seed = @MJAIPromptRuns_RerunFromPromptRunID_Seed, @StopSequences = @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @ResponseFormat = @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @LogProbs = @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @TopLogProbs = @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @RerunFromPromptRunID_Clear = 1, @RerunFromPromptRunID = @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @Status = @MJAIPromptRuns_RerunFromPromptRunID_Status, @Cancelled = @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @CancellationReason = @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @CacheKey = @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @JudgeID = @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @JudgeScore = @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @QueueTime = @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @PromptTime = @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @CompletionTime = @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @RunName = @MJAIPromptRuns_RerunFromPromptRunID_RunName, @Comments = @MJAIPromptRuns_RerunFromPromptRunID_Comments, @TestRunID = @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @UserID = @MJAIPromptRuns_RerunFromPromptRunID_UserID, @TokensThinking = @MJAIPromptRuns_RerunFromPromptRunID_TokensThinking, @TokensThinkingRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensThinkingRollup

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor INTO @MJAIPromptRuns_RerunFromPromptRunIDID, @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @MJAIPromptRuns_RerunFromPromptRunID_Messages, @MJAIPromptRuns_RerunFromPromptRunID_Result, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @MJAIPromptRuns_RerunFromPromptRunID_Success, @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @MJAIPromptRuns_RerunFromPromptRunID_RunType, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @MJAIPromptRuns_RerunFromPromptRunID_Cost, @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @MJAIPromptRuns_RerunFromPromptRunID_TopP, @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MJAIPromptRuns_RerunFromPromptRunID_MinP, @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @MJAIPromptRuns_RerunFromPromptRunID_Seed, @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @MJAIPromptRuns_RerunFromPromptRunID_Status, @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @MJAIPromptRuns_RerunFromPromptRunID_RunName, @MJAIPromptRuns_RerunFromPromptRunID_Comments, @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @MJAIPromptRuns_RerunFromPromptRunID_UserID, @MJAIPromptRuns_RerunFromPromptRunID_TokensThinking, @MJAIPromptRuns_RerunFromPromptRunID_TokensThinkingRollup
    END

    CLOSE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    
    -- Cascade update on AIResultCache using cursor to call spUpdateAIResultCache
    DECLARE @MJAIResultCache_PromptRunIDID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AIPromptID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AIModelID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_RunAt datetimeoffset
    DECLARE @MJAIResultCache_PromptRunID_PromptText nvarchar(MAX)
    DECLARE @MJAIResultCache_PromptRunID_ResultText nvarchar(MAX)
    DECLARE @MJAIResultCache_PromptRunID_Status nvarchar(50)
    DECLARE @MJAIResultCache_PromptRunID_ExpiredOn datetimeoffset
    DECLARE @MJAIResultCache_PromptRunID_VendorID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AgentID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_PromptEmbedding varbinary(MAX)
    DECLARE @MJAIResultCache_PromptRunID_PromptRunID uniqueidentifier
    DECLARE cascade_update_MJAIResultCache_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [AIPromptID], [AIModelID], [RunAt], [PromptText], [ResultText], [Status], [ExpiredOn], [VendorID], [AgentID], [ConfigurationID], [PromptEmbedding], [PromptRunID]
        FROM [${flyway:defaultSchema}].[AIResultCache]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJAIResultCache_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIResultCache_PromptRunID_cursor INTO @MJAIResultCache_PromptRunIDID, @MJAIResultCache_PromptRunID_AIPromptID, @MJAIResultCache_PromptRunID_AIModelID, @MJAIResultCache_PromptRunID_RunAt, @MJAIResultCache_PromptRunID_PromptText, @MJAIResultCache_PromptRunID_ResultText, @MJAIResultCache_PromptRunID_Status, @MJAIResultCache_PromptRunID_ExpiredOn, @MJAIResultCache_PromptRunID_VendorID, @MJAIResultCache_PromptRunID_AgentID, @MJAIResultCache_PromptRunID_ConfigurationID, @MJAIResultCache_PromptRunID_PromptEmbedding, @MJAIResultCache_PromptRunID_PromptRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIResultCache_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIResultCache] @ID = @MJAIResultCache_PromptRunIDID, @AIPromptID = @MJAIResultCache_PromptRunID_AIPromptID, @AIModelID = @MJAIResultCache_PromptRunID_AIModelID, @RunAt = @MJAIResultCache_PromptRunID_RunAt, @PromptText = @MJAIResultCache_PromptRunID_PromptText, @ResultText = @MJAIResultCache_PromptRunID_ResultText, @Status = @MJAIResultCache_PromptRunID_Status, @ExpiredOn = @MJAIResultCache_PromptRunID_ExpiredOn, @VendorID = @MJAIResultCache_PromptRunID_VendorID, @AgentID = @MJAIResultCache_PromptRunID_AgentID, @ConfigurationID = @MJAIResultCache_PromptRunID_ConfigurationID, @PromptEmbedding = @MJAIResultCache_PromptRunID_PromptEmbedding, @PromptRunID_Clear = 1, @PromptRunID = @MJAIResultCache_PromptRunID_PromptRunID

        FETCH NEXT FROM cascade_update_MJAIResultCache_PromptRunID_cursor INTO @MJAIResultCache_PromptRunIDID, @MJAIResultCache_PromptRunID_AIPromptID, @MJAIResultCache_PromptRunID_AIModelID, @MJAIResultCache_PromptRunID_RunAt, @MJAIResultCache_PromptRunID_PromptText, @MJAIResultCache_PromptRunID_ResultText, @MJAIResultCache_PromptRunID_Status, @MJAIResultCache_PromptRunID_ExpiredOn, @MJAIResultCache_PromptRunID_VendorID, @MJAIResultCache_PromptRunID_AgentID, @MJAIResultCache_PromptRunID_ConfigurationID, @MJAIResultCache_PromptRunID_PromptEmbedding, @MJAIResultCache_PromptRunID_PromptRunID
    END

    CLOSE cascade_update_MJAIResultCache_PromptRunID_cursor
    DEALLOCATE cascade_update_MJAIResultCache_PromptRunID_cursor
    
    -- Cascade update on AgentDecisionLog using cursor to call spUpdateAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_PromptRunIDID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_SessionRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_AgentRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_AgentRunStepID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_Step int
    DECLARE @MJAgentDecisionLogs_PromptRunID_Decision nvarchar(40)
    DECLARE @MJAgentDecisionLogs_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_ToolCalls nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_PayloadHash char(64)
    DECLARE @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash char(64)
    DECLARE @MJAgentDecisionLogs_PromptRunID_Rationale nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_Replay nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID uniqueidentifier
    DECLARE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [SessionRunID], [AgentRunID], [AgentRunStepID], [Step], [Decision], [PromptRunID], [ToolCalls], [PayloadHash], [ResultingPayloadHash], [Rationale], [Replay], [BuildApprovalRequestID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAgentDecisionLogs_PromptRunID_cursor INTO @MJAgentDecisionLogs_PromptRunIDID, @MJAgentDecisionLogs_PromptRunID_SessionRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @MJAgentDecisionLogs_PromptRunID_Step, @MJAgentDecisionLogs_PromptRunID_Decision, @MJAgentDecisionLogs_PromptRunID_PromptRunID, @MJAgentDecisionLogs_PromptRunID_ToolCalls, @MJAgentDecisionLogs_PromptRunID_PayloadHash, @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @MJAgentDecisionLogs_PromptRunID_Rationale, @MJAgentDecisionLogs_PromptRunID_Replay, @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAgentDecisionLogs_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAgentDecisionLog] @ID = @MJAgentDecisionLogs_PromptRunIDID, @SessionRunID = @MJAgentDecisionLogs_PromptRunID_SessionRunID, @AgentRunID = @MJAgentDecisionLogs_PromptRunID_AgentRunID, @AgentRunStepID = @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @Step = @MJAgentDecisionLogs_PromptRunID_Step, @Decision = @MJAgentDecisionLogs_PromptRunID_Decision, @PromptRunID_Clear = 1, @PromptRunID = @MJAgentDecisionLogs_PromptRunID_PromptRunID, @ToolCalls = @MJAgentDecisionLogs_PromptRunID_ToolCalls, @PayloadHash = @MJAgentDecisionLogs_PromptRunID_PayloadHash, @ResultingPayloadHash = @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @Rationale = @MJAgentDecisionLogs_PromptRunID_Rationale, @Replay = @MJAgentDecisionLogs_PromptRunID_Replay, @BuildApprovalRequestID = @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID

        FETCH NEXT FROM cascade_update_MJAgentDecisionLogs_PromptRunID_cursor INTO @MJAgentDecisionLogs_PromptRunIDID, @MJAgentDecisionLogs_PromptRunID_SessionRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @MJAgentDecisionLogs_PromptRunID_Step, @MJAgentDecisionLogs_PromptRunID_Decision, @MJAgentDecisionLogs_PromptRunID_PromptRunID, @MJAgentDecisionLogs_PromptRunID_ToolCalls, @MJAgentDecisionLogs_PromptRunID_PayloadHash, @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @MJAgentDecisionLogs_PromptRunID_Rationale, @MJAgentDecisionLogs_PromptRunID_Replay, @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID
    END

    CLOSE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    DEALLOCATE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    
    -- Cascade update on ContentItemTag using cursor to call spUpdateContentItemTag
    DECLARE @MJContentItemTags_AIPromptRunIDID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_ItemID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_Tag nvarchar(200)
    DECLARE @MJContentItemTags_AIPromptRunID_Weight numeric(5, 4)
    DECLARE @MJContentItemTags_AIPromptRunID_TagID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_Reasoning nvarchar(MAX)
    DECLARE cascade_update_MJContentItemTags_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [ItemID], [Tag], [Weight], [TagID], [AIPromptRunID], [Reasoning]
        FROM [${flyway:defaultSchema}].[ContentItemTag]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJContentItemTags_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJContentItemTags_AIPromptRunID_cursor INTO @MJContentItemTags_AIPromptRunIDID, @MJContentItemTags_AIPromptRunID_ItemID, @MJContentItemTags_AIPromptRunID_Tag, @MJContentItemTags_AIPromptRunID_Weight, @MJContentItemTags_AIPromptRunID_TagID, @MJContentItemTags_AIPromptRunID_AIPromptRunID, @MJContentItemTags_AIPromptRunID_Reasoning

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJContentItemTags_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateContentItemTag] @ID = @MJContentItemTags_AIPromptRunIDID, @ItemID = @MJContentItemTags_AIPromptRunID_ItemID, @Tag = @MJContentItemTags_AIPromptRunID_Tag, @Weight = @MJContentItemTags_AIPromptRunID_Weight, @TagID = @MJContentItemTags_AIPromptRunID_TagID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJContentItemTags_AIPromptRunID_AIPromptRunID, @Reasoning = @MJContentItemTags_AIPromptRunID_Reasoning

        FETCH NEXT FROM cascade_update_MJContentItemTags_AIPromptRunID_cursor INTO @MJContentItemTags_AIPromptRunIDID, @MJContentItemTags_AIPromptRunID_ItemID, @MJContentItemTags_AIPromptRunID_Tag, @MJContentItemTags_AIPromptRunID_Weight, @MJContentItemTags_AIPromptRunID_TagID, @MJContentItemTags_AIPromptRunID_AIPromptRunID, @MJContentItemTags_AIPromptRunID_Reasoning
    END

    CLOSE cascade_update_MJContentItemTags_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJContentItemTags_AIPromptRunID_cursor
    
    -- Cascade delete from ContentProcessRunPromptRun using cursor to call spDeleteContentProcessRunPromptRun
    DECLARE @MJContentProcessRunPromptRuns_AIPromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ContentProcessRunPromptRun]
        WHERE [AIPromptRunID] = @ID
    
    OPEN cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor INTO @MJContentProcessRunPromptRuns_AIPromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteContentProcessRunPromptRun] @ID = @MJContentProcessRunPromptRuns_AIPromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor INTO @MJContentProcessRunPromptRuns_AIPromptRunIDID
    END
    
    CLOSE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    DEALLOCATE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    
    -- Cascade delete from ConversationCompactionRun using cursor to call spDeleteConversationCompactionRun
    DECLARE @MJConversationCompactionRuns_PromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationCompactionRun]
        WHERE [PromptRunID] = @ID
    
    OPEN cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor INTO @MJConversationCompactionRuns_PromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationCompactionRun] @ID = @MJConversationCompactionRuns_PromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor INTO @MJConversationCompactionRuns_PromptRunIDID
    END
    
    CLOSE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    DEALLOCATE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    
    -- Cascade update on DuplicateRunDetailMatch using cursor to call spUpdateDuplicateRunDetailMatch
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunIDID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_Action nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap nvarchar(MAX)
    DECLARE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [DuplicateRunDetailID], [MatchSource], [MatchRecordID], [MatchProbability], [MatchedAt], [Action], [ApprovalStatus], [RecordMergeLogID], [MergeStatus], [MergedAt], [RecordMetadata], [AIAgentRunID], [AIPromptRunID], [LLMRecommendation], [LLMConfidence], [LLMReasoning], [LLMProposedSurvivorRecordID], [LLMProposedFieldMap]
        FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor INTO @MJDuplicateRunDetailMatches_AIPromptRunIDID, @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDuplicateRunDetailMatch] @ID = @MJDuplicateRunDetailMatches_AIPromptRunIDID, @DuplicateRunDetailID = @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MatchSource = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MatchRecordID = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MatchProbability = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MatchedAt = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @Action = @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @ApprovalStatus = @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @RecordMergeLogID = @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MergeStatus = @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MergedAt = @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @RecordMetadata = @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @AIAgentRunID = @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @LLMRecommendation = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @LLMConfidence = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @LLMReasoning = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @LLMProposedSurvivorRecordID = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @LLMProposedFieldMap = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap

        FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor INTO @MJDuplicateRunDetailMatches_AIPromptRunIDID, @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap
    END

    CLOSE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    
    -- Cascade update on FieldSuggestion using cursor to call spUpdateFieldSuggestion
    DECLARE @MJFieldSuggestions_AIPromptRunIDID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_SuggestedValue nvarchar(MAX)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Confidence decimal(5, 4)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Source nvarchar(20)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Outcome nvarchar(20)
    DECLARE @MJFieldSuggestions_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID nvarchar(450)
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef nvarchar(500)
    DECLARE @MJFieldSuggestions_AIPromptRunID_PreviousValue nvarchar(MAX)
    DECLARE @MJFieldSuggestions_AIPromptRunID_AppliedAt datetimeoffset
    DECLARE @MJFieldSuggestions_AIPromptRunID_AppliedByUserID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_UndoneAt datetimeoffset
    DECLARE @MJFieldSuggestions_AIPromptRunID_UndoneByUserID uniqueidentifier
    DECLARE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [SuggestedValue], [Confidence], [Source], [Outcome], [AIPromptRunID], [SuggestionGroupID], [EvidenceEntityID], [EvidenceRecordID], [EvidencePassageRef], [PreviousValue], [AppliedAt], [AppliedByUserID], [UndoneAt], [UndoneByUserID]
        FROM [${flyway:defaultSchema}].[FieldSuggestion]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJFieldSuggestions_AIPromptRunID_cursor INTO @MJFieldSuggestions_AIPromptRunIDID, @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @MJFieldSuggestions_AIPromptRunID_Confidence, @MJFieldSuggestions_AIPromptRunID_Source, @MJFieldSuggestions_AIPromptRunID_Outcome, @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @MJFieldSuggestions_AIPromptRunID_PreviousValue, @MJFieldSuggestions_AIPromptRunID_AppliedAt, @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @MJFieldSuggestions_AIPromptRunID_UndoneAt, @MJFieldSuggestions_AIPromptRunID_UndoneByUserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJFieldSuggestions_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateFieldSuggestion] @ID = @MJFieldSuggestions_AIPromptRunIDID, @SuggestedValue = @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @Confidence = @MJFieldSuggestions_AIPromptRunID_Confidence, @Source = @MJFieldSuggestions_AIPromptRunID_Source, @Outcome = @MJFieldSuggestions_AIPromptRunID_Outcome, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @SuggestionGroupID = @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @EvidenceEntityID = @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @EvidenceRecordID = @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @EvidencePassageRef = @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @PreviousValue = @MJFieldSuggestions_AIPromptRunID_PreviousValue, @AppliedAt = @MJFieldSuggestions_AIPromptRunID_AppliedAt, @AppliedByUserID = @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @UndoneAt = @MJFieldSuggestions_AIPromptRunID_UndoneAt, @UndoneByUserID = @MJFieldSuggestions_AIPromptRunID_UndoneByUserID

        FETCH NEXT FROM cascade_update_MJFieldSuggestions_AIPromptRunID_cursor INTO @MJFieldSuggestions_AIPromptRunIDID, @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @MJFieldSuggestions_AIPromptRunID_Confidence, @MJFieldSuggestions_AIPromptRunID_Source, @MJFieldSuggestions_AIPromptRunID_Outcome, @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @MJFieldSuggestions_AIPromptRunID_PreviousValue, @MJFieldSuggestions_AIPromptRunID_AppliedAt, @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @MJFieldSuggestions_AIPromptRunID_UndoneAt, @MJFieldSuggestions_AIPromptRunID_UndoneByUserID
    END

    CLOSE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    
    -- Cascade update on GraphContradictionSweepVerdict using cursor to call spUpdateGraphContradictionSweepVerdict
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunIDID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict nvarchar(20)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence decimal(5, 4)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt datetimeoffset
    DECLARE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [GraphID], [ConceptAID], [ConceptBID], [ConceptAFingerprint], [ConceptBFingerprint], [Verdict], [Confidence], [AIConfigurationID], [PromptRunID], [LastEvaluatedAt]
        FROM [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor INTO @MJGraphContradictionSweepVerdicts_PromptRunIDID, @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] @ID = @MJGraphContradictionSweepVerdicts_PromptRunIDID, @GraphID = @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @ConceptAID = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @ConceptBID = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @ConceptAFingerprint = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @ConceptBFingerprint = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @Verdict = @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @Confidence = @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @AIConfigurationID = @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @PromptRunID_Clear = 1, @PromptRunID = @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @LastEvaluatedAt = @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt

        FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor INTO @MJGraphContradictionSweepVerdicts_PromptRunIDID, @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt
    END

    CLOSE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    DEALLOCATE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    
    -- WARNING: GraphExtractionEvaluationItem has nullable FK to AIPromptRun but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
    
    -- Cascade update on NotetakerNote using cursor to call spUpdateNotetakerNote
    DECLARE @MJNotetakerNotes_AIPromptRunIDID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_TemplateID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_Kind nvarchar(30)
    DECLARE @MJNotetakerNotes_AIPromptRunID_Title nvarchar(255)
    DECLARE @MJNotetakerNotes_AIPromptRunID_MarkdownBody nvarchar(MAX)
    DECLARE @MJNotetakerNotes_AIPromptRunID_CitationsJSON nvarchar(MAX)
    DECLARE @MJNotetakerNotes_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_ArtifactID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_VersionNumber int
    DECLARE @MJNotetakerNotes_AIPromptRunID_IsCurrent bit
    DECLARE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [NotetakerSessionID], [TemplateID], [Kind], [Title], [MarkdownBody], [CitationsJSON], [AIPromptRunID], [ArtifactID], [VersionNumber], [IsCurrent]
        FROM [${flyway:defaultSchema}].[NotetakerNote]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJNotetakerNotes_AIPromptRunID_cursor INTO @MJNotetakerNotes_AIPromptRunIDID, @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @MJNotetakerNotes_AIPromptRunID_TemplateID, @MJNotetakerNotes_AIPromptRunID_Kind, @MJNotetakerNotes_AIPromptRunID_Title, @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @MJNotetakerNotes_AIPromptRunID_ArtifactID, @MJNotetakerNotes_AIPromptRunID_VersionNumber, @MJNotetakerNotes_AIPromptRunID_IsCurrent

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJNotetakerNotes_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateNotetakerNote] @ID = @MJNotetakerNotes_AIPromptRunIDID, @NotetakerSessionID = @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @TemplateID = @MJNotetakerNotes_AIPromptRunID_TemplateID, @Kind = @MJNotetakerNotes_AIPromptRunID_Kind, @Title = @MJNotetakerNotes_AIPromptRunID_Title, @MarkdownBody = @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @CitationsJSON = @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @ArtifactID = @MJNotetakerNotes_AIPromptRunID_ArtifactID, @VersionNumber = @MJNotetakerNotes_AIPromptRunID_VersionNumber, @IsCurrent = @MJNotetakerNotes_AIPromptRunID_IsCurrent

        FETCH NEXT FROM cascade_update_MJNotetakerNotes_AIPromptRunID_cursor INTO @MJNotetakerNotes_AIPromptRunIDID, @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @MJNotetakerNotes_AIPromptRunID_TemplateID, @MJNotetakerNotes_AIPromptRunID_Kind, @MJNotetakerNotes_AIPromptRunID_Title, @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @MJNotetakerNotes_AIPromptRunID_ArtifactID, @MJNotetakerNotes_AIPromptRunID_VersionNumber, @MJNotetakerNotes_AIPromptRunID_IsCurrent
    END

    CLOSE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    
    -- Cascade update on RubricEvaluation using cursor to call spUpdateRubricEvaluation
    DECLARE @MJRubricEvaluations_AIPromptRunIDID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_RubricVersionID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubjectEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubjectRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ContextEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_ContextRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorType nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorName nvarchar(255)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Status nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubmittedAt datetimeoffset
    DECLARE @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_NormalizedScore decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Passed bit
    DECLARE @MJRubricEvaluations_AIPromptRunID_Outcome nvarchar(30)
    DECLARE @MJRubricEvaluations_AIPromptRunID_BandID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_GateFailed bit
    DECLARE @MJRubricEvaluations_AIPromptRunID_Completeness decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_Confidence decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Narrative nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Metadata nvarchar(MAX)
    DECLARE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [ContextEntityID], [ContextRecordID], [EvaluatorType], [EvaluatorUserID], [AIPromptRunID], [AIAgentRunID], [EvaluatorName], [Status], [SupersedesEvaluationID], [SubmittedAt], [PassThresholdApplied], [NormalizedScore], [Passed], [Outcome], [BandID], [GateFailed], [Completeness], [ScoredCriteriaCount], [ApplicableCriteriaCount], [TotalCriteriaCount], [Confidence], [Narrative], [ErrorMessage], [ScoringEngineVersion], [Metadata]
        FROM [${flyway:defaultSchema}].[RubricEvaluation]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIPromptRunID_cursor INTO @MJRubricEvaluations_AIPromptRunIDID, @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @MJRubricEvaluations_AIPromptRunID_Status, @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @MJRubricEvaluations_AIPromptRunID_Passed, @MJRubricEvaluations_AIPromptRunID_Outcome, @MJRubricEvaluations_AIPromptRunID_BandID, @MJRubricEvaluations_AIPromptRunID_GateFailed, @MJRubricEvaluations_AIPromptRunID_Completeness, @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @MJRubricEvaluations_AIPromptRunID_Confidence, @MJRubricEvaluations_AIPromptRunID_Narrative, @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @MJRubricEvaluations_AIPromptRunID_Metadata

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRubricEvaluations_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRubricEvaluation] @ID = @MJRubricEvaluations_AIPromptRunIDID, @RubricVersionID = @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @SubjectEntityID = @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @SubjectRecordID = @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @ContextEntityID = @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @ContextRecordID = @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @EvaluatorType = @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @EvaluatorUserID = @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @AIAgentRunID = @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @EvaluatorName = @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @Status = @MJRubricEvaluations_AIPromptRunID_Status, @SupersedesEvaluationID = @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @SubmittedAt = @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @PassThresholdApplied = @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @NormalizedScore = @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @Passed = @MJRubricEvaluations_AIPromptRunID_Passed, @Outcome = @MJRubricEvaluations_AIPromptRunID_Outcome, @BandID = @MJRubricEvaluations_AIPromptRunID_BandID, @GateFailed = @MJRubricEvaluations_AIPromptRunID_GateFailed, @Completeness = @MJRubricEvaluations_AIPromptRunID_Completeness, @ScoredCriteriaCount = @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @ApplicableCriteriaCount = @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @TotalCriteriaCount = @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @Confidence = @MJRubricEvaluations_AIPromptRunID_Confidence, @Narrative = @MJRubricEvaluations_AIPromptRunID_Narrative, @ErrorMessage = @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @ScoringEngineVersion = @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @Metadata = @MJRubricEvaluations_AIPromptRunID_Metadata

        FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIPromptRunID_cursor INTO @MJRubricEvaluations_AIPromptRunIDID, @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @MJRubricEvaluations_AIPromptRunID_Status, @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @MJRubricEvaluations_AIPromptRunID_Passed, @MJRubricEvaluations_AIPromptRunID_Outcome, @MJRubricEvaluations_AIPromptRunID_BandID, @MJRubricEvaluations_AIPromptRunID_GateFailed, @MJRubricEvaluations_AIPromptRunID_Completeness, @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @MJRubricEvaluations_AIPromptRunID_Confidence, @MJRubricEvaluations_AIPromptRunID_Narrative, @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @MJRubricEvaluations_AIPromptRunID_Metadata
    END

    CLOSE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    
    -- Cascade delete from SplitTestRunObservation using cursor to call spDeleteSplitTestRunObservation
    DECLARE @MJSplitTestRunObservations_PromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[SplitTestRunObservation]
        WHERE [PromptRunID] = @ID
    
    OPEN cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor INTO @MJSplitTestRunObservations_PromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteSplitTestRunObservation] @ID = @MJSplitTestRunObservations_PromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor INTO @MJSplitTestRunObservations_PromptRunIDID
    END
    
    CLOSE cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor
    DEALLOCATE cascade_delete_MJSplitTestRunObservations_PromptRunID_cursor
    
    -- Cascade update on SplitTestRunScore using cursor to call spUpdateSplitTestRunScore
    DECLARE @MJSplitTestRunScores_JudgePromptRunIDID uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ObservationID uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_SplitTestGoalID uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ScorerHash nvarchar(64)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_Status nvarchar(24)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ClaimToken uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ClaimedAt datetimeoffset
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_Passed bit
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_Score decimal(19, 8)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_RawValue decimal(28, 10)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_RubricEvaluationID uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_JudgePromptRunID uniqueidentifier
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_JudgeCostUSD decimal(19, 8)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_AttemptCount int
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ScoredAt datetimeoffset
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_Configuration nvarchar(MAX)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_Details nvarchar(MAX)
    DECLARE @MJSplitTestRunScores_JudgePromptRunID_ErrorCode nvarchar(100)
    DECLARE cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor CURSOR FOR
        SELECT [ID], [ObservationID], [SplitTestGoalID], [ScorerHash], [Status], [ClaimToken], [ClaimedAt], [Passed], [Score], [RawValue], [RubricEvaluationID], [JudgePromptRunID], [JudgeCostUSD], [AttemptCount], [ScoredAt], [Configuration], [Details], [ErrorCode]
        FROM [${flyway:defaultSchema}].[SplitTestRunScore]
        WHERE [JudgePromptRunID] = @ID

    OPEN cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor INTO @MJSplitTestRunScores_JudgePromptRunIDID, @MJSplitTestRunScores_JudgePromptRunID_ObservationID, @MJSplitTestRunScores_JudgePromptRunID_SplitTestGoalID, @MJSplitTestRunScores_JudgePromptRunID_ScorerHash, @MJSplitTestRunScores_JudgePromptRunID_Status, @MJSplitTestRunScores_JudgePromptRunID_ClaimToken, @MJSplitTestRunScores_JudgePromptRunID_ClaimedAt, @MJSplitTestRunScores_JudgePromptRunID_Passed, @MJSplitTestRunScores_JudgePromptRunID_Score, @MJSplitTestRunScores_JudgePromptRunID_RawValue, @MJSplitTestRunScores_JudgePromptRunID_RubricEvaluationID, @MJSplitTestRunScores_JudgePromptRunID_JudgePromptRunID, @MJSplitTestRunScores_JudgePromptRunID_JudgeCostUSD, @MJSplitTestRunScores_JudgePromptRunID_AttemptCount, @MJSplitTestRunScores_JudgePromptRunID_ScoredAt, @MJSplitTestRunScores_JudgePromptRunID_Configuration, @MJSplitTestRunScores_JudgePromptRunID_Details, @MJSplitTestRunScores_JudgePromptRunID_ErrorCode

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJSplitTestRunScores_JudgePromptRunID_JudgePromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateSplitTestRunScore] @ID = @MJSplitTestRunScores_JudgePromptRunIDID, @ObservationID = @MJSplitTestRunScores_JudgePromptRunID_ObservationID, @SplitTestGoalID = @MJSplitTestRunScores_JudgePromptRunID_SplitTestGoalID, @ScorerHash = @MJSplitTestRunScores_JudgePromptRunID_ScorerHash, @Status = @MJSplitTestRunScores_JudgePromptRunID_Status, @ClaimToken = @MJSplitTestRunScores_JudgePromptRunID_ClaimToken, @ClaimedAt = @MJSplitTestRunScores_JudgePromptRunID_ClaimedAt, @Passed = @MJSplitTestRunScores_JudgePromptRunID_Passed, @Score = @MJSplitTestRunScores_JudgePromptRunID_Score, @RawValue = @MJSplitTestRunScores_JudgePromptRunID_RawValue, @RubricEvaluationID = @MJSplitTestRunScores_JudgePromptRunID_RubricEvaluationID, @JudgePromptRunID_Clear = 1, @JudgePromptRunID = @MJSplitTestRunScores_JudgePromptRunID_JudgePromptRunID, @JudgeCostUSD = @MJSplitTestRunScores_JudgePromptRunID_JudgeCostUSD, @AttemptCount = @MJSplitTestRunScores_JudgePromptRunID_AttemptCount, @ScoredAt = @MJSplitTestRunScores_JudgePromptRunID_ScoredAt, @Configuration = @MJSplitTestRunScores_JudgePromptRunID_Configuration, @Details = @MJSplitTestRunScores_JudgePromptRunID_Details, @ErrorCode = @MJSplitTestRunScores_JudgePromptRunID_ErrorCode

        FETCH NEXT FROM cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor INTO @MJSplitTestRunScores_JudgePromptRunIDID, @MJSplitTestRunScores_JudgePromptRunID_ObservationID, @MJSplitTestRunScores_JudgePromptRunID_SplitTestGoalID, @MJSplitTestRunScores_JudgePromptRunID_ScorerHash, @MJSplitTestRunScores_JudgePromptRunID_Status, @MJSplitTestRunScores_JudgePromptRunID_ClaimToken, @MJSplitTestRunScores_JudgePromptRunID_ClaimedAt, @MJSplitTestRunScores_JudgePromptRunID_Passed, @MJSplitTestRunScores_JudgePromptRunID_Score, @MJSplitTestRunScores_JudgePromptRunID_RawValue, @MJSplitTestRunScores_JudgePromptRunID_RubricEvaluationID, @MJSplitTestRunScores_JudgePromptRunID_JudgePromptRunID, @MJSplitTestRunScores_JudgePromptRunID_JudgeCostUSD, @MJSplitTestRunScores_JudgePromptRunID_AttemptCount, @MJSplitTestRunScores_JudgePromptRunID_ScoredAt, @MJSplitTestRunScores_JudgePromptRunID_Configuration, @MJSplitTestRunScores_JudgePromptRunID_Details, @MJSplitTestRunScores_JudgePromptRunID_ErrorCode
    END

    CLOSE cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor
    DEALLOCATE cascade_update_MJSplitTestRunScores_JudgePromptRunID_cursor
    
    -- Cascade update on TranscriptionRun using cursor to call spUpdateTranscriptionRun
    DECLARE @MJTranscriptionRuns_AIPromptRunIDID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_TranscriptID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_RunNumber int
    DECLARE @MJTranscriptionRuns_AIPromptRunID_RunKind nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ProviderName nvarchar(100)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_AIModelID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod nvarchar(40)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_Status nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_StartedAt datetimeoffset
    DECLARE @MJTranscriptionRuns_AIPromptRunID_CompletedAt datetimeoffset
    DECLARE @MJTranscriptionRuns_AIPromptRunID_SegmentCount int
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON nvarchar(MAX)
    DECLARE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [TranscriptID], [RunNumber], [RunKind], [ExecutionLocation], [ProviderName], [AIModelID], [AIPromptRunID], [DiarizationMethod], [Status], [StartedAt], [CompletedAt], [SegmentCount], [ErrorMessage], [ConfigurationJSON]
        FROM [${flyway:defaultSchema}].[TranscriptionRun]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor INTO @MJTranscriptionRuns_AIPromptRunIDID, @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @MJTranscriptionRuns_AIPromptRunID_RunNumber, @MJTranscriptionRuns_AIPromptRunID_RunKind, @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @MJTranscriptionRuns_AIPromptRunID_ProviderName, @MJTranscriptionRuns_AIPromptRunID_AIModelID, @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @MJTranscriptionRuns_AIPromptRunID_Status, @MJTranscriptionRuns_AIPromptRunID_StartedAt, @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTranscriptionRun] @ID = @MJTranscriptionRuns_AIPromptRunIDID, @TranscriptID = @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @RunNumber = @MJTranscriptionRuns_AIPromptRunID_RunNumber, @RunKind = @MJTranscriptionRuns_AIPromptRunID_RunKind, @ExecutionLocation = @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @ProviderName = @MJTranscriptionRuns_AIPromptRunID_ProviderName, @AIModelID = @MJTranscriptionRuns_AIPromptRunID_AIModelID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @DiarizationMethod = @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @Status = @MJTranscriptionRuns_AIPromptRunID_Status, @StartedAt = @MJTranscriptionRuns_AIPromptRunID_StartedAt, @CompletedAt = @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @SegmentCount = @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @ErrorMessage = @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @ConfigurationJSON = @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON

        FETCH NEXT FROM cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor INTO @MJTranscriptionRuns_AIPromptRunIDID, @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @MJTranscriptionRuns_AIPromptRunID_RunNumber, @MJTranscriptionRuns_AIPromptRunID_RunKind, @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @MJTranscriptionRuns_AIPromptRunID_ProviderName, @MJTranscriptionRuns_AIPromptRunID_AIModelID, @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @MJTranscriptionRuns_AIPromptRunID_Status, @MJTranscriptionRuns_AIPromptRunID_StartedAt, @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON
    END

    CLOSE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    
    -- Cascade update on UserRoutineRun using cursor to call spUpdateUserRoutineRun
    DECLARE @MJUserRoutineRuns_PromptRunIDID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_RoutineID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_StartedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_PromptRunID_CompletedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_PromptRunID_Status nvarchar(20)
    DECLARE @MJUserRoutineRuns_PromptRunID_AgentRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_ResultSummary nvarchar(MAX)
    DECLARE @MJUserRoutineRuns_PromptRunID_ResultHash nvarchar(100)
    DECLARE @MJUserRoutineRuns_PromptRunID_NotificationSent bit
    DECLARE @MJUserRoutineRuns_PromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE cascade_update_MJUserRoutineRuns_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [RoutineID], [StartedAt], [CompletedAt], [Status], [AgentRunID], [PromptRunID], [ActionExecutionLogID], [ResultSummary], [ResultHash], [NotificationSent], [ErrorMessage]
        FROM [${flyway:defaultSchema}].[UserRoutineRun]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutineRuns_PromptRunID_cursor INTO @MJUserRoutineRuns_PromptRunIDID, @MJUserRoutineRuns_PromptRunID_RoutineID, @MJUserRoutineRuns_PromptRunID_StartedAt, @MJUserRoutineRuns_PromptRunID_CompletedAt, @MJUserRoutineRuns_PromptRunID_Status, @MJUserRoutineRuns_PromptRunID_AgentRunID, @MJUserRoutineRuns_PromptRunID_PromptRunID, @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @MJUserRoutineRuns_PromptRunID_ResultSummary, @MJUserRoutineRuns_PromptRunID_ResultHash, @MJUserRoutineRuns_PromptRunID_NotificationSent, @MJUserRoutineRuns_PromptRunID_ErrorMessage

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutineRuns_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutineRun] @ID = @MJUserRoutineRuns_PromptRunIDID, @RoutineID = @MJUserRoutineRuns_PromptRunID_RoutineID, @StartedAt = @MJUserRoutineRuns_PromptRunID_StartedAt, @CompletedAt = @MJUserRoutineRuns_PromptRunID_CompletedAt, @Status = @MJUserRoutineRuns_PromptRunID_Status, @AgentRunID = @MJUserRoutineRuns_PromptRunID_AgentRunID, @PromptRunID_Clear = 1, @PromptRunID = @MJUserRoutineRuns_PromptRunID_PromptRunID, @ActionExecutionLogID = @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @ResultSummary = @MJUserRoutineRuns_PromptRunID_ResultSummary, @ResultHash = @MJUserRoutineRuns_PromptRunID_ResultHash, @NotificationSent = @MJUserRoutineRuns_PromptRunID_NotificationSent, @ErrorMessage = @MJUserRoutineRuns_PromptRunID_ErrorMessage

        FETCH NEXT FROM cascade_update_MJUserRoutineRuns_PromptRunID_cursor INTO @MJUserRoutineRuns_PromptRunIDID, @MJUserRoutineRuns_PromptRunID_RoutineID, @MJUserRoutineRuns_PromptRunID_StartedAt, @MJUserRoutineRuns_PromptRunID_CompletedAt, @MJUserRoutineRuns_PromptRunID_Status, @MJUserRoutineRuns_PromptRunID_AgentRunID, @MJUserRoutineRuns_PromptRunID_PromptRunID, @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @MJUserRoutineRuns_PromptRunID_ResultSummary, @MJUserRoutineRuns_PromptRunID_ResultHash, @MJUserRoutineRuns_PromptRunID_NotificationSent, @MJUserRoutineRuns_PromptRunID_ErrorMessage
    END

    CLOSE cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    DEALLOCATE cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIPromptRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: AI Prompt Runs */;

/* SQL text to insert 9 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '951cd530-4726-4454-b593-499ec40d24f5' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTest')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '951cd530-4726-4454-b593-499ec40d24f5',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTest',
            'Split Test',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '75482d0f-ee4b-4f12-8d88-c38992c9cc8a' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTestVariant')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '75482d0f-ee4b-4f12-8d88-c38992c9cc8a',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTestVariant',
            'Split Test Variant',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f33e05f1-8eb4-4158-9829-333b854938cc' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'User')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f33e05f1-8eb4-4158-9829-333b854938cc',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'User',
            'User',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0557cfaa-55ba-4734-aa7a-4cc1dfe04ce7' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Company')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0557cfaa-55ba-4734-aa7a-4cc1dfe04ce7',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Company',
            'Company',
            NULL,
            'nvarchar',
            100,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eeb6f139-a964-4d56-b2e1-29dcf54e463a' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Conversation')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'eeb6f139-a964-4d56-b2e1-29dcf54e463a',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Conversation',
            'Conversation',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '198102e7-3488-464d-a39a-3f9766b06c40' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'AgentRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '198102e7-3488-464d-a39a-3f9766b06c40',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'AgentRun',
            'Agent Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '35fbfebb-08cc-4a3f-913f-57b74529ea4d' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'PromptRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '35fbfebb-08cc-4a3f-913f-57b74529ea4d',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'PromptRun',
            'Prompt Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '88c9ceae-f40c-46a0-a39c-c3ab2fbd4bea' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'SplitTestGoal')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '88c9ceae-f40c-46a0-a39c-c3ab2fbd4bea',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'SplitTestGoal',
            'Split Test Goal',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd728f467-5816-401b-b02c-70b484c35484' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'JudgePromptRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd728f467-5816-401b-b02c-70b484c35484',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'JudgePromptRun',
            'Judge Prompt Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

/* SQL text to sync entity indexes (19 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8637b957-3fd6-4918-b370-cc8e204a6d45', '0766A4B0-6258-49EC-8BBD-314DA15C5AE2', 'IDX_AUTO_MJ_FKEY_CommunicationEndpoint_OwnerPrincipalRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '0766A4B0-6258-49EC-8BBD-314DA15C5AE2' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_CommunicationEndpoint_OwnerPrincipalRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c67c9800-e3e8-400c-82ee-84e49f7c6b8f', ei.[ID], 'D64F7518-C977-44A0-989A-25BE5CFBE63A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '0766A4B0-6258-49EC-8BBD-314DA15C5AE2' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_CommunicationEndpoint_OwnerPrincipalRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8d5f9880-dd41-43f6-9244-6076252c6f4b', '1A487757-9198-4346-85CE-8A5374E82FE9', 'IDX_AUTO_MJ_FKEY_Graph_ScopeRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A487757-9198-4346-85CE-8A5374E82FE9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Graph_ScopeRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8deeabcb-d688-40fc-aafe-4417c1db0c25', ei.[ID], '5B9A14ED-D653-42F8-A939-81F8E9FBF4B4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A487757-9198-4346-85CE-8A5374E82FE9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Graph_ScopeRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '49bfb710-318f-4895-816c-a3c231ca5617', '41075BA5-738E-4D08-B910-CBDF6F97CE2A', 'IDX_AUTO_MJ_FKEY_EngagementEvent_PrincipalRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41075BA5-738E-4D08-B910-CBDF6F97CE2A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_EngagementEvent_PrincipalRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'af23d6d1-ce33-46ae-8d6f-e5fafe6f5db4', ei.[ID], '6CE34DC4-0865-46B5-B1CC-05C3665E6698', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41075BA5-738E-4D08-B910-CBDF6F97CE2A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_EngagementEvent_PrincipalRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '093a457f-e684-46c3-9ae4-7d970ca8d1d0', '41075BA5-738E-4D08-B910-CBDF6F97CE2A', 'IDX_AUTO_MJ_FKEY_EngagementEvent_SourceRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '41075BA5-738E-4D08-B910-CBDF6F97CE2A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_EngagementEvent_SourceRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '957e888d-f3b6-4ffa-814f-901105af8b16', ei.[ID], '04A0FDB3-6376-45AF-A3C9-9D26DD645C08', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '41075BA5-738E-4D08-B910-CBDF6F97CE2A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_EngagementEvent_SourceRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '335ef523-79e0-47f4-84e1-37ff1ad3d67b', '58B14D7D-02DF-4D41-939A-71B40E44C4A1', 'IDX_AUTO_MJ_FKEY_Visitor_PrincipalRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '58B14D7D-02DF-4D41-939A-71B40E44C4A1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Visitor_PrincipalRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'df38c363-c3ef-43f4-b800-054da632c4f8', ei.[ID], 'E57CA092-158A-4505-A532-4B21689A0147', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '58B14D7D-02DF-4D41-939A-71B40E44C4A1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Visitor_PrincipalRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6098323a-963c-43fe-97a2-ce9efe8939a0', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '29c7de4d-504d-4ee1-9354-e429aa0f0f8d', ei.[ID], '7FC7EB2E-AE77-48AB-9B18-ADC53163969C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9c1b0243-f14d-409e-a311-47f5d8f2379f', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5b56ee32-ab72-4362-b370-f435c75ef7a8', ei.[ID], '057266C7-CB19-4C29-A46B-1FB1EA72C8EE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2449426a-9b31-4e4b-bd92-001b16423d63', '7E471FA8-297C-458B-BC32-59D401BB2207', 'IDX_AUTO_MJ_FKEY_WorkflowEnrollment_SubjectRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '7E471FA8-297C-458B-BC32-59D401BB2207' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_WorkflowEnrollment_SubjectRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '147e85e8-ba8f-4d56-96d3-2a692e3837cc', ei.[ID], '6F397560-A4C4-43D5-9E86-D27290D9B10E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '7E471FA8-297C-458B-BC32-59D401BB2207' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_WorkflowEnrollment_SubjectRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '24eca132-c960-408e-84c3-a26df7371701', '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A', 'IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4f01ed19-de48-427b-ad8c-600d3a127e2d', ei.[ID], '63424794-AB8C-4A94-867B-1663E53B0962', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'dffab10d-d0b2-4c4e-9d25-746bb77968e8', '945FDCF0-0977-47F9-975C-9FC0C76A709E', 'IDX_AUTO_MJ_FKEY_Brand_RecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '945FDCF0-0977-47F9-975C-9FC0C76A709E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Brand_RecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '457cda34-bd7f-47b4-9935-b37f4ec4afe9', ei.[ID], 'D764ACD8-C179-4852-ABB8-D1841F51628E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '945FDCF0-0977-47F9-975C-9FC0C76A709E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Brand_RecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '259d264d-68ed-4bd0-8375-657a8ff6cc9f', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b061e1c6-adfb-462d-8a97-299a87f742cf', ei.[ID], '5003F572-6978-4004-8B1E-D16D3A4E11B2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '08b1220d-ba56-48e6-998c-2df81acd2cf3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'aa957496-1c49-4b15-a7b7-2054d8fa2e3f', ei.[ID], '72CA8756-D9D8-48CE-901D-2705364329FF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5f952ecd-52d1-43b0-b85f-8862a00133f3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '31f04813-6dd7-4c63-9923-478436b35112', ei.[ID], 'AFA1896E-0BCC-4E96-9289-FD2A5B6A4E85', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8e6c16b7-ca87-4e48-8dfc-4d95bc327033', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '57f74593-f53f-43cf-b04a-054ceb55d110', ei.[ID], '3E6D470C-60B1-47A7-A163-217B079FE0AE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd5a945c8-a13b-4c41-9768-8da20128a62a', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'de190f31-52a4-4240-bf32-a5e2d0ad0af8', ei.[ID], '6334C546-CC2E-47AF-BF4D-9EA5648264E9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '3a1381fc-27fc-4cd6-a64d-d5247d3a6681', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '120c110c-078d-4970-a17a-747fcce0eb66', ei.[ID], '130F98C1-4025-4DCA-97BF-F0949DD0A76B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd850ee14-8ca2-4ef5-83a1-220960899d8f', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6c0f89b7-7681-4aa4-9ddb-b9fd032e511e', ei.[ID], '28AFAEF7-3BBA-4DD6-8F47-596BC1EDB3D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4e423758-3984-49f2-b308-28e87c828e9c', 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3', 'IDX_AUTO_MJ_FKEY_SplitTestAssignment_RecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestAssignment_RecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a5078892-c672-462d-b6d4-17971abd9299', ei.[ID], 'ED864B2A-6B89-4057-9442-BD52E2F21FA1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EB7B7D64-8329-46F0-BB27-85B7E30C88E3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestAssignment_RecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9fc5815b-2b5a-4299-811c-9a3265fe47e6', 'F9A0D516-797D-493A-9B77-8CAA85ED8306', 'IDX_AUTO_MJ_FKEY_SplitTest_OwnerRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F9A0D516-797D-493A-9B77-8CAA85ED8306' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTest_OwnerRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0c4e1c38-2824-4d63-8418-547093e63357', ei.[ID], 'E5905442-DC03-4616-883C-32FB1132A9DE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F9A0D516-797D-493A-9B77-8CAA85ED8306' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTest_OwnerRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync entity indexes (54 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '950f3489-57d2-4516-9f2c-cb61907e8419', '12248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_ConversationDetail_ConversationID_UserRating', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '12248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_ConversationDetail_ConversationID_UserRating');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6492d700-ec43-4f3e-b50f-cc0a29b9a458', ei.[ID], '0C4E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '12248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_ConversationDetail_ConversationID_UserRating' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bcb08af8-b57b-4edd-bb5f-3d2d90303bcb', ei.[ID], 'ACAB0610-A4EA-433B-A39A-C2D6EFB46F59', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '12248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_ConversationDetail_ConversationID_UserRating' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ddd97305-1e03-466c-85e7-7bb0b4e36851', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '07334d4d-1ddc-461b-ba04-e5b957b34380', ei.[ID], '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a70ada83-90c8-4f20-87ab-e1b12212d5cf', ei.[ID], '20C01A00-CB6E-445A-B767-33AA48473641', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '352778f0-cbe3-4903-b261-3bc685383ffb', ei.[ID], 'EB07B3D0-FF8B-43AD-A612-01340C796652', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5d2b7e42-3ec2-4c8d-b405-a99723a6f461', ei.[ID], '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4c06d855-34fc-42fb-8b97-38223a838d6c', ei.[ID], '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '02c0385b-c321-41c2-94ea-10107ea1ee54', ei.[ID], 'AD2A591E-0B24-494E-BED3-752C84126D13', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '58e5197a-d84e-4954-b370-7df1ec4be0fa', ei.[ID], '34120559-280E-43A9-9BD5-63959C192B31', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '54b74bd7-36bb-414d-a532-a9012baa6b28', ei.[ID], '8E462B25-1DAD-4D39-A450-7CCEA688C75D', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2c38f404-8ebf-4f9a-ab8f-149d54953006', ei.[ID], '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_RecordingFileID_TypeID_AnchorTyp_037e344e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e5bc8bba-b999-47db-a874-7cd389919235', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '78aa49d3-6574-4c55-8a0b-a1c4b56d639c', ei.[ID], '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '21e6e730-b7d1-403c-80eb-73f3f56850f1', ei.[ID], '20C01A00-CB6E-445A-B767-33AA48473641', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2a15b3c8-50e4-45b4-8929-7ab97fef3cb5', ei.[ID], 'EB07B3D0-FF8B-43AD-A612-01340C796652', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd85393cb-c492-4ea9-a8d0-665ce884a9ab', ei.[ID], '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '63159914-5124-4949-82f3-3b672d0794ad', ei.[ID], '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '81b2ea1c-99fa-4346-ad2e-b03834ae0208', ei.[ID], '34120559-280E-43A9-9BD5-63959C192B31', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9f203212-9cff-49a9-b457-7ece945fed71', ei.[ID], '8E462B25-1DAD-4D39-A450-7CCEA688C75D', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9fcaa743-e4eb-4347-9d32-908caa88b625', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '269fd408-6afb-481c-8820-c7e338e89ca1', ei.[ID], '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd71e17dc-5f56-46bb-b837-572faad1a46d', ei.[ID], '20C01A00-CB6E-445A-B767-33AA48473641', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '70071bd6-a719-473d-8a6f-20f853e0a55f', ei.[ID], 'EB07B3D0-FF8B-43AD-A612-01340C796652', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '61f1e584-35cf-47bf-8cdd-3360020a0130', ei.[ID], '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '360f561c-2b7b-4fcd-972c-b52a06e2b350', ei.[ID], '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e3c7f6ec-888f-4afc-9695-785cf414c3e3', ei.[ID], '34120559-280E-43A9-9BD5-63959C192B31', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e3c35d13-97e3-47d7-9104-8605c70aa2c6', ei.[ID], '8E462B25-1DAD-4D39-A450-7CCEA688C75D', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4e14dabb-53fc-45b6-8f2a-fa4239efcf03', ei.[ID], '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_LinkedEntityID_LinkedRecordUUID_ProjectID_UserID_ParentID_TypeID_AnchorType___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '80758625-30af-4e87-b955-f0c54dcef290', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_ParentID___mj_DeletedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_ParentID___mj_DeletedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2530883a-3010-4e8e-a7af-dfd342f90a68', ei.[ID], '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_ParentID___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bb4f06d9-7533-4ec1-a1a8-9762bacce8db', ei.[ID], '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_ParentID___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1ca9c82a-a7c4-4602-bad6-6a3f8fdbaed7', '13248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Conversation_UserID___mj_DeletedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Conversation_UserID___mj_DeletedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '72061ffa-5659-445d-9a04-46af222c5cff', ei.[ID], '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0d907ba3-9068-4e1a-8a60-78a86bdedcab', ei.[ID], '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Conversation_UserID___mj_DeletedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '76c095fe-da97-48ff-bc87-faa537a5662a', '17198778-E25A-4457-80AF-9E8C4961DC29', 'IDX_RLS_AIAgentSession_RecordingFileID_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '17198778-E25A-4457-80AF-9E8C4961DC29' AND existing.[Name] = 'IDX_RLS_AIAgentSession_RecordingFileID_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e7d85ae8-886d-4859-b947-fe8cdc55e0b1', ei.[ID], '7C11B8A8-15C9-4EA0-B6DF-150CC2D2436F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '17198778-E25A-4457-80AF-9E8C4961DC29' AND ei.[Name] = 'IDX_RLS_AIAgentSession_RecordingFileID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1b52b59b-f9d0-4d35-8781-7a096bd99b3b', ei.[ID], '751AE972-9B9A-4795-A632-C86E51B13FED', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '17198778-E25A-4457-80AF-9E8C4961DC29' AND ei.[Name] = 'IDX_RLS_AIAgentSession_RecordingFileID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9a66bb93-6cbb-4fe8-8a28-337c5172020e', '228FF492-57AD-4097-922F-50441FD19BA0', 'IDX_RLS_AIPromptRunMedia_FileID_PromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '228FF492-57AD-4097-922F-50441FD19BA0' AND existing.[Name] = 'IDX_RLS_AIPromptRunMedia_FileID_PromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8d9f21a7-51fb-457a-a490-b1436bddaa26', ei.[ID], '8FD697E8-4F1A-4DBE-B17E-6D099FE654FA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '228FF492-57AD-4097-922F-50441FD19BA0' AND ei.[Name] = 'IDX_RLS_AIPromptRunMedia_FileID_PromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3bfcafc6-3ffc-48b1-a0ac-b45dc214fb63', ei.[ID], '7B716E53-951C-44F5-A688-225FC0F04B75', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '228FF492-57AD-4097-922F-50441FD19BA0' AND ei.[Name] = 'IDX_RLS_AIPromptRunMedia_FileID_PromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ab43fe7a-9e0f-4619-999b-a785b9427cd6', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2da1e40d-7542-46cd-8339-b2db25edebc9', ei.[ID], '86FC615C-2CED-4434-89DA-21EC19E0BFE4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e5265018-9cf4-42dd-afee-10de438bdc84', ei.[ID], '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0b3c72f3-c85f-4ecf-9c7d-e271e07b7ede', ei.[ID], 'E65F3770-26C2-4E11-BBAF-902F4C6E31FD', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8d0fa3c9-bdf5-4413-8290-0c767eb9a283', ei.[ID], '22B04837-EBE1-4227-9EA7-4AB1C51DB696', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '30f74eed-e05a-4ba2-8a13-11e2662dd4a6', ei.[ID], '9CB0C499-A21A-459B-B171-76377821DE30', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_DescendantUUID_EntityID_AncestorUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4e17fa31-96c8-4a51-8a81-5ddc411ee17c', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'eb0972f3-d20d-4e70-afc1-960bc0616359', ei.[ID], '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '53ae8e40-2c6a-4434-bc32-7e2fb99247cc', ei.[ID], 'E65F3770-26C2-4E11-BBAF-902F4C6E31FD', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fedc8cca-5c11-4efc-907e-70489ae064e8', ei.[ID], '86FC615C-2CED-4434-89DA-21EC19E0BFE4', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '69876872-e6bf-47eb-888a-e318c7abfc4c', ei.[ID], '22B04837-EBE1-4227-9EA7-4AB1C51DB696', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '972a0131-48e4-435f-8262-22ef72bb9bf2', ei.[ID], '9CB0C499-A21A-459B-B171-76377821DE30', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RLS_RecordHierarchyClosure_EntityID_AncestorUUID_DescendantUUID_InheritanceScope_Depth' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f81c570e-4c9c-44e8-a0cf-6a9daf2468c4', '32B37498-8C27-4240-A557-C046AF0F91C1', 'IDX_RLS_MeetingRecordingSegment_FileID_MeetingID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'IDX_RLS_MeetingRecordingSegment_FileID_MeetingID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b5c704c4-1b8e-4423-b6be-80ef9ecd6cf5', ei.[ID], '389D3CD9-597C-47AB-92C8-462114BC61DA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'IDX_RLS_MeetingRecordingSegment_FileID_MeetingID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6e3dc180-9ce8-4ef0-ab31-d1083a7e277b', ei.[ID], 'E43DE0A7-3060-4CA1-9498-5798AF1CCBA8', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'IDX_RLS_MeetingRecordingSegment_FileID_MeetingID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '73debcb0-cc7a-43ec-8de6-365e6059ad18', '3BED585D-B150-4899-AB06-8A19624EA9BE', 'IDX_RLS_FeatureValue_MLModelScoringBindingID_Source', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '3BED585D-B150-4899-AB06-8A19624EA9BE' AND existing.[Name] = 'IDX_RLS_FeatureValue_MLModelScoringBindingID_Source');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e65ee15f-6da2-4114-ae53-39001176aefa', ei.[ID], '63758D3B-EBE1-4F32-8DDD-A6C56A403651', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '3BED585D-B150-4899-AB06-8A19624EA9BE' AND ei.[Name] = 'IDX_RLS_FeatureValue_MLModelScoringBindingID_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f743d1f8-0692-4c31-9724-ffc1e74a6eda', ei.[ID], '83C833AF-DF1F-43E9-A9A0-715AB5A9318B', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '3BED585D-B150-4899-AB06-8A19624EA9BE' AND ei.[Name] = 'IDX_RLS_FeatureValue_MLModelScoringBindingID_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b7a36f62-54cc-40f6-bd4b-19c713f278c0', '46248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_CommunicationLog_CommunicationRunID_Direction', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_CommunicationLog_CommunicationRunID_Direction');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'abfe8880-3479-4ab6-a218-8eb862dd911a', ei.[ID], 'B94C17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_CommunicationLog_CommunicationRunID_Direction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '030510e2-4354-44bb-94bf-f16381c5960d', ei.[ID], 'BA4C17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_CommunicationLog_CommunicationRunID_Direction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd4fdef60-9749-4114-a39d-d7802d39520c', '4EDC5656-949F-4FA4-B909-DFC61AD4E1C3', 'IDX_RLS_ConversationDetailAttachment_ConversationDetailID_FileID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4EDC5656-949F-4FA4-B909-DFC61AD4E1C3' AND existing.[Name] = 'IDX_RLS_ConversationDetailAttachment_ConversationDetailID_FileID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f0806055-1dce-44a6-9dff-1f83267b7bdd', ei.[ID], 'F67B3F45-A45F-4F0C-A16C-939B1EF783B2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4EDC5656-949F-4FA4-B909-DFC61AD4E1C3' AND ei.[Name] = 'IDX_RLS_ConversationDetailAttachment_ConversationDetailID_FileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a7453db2-5879-4431-aa7e-cf2345adbe6b', ei.[ID], 'E6FB5C5E-7E62-4ED8-BD35-00DC7078D96B', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4EDC5656-949F-4FA4-B909-DFC61AD4E1C3' AND ei.[Name] = 'IDX_RLS_ConversationDetailAttachment_ConversationDetailID_FileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0d1f3f8f-ad0e-4487-b2b8-e3102c67e1f7', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3c556339-2f6f-4eae-a598-c24b8bb6cc1f', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '835d7545-f52a-4b65-8307-b3c34c5593da', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9d974312-9a79-49b1-8489-61189ef0cf5b', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cd459a54-ae65-46e4-913f-38bfa8e473b8', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f98b2d95-64d1-4109-9523-677f533f5337', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '633799e6-5cf1-40cf-b121-e0430a3b48b1', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '08a317ea-3ac4-4f37-a151-79305245721e', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '775bf94e-6662-4dc2-b41f-d3117348b446', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4b473f92-e457-4ec0-8953-4b7856c3c45f', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f6c5b666-2615-49b0-83de-404a1fcb312a', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_11b57f82' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6af8a068-6a53-4b37-be55-2607c000e7d1', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9cf9d3a4-9d2e-4bea-9ab2-58b27814627a', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9eddc707-3d47-47df-9d39-e5cfa97670b8', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5f661853-bd4b-4c6e-b957-1e0d8a59081a', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1267840-8a37-4018-a33b-72cc6c89e241', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1d6ac3a-37a0-41c0-af66-f22ab8774993', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c3590733-61d6-42e4-8178-9df9a7a848e7', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '667508fe-428c-4a70-b589-3a168fc2096f', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd5718ce7-e716-48a2-b4a5-7fb55e786c43', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bcb2fbf3-067c-41ee-9533-3d9cf783d3e5', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_b6e6106a' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'dbc6fae7-8c4d-4934-9e30-92dbc86b488c', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2ee7b6ac-d624-4fcc-8194-f5c0536224b6', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f7ffdd09-e63a-414c-95df-a0f982341e3e', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ce11e19b-a8a8-4eb9-a476-40b528b00a10', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ac5d9c34-f723-4f1c-bfd4-56352c98b98b', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '020c35b5-41a3-40e2-abac-5a5a6a8e3669', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7af4bfe9-e040-49f8-86d9-dd616892eff2', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2665e825-e8b0-46a8-913f-329b93867532', ei.[ID], 'B17C0A51-6E57-4C5B-B306-13F697AA4049', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e7fcf77b-e52c-4db7-a27e-957435455c03', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '01459ebb-a434-4821-8f00-87791b415168', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5822c574-b24b-4b49-a58a-ad19ec9de1e4', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '833a4004-15c9-4a77-bc34-ed0d8d85df01', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 11, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanShare_ExpiresAt_I_d05302a6' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '575162e7-8074-4837-ae74-890564871776', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6ea1bc25-0096-4b53-85b3-e07b9374f7fe', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2da20f9e-23b1-4732-b5ef-f67d9489416d', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '626ef486-6ab6-41b6-a6d5-626acc93d127', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e682592c-c3e9-48d5-8060-9eb159c9a853', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '37db0853-bdc6-40db-89c4-e4bddd5c8b96', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '112d28bf-a6a6-448f-a78e-7399b7455e38', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '24785793-06f7-4057-b6bc-08ebaed4b71f', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '95b32650-6214-4569-b0a2-656fb328594a', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c772c553-42c6-42ce-9b83-3c89ee950b25', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a2750730-d8f4-4f65-b49f-64cf4e698485', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '27c2412a-e8c7-45a8-9383-7eeccf69eb4a', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 11, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_CanUpdate_ExpiresAt__f0d6a97e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '874e0ebc-f995-4236-9c60-de7111e1dcfc', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'de36b041-fa88-4e42-8675-1d4516c3f8cb', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2584abae-a440-478c-aed2-715b7d3d0d01', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '15dace14-f0c2-41d9-9ce4-f863ef2d4908', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '03e900fd-723d-4173-9e8b-cbfa5675f16d', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '75c388fa-dde5-46dc-92e4-fca824811767', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8a936700-5f72-452d-875b-4947b3851bb4', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '80cc0d7c-8c56-4fef-9950-f1931ae70880', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a1a3f6a0-e780-4fdc-95ef-4d4deb854b99', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f72de996-f9aa-4bef-8ddd-7f8285636b15', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '63f05cfc-882f-4b5c-9635-4b098170fbfd', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_EntityID_RecordUUID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_92500776' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f90a3958-4469-4ffd-8161-ba43afbd1485', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '80725d58-3096-48a0-908c-f37b7a22a466', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cd6e9a58-0fbb-4de2-af9b-04662fcb5aab', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5f2e4231-dbf9-4bea-bc7e-a110e23ac53e', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '40955a2d-fbec-4dc4-a9d3-fb03ee7090d1', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '68d5c334-1df2-4ea6-9b39-6f8416197e49', ei.[ID], '4A397428-2072-4337-A195-2642DDF6D63B', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '160864d3-3686-4d5d-9235-5b78e9c6ec43', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '49c88294-8f95-4014-a6ec-859a02dccc64', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0f6ac83b-91f2-4551-a242-297b8cc62174', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '34169d07-66af-45c6-81f0-2da48a2d0723', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fa7eb2d6-ad9f-4882-9a0f-c4d586427321', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanDelete_CanRead_CanUpdate_ExpiresAt_I_70d93c57' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '75505aff-bf33-4367-b4e0-d45b0fe52f1a', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6525a69f-d138-497e-95ea-e1aa0ea4c761', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4640351e-c18e-425a-8797-a0c9c1415545', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3b04d111-18fd-4717-ac22-19825949463e', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a578656c-c881-4f5e-a3b5-5011410f6fd6', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2e1d1906-a368-4c51-8e4e-fa6cf201fcc3', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2fa1f543-c297-496a-9aeb-2c9013005cd8', ei.[ID], 'B17C0A51-6E57-4C5B-B306-13F697AA4049', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '951d5e00-f163-42f7-9ec2-af701c362e95', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '67247d94-b451-4c8a-ad9d-6bd33c07c59a', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2603a3d3-ad19-4fb2-b306-b607fe59937d', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dd26298c-8954-4ae9-91ff-ce49941d5180', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '186ec8c2-fc83-41c2-ac82-7dc9235057a8', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 11, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_CanUpdate_ExpiresAt_In_4b76c07e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ee3709eb-582d-4888-8ca7-8dd039d16c4b', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5d84f27f-b44e-4faa-bb73-e76f113427f6', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '300c959b-87bd-4641-9713-79a1c9510142', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd47df05d-b3f7-4c06-8816-565ab2273bc2', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '07bdac73-f4b3-4b1b-b3c2-a1c152a1257b', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd8e40c31-7114-42c8-9031-b5dfa5ad5be9', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '69967854-6a20-46c3-9da1-6840a0050dfe', ei.[ID], 'B17C0A51-6E57-4C5B-B306-13F697AA4049', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1f30400b-38bc-4871-ad31-3e657154a072', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2f521325-9e7b-4e9d-8665-b4ad1ef3d414', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '34cd2527-8b1a-4b30-bc8a-5aff4367ba89', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanShare_ExpiresAt_InheritUpHie_3d6035e1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '76073d8c-4c52-4641-b000-09f5a90b1ad7', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '503b91ad-1482-43d8-90f9-ca4aeb3fe9ff', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '58156164-b1f3-4bcc-81e2-2b95bb629e16', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ee9f72dc-dd12-419a-8981-44be5b600ef5', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fc96b8bb-0210-4b99-9889-ec25b0c7f635', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c41ad479-675c-4aa9-9f75-89c1fed9624f', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b2500f5c-0f71-4c5f-bdcc-dac8b162542b', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '34d33101-b178-4972-b33b-9b31247f684b', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '585fda42-8582-4d91-ade8-8f6d35ca984b', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7ea5642f-2239-4137-8690-9ca9d474ea05', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e2ed579a-a850-4ce5-97b9-70cc5f01fac7', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_CanUpdate_ExpiresAt_InheritUpHi_372d384e' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0939c5bc-856c-4019-ad82-031d075a6bb9', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e59f997c-4e09-4918-b138-c8aef129d5df', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9919d53b-08aa-46f3-9abb-59dc9212403a', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8581f702-8e0c-48a9-984f-dca5ee566b74', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dd560db1-97cc-4e9e-a441-6b51a3eb931d', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fbfaac29-2428-4439-8318-cf47de7a2e2c', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a507ca7b-743b-43df-b51a-1e213262cfc2', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f724751a-aae3-4c6a-88fb-67aa8392aa72', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5424dd78-6a59-4f1f-aeae-7191c22f40f6', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_831d3af1' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7b01ad88-26d1-41eb-8f8f-7ac061598824', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b6ae394a-c5e5-4b75-8652-ce73da8bfc3a', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b9571bd0-b60b-4cd3-a2d0-7347284fffc3', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '84c9d8b5-b379-4691-8ce7-1754bb09439e', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a02e2a84-caec-4c0d-9b92-71385a191a7f', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9faf5eec-b525-4f7d-9693-2734efd9d181', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2a35b278-c13a-4b8e-8ba6-9bd67139d341', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a28ff529-04b9-4b05-b7a3-80abe5c26f88', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5e1c87e4-534e-45f7-b941-ab6d9d0f1702', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9af0981b-1140-415c-b503-a3ef1e782031', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_CanRead_ExpiresAt_InheritUpHierarchy_Ma_850d7586' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8bc0b88c-5448-44b7-a219-183f27175d93', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '37253cfc-2e9a-4ea9-98a3-a73df57238a1', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1a5d15df-92fd-4512-ab06-a3a611383b55', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9f0876a6-0569-4ea5-af85-448744f21ebd', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f4e64329-c7fe-47fd-83b9-4fffcf83edc9', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2512ff49-f89a-4bae-b44c-7fa04f986825', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2f2e47a5-0a54-49d0-95fe-c9ceaddcdfc2', ei.[ID], '4A397428-2072-4337-A195-2642DDF6D63B', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dfdb0b74-cda6-4de0-a832-11da4e76ed84', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f57f4fa8-8a5f-46ae-872f-7c3e661f0c16', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '22441a1f-6646-4e19-864e-647d148e0e91', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f7c28da1-dc2e-49c7-bfb8-e2181c4ccb13', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '67909bad-6ea4-4f29-b3a4-ae1d5d7ea09b', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 11, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '22a68901-9586-4681-b593-381c9eb68fc9', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 12, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanDelete_CanRead_CanUpdate__15beedac' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 12);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1dc10e9f-c9fc-4c2c-97ca-ccacb2c37a79', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '49cbd3d8-6745-4212-b373-f8c18d6e1f83', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4ab676a0-30e6-4522-90af-737ffcf28011', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b67ef4ba-31e8-43c6-8688-0e837ef72d9d', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7170cc1c-55e4-4e49-a6e7-2bec2c17d096', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b66aa22c-41c7-43b7-9ee9-5a23711dd456', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2b0785b0-4e9c-4887-b7a0-90401a4928ca', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '47df810f-54a1-4c12-83c9-b3ccd2eeff93', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fc5a5d84-c972-416a-b8ec-1695332bcfbc', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'eb7bb502-0882-49b0-9568-17e472840afd', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_2d511395' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'eacacaa3-e1df-45dd-9b58-a781886b3b67', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2bc6f605-1235-4f18-b2bc-caa7cd11c114', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d981390-1116-4114-8e6a-a3ff3a4ff48c', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bd1281cf-94e4-4567-9980-4ab36bb90c64', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cc6d222c-29c5-4fcb-8bf4-cc8faf507475', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d19b2a7-7f5d-4a7e-bf52-0eebd15bc698', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '693b262a-50a8-427f-8b51-838d7f9d3b54', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '244054ed-5ae9-4d6b-aca9-69a2a0576246', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e4a53026-dbad-448a-9d33-32deb454c08a', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cb66d1d5-6ff3-4bd8-b083-147442d9b2ba', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 9, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8106d7c3-1e19-463a-b54e-7843d969f44a', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 10, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RLS_RecordAccessGrant_RecordUUID_EntityID_PrincipalID_PrincipalType_SourceKind_CanRead_ExpiresAt_InheritUpH_4f35a8ca' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '36310f2b-48b1-4abe-996b-d6d7cc5da4b0', '88026538-D440-48F5-9FE8-A8A7198DBF83', 'IDX_RLS_ConversationWidgetInstance_PinnedAgentID_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '88026538-D440-48F5-9FE8-A8A7198DBF83' AND existing.[Name] = 'IDX_RLS_ConversationWidgetInstance_PinnedAgentID_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2528bbea-2d04-48af-9a59-787f086d92b6', ei.[ID], '6E099DAF-45D2-4908-9230-5AF734A3B330', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '88026538-D440-48F5-9FE8-A8A7198DBF83' AND ei.[Name] = 'IDX_RLS_ConversationWidgetInstance_PinnedAgentID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b1b34170-16ba-4666-9b07-b6d4d30e153f', ei.[ID], 'CDAD88B3-02D2-48F7-BD2A-5DC15CE9EA37', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '88026538-D440-48F5-9FE8-A8A7198DBF83' AND ei.[Name] = 'IDX_RLS_ConversationWidgetInstance_PinnedAgentID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'afc1beb5-4adf-4ab1-9473-d4669e915697', '90DFFDEA-6FF8-4721-8730-25CE51209A4B', 'IDX_RLS_UserRoutineRecipient_UserID_RoutineID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '90DFFDEA-6FF8-4721-8730-25CE51209A4B' AND existing.[Name] = 'IDX_RLS_UserRoutineRecipient_UserID_RoutineID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c5b822f7-a32f-4c9d-ad9c-18c317ecc14a', ei.[ID], 'CE13E21C-E76B-40AB-8718-0FAE9DD1D965', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '90DFFDEA-6FF8-4721-8730-25CE51209A4B' AND ei.[Name] = 'IDX_RLS_UserRoutineRecipient_UserID_RoutineID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3be582b3-7f1e-43d9-9124-15a0ad9b70d4', ei.[ID], 'A7A02CBB-97C8-4F58-B49E-B9D9702F2E6A', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '90DFFDEA-6FF8-4721-8730-25CE51209A4B' AND ei.[Name] = 'IDX_RLS_UserRoutineRecipient_UserID_RoutineID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0d9f6922-6ab7-4846-b817-2d9dff39024d', '9155A299-81A7-4D55-903D-B273509F5013', 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND existing.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '682a6f9a-ef9c-41ad-82e8-1eae9007b974', ei.[ID], 'BE1E6F56-51B7-44AD-A531-A3826E280DE2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c045ea60-e9bc-4337-a54f-212e2101aca9', ei.[ID], '727AAE57-A912-4AB3-ABFE-6178A482DB1F', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dc3809e8-d1b3-4769-adf4-581b441022cd', ei.[ID], '5A33874A-3777-407C-BB7D-D6571DDE51F1', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ca7a7984-ee98-4e18-b77b-c5134e92db07', ei.[ID], '4370A1D5-BA85-45CE-A7AB-AD6088F6D3C7', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '051e9e7f-a9eb-4adf-8040-f45ac75846f9', ei.[ID], '223ADAE5-6B70-4AA5-8EB7-9526AEA0C587', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '00573a69-766b-4e7e-888f-16fb49ab1221', ei.[ID], '00B879B5-2D50-49B5-A3F8-26DF6518CFEC', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ce6797f2-9dc2-4f7a-965e-1f34057329a4', ei.[ID], '864545B5-7D09-4BB5-AFD6-75255894F3D4', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '357027b6-0311-4156-b269-4735b3125701', ei.[ID], '104D18BC-5988-4D19-89E7-36154AED01DA', NULL, 8, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9155A299-81A7-4D55-903D-B273509F5013' AND ei.[Name] = 'IDX_RLS_AIAgentPermission_AgentID_UserID_RoleID_CanDelete_CanEdit_CanInstantiate_CanRun_CanView' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd583805c-99f7-4974-a438-35cbfc9963dc', '99273DAD-560E-4ABC-8332-C97AB58B7463', 'IDX_RLS_AIAgentRunStep_TargetLogID_AgentRunID_StepType', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '99273DAD-560E-4ABC-8332-C97AB58B7463' AND existing.[Name] = 'IDX_RLS_AIAgentRunStep_TargetLogID_AgentRunID_StepType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fb7cde11-9ac6-45f7-a9a8-29e9e980723b', ei.[ID], '221FA3C6-184F-49ED-B679-13ABE9A55FEF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '99273DAD-560E-4ABC-8332-C97AB58B7463' AND ei.[Name] = 'IDX_RLS_AIAgentRunStep_TargetLogID_AgentRunID_StepType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1ee50e76-8b7a-4b4a-ae7d-a7e762cb1122', ei.[ID], '6EC40C86-3805-46B5-B13C-8BF4C440B8C9', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '99273DAD-560E-4ABC-8332-C97AB58B7463' AND ei.[Name] = 'IDX_RLS_AIAgentRunStep_TargetLogID_AgentRunID_StepType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '68cde58d-a604-49e0-bcdc-8b7232343522', ei.[ID], 'B04A327B-55BF-4914-9DCF-3552A5DD0293', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '99273DAD-560E-4ABC-8332-C97AB58B7463' AND ei.[Name] = 'IDX_RLS_AIAgentRunStep_TargetLogID_AgentRunID_StepType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '025d5a3b-ebb4-4e37-a51a-887cd571c43a', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', 'IDX_RLS_ArtifactVersion_FileID_ArtifactID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND existing.[Name] = 'IDX_RLS_ArtifactVersion_FileID_ArtifactID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'eb3bbc59-11bc-45f7-8743-a452458a52e6', ei.[ID], 'FB6CF4F1-A470-46EE-95DD-2C899F8FC51B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND ei.[Name] = 'IDX_RLS_ArtifactVersion_FileID_ArtifactID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8224a926-f57f-4e5e-83a2-0639f937e17c', ei.[ID], 'E986C32B-9789-46B1-88ED-A1684050E6AB', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND ei.[Name] = 'IDX_RLS_ArtifactVersion_FileID_ArtifactID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '127017e3-4c68-41f8-b53d-5a937b37d3fa', 'C21CD727-D771-450D-BAFA-104922931BFC', 'IDX_RLS_AIAgentRunMedia_FileID_AgentRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C21CD727-D771-450D-BAFA-104922931BFC' AND existing.[Name] = 'IDX_RLS_AIAgentRunMedia_FileID_AgentRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '141da2d5-54b4-45ce-89be-8032c65aefef', ei.[ID], 'D5BC6DA5-A541-4D2B-B1E6-2A2171BB1F5A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C21CD727-D771-450D-BAFA-104922931BFC' AND ei.[Name] = 'IDX_RLS_AIAgentRunMedia_FileID_AgentRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5caae4a8-f1de-455e-aff5-335e8ee92dda', ei.[ID], 'F6640624-C8AA-40E9-9476-FC5B05138D79', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C21CD727-D771-450D-BAFA-104922931BFC' AND ei.[Name] = 'IDX_RLS_AIAgentRunMedia_FileID_AgentRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2b87fd6f-569e-4e31-a102-7ddd883eaf26', 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111', 'IDX_RLS_CollectionArtifact_ArtifactVersionID_CollectionID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND existing.[Name] = 'IDX_RLS_CollectionArtifact_ArtifactVersionID_CollectionID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8599bf77-6467-445d-be82-25a9dda1931b', ei.[ID], 'E2D30555-1CE6-46B8-83E0-11F9D910A5E2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND ei.[Name] = 'IDX_RLS_CollectionArtifact_ArtifactVersionID_CollectionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0dffa79a-77ea-49dc-a731-caa5c0f2a1a4', ei.[ID], '404DFDE1-20F7-4239-AE42-475923BB5937', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND ei.[Name] = 'IDX_RLS_CollectionArtifact_ArtifactVersionID_CollectionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1b59a2a1-058b-45bf-834b-9f7af38d1bba', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'IDX_RLS_AIAgent_OwnerUserID_BaseAgentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND existing.[Name] = 'IDX_RLS_AIAgent_OwnerUserID_BaseAgentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a67c7191-5d24-47b9-9148-e1b3a8ab992b', ei.[ID], '261B4D18-464B-4AD9-9FFD-EA8B70C576D8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND ei.[Name] = 'IDX_RLS_AIAgent_OwnerUserID_BaseAgentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1165598a-96fe-43fa-ad59-cfe9a9d4c31c', ei.[ID], '00512CC5-C6F4-46C3-8CFA-9B10ECA3196A', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND ei.[Name] = 'IDX_RLS_AIAgent_OwnerUserID_BaseAgentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'aa80b4f1-8607-4b4c-9b81-029163ab3324', 'DB511323-5673-45F9-A47F-5A4604FB19B0', 'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND existing.[Name] = 'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6851ca10-7cb9-4afb-b792-15e9323c0a03', ei.[ID], '15040ACE-8782-426C-B2C1-62117E45913D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND ei.[Name] = 'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '163b1a39-409c-4e89-85af-61416720fd42', ei.[ID], 'B55B3D09-0A92-48B5-8654-F8CE7CA2101F', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND ei.[Name] = 'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd811254f-8520-443a-a613-6e53a285ac20', ei.[ID], 'CF8E349B-6AD8-4048-B4BB-8967CB19918F', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND ei.[Name] = 'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '893f7ed4-d4e6-429c-97b7-b63504c95f97', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Entity_HasContainmentClosure_RecordAccessModel', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Entity_HasContainmentClosure_RecordAccessModel');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7f894fea-29ed-4146-b8eb-4a70f692cedb', ei.[ID], '7D23E121-A28F-4727-95CA-945D4DE419C5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Entity_HasContainmentClosure_RecordAccessModel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a735fe0b-4d6c-46f4-bce2-2ed8667889ea', ei.[ID], '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Entity_HasContainmentClosure_RecordAccessModel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '253ae12f-5996-44ba-a96d-f7c2daf43753', 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC', 'IDX_RLS_NotetakerSession_AudioFileID_VisibilityScope', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND existing.[Name] = 'IDX_RLS_NotetakerSession_AudioFileID_VisibilityScope');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5ccc4ec3-0f8e-40e5-a5f3-8c86f288125c', ei.[ID], '088BC33B-8818-4EB2-A3D4-25D3E5C5D01B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND ei.[Name] = 'IDX_RLS_NotetakerSession_AudioFileID_VisibilityScope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e906c8f0-50ce-4c31-a492-f4118d029dcb', ei.[ID], 'ED18CA9A-A099-43EE-93AF-9177DBC462FB', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND ei.[Name] = 'IDX_RLS_NotetakerSession_AudioFileID_VisibilityScope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ad92be77-0634-48ab-95e6-121d42a4009a', 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC', 'IDX_RLS_NotetakerSession_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND existing.[Name] = 'IDX_RLS_NotetakerSession_OwnerUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b34f0b63-1d13-49e8-a544-37ae82de8f64', ei.[ID], '819816E6-EA26-49E8-A8F4-B60F164DC430', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND ei.[Name] = 'IDX_RLS_NotetakerSession_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ed3eec79-7c2a-459f-a252-ba132c8c943f', 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC', 'IDX_RLS_NotetakerSession_VisibilityScope', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND existing.[Name] = 'IDX_RLS_NotetakerSession_VisibilityScope');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '60fa3f50-ab2d-4cae-99c3-cfed9775aaff', ei.[ID], 'ED18CA9A-A099-43EE-93AF-9177DBC462FB', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC' AND ei.[Name] = 'IDX_RLS_NotetakerSession_VisibilityScope' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '01203edb-a74e-480e-ba29-3196356ff6f8', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'IDX_RLS_RecordArtifact_ArtifactID_EntityID_RecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND existing.[Name] = 'IDX_RLS_RecordArtifact_ArtifactID_EntityID_RecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cf44c060-7b9d-4235-8c24-a22b2f5f96e7', ei.[ID], '13E09997-AE2F-4678-B659-B02688BCC650', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IDX_RLS_RecordArtifact_ArtifactID_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '499f2a8d-7b83-4ed3-a840-c0a554b15de1', ei.[ID], '349AC6BB-C74B-4F7E-AD6F-FE31E3812D61', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IDX_RLS_RecordArtifact_ArtifactID_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f259114a-12ac-46a2-988f-e589a057cad9', ei.[ID], '26044D66-131A-4B66-AD79-057976971027', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND ei.[Name] = 'IDX_RLS_RecordArtifact_ArtifactID_EntityID_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '103eeb8b-566b-4402-805e-45a960e8972e', 'EA238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e7fa16d0-b8d9-421c-ba4d-14664e755c3b', ei.[ID], '4C4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '04446ea5-2dc1-47fc-98ef-d5ca5be3cea8', ei.[ID], 'E14217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ec677c6a-12ed-4b6a-b810-ee91911edd62', ei.[ID], 'E0939AE7-A838-EF11-86D4-000D3A4E707E', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '25a2e609-a525-44d0-8449-1aff38a62974', ei.[ID], '42B9846C-7A43-4763-9D03-EA12A75FE9F3', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8e4c6f3e-f95b-433f-b81d-91fedf7ba2ae', ei.[ID], '504F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3398299a-385f-4216-a074-b628838fc845', ei.[ID], '4E4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '436b38b0-28c7-4c8d-a48d-48ad2f462bce', ei.[ID], '4F4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanDelete_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '416ac4bc-b13c-4031-a9e6-348665ea851a', 'EA238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bb7a5173-5276-4938-9503-4fa63a0afe4d', ei.[ID], '4C4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd126ec3d-b9a3-47fe-be33-194e8687f795', ei.[ID], 'E14217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3defc7c5-6f0f-46f0-bbe3-2091c0ee4aa5', ei.[ID], 'E0939AE7-A838-EF11-86D4-000D3A4E707E', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1736eddf-494a-441e-91e4-9f47bdf5483b', ei.[ID], '42B9846C-7A43-4763-9D03-EA12A75FE9F3', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'adb46237-632f-416f-97c2-aefef6a48d84', ei.[ID], '4E4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '15121c1f-63c7-4188-810a-d014949899ae', 'EA238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bbdc1464-ad35-47fb-b6bb-907c4135cb1f', ei.[ID], '4C4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1ff524d4-2c17-4cb1-b44c-8e9595bc0ae9', ei.[ID], 'E14217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e4be4e37-5a29-4721-8d17-0ef6886a2412', ei.[ID], 'E0939AE7-A838-EF11-86D4-000D3A4E707E', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a5ac5995-4e36-4932-bce5-846df4f7e57a', ei.[ID], '42B9846C-7A43-4763-9D03-EA12A75FE9F3', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '74b82cb0-86b5-4edc-bbb9-bb13ed3c2aa1', ei.[ID], '4E4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '002ee47f-5eb1-40b7-81fd-de70ece518e3', ei.[ID], '4F4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'EA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_EntityPermission_EntityID_ReadRLSFilterID_RoleID_Type_CanRead_CanUpdate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '818b150f-4b15-4289-8d16-b39e4ba3202c', 'F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6', 'IDX_RLS_MLTrainingSnapshot_MatrixFileID_ProvenanceFileID_RowManifestFileID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6' AND existing.[Name] = 'IDX_RLS_MLTrainingSnapshot_MatrixFileID_ProvenanceFileID_RowManifestFileID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '34167264-0788-4219-b17c-0b3ee98d7e4f', ei.[ID], '8E286DA2-8662-49FB-B490-94148BC6F2C9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6' AND ei.[Name] = 'IDX_RLS_MLTrainingSnapshot_MatrixFileID_ProvenanceFileID_RowManifestFileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ae1c2f24-62dc-4cd5-aa81-4afa54faa9e0', ei.[ID], '2E6DA552-0E71-4FB7-8E9C-F435F11D1FC7', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6' AND ei.[Name] = 'IDX_RLS_MLTrainingSnapshot_MatrixFileID_ProvenanceFileID_RowManifestFileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '639988a7-2f93-4b51-b2a9-12a5a4326304', ei.[ID], '19A80161-8C30-4528-B62F-F528DACF4F0B', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6' AND ei.[Name] = 'IDX_RLS_MLTrainingSnapshot_MatrixFileID_ProvenanceFileID_RowManifestFileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '440ddf2c-060d-4792-92c2-d81cc010e18f', 'F4559F85-72B8-468A-A706-235FF252E01D', 'IDX_RLS_AIAgentSessionBridgeParticipant_UserID_SessionBridgeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F4559F85-72B8-468A-A706-235FF252E01D' AND existing.[Name] = 'IDX_RLS_AIAgentSessionBridgeParticipant_UserID_SessionBridgeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7957b395-884a-44dd-80b3-ae5ce7f40595', ei.[ID], '0B9E9E68-076F-470A-BE2E-173594C1E631', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F4559F85-72B8-468A-A706-235FF252E01D' AND ei.[Name] = 'IDX_RLS_AIAgentSessionBridgeParticipant_UserID_SessionBridgeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ba2c2c51-4a54-4957-bf56-c84185387294', ei.[ID], '14E095F9-26F2-4620-B238-2EC613883FC9', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F4559F85-72B8-468A-A706-235FF252E01D' AND ei.[Name] = 'IDX_RLS_AIAgentSessionBridgeParticipant_UserID_SessionBridgeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '58955e52-0548-4fdc-8b33-ddfdba53d653', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', 'IDX_RLS_Artifact_DelegateEntityID_DelegateRecordUUID_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND existing.[Name] = 'IDX_RLS_Artifact_DelegateEntityID_DelegateRecordUUID_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '60a935dd-2131-450b-8873-cdd6e1b3be29', ei.[ID], '1E659159-B093-4F1F-AEDC-51785178F448', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IDX_RLS_Artifact_DelegateEntityID_DelegateRecordUUID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '54fd0098-d887-48d9-9c18-f1aadb7f17fb', ei.[ID], '9A4CA369-C8F9-4E1C-A8EB-CD35CA1631BD', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IDX_RLS_Artifact_DelegateEntityID_DelegateRecordUUID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '259a2d15-bcad-4f0f-9df7-b6b797711716', ei.[ID], 'D3487C19-EC25-4FDA-BBDD-ADA03A1FBFCC', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND ei.[Name] = 'IDX_RLS_Artifact_DelegateEntityID_DelegateRecordUUID_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2170f35c-0abd-4e01-98d3-d7a59ba8fbd2', 'F6238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_UserRole_UserID_RoleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_UserRole_UserID_RoleID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '764e62f6-479a-4457-90c9-8c21a77c7376', ei.[ID], 'BC4D17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_UserRole_UserID_RoleID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '145f08f4-05d1-4ad2-825e-11f8eb811e6a', ei.[ID], '007B842E-AA38-EF11-86D4-000D3A4E707E', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_UserRole_UserID_RoleID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5fb6976c-3255-4df9-b38f-4d3a2fefe6a2', 'F9238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_Authorization_Name_IsActive', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F9238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_Authorization_Name_IsActive');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9fb1997e-21c4-4ae8-8422-100a30c4ce49', ei.[ID], 'EB4217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F9238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Authorization_Name_IsActive' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6ed6ad3e-37cd-421f-90fa-5931738a41e3', ei.[ID], 'EC4217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F9238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_Authorization_Name_IsActive' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8d7adea9-482d-44f9-a8a1-7262409a8ccd', 'F967CB64-3229-46C8-93BB-C46296A199EF', 'IDX_RLS_AIAgentLearningCycleProposal_ApprovalRequestID_AppliedGraphConceptID_AppliedGraphEdgeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND existing.[Name] = 'IDX_RLS_AIAgentLearningCycleProposal_ApprovalRequestID_AppliedGraphConceptID_AppliedGraphEdgeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '96f21109-1ccb-4789-a202-dd74f2112bc8', ei.[ID], '916FDBFC-E213-4AA4-B994-D3F8CB20B32C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND ei.[Name] = 'IDX_RLS_AIAgentLearningCycleProposal_ApprovalRequestID_AppliedGraphConceptID_AppliedGraphEdgeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd265e87e-61c3-4aa2-9cd9-02c42515bf52', ei.[ID], 'ECE6628B-ECE4-4C84-9A67-9E061558F7AB', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND ei.[Name] = 'IDX_RLS_AIAgentLearningCycleProposal_ApprovalRequestID_AppliedGraphConceptID_AppliedGraphEdgeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cba27476-dd84-4b23-892c-5b1d0a3756e2', ei.[ID], '2E60B3EC-F804-49E1-A9D9-C332C615D691', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND ei.[Name] = 'IDX_RLS_AIAgentLearningCycleProposal_ApprovalRequestID_AppliedGraphConceptID_AppliedGraphEdgeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '640ef8a0-d862-4e5d-a7b9-b73f34776059', 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E', 'IDX_RLS_Collection_OwnerID_ParentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E' AND existing.[Name] = 'IDX_RLS_Collection_OwnerID_ParentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a53da6fb-a445-458a-9ce3-93adb141e6d1', ei.[ID], 'CFA3A143-0594-49D1-8C24-8C1122CE9D27', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E' AND ei.[Name] = 'IDX_RLS_Collection_OwnerID_ParentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b8944a4b-823f-427e-97ad-2b14c544f41e', ei.[ID], 'A02FB0C6-112A-4895-A461-F3C3872A095C', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E' AND ei.[Name] = 'IDX_RLS_Collection_OwnerID_ParentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '563d6ecd-8937-4b6d-98d3-2e1a8be311b1', 'FA238F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_RLS_AuthorizationRole_AuthorizationID_RoleID_Type', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FA238F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_RLS_AuthorizationRole_AuthorizationID_RoleID_Type');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '729370b8-cb39-40c7-9c76-428a9c0b2d49', ei.[ID], '037B842E-AA38-EF11-86D4-000D3A4E707E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_AuthorizationRole_AuthorizationID_RoleID_Type' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a7349f69-4212-4cc1-8c83-24606101327c', ei.[ID], '047B842E-AA38-EF11-86D4-000D3A4E707E', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_AuthorizationRole_AuthorizationID_RoleID_Type' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6ac214f6-d8e5-438b-8164-02fd43557169', ei.[ID], 'F04217F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FA238F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_RLS_AuthorizationRole_AuthorizationID_RoleID_Type' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c4eccada-9fa2-4fe4-9c43-5f7bbaaf118e', 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886', 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886' AND existing.[Name] = 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ddcc6a8d-65fd-42f9-82a7-f3d2d57eb5bd', ei.[ID], '1E072A31-80C6-4592-9026-5123D82E82B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886' AND ei.[Name] = 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7bef7182-d1ce-400a-a412-3bd44a57165b', ei.[ID], '602650F6-9EF8-43C5-963F-834F5C410672', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886' AND ei.[Name] = 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '878d861d-fb41-44d5-ae5e-b2b4a3e1da1d', ei.[ID], '4DFFB9A2-065A-4FC5-A092-80FF7CEA8B39', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886' AND ei.[Name] = 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '79ebebcf-a894-4a21-8b7b-5a1cbdf56fd2', ei.[ID], 'ACE8D96F-E47E-4E48-8028-BF39CBC12536', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE2D86F3-5F03-4CF7-80EE-8C3F6F938886' AND ei.[Name] = 'IDX_RLS_GraphPermission_GraphID_UserID_RoleID_PermissionLevel' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);


/* SQL text to insert 9 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '951cd530-4726-4454-b593-499ec40d24f5' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTest')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '951cd530-4726-4454-b593-499ec40d24f5',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTest',
            'Split Test',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '75482d0f-ee4b-4f12-8d88-c38992c9cc8a' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'SplitTestVariant')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '75482d0f-ee4b-4f12-8d88-c38992c9cc8a',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'SplitTestVariant',
            'Split Test Variant',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f33e05f1-8eb4-4158-9829-333b854938cc' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'User')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f33e05f1-8eb4-4158-9829-333b854938cc',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'User',
            'User',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0557cfaa-55ba-4734-aa7a-4cc1dfe04ce7' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Company')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0557cfaa-55ba-4734-aa7a-4cc1dfe04ce7',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Company',
            'Company',
            NULL,
            'nvarchar',
            100,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eeb6f139-a964-4d56-b2e1-29dcf54e463a' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'Conversation')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'eeb6f139-a964-4d56-b2e1-29dcf54e463a',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'Conversation',
            'Conversation',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '198102e7-3488-464d-a39a-3f9766b06c40' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'AgentRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '198102e7-3488-464d-a39a-3f9766b06c40',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'AgentRun',
            'Agent Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '35fbfebb-08cc-4a3f-913f-57b74529ea4d' OR (EntityID = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND Name = 'PromptRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '35fbfebb-08cc-4a3f-913f-57b74529ea4d',
            'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', -- Entity: MJ: Split Test Run Observations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24'),
            'PromptRun',
            'Prompt Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '88c9ceae-f40c-46a0-a39c-c3ab2fbd4bea' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'SplitTestGoal')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '88c9ceae-f40c-46a0-a39c-c3ab2fbd4bea',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'SplitTestGoal',
            'Split Test Goal',
            NULL,
            'nvarchar',
            400,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd728f467-5816-401b-b02c-70b484c35484' OR (EntityID = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND Name = 'JudgePromptRun')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd728f467-5816-401b-b02c-70b484c35484',
            '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', -- Entity: MJ: Split Test Run Scores
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5'),
            'JudgePromptRun',
            'Judge Prompt Run',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;


/* SQL text to sync FK auto-indexes for new SplitTestRunObservation / SplitTestRunScore entities */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6098323a-963c-43fe-97a2-ce9efe8939a0', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '29c7de4d-504d-4ee1-9354-e429aa0f0f8d', ei.[ID], '7FC7EB2E-AE77-48AB-9B18-ADC53163969C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_JudgePromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9c1b0243-f14d-409e-a311-47f5d8f2379f', '71EBF72E-0E38-45AA-ACA7-D78E96037DC5', 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5b56ee32-ab72-4362-b370-f435c75ef7a8', ei.[ID], '057266C7-CB19-4C29-A46B-1FB1EA72C8EE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '71EBF72E-0E38-45AA-ACA7-D78E96037DC5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunScore_RubricEvaluationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '259d264d-68ed-4bd0-8375-657a8ff6cc9f', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b061e1c6-adfb-462d-8a97-299a87f742cf', ei.[ID], '5003F572-6978-4004-8B1E-D16D3A4E11B2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_AgentRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '08b1220d-ba56-48e6-998c-2df81acd2cf3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'aa957496-1c49-4b15-a7b7-2054d8fa2e3f', ei.[ID], '72CA8756-D9D8-48CE-901D-2705364329FF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_CompanyID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5f952ecd-52d1-43b0-b85f-8862a00133f3', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '31f04813-6dd7-4c63-9923-478436b35112', ei.[ID], 'AFA1896E-0BCC-4E96-9289-FD2A5B6A4E85', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_ConversationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8e6c16b7-ca87-4e48-8dfc-4d95bc327033', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '57f74593-f53f-43cf-b04a-054ceb55d110', ei.[ID], '3E6D470C-60B1-47A7-A163-217B079FE0AE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_PromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd5a945c8-a13b-4c41-9768-8da20128a62a', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'de190f31-52a4-4240-bf32-a5e2d0ad0af8', ei.[ID], '6334C546-CC2E-47AF-BF4D-9EA5648264E9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestAssignmentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '3a1381fc-27fc-4cd6-a64d-d5247d3a6681', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '120c110c-078d-4970-a17a-747fcce0eb66', ei.[ID], '130F98C1-4025-4DCA-97BF-F0949DD0A76B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_SplitTestVariantID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd850ee14-8ca2-4ef5-83a1-220960899d8f', 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24', 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6c0f89b7-7681-4aa4-9ddb-b9fd032e511e', ei.[ID], '28AFAEF7-3BBA-4DD6-8F47-596BC1EDB3D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'A3198DA9-30F0-4CF1-BC9F-9F4B5AFD6C24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SplitTestRunObservation_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
