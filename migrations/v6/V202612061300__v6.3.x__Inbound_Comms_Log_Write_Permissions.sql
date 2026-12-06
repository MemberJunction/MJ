-- =============================================================================
-- Restrict MJ: Communication Logs inbound (Direction = 'Receiving') writes and
-- deletes to the System role at the EntityPermission / RLS layer (defense-in-depth
-- alongside MJCommunicationLogEntityServer).
--
-- 1. Seeds RLS filter `Non-System: Communication Logs - Sending Direction Only`
--    so Developer and Integration roles can continue operating on outbound
--    (Direction = 'Sending') logs while Direction = 'Receiving' writes and
--    deletes are refused for all non-System roles.
-- 2. Keeps UI role read-only on MJ: Communication Logs.
-- 3. Ensures the built-in System role holds full unfiltered CRUD on
--    MJ: Communication Logs for the verified inbound ingress pipeline.
-- =============================================================================

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'E25CA319-AD26-4BF5-88C3-67429294F08B',
    N'Non-System: Communication Logs - Sending Direction Only',
    N'Restricts non-System Create/Update/Delete operations on MJ: Communication Logs to outbound (Direction = Sending) rows so inbound Receiving rows can only be persisted by the verified server ingress pipeline.',
    N'[Direction] = ''Sending''',
    N'{"FilterText":{"postgresql":"\"Direction\" = ''Sending''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'E25CA319-AD26-4BF5-88C3-67429294F08B'
       OR [Name] = N'Non-System: Communication Logs - Sending Direction Only'
);
GO

UPDATE ep
SET ep.[CreateRLSFilterID] = 'E25CA319-AD26-4BF5-88C3-67429294F08B',
    ep.[UpdateRLSFilterID] = 'E25CA319-AD26-4BF5-88C3-67429294F08B',
    ep.[DeleteRLSFilterID] = 'E25CA319-AD26-4BF5-88C3-67429294F08B'
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6'
  AND r.[Name] IN (N'Developer', N'Integration')
  AND ep.[Type] = N'Allow';
GO

UPDATE ep
SET ep.[CanRead] = 1,
    ep.[CanCreate] = 0,
    ep.[CanUpdate] = 0,
    ep.[CanDelete] = 0
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE ep.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6'
  AND r.[Name] = N'UI'
  AND ep.[Type] = N'Allow';
GO

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT
    '3F7C77E7-2576-4ED4-93F3-4FBFB1CACB69',
    '46248F34-2837-EF11-86D4-6045BDEE16E6',
    r.[ID],
    N'Allow',
    1,
    1,
    1,
    1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = '46248F34-2837-EF11-86D4-6045BDEE16E6'
        AND ep.[RoleID] = r.[ID]
        AND ep.[Type] = N'Allow'
  );
GO
