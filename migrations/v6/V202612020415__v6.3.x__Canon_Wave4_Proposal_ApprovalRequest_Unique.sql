-- Migration: Unique filtered index on AIAgentLearningCycleProposal.ApprovalRequestID
-- Description: Enforces a 1:1 binding between a Canon governance review request
--              (MJ: AI Agent Requests) and its proposal ledger row when ApprovalRequestID
--              is populated (Finding 448).

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.objects o ON i.object_id = o.object_id
    INNER JOIN sys.schemas s ON o.schema_id = s.schema_id
    WHERE i.name = N'UX_AIAgentLearningCycleProposal_ApprovalRequestID'
      AND o.name = N'AIAgentLearningCycleProposal'
      AND s.name = N'${flyway:defaultSchema}'
)
BEGIN
    CREATE UNIQUE NONCLUSTERED INDEX [UX_AIAgentLearningCycleProposal_ApprovalRequestID]
        ON [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] ([ApprovalRequestID])
        WHERE [ApprovalRequestID] IS NOT NULL;
END
GO
