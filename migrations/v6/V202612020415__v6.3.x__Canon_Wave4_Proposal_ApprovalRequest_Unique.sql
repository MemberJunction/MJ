-- Migration: Unique filtered index on AIAgentLearningCycleProposal.ApprovalRequestID
-- Description: Enforces a 1:1 binding between a Canon governance review request
--              (MJ: AI Agent Requests) and its proposal ledger row when ApprovalRequestID
--              is populated (Findings 448, 475).

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_AIAgentLearningCycleProposal_ApprovalRequestID]
    ON [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] ([ApprovalRequestID])
    WHERE [ApprovalRequestID] IS NOT NULL;
GO
