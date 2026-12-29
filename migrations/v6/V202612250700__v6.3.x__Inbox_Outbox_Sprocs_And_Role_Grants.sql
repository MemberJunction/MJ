-- =============================================================================
-- MemberJunction Unified Inbox v3 — Guarded Outbox Procedures & Role Grant Alignment
-- =============================================================================
-- 1. Guarded static stored procedures for atomic InboxMessage outbox transitions
--    (spInboxClaimMessageForSend, spInboxCancelMessageByState).
--    WHY: MJ grants runtime roles SELECT on views and EXECUTE on procedures, never
--    table-level DML on SQL Server. Least-privilege cdp_UI logins therefore cannot
--    execute raw UPDATE statements against [InboxMessage]. Static T-SQL inside
--    procedures owned by the same schema uses ownership chaining so cdp_UI can
--    perform ONLY the guarded state transitions via EXECUTE without table UPDATE.
--    Matches the TaskGraph pattern (V202609191819__v6.2.x__TaskGraph_Guarded_Write_Sprocs.sql).
--
-- 2. Align database role grants for the five user-writable Inbox entities not
--    covered by V202612250600 (InboxAccount, InboxCategory, InboxEntityLink,
--    InboxRule, InboxGovernancePolicy) with metadata/entity-permissions/.inbox-entity-permissions.json:
--      - cdp_UI gets SELECT on views and EXECUTE on Create/Update/Delete routines
--        (excluding Delete on InboxGovernancePolicy, where CanDelete = false).
--      - cdp_Developer keeps full CRUD on InboxCategory and is revoked from
--        InboxAccount, InboxEntityLink, InboxRule, and InboxGovernancePolicy.
--      - cdp_Integration is revoked from all five entities (matching Can* = false).
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- =============================================================================
-- 1. Guarded Outbox Stored Procedures (static T-SQL; ownership chaining applies)
-- =============================================================================

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxClaimMessageForSend]
    @ID UNIQUEIDENTIFIER,
    @OwnerUserID UNIQUEIDENTIFIER,
    @ExpectedState NVARCHAR(20)
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [${flyway:defaultSchema}].[InboxMessage]
    SET [OutboxState] = N'Sending',
        [IsDraft] = 0,
        [OutboxClaimedAt] = SYSDATETIMEOFFSET(),
        [OutboxError] = NULL
    WHERE [ID] = @ID
      AND [OwnerUserID] = @OwnerUserID
      AND [OutboxState] = @ExpectedState
      AND [OutboxState] IN (N'Queued Undo', N'Pending Approval');
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimMessageForSend] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimMessageForSend] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxClaimMessageForSend] TO [cdp_UI];
GO

CREATE OR ALTER PROCEDURE [${flyway:defaultSchema}].[spInboxCancelMessageByState]
    @ID UNIQUEIDENTIFIER,
    @OwnerUserID UNIQUEIDENTIFIER,
    @ExpectedState NVARCHAR(20),
    @Reason NVARCHAR(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE [${flyway:defaultSchema}].[InboxMessage]
    SET [OutboxState] = N'Cancelled',
        [IsDraft] = 1,
        [OutboxError] = CASE WHEN @Reason IS NOT NULL THEN @Reason ELSE [OutboxError] END
    WHERE [ID] = @ID
      AND [OwnerUserID] = @OwnerUserID
      AND [OutboxState] = @ExpectedState
      AND [OutboxState] IN (N'Queued Undo', N'Pending Approval');
    SELECT @@ROWCOUNT AS [AffectedRows];
END;
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCancelMessageByState] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spInboxCancelMessageByState] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spInboxCancelMessageByState] TO [cdp_UI];
GO

-- =============================================================================
-- 2. Database Role Grant Alignment for User-Writable Inbox Entities
-- =============================================================================

-- MJ: Inbox Accounts (UI: R/C/U/D; Developer: none; Integration: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxAccount] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxAccount] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxAccounts] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxAccounts] FROM [cdp_Developer], [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxAccounts] FROM [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxAccounts] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxAccount] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxAccount] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxAccount] TO [cdp_UI];
GO

-- MJ: Inbox Categories (UI: R/C/U/D; Developer: R/C/U/D; Integration: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxCategory] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxCategory] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxCategories] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxCategories] FROM [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxCategories] FROM [cdp_UI], [cdp_Developer];
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxCategories] TO [cdp_UI], [cdp_Developer];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxCategory] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxCategory] FROM [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxCategory] TO [cdp_UI], [cdp_Developer];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxCategory] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxCategory] FROM [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxCategory] TO [cdp_UI], [cdp_Developer];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxCategory] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxCategory] FROM [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxCategory] TO [cdp_UI], [cdp_Developer];
GO

-- MJ: Inbox Entity Links (UI: R/C/U/D; Developer: none; Integration: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxEntityLink] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxEntityLink] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxEntityLinks] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxEntityLinks] FROM [cdp_Developer], [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxEntityLinks] FROM [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxEntityLinks] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityLink] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxEntityLink] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityLink] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxEntityLink] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityLink] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityLink] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxEntityLink] TO [cdp_UI];
GO

-- MJ: Inbox Rules (UI: R/C/U/D; Developer: none; Integration: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxRule] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxRule] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxRules] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxRules] FROM [cdp_Developer], [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxRules] FROM [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxRules] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxRule] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxRule] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxRule] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxRule] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxRule] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxRule] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxRule] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxRule] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxRule] TO [cdp_UI];
GO

-- MJ: Inbox Governance Policies (UI: R/C/U, NO Delete; Developer: none; Integration: none)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxGovernancePolicy] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[InboxGovernancePolicy] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] FROM PUBLIC;
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] FROM [cdp_Developer], [cdp_Integration];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] FROM [cdp_UI];
GRANT SELECT ON [${flyway:defaultSchema}].[vwInboxGovernancePolicies] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateInboxGovernancePolicy] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] FROM [cdp_Developer], [cdp_Integration];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateInboxGovernancePolicy] TO [cdp_UI];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteInboxGovernancePolicy] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
GO
