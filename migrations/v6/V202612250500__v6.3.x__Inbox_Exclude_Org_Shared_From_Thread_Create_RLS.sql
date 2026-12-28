-- =============================================================================
-- MemberJunction Unified Inbox v3 — Exclude Org Shared From Thread Create RLS
-- =============================================================================
-- Restricts raw UI Create RLS on MJ: Inbox Threads to rows owned by the caller
-- on non-'Org Shared' accounts, preventing revoked or unauthorized UI users
-- from planting Thread rows on an 'Org Shared' account.
--
-- Shared threads are already created as the System user inside
-- InboxService.createOutboundThread and sync/ingestion.
--
-- MJ: Inbox Messages intentionally keeps 'UI: Own Inbox Rows by OwnerUserID'
-- for CreateRLSFilterID (because SendOrReply, DraftReply, and ProposeDraft
-- create shared-account messages as the caller) and enforces Org Shared,
-- cross-account ThreadID, and Direction='Inbound' refusal inside
-- MJInboxMessageEntityServer.
-- =============================================================================

UPDATE [ep]
SET
    [ep].[CreateRLSFilterID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'
FROM [${flyway:defaultSchema}].[EntityPermission] [ep]
INNER JOIN [${flyway:defaultSchema}].[Entity] [e]
    ON [e].[ID] = [ep].[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] [r]
    ON [r].[ID] = [ep].[RoleID]
WHERE [e].[Name] = N'MJ: Inbox Threads'
  AND [r].[Name] = N'UI'
  AND [ep].[Type] = N'Allow';
GO
