-- =============================================================================
-- MemberJunction Unified Inbox v3 — Exclude Org Shared Rows from UI RLS
-- =============================================================================
-- Restricts raw UI Read, Update, and Delete RLS on MJ: Inbox Threads and
-- MJ: Inbox Messages to rows owned by the caller on non-'Org Shared' accounts.
-- After a grant on an 'Org Shared' account is revoked, a former grantee can no
-- longer read, update, or delete their own outbound replies or drafts directly
-- through RunView or GraphQL; shared rows are served solely through
-- grant-checked Inbox server operations.
--
-- MJ: Inbox Categories retains 'UI: Own Inbox Rows by OwnerUserID' (it has no
-- AccountID column).
-- =============================================================================

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] (
    [ID],
    [Name],
    [Description],
    [FilterText],
    [PlatformVariants]
)
SELECT
    'AD7F9CD1-A591-432E-B083-E9B66F0772FD',
    N'UI: Own Non-Shared Inbox Rows',
    N'Restricts raw UI reads, updates, and deletes on Inbox threads and messages strictly to the owning user while excluding Org Shared accounts (which are served only through grant-checked server operations).',
    N'([OwnerUserID] = ''{{UserID}}'' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[InboxAccount] [a] WHERE [a].[ID] = [AccountID] AND [a].[AccountScope] = N''Org Shared''))',
    N'{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"InboxAccount\" a WHERE a.\"ID\" = \"AccountID\" AND a.\"AccountScope\" = ''Org Shared''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'
       OR [Name] = N'UI: Own Non-Shared Inbox Rows'
);
GO

UPDATE [ep]
SET
    [ep].[ReadRLSFilterID]   = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD',
    [ep].[UpdateRLSFilterID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD',
    [ep].[DeleteRLSFilterID] = 'AD7F9CD1-A591-432E-B083-E9B66F0772FD'
FROM [${flyway:defaultSchema}].[EntityPermission] [ep]
INNER JOIN [${flyway:defaultSchema}].[Entity] [e]
    ON [e].[ID] = [ep].[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] [r]
    ON [r].[ID] = [ep].[RoleID]
WHERE [e].[Name] IN (N'MJ: Inbox Threads', N'MJ: Inbox Messages')
  AND [r].[Name] = N'UI'
  AND [ep].[Type] = N'Allow';
GO
