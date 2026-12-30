-- Declared (virtual) columns.
--
-- Everything below was written by the MemberJunction CodeGen tool: the settings and records of the
-- declared columns, their EntityField rows, and the views, procedures and permissions of the 14
-- entities that have one or copy one. Do not edit it by hand. Run CodeGen again and replace it all.
-- Left out: the delete procedures of MJ: Actions, MJ: AI Agents and MJ: Applications, and two entity
-- attributes, which CodeGen writes the same without this change.

-- =============================================================================
-- CodeGen output
-- =============================================================================
/* SQL text to apply declared settings of MJ: Action Execution Logs.EntityActionID */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IncludeRelatedEntityNameFieldInBaseView] = 1, [AutoUpdateRelatedEntityInfo] = 0 WHERE [EntityID] = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityActionID';

/* SQL text to apply declared settings of MJ: Entity Action Filters.EntityActionID */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IncludeRelatedEntityNameFieldInBaseView] = 1, [AutoUpdateRelatedEntityInfo] = 0 WHERE [EntityID] = '39248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityActionID';

/* SQL text to apply declared settings of MJ: Entity Action Invocations.EntityActionID */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IncludeRelatedEntityNameFieldInBaseView] = 1, [AutoUpdateRelatedEntityInfo] = 0 WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityActionID';

/* SQL text to apply declared settings of MJ: Entity Action Params.EntityActionID */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IncludeRelatedEntityNameFieldInBaseView] = 1, [AutoUpdateRelatedEntityInfo] = 0 WHERE [EntityID] = '56248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityActionID';

/* SQL text to apply declared settings of MJ: Entity Field Permissions.EntityFieldID */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [RelatedEntityJoinFields] = '{"mode":"extend","fields":[{"field":"Entity","alias":"EntityFieldEntity"}]}', [AutoUpdateRelatedEntityInfo] = 0 WHERE [EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND [Name] = 'EntityFieldID';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Personas","Field":"Agent"},{"Entity":"MJ: AI Agent Personas","Field":"AgentID"},{"Entity":"MJ: AI Agent Personas","Field":"Persona"},{"Entity":"MJ: AI Agent Personas","Field":"PersonaID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Personas","Field":"Agent"},{"Entity":"MJ: AI Agent Personas","Field":"AgentID"},{"Entity":"MJ: AI Agent Personas","Field":"Persona"},{"Entity":"MJ: AI Agent Personas","Field":"PersonaID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Skill), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the skill''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Skills","Field":"Agent"},{"Entity":"MJ: AI Agent Skills","Field":"AgentID"},{"Entity":"MJ: AI Agent Skills","Field":"Skill"},{"Entity":"MJ: AI Agent Skills","Field":"SkillID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Skills","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Skill), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the skill''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Skills","Field":"Agent"},{"Entity":"MJ: AI Agent Skills","Field":"AgentID"},{"Entity":"MJ: AI Agent Skills","Field":"Skill"},{"Entity":"MJ: AI Agent Skills","Field":"SkillID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Skills","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '1F1EBDD5-84DA-4554-A029-87AFF327971D' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Model), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The model''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Model Personas","Field":"Model"},{"Entity":"MJ: AI Model Personas","Field":"ModelID"},{"Entity":"MJ: AI Model Personas","Field":"Persona"},{"Entity":"MJ: AI Model Personas","Field":"PersonaID"},{"Entity":"MJ: AI Models","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Model), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The model''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Model Personas","Field":"Model"},{"Entity":"MJ: AI Model Personas","Field":"ModelID"},{"Entity":"MJ: AI Model Personas","Field":"Persona"},{"Entity":"MJ: AI Model Personas","Field":"PersonaID"},{"Entity":"MJ: AI Models","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = 'D5493024-2F38-47A5-A6F2-B468A64640AD' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Skill), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The skill''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: AI Skill Actions","Field":"Action"},{"Entity":"MJ: AI Skill Actions","Field":"ActionID"},{"Entity":"MJ: AI Skill Actions","Field":"Skill"},{"Entity":"MJ: AI Skill Actions","Field":"SkillID"},{"Entity":"MJ: AI Skills","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Skill), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The skill''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: AI Skill Actions","Field":"Action"},{"Entity":"MJ: AI Skill Actions","Field":"ActionID"},{"Entity":"MJ: AI Skill Actions","Field":"Skill"},{"Entity":"MJ: AI Skill Actions","Field":"SkillID"},{"Entity":"MJ: AI Skills","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Application), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The application''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Application Roles","Field":"Application"},{"Entity":"MJ: Application Roles","Field":"ApplicationID"},{"Entity":"MJ: Application Roles","Field":"Role"},{"Entity":"MJ: Application Roles","Field":"RoleID"},{"Entity":"MJ: Applications","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Application), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The application''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Application Roles","Field":"Application"},{"Entity":"MJ: Application Roles","Field":"ApplicationID"},{"Entity":"MJ: Application Roles","Field":"Role"},{"Entity":"MJ: Application Roles","Field":"RoleID"},{"Entity":"MJ: Applications","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '6D3D08A7-12F2-42EA-BD15-128FBE4A4259' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '39248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(EntityAction), ''''), NULLIF(TRIM(InvocationType), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity action''s name, then the invocation type''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Action Invocation Types","Field":"Name"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityAction"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityActionID"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationType"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationTypeID"},{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(EntityAction), ''''), NULLIF(TRIM(InvocationType), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity action''s name, then the invocation type''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Action Invocation Types","Field":"Name"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityAction"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityActionID"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationType"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationTypeID"},{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '56248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Entity), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: Entities","Field":"Name"},{"Entity":"MJ: Entity Actions","Field":"Action"},{"Entity":"MJ: Entity Actions","Field":"ActionID"},{"Entity":"MJ: Entity Actions","Field":"Entity"},{"Entity":"MJ: Entity Actions","Field":"EntityID"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Entity), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: Entities","Field":"Name"},{"Entity":"MJ: Entity Actions","Field":"Action"},{"Entity":"MJ: Entity Actions","Field":"ActionID"},{"Entity":"MJ: Entity Actions","Field":"Entity"},{"Entity":"MJ: Entity Actions","Field":"EntityID"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '34248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(CONCAT_WS(''.'', NULLIF(TRIM(EntityFieldEntity), ''''), NULLIF(TRIM(EntityField), '''')), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The field as Entity.Field, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Field Permissions","Field":"EntityField"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldEntity"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldID"},{"Entity":"MJ: Entity Field Permissions","Field":"Role"},{"Entity":"MJ: Entity Field Permissions","Field":"RoleID"},{"Entity":"MJ: Entity Fields","Field":"Entity"},{"Entity":"MJ: Entity Fields","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(CONCAT_WS(''.'', NULLIF(TRIM(EntityFieldEntity), ''''), NULLIF(TRIM(EntityField), '''')), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The field as Entity.Field, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Field Permissions","Field":"EntityField"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldEntity"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldID"},{"Entity":"MJ: Entity Field Permissions","Field":"Role"},{"Entity":"MJ: Entity Field Permissions","Field":"RoleID"},{"Entity":"MJ: Entity Fields","Field":"Entity"},{"Entity":"MJ: Entity Fields","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' → '', NULLIF(TRIM(Task), ''''), NULLIF(TRIM(DependsOnTask), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The task''s name, then the name of the task it depends on."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Task Dependencies","Field":"DependsOnTask"},{"Entity":"MJ: Task Dependencies","Field":"DependsOnTaskID"},{"Entity":"MJ: Task Dependencies","Field":"Task"},{"Entity":"MJ: Task Dependencies","Field":"TaskID"},{"Entity":"MJ: Tasks","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' → '', NULLIF(TRIM(Task), ''''), NULLIF(TRIM(DependsOnTask), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The task''s name, then the name of the task it depends on."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Task Dependencies","Field":"DependsOnTask"},{"Entity":"MJ: Task Dependencies","Field":"DependsOnTaskID"},{"Entity":"MJ: Task Dependencies","Field":"Task"},{"Entity":"MJ: Task Dependencies","Field":"TaskID"},{"Entity":"MJ: Tasks","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = 'DD6EE217-00EC-4DE8-A2E6-489A08D4E524' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Suite), ''''), NULLIF(TRIM(Test), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The suite''s name, then the test''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Test Suite Tests","Field":"Suite"},{"Entity":"MJ: Test Suite Tests","Field":"SuiteID"},{"Entity":"MJ: Test Suite Tests","Field":"Test"},{"Entity":"MJ: Test Suite Tests","Field":"TestID"},{"Entity":"MJ: Test Suites","Field":"Name"},{"Entity":"MJ: Tests","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Suite), ''''), NULLIF(TRIM(Test), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The suite''s name, then the test''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Test Suite Tests","Field":"Suite"},{"Entity":"MJ: Test Suite Tests","Field":"SuiteID"},{"Entity":"MJ: Test Suite Tests","Field":"Test"},{"Entity":"MJ: Test Suite Tests","Field":"TestID"},{"Entity":"MJ: Test Suites","Field":"Name"},{"Entity":"MJ: Tests","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = '0325A316-D1DC-4DC7-947B-358C96860725' AND [Name] = 'RecordName';

/* SQL text to save declared column sources before the view changes */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_QUERY(k.Doc, '$.DeclaredColumn') AS Record,
        CASE WHEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') LIKE N'[[]%' THEN JSON_QUERY(k.Doc, '$.DeclaredColumn.Sources') END AS Sources) r
    CROSS APPLY (SELECT CASE WHEN r.Sources IS NOT NULL
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(JSON_MODIFY(r.Record, '$.Sources', JSON_QUERY(LEFT(r.Sources, LEN(r.Sources) - 1) + ISNULL((
        SELECT CASE WHEN EXISTS (SELECT 1 FROM OPENJSON(r.Sources)) THEN N',' ELSE N'' END + STRING_AGG(n.Source, N',')
        FROM OPENJSON(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM([User]), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The user''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Roles","Field":"Name"},{"Entity":"MJ: User Roles","Field":"Role"},{"Entity":"MJ: User Roles","Field":"RoleID"},{"Entity":"MJ: User Roles","Field":"User"},{"Entity":"MJ: User Roles","Field":"UserID"},{"Entity":"MJ: Users","Field":"Name"}]}', '$.Sources') WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows', Source nvarchar(max) '$' AS JSON) n
        WHERE NOT EXISTS (SELECT 1 FROM OPENJSON(r.Sources) WITH (Entity nvarchar(4000) '$.Entity', Field nvarchar(4000) '$.Field', OtherRows nvarchar(5) '$.OtherRows') s
            WHERE LOWER(s.Entity) = LOWER(n.Entity) AND LOWER(s.Field) = LOWER(n.Field)
                AND ISNULL(s.OtherRows, N'false') = ISNULL(n.OtherRows, N'false'))), N'') + N']'))))
        WHEN NOT EXISTS (SELECT 1 FROM OPENJSON(k.Doc) j WHERE j.[key] = N'DeclaredColumn')
            THEN JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM([User]), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The user''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Roles","Field":"Name"},{"Entity":"MJ: User Roles","Field":"Role"},{"Entity":"MJ: User Roles","Field":"RoleID"},{"Entity":"MJ: User Roles","Field":"User"},{"Entity":"MJ: User Roles","Field":"UserID"},{"Entity":"MJ: Users","Field":"Name"}]}'))
        ELSE k.Doc END AS Doc) p) WHERE [EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';

/* Index for Foreign Keys for AIAgentPersona */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentPersona
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentPersona_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPersona]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPersona]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentPersona_AgentID ON [${flyway:defaultSchema}].[AIAgentPersona] ([AgentID]);

-- Index for foreign key PersonaID in table AIAgentPersona
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentPersona_PersonaID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPersona]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentPersona]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PersonaID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentPersona_PersonaID ON [${flyway:defaultSchema}].[AIAgentPersona] ([PersonaID]);

/* Base View SQL for MJ: AI Agent Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: vwAIAgentPersonas
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Personas
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentPersona
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAIAgentPersonas]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJAIPersona_PersonaID.[Name] AS [Persona],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJAIAgent_AgentID.[Name]), N''), NULLIF(TRIM(MJAIPersona_PersonaID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[AIAgentPersona] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPersona] AS MJAIPersona_PersonaID
  ON
    [a].[PersonaID] = MJAIPersona_PersonaID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: AI Agent Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: Permissions for vwAIAgentPersonas
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentPersonas] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Agent Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: spCreateAIAgentPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentPersona]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @PersonaID uniqueidentifier,
    @IsDefault bit = NULL,
    @Sequence int = NULL,
    @IsAllowed bit = NULL,
    @StyleOverride_Clear bit = 0,
    @StyleOverride nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentPersona]
            (
                [ID],
                [AgentID],
                [PersonaID],
                [IsDefault],
                [Sequence],
                [IsAllowed],
                [StyleOverride]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                @PersonaID,
                ISNULL(@IsDefault, 0),
                ISNULL(@Sequence, 0),
                ISNULL(@IsAllowed, 1),
                CASE WHEN @StyleOverride_Clear = 1 THEN NULL ELSE ISNULL(@StyleOverride, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentPersona]
            (
                [AgentID],
                [PersonaID],
                [IsDefault],
                [Sequence],
                [IsAllowed],
                [StyleOverride]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                @PersonaID,
                ISNULL(@IsDefault, 0),
                ISNULL(@Sequence, 0),
                ISNULL(@IsAllowed, 1),
                CASE WHEN @StyleOverride_Clear = 1 THEN NULL ELSE ISNULL(@StyleOverride, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentPersonas] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Agent Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Agent Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: spUpdateAIAgentPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentPersona]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @PersonaID uniqueidentifier = NULL,
    @IsDefault bit = NULL,
    @Sequence int = NULL,
    @IsAllowed bit = NULL,
    @StyleOverride_Clear bit = 0,
    @StyleOverride nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentPersona]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [PersonaID] = ISNULL(@PersonaID, [PersonaID]),
        [IsDefault] = ISNULL(@IsDefault, [IsDefault]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [IsAllowed] = ISNULL(@IsAllowed, [IsAllowed]),
        [StyleOverride] = CASE WHEN @StyleOverride_Clear = 1 THEN NULL ELSE ISNULL(@StyleOverride, [StyleOverride]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentPersonas] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentPersonas]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentPersona table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentPersona]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentPersona];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentPersona
ON [${flyway:defaultSchema}].[AIAgentPersona]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentPersona]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentPersona] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Agent Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Agent Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Personas
-- Item: spDeleteAIAgentPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentPersona]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentPersona]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Agent Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentPersona] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for AIAgentSkill */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentSkill
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentSkill_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentSkill]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentSkill]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentSkill_AgentID ON [${flyway:defaultSchema}].[AIAgentSkill] ([AgentID]);

-- Index for foreign key SkillID in table AIAgentSkill
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentSkill_SkillID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentSkill]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentSkill]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SkillID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentSkill_SkillID ON [${flyway:defaultSchema}].[AIAgentSkill] ([SkillID]);

/* Base View SQL for MJ: AI Agent Skills */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: vwAIAgentSkills
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Skills
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentSkill
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAIAgentSkills]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJAISkill_SkillID.[Name] AS [Skill],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJAIAgent_AgentID.[Name]), N''), NULLIF(TRIM(MJAISkill_SkillID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[AIAgentSkill] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AISkill] AS MJAISkill_SkillID
  ON
    [a].[SkillID] = MJAISkill_SkillID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: AI Agent Skills */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: Permissions for vwAIAgentSkills
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentSkills] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Agent Skills */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: spCreateAIAgentSkill
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentSkill
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentSkill]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentSkill];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentSkill]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @SkillID uniqueidentifier,
    @Status nvarchar(20) = NULL,
    @AllowMetadataSyncUpdate bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentSkill]
            (
                [ID],
                [AgentID],
                [SkillID],
                [Status],
                [AllowMetadataSyncUpdate]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                @SkillID,
                ISNULL(@Status, 'Active'),
                ISNULL(@AllowMetadataSyncUpdate, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentSkill]
            (
                [AgentID],
                [SkillID],
                [Status],
                [AllowMetadataSyncUpdate]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                @SkillID,
                ISNULL(@Status, 'Active'),
                ISNULL(@AllowMetadataSyncUpdate, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentSkills] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Agent Skills */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentSkill] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Agent Skills */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: spUpdateAIAgentSkill
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentSkill
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentSkill]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentSkill];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentSkill]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @SkillID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @AllowMetadataSyncUpdate bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentSkill]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [SkillID] = ISNULL(@SkillID, [SkillID]),
        [Status] = ISNULL(@Status, [Status]),
        [AllowMetadataSyncUpdate] = ISNULL(@AllowMetadataSyncUpdate, [AllowMetadataSyncUpdate]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentSkills] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentSkills]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentSkill table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentSkill]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentSkill];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentSkill
ON [${flyway:defaultSchema}].[AIAgentSkill]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentSkill]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentSkill] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Agent Skills */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentSkill] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Agent Skills */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent Skills
-- Item: spDeleteAIAgentSkill
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentSkill
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentSkill]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentSkill];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentSkill]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentSkill]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Agent Skills */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentSkill] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for AIModelPersona */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ModelID in table AIModelPersona
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIModelPersona_ModelID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIModelPersona]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIModelPersona]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ModelID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIModelPersona_ModelID ON [${flyway:defaultSchema}].[AIModelPersona] ([ModelID]);

-- Index for foreign key PersonaID in table AIModelPersona
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIModelPersona_PersonaID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIModelPersona]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIModelPersona]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PersonaID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIModelPersona_PersonaID ON [${flyway:defaultSchema}].[AIModelPersona] ([PersonaID]);

/* Base View SQL for MJ: AI Model Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: vwAIModelPersonas
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Model Personas
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIModelPersona
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAIModelPersonas]
AS
SELECT
    a.*,
    MJAIModel_ModelID.[Name] AS [Model],
    MJAIPersona_PersonaID.[Name] AS [Persona],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJAIModel_ModelID.[Name]), N''), NULLIF(TRIM(MJAIPersona_PersonaID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[AIModelPersona] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIModel] AS MJAIModel_ModelID
  ON
    [a].[ModelID] = MJAIModel_ModelID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPersona] AS MJAIPersona_PersonaID
  ON
    [a].[PersonaID] = MJAIPersona_PersonaID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: AI Model Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: Permissions for vwAIModelPersonas
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIModelPersonas] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Model Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: spCreateAIModelPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIModelPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIModelPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIModelPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIModelPersona]
    @ID uniqueidentifier = NULL,
    @ModelID uniqueidentifier,
    @PersonaID uniqueidentifier,
    @Sequence int = NULL,
    @IsSupported bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIModelPersona]
            (
                [ID],
                [ModelID],
                [PersonaID],
                [Sequence],
                [IsSupported]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ModelID,
                @PersonaID,
                ISNULL(@Sequence, 0),
                ISNULL(@IsSupported, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIModelPersona]
            (
                [ModelID],
                [PersonaID],
                [Sequence],
                [IsSupported]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ModelID,
                @PersonaID,
                ISNULL(@Sequence, 0),
                ISNULL(@IsSupported, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIModelPersonas] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Model Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIModelPersona] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Model Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: spUpdateAIModelPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIModelPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIModelPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIModelPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIModelPersona]
    @ID uniqueidentifier,
    @ModelID uniqueidentifier = NULL,
    @PersonaID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @IsSupported bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIModelPersona]
    SET
        [ModelID] = ISNULL(@ModelID, [ModelID]),
        [PersonaID] = ISNULL(@PersonaID, [PersonaID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [IsSupported] = ISNULL(@IsSupported, [IsSupported]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIModelPersonas] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIModelPersonas]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIModelPersona table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIModelPersona]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIModelPersona];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIModelPersona
ON [${flyway:defaultSchema}].[AIModelPersona]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIModelPersona]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIModelPersona] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Model Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIModelPersona] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Model Personas */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Model Personas
-- Item: spDeleteAIModelPersona
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIModelPersona
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIModelPersona]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIModelPersona];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIModelPersona]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIModelPersona]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Model Personas */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIModelPersona] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for AISkillAction */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SkillID in table AISkillAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AISkillAction_SkillID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SkillID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AISkillAction_SkillID ON [${flyway:defaultSchema}].[AISkillAction] ([SkillID]);

-- Index for foreign key ActionID in table AISkillAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AISkillAction_ActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AISkillAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AISkillAction_ActionID ON [${flyway:defaultSchema}].[AISkillAction] ([ActionID]);

/* Base View SQL for MJ: AI Skill Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: vwAISkillActions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Skill Actions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AISkillAction
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwAISkillActions]
AS
SELECT
    a.*,
    MJAISkill_SkillID.[Name] AS [Skill],
    MJAction_ActionID.[Name] AS [Action],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJAISkill_SkillID.[Name]), N''), NULLIF(TRIM(MJAction_ActionID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[AISkillAction] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AISkill] AS MJAISkill_SkillID
  ON
    [a].[SkillID] = MJAISkill_SkillID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Action] AS MJAction_ActionID
  ON
    [a].[ActionID] = MJAction_ActionID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: AI Skill Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: Permissions for vwAISkillActions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAISkillActions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Skill Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: spCreateAISkillAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AISkillAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAISkillAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAISkillAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAISkillAction]
    @ID uniqueidentifier = NULL,
    @SkillID uniqueidentifier,
    @ActionID uniqueidentifier,
    @ExposeToModel bit = NULL,
    @Role nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AISkillAction]
            (
                [ID],
                [SkillID],
                [ActionID],
                [ExposeToModel],
                [Role]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SkillID,
                @ActionID,
                ISNULL(@ExposeToModel, 1),
                ISNULL(@Role, 'Tool')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AISkillAction]
            (
                [SkillID],
                [ActionID],
                [ExposeToModel],
                [Role]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SkillID,
                @ActionID,
                ISNULL(@ExposeToModel, 1),
                ISNULL(@Role, 'Tool')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAISkillActions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Skill Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAISkillAction] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Skill Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: spUpdateAISkillAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AISkillAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAISkillAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAISkillAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAISkillAction]
    @ID uniqueidentifier,
    @SkillID uniqueidentifier = NULL,
    @ActionID uniqueidentifier = NULL,
    @ExposeToModel bit = NULL,
    @Role nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AISkillAction]
    SET
        [SkillID] = ISNULL(@SkillID, [SkillID]),
        [ActionID] = ISNULL(@ActionID, [ActionID]),
        [ExposeToModel] = ISNULL(@ExposeToModel, [ExposeToModel]),
        [Role] = ISNULL(@Role, [Role]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAISkillActions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAISkillActions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AISkillAction table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAISkillAction]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAISkillAction];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAISkillAction
ON [${flyway:defaultSchema}].[AISkillAction]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AISkillAction]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AISkillAction] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Skill Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAISkillAction] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Skill Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Skill Actions
-- Item: spDeleteAISkillAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AISkillAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAISkillAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAISkillAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAISkillAction]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AISkillAction]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Skill Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAISkillAction] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for ApplicationRole */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ApplicationID in table ApplicationRole
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ApplicationRole_ApplicationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ApplicationRole]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ApplicationRole]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ApplicationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ApplicationRole_ApplicationID ON [${flyway:defaultSchema}].[ApplicationRole] ([ApplicationID]);

-- Index for foreign key RoleID in table ApplicationRole
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ApplicationRole_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ApplicationRole]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ApplicationRole]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ApplicationRole_RoleID ON [${flyway:defaultSchema}].[ApplicationRole] ([RoleID]);

/* Base View SQL for MJ: Application Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: vwApplicationRoles
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Application Roles
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ApplicationRole
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwApplicationRoles]
AS
SELECT
    a.*,
    MJApplication_ApplicationID.[Name] AS [Application],
    MJRole_RoleID.[Name] AS [Role],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJApplication_ApplicationID.[Name]), N''), NULLIF(TRIM(MJRole_RoleID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[ApplicationRole] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Application] AS MJApplication_ApplicationID
  ON
    [a].[ApplicationID] = MJApplication_ApplicationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [a].[RoleID] = MJRole_RoleID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Application Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: Permissions for vwApplicationRoles
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwApplicationRoles] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Application Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: spCreateApplicationRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ApplicationRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateApplicationRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateApplicationRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateApplicationRole]
    @ID uniqueidentifier = NULL,
    @ApplicationID uniqueidentifier,
    @RoleID uniqueidentifier,
    @CanAccess bit = NULL,
    @CanAdmin bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ApplicationRole]
            (
                [ID],
                [ApplicationID],
                [RoleID],
                [CanAccess],
                [CanAdmin]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ApplicationID,
                @RoleID,
                ISNULL(@CanAccess, 1),
                ISNULL(@CanAdmin, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ApplicationRole]
            (
                [ApplicationID],
                [RoleID],
                [CanAccess],
                [CanAdmin]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ApplicationID,
                @RoleID,
                ISNULL(@CanAccess, 1),
                ISNULL(@CanAdmin, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwApplicationRoles] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Application Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateApplicationRole] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Application Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: spUpdateApplicationRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ApplicationRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateApplicationRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateApplicationRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateApplicationRole]
    @ID uniqueidentifier,
    @ApplicationID uniqueidentifier = NULL,
    @RoleID uniqueidentifier = NULL,
    @CanAccess bit = NULL,
    @CanAdmin bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ApplicationRole]
    SET
        [ApplicationID] = ISNULL(@ApplicationID, [ApplicationID]),
        [RoleID] = ISNULL(@RoleID, [RoleID]),
        [CanAccess] = ISNULL(@CanAccess, [CanAccess]),
        [CanAdmin] = ISNULL(@CanAdmin, [CanAdmin]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwApplicationRoles] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwApplicationRoles]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ApplicationRole table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateApplicationRole]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateApplicationRole];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateApplicationRole
ON [${flyway:defaultSchema}].[ApplicationRole]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ApplicationRole]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ApplicationRole] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Application Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateApplicationRole] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Application Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Application Roles
-- Item: spDeleteApplicationRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ApplicationRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteApplicationRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteApplicationRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteApplicationRole]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ApplicationRole]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Application Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplicationRole] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for EntityAction */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table EntityAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAction_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAction_EntityID ON [${flyway:defaultSchema}].[EntityAction] ([EntityID]);

-- Index for foreign key ActionID in table EntityAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAction_ActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAction_ActionID ON [${flyway:defaultSchema}].[EntityAction] ([ActionID]);

-- Index for foreign key ScopeEntityID in table EntityAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAction_ScopeEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScopeEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAction_ScopeEntityID ON [${flyway:defaultSchema}].[EntityAction] ([ScopeEntityID]);

-- Index for foreign key ScopeRecordID in table EntityAction
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAction_ScopeRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAction]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScopeRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAction_ScopeRecordID ON [${flyway:defaultSchema}].[EntityAction] ([ScopeRecordID]);

/* Base View SQL for MJ: Entity Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: vwEntityActions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Actions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityAction
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwEntityActions]
AS
SELECT
    e.*,
    MJEntity_EntityID.[Name] AS [Entity],
    MJAction_ActionID.[Name] AS [Action],
    MJEntity_ScopeEntityID.[Name] AS [ScopeEntity],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJEntity_EntityID.[Name]), N''), NULLIF(TRIM(MJAction_ActionID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[EntityAction] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [e].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Action] AS MJAction_ActionID
  ON
    [e].[ActionID] = MJAction_ActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_ScopeEntityID
  ON
    [e].[ScopeEntityID] = MJEntity_ScopeEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActions] TO [cdp_UI], [cdp_Integration], [cdp_Developer];

/* Base View Permissions SQL for MJ: Entity Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: Permissions for vwEntityActions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActions] TO [cdp_UI], [cdp_Integration], [cdp_Developer];

/* spCreate SQL for MJ: Entity Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: spCreateEntityAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityAction]
    @EntityID uniqueidentifier,
    @ActionID uniqueidentifier,
    @Status nvarchar(20) = NULL,
    @ID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @ScopeEntityID_Clear bit = 0,
    @ScopeEntityID uniqueidentifier = NULL,
    @ScopeRecordID_Clear bit = 0,
    @ScopeRecordID nvarchar(450) = NULL,
    @LoggingMode nvarchar(20) = NULL,
    @RunMode nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityAction]
            (
                [ID],
                [EntityID],
                [ActionID],
                [Status],
                [Sequence],
                [ScopeEntityID],
                [ScopeRecordID],
                [LoggingMode],
                [RunMode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityID,
                @ActionID,
                ISNULL(@Status, 'Pending'),
                ISNULL(@Sequence, 0),
                CASE WHEN @ScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeEntityID, NULL) END,
                CASE WHEN @ScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeRecordID, NULL) END,
                ISNULL(@LoggingMode, 'All'),
                ISNULL(@RunMode, 'Inline')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityAction]
            (
                [EntityID],
                [ActionID],
                [Status],
                [Sequence],
                [ScopeEntityID],
                [ScopeRecordID],
                [LoggingMode],
                [RunMode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityID,
                @ActionID,
                ISNULL(@Status, 'Pending'),
                ISNULL(@Sequence, 0),
                CASE WHEN @ScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeEntityID, NULL) END,
                CASE WHEN @ScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeRecordID, NULL) END,
                ISNULL(@LoggingMode, 'All'),
                ISNULL(@RunMode, 'Inline')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityActions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] TO [cdp_Integration], [cdp_Developer];

/* spCreate Permissions for MJ: Entity Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAction] TO [cdp_Integration], [cdp_Developer];

/* spUpdate SQL for MJ: Entity Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: spUpdateEntityAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityAction]
    @EntityID uniqueidentifier = NULL,
    @ActionID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @ID uniqueidentifier,
    @Sequence int = NULL,
    @ScopeEntityID_Clear bit = 0,
    @ScopeEntityID uniqueidentifier = NULL,
    @ScopeRecordID_Clear bit = 0,
    @ScopeRecordID nvarchar(450) = NULL,
    @LoggingMode nvarchar(20) = NULL,
    @RunMode nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityAction]
    SET
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [ActionID] = ISNULL(@ActionID, [ActionID]),
        [Status] = ISNULL(@Status, [Status]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [ScopeEntityID] = CASE WHEN @ScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeEntityID, [ScopeEntityID]) END,
        [ScopeRecordID] = CASE WHEN @ScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ScopeRecordID, [ScopeRecordID]) END,
        [LoggingMode] = ISNULL(@LoggingMode, [LoggingMode]),
        [RunMode] = ISNULL(@RunMode, [RunMode]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityActions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityActions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] TO [cdp_Integration], [cdp_Developer]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityAction table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityAction]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityAction];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityAction
ON [${flyway:defaultSchema}].[EntityAction]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityAction]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityAction] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAction] TO [cdp_Integration], [cdp_Developer];

/* spDelete SQL for MJ: Entity Actions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Actions
-- Item: spDeleteEntityAction
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityAction
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityAction]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityAction];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityAction]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityAction]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] TO [cdp_Integration], [cdp_Developer];

/* spDelete Permissions for MJ: Entity Actions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAction] TO [cdp_Integration], [cdp_Developer];

/* Index for Foreign Keys for EntityFieldPermission */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityFieldID in table EntityFieldPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityFieldPermission_EntityFieldID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityFieldPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityFieldPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityFieldID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityFieldPermission_EntityFieldID ON [${flyway:defaultSchema}].[EntityFieldPermission] ([EntityFieldID]);

-- Index for foreign key RoleID in table EntityFieldPermission
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityFieldPermission_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityFieldPermission]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityFieldPermission]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityFieldPermission_RoleID ON [${flyway:defaultSchema}].[EntityFieldPermission] ([RoleID]);

/* Base View SQL for MJ: Entity Field Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: vwEntityFieldPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Field Permissions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityFieldPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwEntityFieldPermissions]
AS
SELECT
    e.*,
    MJEntityField_EntityFieldID.[Name] AS [EntityField],
    MJEntityField_EntityFieldID.[Entity] AS [EntityFieldEntity],
    MJRole_RoleID.[Name] AS [Role],
    NULLIF(CONCAT_WS(N' · ', NULLIF(CONCAT_WS(N'.', NULLIF(TRIM(MJEntityField_EntityFieldID.[Entity]), N''), NULLIF(TRIM(MJEntityField_EntityFieldID.[Name]), N'')), N''), NULLIF(TRIM(MJRole_RoleID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[EntityFieldPermission] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwEntityFields] AS MJEntityField_EntityFieldID
  ON
    [e].[EntityFieldID] = MJEntityField_EntityFieldID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [e].[RoleID] = MJRole_RoleID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Entity Field Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: Permissions for vwEntityFieldPermissions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityFieldPermissions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Entity Field Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: spCreateEntityFieldPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityFieldPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityFieldPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityFieldPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityFieldPermission]
    @ID uniqueidentifier = NULL,
    @EntityFieldID uniqueidentifier,
    @RoleID uniqueidentifier,
    @ReadAccess nvarchar(20) = NULL,
    @UpdateAccess nvarchar(20) = NULL,
    @CreateAccess nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityFieldPermission]
            (
                [ID],
                [EntityFieldID],
                [RoleID],
                [ReadAccess],
                [UpdateAccess],
                [CreateAccess]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityFieldID,
                @RoleID,
                ISNULL(@ReadAccess, 'No Access'),
                ISNULL(@UpdateAccess, 'No Access'),
                ISNULL(@CreateAccess, 'No Access')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityFieldPermission]
            (
                [EntityFieldID],
                [RoleID],
                [ReadAccess],
                [UpdateAccess],
                [CreateAccess]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityFieldID,
                @RoleID,
                ISNULL(@ReadAccess, 'No Access'),
                ISNULL(@UpdateAccess, 'No Access'),
                ISNULL(@CreateAccess, 'No Access')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityFieldPermissions] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Entity Field Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityFieldPermission] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Entity Field Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: spUpdateEntityFieldPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityFieldPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityFieldPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityFieldPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityFieldPermission]
    @ID uniqueidentifier,
    @EntityFieldID uniqueidentifier = NULL,
    @RoleID uniqueidentifier = NULL,
    @ReadAccess nvarchar(20) = NULL,
    @UpdateAccess nvarchar(20) = NULL,
    @CreateAccess nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityFieldPermission]
    SET
        [EntityFieldID] = ISNULL(@EntityFieldID, [EntityFieldID]),
        [RoleID] = ISNULL(@RoleID, [RoleID]),
        [ReadAccess] = ISNULL(@ReadAccess, [ReadAccess]),
        [UpdateAccess] = ISNULL(@UpdateAccess, [UpdateAccess]),
        [CreateAccess] = ISNULL(@CreateAccess, [CreateAccess]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityFieldPermissions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityFieldPermissions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityFieldPermission table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityFieldPermission]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityFieldPermission];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityFieldPermission
ON [${flyway:defaultSchema}].[EntityFieldPermission]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityFieldPermission]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityFieldPermission] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Field Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityFieldPermission] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Entity Field Permissions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Field Permissions
-- Item: spDeleteEntityFieldPermission
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityFieldPermission
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityFieldPermission]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityFieldPermission];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityFieldPermission]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityFieldPermission]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Entity Field Permissions */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityFieldPermission] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for TaskDependency */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key TaskID in table TaskDependency
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TaskDependency_TaskID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TaskDependency]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TaskDependency]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TaskID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TaskDependency_TaskID ON [${flyway:defaultSchema}].[TaskDependency] ([TaskID]);

-- Index for foreign key DependsOnTaskID in table TaskDependency
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TaskDependency_DependsOnTaskID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TaskDependency]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TaskDependency]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DependsOnTaskID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TaskDependency_DependsOnTaskID ON [${flyway:defaultSchema}].[TaskDependency] ([DependsOnTaskID]);

/* Base View SQL for MJ: Task Dependencies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: vwTaskDependencies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Task Dependencies
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TaskDependency
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwTaskDependencies]
AS
SELECT
    t.*,
    MJTask_TaskID.[Name] AS [Task],
    MJTask_DependsOnTaskID.[Name] AS [DependsOnTask],
    NULLIF(CONCAT_WS(N' → ', NULLIF(TRIM(MJTask_TaskID.[Name]), N''), NULLIF(TRIM(MJTask_DependsOnTaskID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[TaskDependency] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Task] AS MJTask_TaskID
  ON
    [t].[TaskID] = MJTask_TaskID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Task] AS MJTask_DependsOnTaskID
  ON
    [t].[DependsOnTaskID] = MJTask_DependsOnTaskID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Task Dependencies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: Permissions for vwTaskDependencies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTaskDependencies] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Task Dependencies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: spCreateTaskDependency
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TaskDependency
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTaskDependency]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTaskDependency];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTaskDependency]
    @ID uniqueidentifier = NULL,
    @TaskID uniqueidentifier,
    @DependsOnTaskID uniqueidentifier,
    @DependencyType nvarchar(50) = NULL,
    @Condition_Clear bit = 0,
    @Condition nvarchar(MAX) = NULL,
    @Priority int = NULL,
    @Sequence int = NULL,
    @ExclusiveGroup_Clear bit = 0,
    @ExclusiveGroup nvarchar(255) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TaskDependency]
            (
                [ID],
                [TaskID],
                [DependsOnTaskID],
                [DependencyType],
                [Condition],
                [Priority],
                [Sequence],
                [ExclusiveGroup]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @TaskID,
                @DependsOnTaskID,
                ISNULL(@DependencyType, 'Prerequisite'),
                CASE WHEN @Condition_Clear = 1 THEN NULL ELSE ISNULL(@Condition, NULL) END,
                ISNULL(@Priority, 0),
                ISNULL(@Sequence, 0),
                CASE WHEN @ExclusiveGroup_Clear = 1 THEN NULL ELSE ISNULL(@ExclusiveGroup, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TaskDependency]
            (
                [TaskID],
                [DependsOnTaskID],
                [DependencyType],
                [Condition],
                [Priority],
                [Sequence],
                [ExclusiveGroup]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @TaskID,
                @DependsOnTaskID,
                ISNULL(@DependencyType, 'Prerequisite'),
                CASE WHEN @Condition_Clear = 1 THEN NULL ELSE ISNULL(@Condition, NULL) END,
                ISNULL(@Priority, 0),
                ISNULL(@Sequence, 0),
                CASE WHEN @ExclusiveGroup_Clear = 1 THEN NULL ELSE ISNULL(@ExclusiveGroup, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTaskDependencies] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Task Dependencies */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTaskDependency] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Task Dependencies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: spUpdateTaskDependency
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TaskDependency
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTaskDependency]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTaskDependency];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTaskDependency]
    @ID uniqueidentifier,
    @TaskID uniqueidentifier = NULL,
    @DependsOnTaskID uniqueidentifier = NULL,
    @DependencyType nvarchar(50) = NULL,
    @Condition_Clear bit = 0,
    @Condition nvarchar(MAX) = NULL,
    @Priority int = NULL,
    @Sequence int = NULL,
    @ExclusiveGroup_Clear bit = 0,
    @ExclusiveGroup nvarchar(255) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TaskDependency]
    SET
        [TaskID] = ISNULL(@TaskID, [TaskID]),
        [DependsOnTaskID] = ISNULL(@DependsOnTaskID, [DependsOnTaskID]),
        [DependencyType] = ISNULL(@DependencyType, [DependencyType]),
        [Condition] = CASE WHEN @Condition_Clear = 1 THEN NULL ELSE ISNULL(@Condition, [Condition]) END,
        [Priority] = ISNULL(@Priority, [Priority]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [ExclusiveGroup] = CASE WHEN @ExclusiveGroup_Clear = 1 THEN NULL ELSE ISNULL(@ExclusiveGroup, [ExclusiveGroup]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTaskDependencies] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTaskDependencies]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TaskDependency table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTaskDependency]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTaskDependency];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTaskDependency
ON [${flyway:defaultSchema}].[TaskDependency]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TaskDependency]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TaskDependency] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Task Dependencies */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTaskDependency] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Task Dependencies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Task Dependencies
-- Item: spDeleteTaskDependency
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TaskDependency
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTaskDependency]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTaskDependency];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTaskDependency]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TaskDependency]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Task Dependencies */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTaskDependency] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for TestSuiteTest */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SuiteID in table TestSuiteTest
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TestSuiteTest_SuiteID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TestSuiteTest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TestSuiteTest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SuiteID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TestSuiteTest_SuiteID ON [${flyway:defaultSchema}].[TestSuiteTest] ([SuiteID]);

-- Index for foreign key TestID in table TestSuiteTest
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TestSuiteTest_TestID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TestSuiteTest]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TestSuiteTest]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TestID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TestSuiteTest_TestID ON [${flyway:defaultSchema}].[TestSuiteTest] ([TestID]);

/* Base View SQL for MJ: Test Suite Tests */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: vwTestSuiteTests
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Test Suite Tests
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TestSuiteTest
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwTestSuiteTests]
AS
SELECT
    t.*,
    MJTestSuite_SuiteID.[Name] AS [Suite],
    MJTest_TestID.[Name] AS [Test],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJTestSuite_SuiteID.[Name]), N''), NULLIF(TRIM(MJTest_TestID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[TestSuiteTest] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[TestSuite] AS MJTestSuite_SuiteID
  ON
    [t].[SuiteID] = MJTestSuite_SuiteID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Test] AS MJTest_TestID
  ON
    [t].[TestID] = MJTest_TestID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Test Suite Tests */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: Permissions for vwTestSuiteTests
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwTestSuiteTests] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Test Suite Tests */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: spCreateTestSuiteTest
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TestSuiteTest
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTestSuiteTest]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTestSuiteTest];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTestSuiteTest]
    @ID uniqueidentifier = NULL,
    @SuiteID uniqueidentifier,
    @TestID uniqueidentifier,
    @Sequence int = NULL,
    @Status nvarchar(20) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TestSuiteTest]
            (
                [ID],
                [SuiteID],
                [TestID],
                [Sequence],
                [Status],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SuiteID,
                @TestID,
                ISNULL(@Sequence, 0),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TestSuiteTest]
            (
                [SuiteID],
                [TestID],
                [Sequence],
                [Status],
                [Configuration]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SuiteID,
                @TestID,
                ISNULL(@Sequence, 0),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTestSuiteTests] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Test Suite Tests */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTestSuiteTest] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Test Suite Tests */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: spUpdateTestSuiteTest
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TestSuiteTest
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTestSuiteTest]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTestSuiteTest];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTestSuiteTest]
    @ID uniqueidentifier,
    @SuiteID uniqueidentifier = NULL,
    @TestID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @Status nvarchar(20) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TestSuiteTest]
    SET
        [SuiteID] = ISNULL(@SuiteID, [SuiteID]),
        [TestID] = ISNULL(@TestID, [TestID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [Status] = ISNULL(@Status, [Status]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTestSuiteTests] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTestSuiteTests]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TestSuiteTest table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTestSuiteTest]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTestSuiteTest];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTestSuiteTest
ON [${flyway:defaultSchema}].[TestSuiteTest]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TestSuiteTest]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TestSuiteTest] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Test Suite Tests */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTestSuiteTest] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Test Suite Tests */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Test Suite Tests
-- Item: spDeleteTestSuiteTest
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TestSuiteTest
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTestSuiteTest]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTestSuiteTest];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTestSuiteTest]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TestSuiteTest]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Test Suite Tests */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTestSuiteTest] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserRole */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserRole
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserRole_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserRole]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserRole]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserRole_UserID ON [${flyway:defaultSchema}].[UserRole] ([UserID]);

-- Index for foreign key RoleID in table UserRole
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserRole_RoleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserRole]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserRole]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RoleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserRole_RoleID ON [${flyway:defaultSchema}].[UserRole] ([RoleID]);

/* Base View SQL for MJ: User Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: vwUserRoles
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Roles
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserRole
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwUserRoles]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJRole_RoleID.[Name] AS [Role],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJUser_UserID.[Name]), N''), NULLIF(TRIM(MJRole_RoleID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[UserRole] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Role] AS MJRole_RoleID
  ON
    [u].[RoleID] = MJRole_RoleID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserRoles] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: Permissions for vwUserRoles
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserRoles] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserRoles] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spCreate SQL for MJ: User Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: spCreateUserRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserRole]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @RoleID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserRole]
            (
                [ID],
                [UserID],
                [RoleID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @RoleID
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserRole]
            (
                [UserID],
                [RoleID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @RoleID
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserRoles] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserRole] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: spUpdateUserRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserRole]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @RoleID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserRole]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [RoleID] = ISNULL(@RoleID, [RoleID]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserRoles] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserRoles]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserRole table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserRole]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserRole];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserRole
ON [${flyway:defaultSchema}].[UserRole]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserRole]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserRole] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserRole] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Roles */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Roles
-- Item: spDeleteUserRole
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserRole
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserRole]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserRole];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserRole]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserRole]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Roles */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserRole] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for ActionExecutionLog */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ActionID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_ActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_ActionID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([ActionID]);

-- Index for foreign key UserID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_UserID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([UserID]);

-- Index for foreign key EntityActionID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_EntityActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_EntityActionID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([EntityActionID]);

-- Index for foreign key EntityActionInvocationTypeID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_EntityActionInvocationTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityActionInvocationTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_EntityActionInvocationTypeID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([EntityActionInvocationTypeID]);

-- Index for foreign key TargetEntityID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_TargetEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TargetEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_TargetEntityID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([TargetEntityID]);

-- Index for foreign key TargetRecordID in table ActionExecutionLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ActionExecutionLog_TargetRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ActionExecutionLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TargetRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ActionExecutionLog_TargetRecordID ON [${flyway:defaultSchema}].[ActionExecutionLog] ([TargetRecordID]);

/* Base View SQL for MJ: Action Execution Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: vwActionExecutionLogs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Action Execution Logs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ActionExecutionLog
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwActionExecutionLogs]
AS
SELECT
    a.*,
    MJAction_ActionID.[Name] AS [Action],
    MJUser_UserID.[Name] AS [User],
    MJEntityAction_EntityActionID.[RecordName] AS [EntityAction],
    MJEntityActionInvocationType_EntityActionInvocationTypeID.[Name] AS [EntityActionInvocationType],
    MJEntity_TargetEntityID.[Name] AS [TargetEntity]
FROM
    [${flyway:defaultSchema}].[ActionExecutionLog] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Action] AS MJAction_ActionID
  ON
    [a].[ActionID] = MJAction_ActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwEntityActions] AS MJEntityAction_EntityActionID
  ON
    [a].[EntityActionID] = MJEntityAction_EntityActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[EntityActionInvocationType] AS MJEntityActionInvocationType_EntityActionInvocationTypeID
  ON
    [a].[EntityActionInvocationTypeID] = MJEntityActionInvocationType_EntityActionInvocationTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_TargetEntityID
  ON
    [a].[TargetEntityID] = MJEntity_TargetEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] TO [cdp_UI], [cdp_Integration], [cdp_Developer];

/* Base View Permissions SQL for MJ: Action Execution Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: Permissions for vwActionExecutionLogs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwActionExecutionLogs] TO [cdp_UI], [cdp_Integration], [cdp_Developer];

/* spCreate SQL for MJ: Action Execution Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: spCreateActionExecutionLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ActionExecutionLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateActionExecutionLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateActionExecutionLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateActionExecutionLog]
    @ID uniqueidentifier = NULL,
    @ActionID uniqueidentifier,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @Params_Clear bit = 0,
    @Params nvarchar(MAX) = NULL,
    @ResultCode_Clear bit = 0,
    @ResultCode nvarchar(255) = NULL,
    @UserID uniqueidentifier,
    @RetentionPeriod_Clear bit = 0,
    @RetentionPeriod int = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @EntityActionID_Clear bit = 0,
    @EntityActionID uniqueidentifier = NULL,
    @EntityActionInvocationTypeID_Clear bit = 0,
    @EntityActionInvocationTypeID uniqueidentifier = NULL,
    @TargetEntityID_Clear bit = 0,
    @TargetEntityID uniqueidentifier = NULL,
    @TargetRecordID_Clear bit = 0,
    @TargetRecordID nvarchar(450) = NULL,
    @ResultParams_Clear bit = 0,
    @ResultParams nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ActionExecutionLog]
            (
                [ID],
                [ActionID],
                [StartedAt],
                [EndedAt],
                [Params],
                [ResultCode],
                [UserID],
                [RetentionPeriod],
                [Message],
                [EntityActionID],
                [EntityActionInvocationTypeID],
                [TargetEntityID],
                [TargetRecordID],
                [ResultParams]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ActionID,
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                CASE WHEN @Params_Clear = 1 THEN NULL ELSE ISNULL(@Params, NULL) END,
                CASE WHEN @ResultCode_Clear = 1 THEN NULL ELSE ISNULL(@ResultCode, NULL) END,
                @UserID,
                CASE WHEN @RetentionPeriod_Clear = 1 THEN NULL ELSE ISNULL(@RetentionPeriod, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @EntityActionID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionID, NULL) END,
                CASE WHEN @EntityActionInvocationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionInvocationTypeID, NULL) END,
                CASE WHEN @TargetEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntityID, NULL) END,
                CASE WHEN @TargetRecordID_Clear = 1 THEN NULL ELSE ISNULL(@TargetRecordID, NULL) END,
                CASE WHEN @ResultParams_Clear = 1 THEN NULL ELSE ISNULL(@ResultParams, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ActionExecutionLog]
            (
                [ActionID],
                [StartedAt],
                [EndedAt],
                [Params],
                [ResultCode],
                [UserID],
                [RetentionPeriod],
                [Message],
                [EntityActionID],
                [EntityActionInvocationTypeID],
                [TargetEntityID],
                [TargetRecordID],
                [ResultParams]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ActionID,
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                CASE WHEN @Params_Clear = 1 THEN NULL ELSE ISNULL(@Params, NULL) END,
                CASE WHEN @ResultCode_Clear = 1 THEN NULL ELSE ISNULL(@ResultCode, NULL) END,
                @UserID,
                CASE WHEN @RetentionPeriod_Clear = 1 THEN NULL ELSE ISNULL(@RetentionPeriod, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @EntityActionID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionID, NULL) END,
                CASE WHEN @EntityActionInvocationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionInvocationTypeID, NULL) END,
                CASE WHEN @TargetEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntityID, NULL) END,
                CASE WHEN @TargetRecordID_Clear = 1 THEN NULL ELSE ISNULL(@TargetRecordID, NULL) END,
                CASE WHEN @ResultParams_Clear = 1 THEN NULL ELSE ISNULL(@ResultParams, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[ActionExecutionLog] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] TO [cdp_Integration], [cdp_Developer];

/* spCreate Permissions for MJ: Action Execution Logs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateActionExecutionLog] TO [cdp_Integration], [cdp_Developer];

/* spUpdate SQL for MJ: Action Execution Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: spUpdateActionExecutionLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ActionExecutionLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateActionExecutionLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateActionExecutionLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateActionExecutionLog]
    @ID uniqueidentifier,
    @ActionID uniqueidentifier = NULL,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @Params_Clear bit = 0,
    @Params nvarchar(MAX) = NULL,
    @ResultCode_Clear bit = 0,
    @ResultCode nvarchar(255) = NULL,
    @UserID uniqueidentifier = NULL,
    @RetentionPeriod_Clear bit = 0,
    @RetentionPeriod int = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @EntityActionID_Clear bit = 0,
    @EntityActionID uniqueidentifier = NULL,
    @EntityActionInvocationTypeID_Clear bit = 0,
    @EntityActionInvocationTypeID uniqueidentifier = NULL,
    @TargetEntityID_Clear bit = 0,
    @TargetEntityID uniqueidentifier = NULL,
    @TargetRecordID_Clear bit = 0,
    @TargetRecordID nvarchar(450) = NULL,
    @ResultParams_Clear bit = 0,
    @ResultParams nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ActionExecutionLog]
    SET
        [ActionID] = ISNULL(@ActionID, [ActionID]),
        [StartedAt] = ISNULL(@StartedAt, [StartedAt]),
        [EndedAt] = CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, [EndedAt]) END,
        [Params] = CASE WHEN @Params_Clear = 1 THEN NULL ELSE ISNULL(@Params, [Params]) END,
        [ResultCode] = CASE WHEN @ResultCode_Clear = 1 THEN NULL ELSE ISNULL(@ResultCode, [ResultCode]) END,
        [UserID] = ISNULL(@UserID, [UserID]),
        [RetentionPeriod] = CASE WHEN @RetentionPeriod_Clear = 1 THEN NULL ELSE ISNULL(@RetentionPeriod, [RetentionPeriod]) END,
        [Message] = CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, [Message]) END,
        [EntityActionID] = CASE WHEN @EntityActionID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionID, [EntityActionID]) END,
        [EntityActionInvocationTypeID] = CASE WHEN @EntityActionInvocationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EntityActionInvocationTypeID, [EntityActionInvocationTypeID]) END,
        [TargetEntityID] = CASE WHEN @TargetEntityID_Clear = 1 THEN NULL ELSE ISNULL(@TargetEntityID, [TargetEntityID]) END,
        [TargetRecordID] = CASE WHEN @TargetRecordID_Clear = 1 THEN NULL ELSE ISNULL(@TargetRecordID, [TargetRecordID]) END,
        [ResultParams] = CASE WHEN @ResultParams_Clear = 1 THEN NULL ELSE ISNULL(@ResultParams, [ResultParams]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[ActionExecutionLog] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[ActionExecutionLog] WHERE [ID] = @ID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] TO [cdp_Integration], [cdp_Developer]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ActionExecutionLog table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateActionExecutionLog]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateActionExecutionLog];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateActionExecutionLog
ON [${flyway:defaultSchema}].[ActionExecutionLog]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ActionExecutionLog]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ActionExecutionLog] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Action Execution Logs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateActionExecutionLog] TO [cdp_Integration], [cdp_Developer];

/* spDelete SQL for MJ: Action Execution Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Action Execution Logs
-- Item: spDeleteActionExecutionLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ActionExecutionLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteActionExecutionLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteActionExecutionLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteActionExecutionLog]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ActionExecutionLog]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteActionExecutionLog] TO [cdp_Integration];

/* spDelete Permissions for MJ: Action Execution Logs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteActionExecutionLog] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteActionExecutionLog] TO [cdp_Integration];

/* Index for Foreign Keys for EntityActionFilter */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityActionID in table EntityActionFilter
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionFilter_EntityActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionFilter]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionFilter]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionFilter_EntityActionID ON [${flyway:defaultSchema}].[EntityActionFilter] ([EntityActionID]);

-- Index for foreign key ActionFilterID in table EntityActionFilter
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionFilter_ActionFilterID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionFilter]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionFilter]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionFilterID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionFilter_ActionFilterID ON [${flyway:defaultSchema}].[EntityActionFilter] ([ActionFilterID]);

/* Base View SQL for MJ: Entity Action Filters */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: vwEntityActionFilters
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Action Filters
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityActionFilter
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwEntityActionFilters]
AS
SELECT
    e.*,
    MJEntityAction_EntityActionID.[RecordName] AS [EntityAction],
    MJActionFilter_ActionFilterID.[UserDescription] AS [ActionFilter]
FROM
    [${flyway:defaultSchema}].[EntityActionFilter] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwEntityActions] AS MJEntityAction_EntityActionID
  ON
    [e].[EntityActionID] = MJEntityAction_EntityActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ActionFilter] AS MJActionFilter_ActionFilterID
  ON
    [e].[ActionFilterID] = MJActionFilter_ActionFilterID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] TO [cdp_Integration], [cdp_UI], [cdp_Developer];

/* Base View Permissions SQL for MJ: Entity Action Filters */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: Permissions for vwEntityActionFilters
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionFilters] TO [cdp_Integration], [cdp_UI], [cdp_Developer];

/* spCreate SQL for MJ: Entity Action Filters */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: spCreateEntityActionFilter
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityActionFilter
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityActionFilter]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionFilter];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionFilter]
    @ID uniqueidentifier = NULL,
    @EntityActionID uniqueidentifier,
    @ActionFilterID uniqueidentifier,
    @Sequence int,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityActionFilter]
            (
                [ID],
                [EntityActionID],
                [ActionFilterID],
                [Sequence],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityActionID,
                @ActionFilterID,
                @Sequence,
                ISNULL(@Status, 'Pending')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityActionFilter]
            (
                [EntityActionID],
                [ActionFilterID],
                [Sequence],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityActionID,
                @ActionFilterID,
                @Sequence,
                ISNULL(@Status, 'Pending')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityActionFilters] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] TO [cdp_Integration], [cdp_Developer];

/* spCreate Permissions for MJ: Entity Action Filters */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionFilter] TO [cdp_Integration], [cdp_Developer];

/* spUpdate SQL for MJ: Entity Action Filters */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: spUpdateEntityActionFilter
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityActionFilter
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityActionFilter]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionFilter];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionFilter]
    @ID uniqueidentifier,
    @EntityActionID uniqueidentifier = NULL,
    @ActionFilterID uniqueidentifier = NULL,
    @Sequence int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityActionFilter]
    SET
        [EntityActionID] = ISNULL(@EntityActionID, [EntityActionID]),
        [ActionFilterID] = ISNULL(@ActionFilterID, [ActionFilterID]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityActionFilters] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityActionFilters]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] TO [cdp_Integration], [cdp_Developer]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityActionFilter table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityActionFilter]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityActionFilter];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityActionFilter
ON [${flyway:defaultSchema}].[EntityActionFilter]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityActionFilter]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityActionFilter] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Action Filters */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionFilter] TO [cdp_Integration], [cdp_Developer];

/* spDelete SQL for MJ: Entity Action Filters */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Filters
-- Item: spDeleteEntityActionFilter
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityActionFilter
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityActionFilter]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionFilter];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionFilter]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityActionFilter]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] TO [cdp_Integration], [cdp_Developer];

/* spDelete Permissions for MJ: Entity Action Filters */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionFilter] TO [cdp_Integration], [cdp_Developer];

/* Index for Foreign Keys for EntityActionInvocation */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityActionID in table EntityActionInvocation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionInvocation_EntityActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionInvocation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionInvocation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionInvocation_EntityActionID ON [${flyway:defaultSchema}].[EntityActionInvocation] ([EntityActionID]);

-- Index for foreign key InvocationTypeID in table EntityActionInvocation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionInvocation_InvocationTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionInvocation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionInvocation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'InvocationTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionInvocation_InvocationTypeID ON [${flyway:defaultSchema}].[EntityActionInvocation] ([InvocationTypeID]);

/* Base View SQL for MJ: Entity Action Invocations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: vwEntityActionInvocations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Action Invocations
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityActionInvocation
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwEntityActionInvocations]
AS
SELECT
    e.*,
    MJEntityAction_EntityActionID.[RecordName] AS [EntityAction],
    MJEntityActionInvocationType_InvocationTypeID.[Name] AS [InvocationType],
    NULLIF(CONCAT_WS(N' · ', NULLIF(TRIM(MJEntityAction_EntityActionID.[RecordName]), N''), NULLIF(TRIM(MJEntityActionInvocationType_InvocationTypeID.[Name]), N'')), N'') AS [RecordName]
FROM
    [${flyway:defaultSchema}].[EntityActionInvocation] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwEntityActions] AS MJEntityAction_EntityActionID
  ON
    [e].[EntityActionID] = MJEntityAction_EntityActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[EntityActionInvocationType] AS MJEntityActionInvocationType_InvocationTypeID
  ON
    [e].[InvocationTypeID] = MJEntityActionInvocationType_InvocationTypeID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] TO [cdp_Integration], [cdp_UI], [cdp_Developer];

/* Base View Permissions SQL for MJ: Entity Action Invocations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: Permissions for vwEntityActionInvocations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionInvocations] TO [cdp_Integration], [cdp_UI], [cdp_Developer];

/* spCreate SQL for MJ: Entity Action Invocations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: spCreateEntityActionInvocation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityActionInvocation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityActionInvocation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionInvocation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionInvocation]
    @ID uniqueidentifier = NULL,
    @EntityActionID uniqueidentifier,
    @InvocationTypeID uniqueidentifier,
    @Status nvarchar(20) = NULL,
    @RuntimeUXDriverClass_Clear bit = 0,
    @RuntimeUXDriverClass nvarchar(255) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityActionInvocation]
            (
                [ID],
                [EntityActionID],
                [InvocationTypeID],
                [Status],
                [RuntimeUXDriverClass]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityActionID,
                @InvocationTypeID,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @RuntimeUXDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@RuntimeUXDriverClass, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityActionInvocation]
            (
                [EntityActionID],
                [InvocationTypeID],
                [Status],
                [RuntimeUXDriverClass]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityActionID,
                @InvocationTypeID,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @RuntimeUXDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@RuntimeUXDriverClass, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityActionInvocations] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] TO [cdp_Integration], [cdp_Developer];

/* spCreate Permissions for MJ: Entity Action Invocations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionInvocation] TO [cdp_Integration], [cdp_Developer];

/* spUpdate SQL for MJ: Entity Action Invocations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: spUpdateEntityActionInvocation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityActionInvocation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityActionInvocation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionInvocation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionInvocation]
    @ID uniqueidentifier,
    @EntityActionID uniqueidentifier = NULL,
    @InvocationTypeID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @RuntimeUXDriverClass_Clear bit = 0,
    @RuntimeUXDriverClass nvarchar(255) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityActionInvocation]
    SET
        [EntityActionID] = ISNULL(@EntityActionID, [EntityActionID]),
        [InvocationTypeID] = ISNULL(@InvocationTypeID, [InvocationTypeID]),
        [Status] = ISNULL(@Status, [Status]),
        [RuntimeUXDriverClass] = CASE WHEN @RuntimeUXDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@RuntimeUXDriverClass, [RuntimeUXDriverClass]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityActionInvocations] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityActionInvocations]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] TO [cdp_Integration], [cdp_Developer]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityActionInvocation table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityActionInvocation]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityActionInvocation];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityActionInvocation
ON [${flyway:defaultSchema}].[EntityActionInvocation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityActionInvocation]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityActionInvocation] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Action Invocations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionInvocation] TO [cdp_Integration], [cdp_Developer];

/* spDelete SQL for MJ: Entity Action Invocations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Invocations
-- Item: spDeleteEntityActionInvocation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityActionInvocation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityActionInvocation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionInvocation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionInvocation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityActionInvocation]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] TO [cdp_Integration], [cdp_Developer];

/* spDelete Permissions for MJ: Entity Action Invocations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionInvocation] TO [cdp_Integration], [cdp_Developer];

/* Index for Foreign Keys for EntityActionParam */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityActionID in table EntityActionParam
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionParam_EntityActionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionParam]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionParam]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityActionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionParam_EntityActionID ON [${flyway:defaultSchema}].[EntityActionParam] ([EntityActionID]);

-- Index for foreign key ActionParamID in table EntityActionParam
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityActionParam_ActionParamID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionParam]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityActionParam]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ActionParamID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityActionParam_ActionParamID ON [${flyway:defaultSchema}].[EntityActionParam] ([ActionParamID]);

/* Base View SQL for MJ: Entity Action Params */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: vwEntityActionParams
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Action Params
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityActionParam
-----               PRIMARY KEY: ID
------------------------------------------------------------
GO

CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwEntityActionParams]
AS
SELECT
    e.*,
    MJEntityAction_EntityActionID.[RecordName] AS [EntityAction],
    MJActionParam_ActionParamID.[Name] AS [ActionParam]
FROM
    [${flyway:defaultSchema}].[EntityActionParam] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[vwEntityActions] AS MJEntityAction_EntityActionID
  ON
    [e].[EntityActionID] = MJEntityAction_EntityActionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ActionParam] AS MJActionParam_ActionParamID
  ON
    [e].[ActionParamID] = MJActionParam_ActionParamID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] TO [cdp_Developer], [cdp_Integration], [cdp_UI];

/* Base View Permissions SQL for MJ: Entity Action Params */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: Permissions for vwEntityActionParams
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityActionParams] TO [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spCreate SQL for MJ: Entity Action Params */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: spCreateEntityActionParam
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityActionParam
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityActionParam]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionParam];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityActionParam]
    @ID uniqueidentifier = NULL,
    @EntityActionID uniqueidentifier,
    @ActionParamID uniqueidentifier,
    @ValueType nvarchar(20),
    @Value_Clear bit = 0,
    @Value nvarchar(MAX) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @LogValue_Clear bit = 0,
    @LogValue bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityActionParam]
            (
                [ID],
                [EntityActionID],
                [ActionParamID],
                [ValueType],
                [Value],
                [Comments],
                [LogValue]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityActionID,
                @ActionParamID,
                @ValueType,
                CASE WHEN @Value_Clear = 1 THEN NULL ELSE ISNULL(@Value, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @LogValue_Clear = 1 THEN NULL ELSE ISNULL(@LogValue, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityActionParam]
            (
                [EntityActionID],
                [ActionParamID],
                [ValueType],
                [Value],
                [Comments],
                [LogValue]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityActionID,
                @ActionParamID,
                @ValueType,
                CASE WHEN @Value_Clear = 1 THEN NULL ELSE ISNULL(@Value, NULL) END,
                CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, NULL) END,
                CASE WHEN @LogValue_Clear = 1 THEN NULL ELSE ISNULL(@LogValue, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityActionParams] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Entity Action Params */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityActionParam] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Entity Action Params */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: spUpdateEntityActionParam
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityActionParam
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityActionParam]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionParam];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityActionParam]
    @ID uniqueidentifier,
    @EntityActionID uniqueidentifier = NULL,
    @ActionParamID uniqueidentifier = NULL,
    @ValueType nvarchar(20) = NULL,
    @Value_Clear bit = 0,
    @Value nvarchar(MAX) = NULL,
    @Comments_Clear bit = 0,
    @Comments nvarchar(MAX) = NULL,
    @LogValue_Clear bit = 0,
    @LogValue bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityActionParam]
    SET
        [EntityActionID] = ISNULL(@EntityActionID, [EntityActionID]),
        [ActionParamID] = ISNULL(@ActionParamID, [ActionParamID]),
        [ValueType] = ISNULL(@ValueType, [ValueType]),
        [Value] = CASE WHEN @Value_Clear = 1 THEN NULL ELSE ISNULL(@Value, [Value]) END,
        [Comments] = CASE WHEN @Comments_Clear = 1 THEN NULL ELSE ISNULL(@Comments, [Comments]) END,
        [LogValue] = CASE WHEN @LogValue_Clear = 1 THEN NULL ELSE ISNULL(@LogValue, [LogValue]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityActionParams] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityActionParams]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityActionParam table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityActionParam]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityActionParam];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityActionParam
ON [${flyway:defaultSchema}].[EntityActionParam]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityActionParam]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityActionParam] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Action Params */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityActionParam] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Entity Action Params */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Action Params
-- Item: spDeleteEntityActionParam
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityActionParam
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityActionParam]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionParam];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityActionParam]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityActionParam]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Entity Action Params */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityActionParam] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 16 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e8f9e080-fd18-470d-a9a4-4ab789763e80' OR (EntityID = '6D3D08A7-12F2-42EA-BD15-128FBE4A4259' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            'e8f9e080-fd18-470d-a9a4-4ab789763e80',
            '6D3D08A7-12F2-42EA-BD15-128FBE4A4259', -- Entity: MJ: Application Roles
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D3D08A7-12F2-42EA-BD15-128FBE4A4259'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            306,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Application), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The application''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Application Roles","Field":"Application"},{"Entity":"MJ: Application Roles","Field":"ApplicationID"},{"Entity":"MJ: Application Roles","Field":"Role"},{"Entity":"MJ: Application Roles","Field":"RoleID"},{"Entity":"MJ: Applications","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '608d32cc-4727-4d46-97e5-87687510fb47' OR (EntityID = '0325A316-D1DC-4DC7-947B-358C96860725' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '608d32cc-4727-4d46-97e5-87687510fb47',
            '0325A316-D1DC-4DC7-947B-358C96860725', -- Entity: MJ: Test Suite Tests
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '0325A316-D1DC-4DC7-947B-358C96860725'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1026,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Suite), ''''), NULLIF(TRIM(Test), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The suite''s name, then the test''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Test Suite Tests","Field":"Suite"},{"Entity":"MJ: Test Suite Tests","Field":"SuiteID"},{"Entity":"MJ: Test Suite Tests","Field":"Test"},{"Entity":"MJ: Test Suite Tests","Field":"TestID"},{"Entity":"MJ: Test Suites","Field":"Name"},{"Entity":"MJ: Tests","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '47cfa72e-7fbf-441d-9e69-8dbe72b47467' OR (EntityID = 'DD6EE217-00EC-4DE8-A2E6-489A08D4E524' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '47cfa72e-7fbf-441d-9e69-8dbe72b47467',
            'DD6EE217-00EC-4DE8-A2E6-489A08D4E524', -- Entity: MJ: Task Dependencies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD6EE217-00EC-4DE8-A2E6-489A08D4E524'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1026,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' → '', NULLIF(TRIM(Task), ''''), NULLIF(TRIM(DependsOnTask), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The task''s name, then the name of the task it depends on."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Task Dependencies","Field":"DependsOnTask"},{"Entity":"MJ: Task Dependencies","Field":"DependsOnTaskID"},{"Entity":"MJ: Task Dependencies","Field":"Task"},{"Entity":"MJ: Task Dependencies","Field":"TaskID"},{"Entity":"MJ: Tasks","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '45ecc940-7954-46b5-ac56-c60a4d156887' OR (EntityID = '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '45ecc940-7954-46b5-ac56-c60a4d156887',
            '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2', -- Entity: MJ: AI Agent Personas
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            716,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Personas","Field":"Agent"},{"Entity":"MJ: AI Agent Personas","Field":"AgentID"},{"Entity":"MJ: AI Agent Personas","Field":"Persona"},{"Entity":"MJ: AI Agent Personas","Field":"PersonaID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2d71ff45-29c9-4051-b173-090bfbfef7db' OR (EntityID = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '2d71ff45-29c9-4051-b173-090bfbfef7db',
            'F6238F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Roles
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            306,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM([User]), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The user''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Roles","Field":"Name"},{"Entity":"MJ: User Roles","Field":"Role"},{"Entity":"MJ: User Roles","Field":"RoleID"},{"Entity":"MJ: User Roles","Field":"User"},{"Entity":"MJ: User Roles","Field":"UserID"},{"Entity":"MJ: Users","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '106960c9-5e2e-4d30-a191-d4751f2f3eca' OR (EntityID = '34248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '106960c9-5e2e-4d30-a191-d4751f2f3eca',
            '34248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entity Actions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '34248F34-2837-EF11-86D4-6045BDEE16E6'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Entity), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: Entities","Field":"Name"},{"Entity":"MJ: Entity Actions","Field":"Action"},{"Entity":"MJ: Entity Actions","Field":"ActionID"},{"Entity":"MJ: Entity Actions","Field":"Entity"},{"Entity":"MJ: Entity Actions","Field":"EntityID"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f68e2788-b2dd-4c64-aaaf-370529967e37' OR (EntityID = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'EntityAction')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            'f68e2788-b2dd-4c64-aaaf-370529967e37',
            '35248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entity Action Invocations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6'),
            'EntityAction',
            'Entity Action',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            '{"DeclaredColumn":{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fe9d433c-54fb-4373-9def-93eef8784dec' OR (EntityID = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            'fe9d433c-54fb-4373-9def-93eef8784dec',
            '35248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entity Action Invocations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1882,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(EntityAction), ''''), NULLIF(TRIM(InvocationType), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity action''s name, then the invocation type''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Action Invocation Types","Field":"Name"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityAction"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityActionID"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationType"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationTypeID"},{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7b075024-7da3-4c89-8672-7e1b360f851c' OR (EntityID = '39248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'EntityAction')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '7b075024-7da3-4c89-8672-7e1b360f851c',
            '39248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entity Action Filters
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '39248F34-2837-EF11-86D4-6045BDEE16E6'),
            'EntityAction',
            'Entity Action',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            '{"DeclaredColumn":{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '852aae1c-c507-4c1a-a7b7-299e08ecb691' OR (EntityID = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'EntityAction')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '852aae1c-c507-4c1a-a7b7-299e08ecb691',
            '3E248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Action Execution Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '3E248F34-2837-EF11-86D4-6045BDEE16E6'),
            'EntityAction',
            'Entity Action',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            '{"DeclaredColumn":{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '15071fc3-c023-43bd-82d2-7e0d7585a221' OR (EntityID = '56248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'EntityAction')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '15071fc3-c023-43bd-82d2-7e0d7585a221',
            '56248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entity Action Params
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '56248F34-2837-EF11-86D4-6045BDEE16E6'),
            'EntityAction',
            'Entity Action',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            '{"DeclaredColumn":{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '006b6381-be4f-4610-91ea-4e062e149ad3' OR (EntityID = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND Name = 'EntityFieldEntity')) BEGIN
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
            '006b6381-be4f-4610-91ea-4e062e149ad3',
            'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D', -- Entity: MJ: Entity Field Permissions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D'),
            'EntityFieldEntity',
            'Entity Field Entity',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6c92ac17-6cd0-47af-b543-2b94730b139c' OR (EntityID = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '6c92ac17-6cd0-47af-b543-2b94730b139c',
            'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D', -- Entity: MJ: Entity Field Permissions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1128,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(CONCAT_WS(''.'', NULLIF(TRIM(EntityFieldEntity), ''''), NULLIF(TRIM(EntityField), '''')), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The field as Entity.Field, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Field Permissions","Field":"EntityField"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldEntity"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldID"},{"Entity":"MJ: Entity Field Permissions","Field":"Role"},{"Entity":"MJ: Entity Field Permissions","Field":"RoleID"},{"Entity":"MJ: Entity Fields","Field":"Entity"},{"Entity":"MJ: Entity Fields","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '430fc964-6b21-427f-9806-e006bb911dd6' OR (EntityID = '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            '430fc964-6b21-427f-9806-e006bb911dd6',
            '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A', -- Entity: MJ: AI Skill Actions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1366,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Skill), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The skill''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: AI Skill Actions","Field":"Action"},{"Entity":"MJ: AI Skill Actions","Field":"ActionID"},{"Entity":"MJ: AI Skill Actions","Field":"Skill"},{"Entity":"MJ: AI Skill Actions","Field":"SkillID"},{"Entity":"MJ: AI Skills","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4a0360a-a496-475a-808f-c85aa592e6a9' OR (EntityID = '1F1EBDD5-84DA-4554-A029-87AFF327971D' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            'b4a0360a-a496-475a-808f-c85aa592e6a9',
            '1F1EBDD5-84DA-4554-A029-87AFF327971D', -- Entity: MJ: AI Agent Skills
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1F1EBDD5-84DA-4554-A029-87AFF327971D'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            1026,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Skill), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the skill''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Skills","Field":"Agent"},{"Entity":"MJ: AI Agent Skills","Field":"AgentID"},{"Entity":"MJ: AI Agent Skills","Field":"Skill"},{"Entity":"MJ: AI Agent Skills","Field":"SkillID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Skills","Field":"Name"}]}}'
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ea650f7c-e4fa-4567-ac11-b7b4c600035f' OR (EntityID = 'D5493024-2F38-47A5-A6F2-B468A64640AD' AND Name = 'RecordName')) BEGIN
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
            [__mj_UpdatedAt],
            [Configuration]
         )
         VALUES
         (
            'ea650f7c-e4fa-4567-ac11-b7b4c600035f',
            'D5493024-2F38-47A5-A6F2-B468A64640AD', -- Entity: MJ: AI Model Personas
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D5493024-2F38-47A5-A6F2-B468A64640AD'),
            'RecordName',
            'Record Name',
            NULL,
            'nvarchar',
            306,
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
            GETUTCDATE(),
            N'{"DeclaredColumn":{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Model), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The model''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Model Personas","Field":"Model"},{"Entity":"MJ: AI Model Personas","Field":"ModelID"},{"Entity":"MJ: AI Model Personas","Field":"Persona"},{"Entity":"MJ: AI Model Personas","Field":"PersonaID"},{"Entity":"MJ: AI Models","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}}'
         )
      END;

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The agent''s name, then the persona''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Personas","Field":"Agent"},{"Entity":"MJ: AI Agent Personas","Field":"AgentID"},{"Entity":"MJ: AI Agent Personas","Field":"Persona"},{"Entity":"MJ: AI Agent Personas","Field":"PersonaID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = '90C6B2D1-9AD8-40A8-9C2C-4DF9433D58C2' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '1F1EBDD5-84DA-4554-A029-87AFF327971D' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The agent''s name, then the skill''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Agent), ''''), NULLIF(TRIM(Skill), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The agent''s name, then the skill''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Agent Skills","Field":"Agent"},{"Entity":"MJ: AI Agent Skills","Field":"AgentID"},{"Entity":"MJ: AI Agent Skills","Field":"Skill"},{"Entity":"MJ: AI Agent Skills","Field":"SkillID"},{"Entity":"MJ: AI Agents","Field":"Name"},{"Entity":"MJ: AI Skills","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = '1F1EBDD5-84DA-4554-A029-87AFF327971D' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = 'D5493024-2F38-47A5-A6F2-B468A64640AD' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The model''s name, then the persona''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Model), ''''), NULLIF(TRIM(Persona), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The model''s name, then the persona''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: AI Model Personas","Field":"Model"},{"Entity":"MJ: AI Model Personas","Field":"ModelID"},{"Entity":"MJ: AI Model Personas","Field":"Persona"},{"Entity":"MJ: AI Model Personas","Field":"PersonaID"},{"Entity":"MJ: AI Models","Field":"Name"},{"Entity":"MJ: AI Personas","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = 'D5493024-2F38-47A5-A6F2-B468A64640AD' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The skill''s name, then the action''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Skill), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The skill''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: AI Skill Actions","Field":"Action"},{"Entity":"MJ: AI Skill Actions","Field":"ActionID"},{"Entity":"MJ: AI Skill Actions","Field":"Skill"},{"Entity":"MJ: AI Skill Actions","Field":"SkillID"},{"Entity":"MJ: AI Skills","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = '5E3EA927-BEFA-417E-8FD9-6C114C1C0A2A' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}')) AS Doc) p) WHERE [EntityID] = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '6D3D08A7-12F2-42EA-BD15-128FBE4A4259' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The application''s name, then the role''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Application), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The application''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Application Roles","Field":"Application"},{"Entity":"MJ: Application Roles","Field":"ApplicationID"},{"Entity":"MJ: Application Roles","Field":"Role"},{"Entity":"MJ: Application Roles","Field":"RoleID"},{"Entity":"MJ: Applications","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = '6D3D08A7-12F2-42EA-BD15-128FBE4A4259' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}')) AS Doc) p) WHERE [EntityID] = '39248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}')) AS Doc) p) WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The entity action''s name, then the invocation type''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(EntityAction), ''''), NULLIF(TRIM(InvocationType), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity action''s name, then the invocation type''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Action Invocation Types","Field":"Name"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityAction"},{"Entity":"MJ: Entity Action Invocations","Field":"EntityActionID"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationType"},{"Entity":"MJ: Entity Action Invocations","Field":"InvocationTypeID"},{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}')) AS Doc) p) WHERE [EntityID] = '35248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY('{"Sources":[{"Entity":"MJ: Entity Actions","Field":"RecordName"}]}')) AS Doc) p) WHERE [EntityID] = '56248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'EntityAction';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '34248F34-2837-EF11-86D4-6045BDEE16E6' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The entity''s name, then the action''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Entity), ''''), NULLIF(TRIM(Action), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The entity''s name, then the action''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Actions","Field":"Name"},{"Entity":"MJ: Entities","Field":"Name"},{"Entity":"MJ: Entity Actions","Field":"Action"},{"Entity":"MJ: Entity Actions","Field":"ActionID"},{"Entity":"MJ: Entity Actions","Field":"Entity"},{"Entity":"MJ: Entity Actions","Field":"EntityID"}]}')) AS Doc) p) WHERE [EntityID] = '34248F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The field as Entity.Field, then the role''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(CONCAT_WS(''.'', NULLIF(TRIM(EntityFieldEntity), ''''), NULLIF(TRIM(EntityField), '''')), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The field as Entity.Field, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Entity Field Permissions","Field":"EntityField"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldEntity"},{"Entity":"MJ: Entity Field Permissions","Field":"EntityFieldID"},{"Entity":"MJ: Entity Field Permissions","Field":"Role"},{"Entity":"MJ: Entity Field Permissions","Field":"RoleID"},{"Entity":"MJ: Entity Fields","Field":"Entity"},{"Entity":"MJ: Entity Fields","Field":"Name"},{"Entity":"MJ: Roles","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = 'F60EA8EF-C552-4DD6-A8E3-65FFAC57A88D' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = 'DD6EE217-00EC-4DE8-A2E6-489A08D4E524' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The task''s name, then the name of the task it depends on.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' → '', NULLIF(TRIM(Task), ''''), NULLIF(TRIM(DependsOnTask), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The task''s name, then the name of the task it depends on."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Task Dependencies","Field":"DependsOnTask"},{"Entity":"MJ: Task Dependencies","Field":"DependsOnTaskID"},{"Entity":"MJ: Task Dependencies","Field":"Task"},{"Entity":"MJ: Task Dependencies","Field":"TaskID"},{"Entity":"MJ: Tasks","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = 'DD6EE217-00EC-4DE8-A2E6-489A08D4E524' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = '0325A316-D1DC-4DC7-947B-358C96860725' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The suite''s name, then the test''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM(Suite), ''''), NULLIF(TRIM(Test), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The suite''s name, then the test''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Test Suite Tests","Field":"Suite"},{"Entity":"MJ: Test Suite Tests","Field":"SuiteID"},{"Entity":"MJ: Test Suite Tests","Field":"Test"},{"Entity":"MJ: Test Suite Tests","Field":"TestID"},{"Entity":"MJ: Test Suites","Field":"Name"},{"Entity":"MJ: Tests","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = '0325A316-D1DC-4DC7-947B-358C96860725' AND [Name] = 'RecordName';

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = 0 WHERE [EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'User' AND [AutoUpdateIsNameField] = 1;

/* SQL text to apply declared column settings */
UPDATE [${flyway:defaultSchema}].[EntityField] SET [IsNameField] = CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] pinned WHERE pinned.[EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND pinned.[IsNameField] = 1 AND pinned.[AutoUpdateIsNameField] = 0 AND LOWER(pinned.[Name]) NOT IN ('recordname')) THEN 0 ELSE 1 END, [AutoUpdateIsNameField] = 0, [Description] = 'The user''s name, then the role''s name.', [AutoUpdateDescription] = 0, [Configuration] = (SELECT CASE WHEN d.Doc IS NULL THEN [Configuration] WHEN EXISTS (SELECT 1 FROM OPENJSON(p.Doc)) THEN p.Doc END
    FROM (SELECT CASE WHEN ISNULL(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), N'') = N'' THEN N'{}' WHEN ISJSON([Configuration]) = 1 AND LEFT(LTRIM(REPLACE(REPLACE(REPLACE([Configuration], NCHAR(9), N' '), NCHAR(10), N' '), NCHAR(13), N' ')), 1) = N'{' THEN [Configuration] END AS Doc) d
    CROSS APPLY (SELECT d.Doc AS Doc) k
    CROSS APPLY (SELECT JSON_MODIFY(k.Doc, '$.DeclaredColumn', JSON_QUERY(N'{"Declaration":{"Name":"RecordName","Expressions":[{"Platform":"sqlserver","SQL":"NULLIF(CONCAT_WS('' · '', NULLIF(TRIM([User]), ''''), NULLIF(TRIM(Role), '''')), '''')"}],"Field":{"IsNameField":true,"Description":"The user''s name, then the role''s name."}},"DeclaredIn":"Metadata","Sources":[{"Entity":"MJ: Roles","Field":"Name"},{"Entity":"MJ: User Roles","Field":"Role"},{"Entity":"MJ: User Roles","Field":"RoleID"},{"Entity":"MJ: User Roles","Field":"User"},{"Entity":"MJ: User Roles","Field":"UserID"},{"Entity":"MJ: Users","Field":"Name"}]}')) AS Doc) p) WHERE [EntityID] = 'F6238F34-2837-EF11-86D4-6045BDEE16E6' AND [Name] = 'RecordName';
