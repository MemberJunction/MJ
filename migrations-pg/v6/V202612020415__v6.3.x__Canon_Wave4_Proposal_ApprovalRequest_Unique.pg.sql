-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612020415__v6.3.x__Canon_Wave4_Proposal_ApprovalRequest_Unique.sql
-- Unique filtered index on AIAgentLearningCycleProposal.ApprovalRequestID (Finding 448).
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

CREATE UNIQUE INDEX IF NOT EXISTS "UX_AIAgentLearningCycleProposal_ApprovalRequestID"
    ON __mj."AIAgentLearningCycleProposal" ("ApprovalRequestID")
    WHERE "ApprovalRequestID" IS NOT NULL;
