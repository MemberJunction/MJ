import { describe, it, expect } from 'vitest';
import {
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityFieldPermissionInfo,
    EntityFieldTSType,
    EntityInfo,
    IsLikelySQLWriteStatement,
    ProjectEntityValuesForUser,
    RELATED_ROLE_SCORE,
    ResolveTrackUserAuditColumns,
    ResolveUserAuditColumnsNullable,
    ScoreRelatedFormRole,
    UserInfo,
} from '../index';

describe('ResolveTrackUserAuditColumns & ResolveUserAuditColumnsNullable', () => {
    it('resolves TrackUserAuditColumns with tri-state precedence over globalDefault', () => {
        expect(ResolveTrackUserAuditColumns(null, false)).toBe(false);
        expect(ResolveTrackUserAuditColumns(undefined, false)).toBe(false);
        expect(ResolveTrackUserAuditColumns('', false)).toBe(false);
        expect(ResolveTrackUserAuditColumns('{}', false)).toBe(false);
        expect(ResolveTrackUserAuditColumns('not-valid-json', false)).toBe(false);
        expect(ResolveTrackUserAuditColumns(null, true)).toBe(true);
        expect(ResolveTrackUserAuditColumns({}, true)).toBe(true);

        // Explicit per-entity true overrides global false
        expect(ResolveTrackUserAuditColumns({ TrackUserAuditColumns: true }, false)).toBe(true);
        expect(ResolveTrackUserAuditColumns(JSON.stringify({ TrackUserAuditColumns: true }), false)).toBe(true);

        // Explicit per-entity false overrides global true
        expect(ResolveTrackUserAuditColumns({ TrackUserAuditColumns: false }, true)).toBe(false);
        expect(ResolveTrackUserAuditColumns(JSON.stringify({ TrackUserAuditColumns: false }), true)).toBe(false);

        // Default globalDefault is false when omitted
        expect(ResolveTrackUserAuditColumns(null)).toBe(false);
    });

    it('resolves UserAuditColumnsNullable with tri-state precedence over globalDefault (default true)', () => {
        expect(ResolveUserAuditColumnsNullable(null)).toBe(true);
        expect(ResolveUserAuditColumnsNullable(undefined)).toBe(true);
        expect(ResolveUserAuditColumnsNullable('')).toBe(true);
        expect(ResolveUserAuditColumnsNullable('{}')).toBe(true);
        expect(ResolveUserAuditColumnsNullable('not-valid-json')).toBe(true);
        expect(ResolveUserAuditColumnsNullable(null, false)).toBe(false);
        expect(ResolveUserAuditColumnsNullable({}, false)).toBe(false);

        // Explicit per-entity false (NOT NULL) overrides global true
        expect(ResolveUserAuditColumnsNullable({ UserAuditColumnsNullable: false }, true)).toBe(false);
        expect(ResolveUserAuditColumnsNullable(JSON.stringify({ UserAuditColumnsNullable: false }), true)).toBe(false);

        // Explicit per-entity true (NULL) overrides global false
        expect(ResolveUserAuditColumnsNullable({ UserAuditColumnsNullable: true }, false)).toBe(true);
        expect(ResolveUserAuditColumnsNullable(JSON.stringify({ UserAuditColumnsNullable: true }), false)).toBe(true);
    });
});

describe('EntityInfo & EntityFieldInfo user-audit system field semantics', () => {
    function buildEntity(extraFields: Record<string, unknown>[] = [], config?: Record<string, unknown>): EntityInfo {
        return new EntityInfo({
            ID: 'e-audit',
            Name: 'Audited Entity',
            SchemaName: '__mj',
            BaseTable: 'AuditedEntity',
            BaseView: 'vwAuditedEntities',
            Configuration: config ? JSON.stringify(config) : null,
            EntityFields: [
                { ID: 'f-id', EntityID: 'e-audit', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                { ID: 'f-name', EntityID: 'e-audit', Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-ca', EntityID: 'e-audit', Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                { ID: 'f-ua', EntityID: 'e-audit', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                ...extraFields,
            ],
        });
    }

    it('exposes canonical field name constants and HasUserAuditFields (respecting explicit opt-out)', () => {
        expect(EntityInfo.CreatedByUserIDFieldName).toBe('__mj_CreatedByUserID');
        expect(EntityInfo.UpdatedByUserIDFieldName).toBe('__mj_UpdatedByUserID');
        expect(EntityInfo.CreatedByUserFieldName).toBe('__mj_CreatedByUser');
        expect(EntityInfo.UpdatedByUserFieldName).toBe('__mj_UpdatedByUser');

        const plain = buildEntity();
        expect(plain.HasUserAuditFields).toBe(false);

        const withVirtualOnly = buildEntity([
            { ID: 'f-cbu-v', EntityID: 'e-audit', Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: true, AllowsNull: true, AllowUpdateAPI: false },
        ]);
        expect(withVirtualOnly.HasUserAuditFields).toBe(false);

        const audited = buildEntity([
            { ID: 'f-cbu', EntityID: 'e-audit', Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
            { ID: 'f-ubu', EntityID: 'e-audit', Name: '__mj_UpdatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
        ]);
        expect(audited.HasUserAuditFields).toBe(true);

        // Explicit TrackUserAuditColumns: false disables HasUserAuditFields even if historical columns remain
        const optedOutWithHistoricalCols = buildEntity([
            { ID: 'f-cbu', EntityID: 'e-audit', Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
            { ID: 'f-ubu', EntityID: 'e-audit', Name: '__mj_UpdatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
        ], { TrackUserAuditColumns: false });
        expect(optedOutWithHistoricalCols.HasUserAuditFields).toBe(false);
    });

    it('marks user-audit fields as ReadOnly, non-SP-parameter, SkipValidation, and restrictable under FLS', () => {
        const createdBy = new EntityFieldInfo({
            ID: 'f-cbu',
            Name: '__mj_CreatedByUserID',
            Type: 'uniqueidentifier',
            AllowsNull: false,
            AllowUpdateAPI: true, // Even if misconfigured as writable, system guards still enforce read-only & non-SP-param
            IsVirtual: false,
            IsPrimaryKey: false,
            DefaultValue: "TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(CONVERT(NVARCHAR(36), SESSION_CONTEXT(N'mj.user_id')), N''))",
        });
        const updatedBy = new EntityFieldInfo({
            ID: 'f-ubu',
            Name: '  __MJ_UpdatedByUserID ',
            Type: 'uuid',
            AllowsNull: true,
            AllowUpdateAPI: false,
            IsVirtual: false,
            IsPrimaryKey: false,
        });
        const createdByName = new EntityFieldInfo({
            ID: 'f-cbu-name',
            Name: '__mj_CreatedByUser',
            Type: 'nvarchar',
            AllowsNull: true,
            AllowUpdateAPI: false,
            IsVirtual: true,
            IsPrimaryKey: false,
        });
        const updatedByName = new EntityFieldInfo({
            ID: 'f-ubu-name',
            Name: '__mj_UpdatedByUser',
            Type: 'nvarchar',
            AllowsNull: true,
            AllowUpdateAPI: false,
            IsVirtual: true,
            IsPrimaryKey: false,
        });
        const createdAt = new EntityFieldInfo({
            ID: 'f-ca',
            Name: '__mj_CreatedAt',
            Type: 'datetimeoffset',
            AllowsNull: false,
            AllowUpdateAPI: false,
            IsVirtual: false,
            IsPrimaryKey: false,
        });

        expect(createdBy.IsCreatedByUserIDField).toBe(true);
        expect(createdBy.IsUpdatedByUserIDField).toBe(false);
        expect(createdBy.IsSpecialUserAuditField).toBe(true);
        expect(createdBy.ReadOnly).toBe(true);
        expect(createdBy.IsSPParameter(false)).toBe(false);
        expect(createdBy.IsSPParameter(true)).toBe(false);
        expect(createdBy.SkipValidation).toBe(true);
        // User-audit actor IDs and joined user-name columns MUST remain restrictable via FLS
        expect(createdBy.IsUnrestrictableField).toBe(false);
        expect(createdByName.IsUnrestrictableField).toBe(false);
        expect(updatedByName.IsUnrestrictableField).toBe(false);
        // Timestamps remain unrestrictable for save/cache plumbing
        expect(createdAt.IsUnrestrictableField).toBe(true);

        // UUID default expression parses cleanly to null without throwing
        expect(EntityFieldInfo.ParseDefaultValue({
            DefaultValue: createdBy.DefaultValue,
            TSType: EntityFieldTSType.String,
            Entity: 'Audited Entity',
            Name: createdBy.Name,
            IsUniqueIdentifier: true,
        })).toEqual({
            source: createdBy.DefaultValue,
            hasValue: true,
            value: null,
            isCurrentDateFunction: false,
        });

        expect(updatedBy.IsCreatedByUserIDField).toBe(false);
        expect(updatedBy.IsUpdatedByUserIDField).toBe(true);
        expect(updatedBy.IsSpecialUserAuditField).toBe(true);
        expect(updatedBy.ReadOnly).toBe(true);
        expect(updatedBy.IsSPParameter(false)).toBe(false);
        expect(updatedBy.IsSPParameter(true)).toBe(false);
        expect(updatedBy.SkipValidation).toBe(true);
        expect(updatedBy.IsUnrestrictableField).toBe(false);
    });

    it('enforces field-level security on __mj_CreatedByUserID, __mj_CreatedByUser, __mj_UpdatedByUserID, and __mj_UpdatedByUser', () => {
        const restrictedRoleId = '10000000-0000-4000-8000-000000000001';
        const auditorRoleId = '10000000-0000-4000-8000-000000000002';

        const flsEntity = new EntityInfo({
            ID: 'e-fls-audit',
            Name: 'Sensitive Audited Entity',
            SchemaName: 'dbo',
            BaseTable: 'SensitiveAudited',
            BaseView: 'vwSensitiveAudited',
            EnableFieldLevelSecurity: true,
            EntityFields: [
                { ID: 'f-id', EntityID: 'e-fls-audit', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                { ID: 'f-name', EntityID: 'e-fls-audit', Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: true },
                { ID: 'f-ca', EntityID: 'e-fls-audit', Name: '__mj_CreatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                { ID: 'f-ua', EntityID: 'e-fls-audit', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsPrimaryKey: false, IsVirtual: false, AllowsNull: false, AllowUpdateAPI: false },
                { ID: 'f-cbu', EntityID: 'e-fls-audit', Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
                { ID: 'f-cbu-name', EntityID: 'e-fls-audit', Name: '__mj_CreatedByUser', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, AllowsNull: true, AllowUpdateAPI: false },
                { ID: 'f-ubu', EntityID: 'e-fls-audit', Name: '__mj_UpdatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
                { ID: 'f-ubu-name', EntityID: 'e-fls-audit', Name: '__mj_UpdatedByUser', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, AllowsNull: true, AllowUpdateAPI: false },
            ],
        });

        const attachPerm = (fieldName: string, roleId: string, readAccess: 'Allow' | 'Deny' | 'No Access') => {
            const field = flsEntity.FieldByName(fieldName)!;
            field.FieldPermissions.push(new EntityFieldPermissionInfo({
                ID: `perm-${fieldName}-${roleId}`,
                EntityFieldID: field.ID,
                RoleID: roleId,
                ReadAccess: readAccess,
                CreateAccess: 'No Access',
                UpdateAccess: 'No Access',
            }));
        };

        // Both roles can read Name; only Auditor can read the 4 user-audit fields; Restricted is Denied
        attachPerm('Name', restrictedRoleId, 'Allow');
        attachPerm('Name', auditorRoleId, 'Allow');
        for (const auditField of ['__mj_CreatedByUserID', '__mj_CreatedByUser', '__mj_UpdatedByUserID', '__mj_UpdatedByUser']) {
            attachPerm(auditField, restrictedRoleId, 'Deny');
            attachPerm(auditField, auditorRoleId, 'Allow');
        }

        const restrictedUser = new UserInfo(null, {
            ID: '20000000-0000-4000-8000-000000000001',
            Name: 'Restricted Reader',
            Email: 'restricted@example.com',
            UserRoles: [{ RoleID: restrictedRoleId, Role: 'Restricted' }],
        });
        const auditorUser = new UserInfo(null, {
            ID: '20000000-0000-4000-8000-000000000002',
            Name: 'Auditor',
            Email: 'auditor@example.com',
            UserRoles: [{ RoleID: auditorRoleId, Role: 'Auditor' }],
        });

        const rawRow = {
            ID: '30000000-0000-4000-8000-000000000001',
            Name: 'Confidential Case',
            __mj_CreatedAt: '2026-01-01T00:00:00Z',
            __mj_UpdatedAt: '2026-01-02T00:00:00Z',
            __mj_CreatedByUserID: '40000000-0000-4000-8000-000000000001',
            __mj_CreatedByUser: 'Secret Creator',
            __mj_UpdatedByUserID: '40000000-0000-4000-8000-000000000002',
            __mj_UpdatedByUser: 'Secret Editor',
        };

        const fakeProvider = { Entities: [flsEntity] };
        const projectedForRestricted = ProjectEntityValuesForUser(fakeProvider, flsEntity, rawRow, restrictedUser)!;
        expect(projectedForRestricted['ID']).toBe(rawRow.ID);
        expect(projectedForRestricted['Name']).toBe('Confidential Case');
        expect(projectedForRestricted['__mj_CreatedAt']).toBe(rawRow.__mj_CreatedAt);
        expect(projectedForRestricted['__mj_UpdatedAt']).toBe(rawRow.__mj_UpdatedAt);
        expect(projectedForRestricted).not.toHaveProperty('__mj_CreatedByUserID');
        expect(projectedForRestricted).not.toHaveProperty('__mj_CreatedByUser');
        expect(projectedForRestricted).not.toHaveProperty('__mj_UpdatedByUserID');
        expect(projectedForRestricted).not.toHaveProperty('__mj_UpdatedByUser');

        const projectedForAuditor = ProjectEntityValuesForUser(fakeProvider, flsEntity, rawRow, auditorUser)!;
        expect(projectedForAuditor['__mj_CreatedByUserID']).toBe(rawRow.__mj_CreatedByUserID);
        expect(projectedForAuditor['__mj_CreatedByUser']).toBe('Secret Creator');
        expect(projectedForAuditor['__mj_UpdatedByUserID']).toBe(rawRow.__mj_UpdatedByUserID);
        expect(projectedForAuditor['__mj_UpdatedByUser']).toBe('Secret Editor');
    });

    it('includes __mj_CreatedByUserID and __mj_UpdatedByUserID in DatestampReturnFields when present', () => {
        const plain = buildEntity([], { SaveReturnMode: 'datestamps_only' });
        expect(plain.DatestampReturnFields.map(f => f.Name)).toEqual(['ID', '__mj_CreatedAt', '__mj_UpdatedAt']);

        const audited = buildEntity([
            { ID: 'f-cbu', EntityID: 'e-audit', Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
            { ID: 'f-ubu', EntityID: 'e-audit', Name: '__mj_UpdatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true, AllowUpdateAPI: false },
            { ID: 'f-cbu-name', EntityID: 'e-audit', Name: '__mj_CreatedByUser', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: true, AllowsNull: true, AllowUpdateAPI: false },
        ], { SaveReturnMode: 'datestamps_only' });
        expect(audited.DatestampReturnFields.map(f => f.Name)).toEqual([
            'ID',
            '__mj_CreatedAt',
            '__mj_UpdatedAt',
            '__mj_CreatedByUserID',
            '__mj_UpdatedByUserID',
        ]);
    });

    it('applies CreatedByJoin form-rail penalty to __mj_CreatedByUserID and __mj_UpdatedByUserID relationships', () => {
        const baseCandidate = {
            ID: 'rel-1',
            RelatedEntity: 'Custom Widgets',
            RelatedEntityID: 'ent-widgets',
            RelatedEntityJoinField: 'OwnerID',
            RelatedEntitySchemaName: '__mj',
            DisplayInForm: true,
        };
        const baseScore = ScoreRelatedFormRole(baseCandidate, '__mj');
        const createdByScore = ScoreRelatedFormRole({ ...baseCandidate, RelatedEntityJoinField: '__mj_CreatedByUserID' }, '__mj');
        const updatedByScore = ScoreRelatedFormRole({ ...baseCandidate, RelatedEntityJoinField: '__mj_UpdatedByUserID' }, '__mj');

        expect(createdByScore).toBe(baseScore + RELATED_ROLE_SCORE.CreatedByJoin);
        expect(updatedByScore).toBe(baseScore + RELATED_ROLE_SCORE.CreatedByJoin);
    });
});

describe('IsLikelySQLWriteStatement', () => {
    it('classifies single and multi-statement DML, DDL, routine calls, and data-modifying CTEs as writes', () => {
        expect(IsLikelySQLWriteStatement('UPDATE [dbo].[Items] SET Name = @p0')).toBe(true);
        expect(IsLikelySQLWriteStatement('  -- comment\n  INSERT INTO "app"."Items" VALUES ($1)')).toBe(true);
        expect(IsLikelySQLWriteStatement('/* nested /* note */ */ DELETE FROM dbo.Items WHERE ID = 1')).toBe(true);
        expect(IsLikelySQLWriteStatement('MERGE INTO dbo.Items AS t USING src AS s ON t.ID = s.ID')).toBe(true);
        expect(IsLikelySQLWriteStatement('EXEC [__mj].[spUpdateCustom] @ID = @p0')).toBe(true);
        expect(IsLikelySQLWriteStatement('CALL app.update_item($1)')).toBe(true);
        expect(IsLikelySQLWriteStatement('DO $$ BEGIN UPDATE app.items SET x = 1; END $$;')).toBe(true);
        expect(IsLikelySQLWriteStatement('WITH cte AS (SELECT 1 AS ID) UPDATE dbo.Items SET X = 1 FROM cte')).toBe(true);
        expect(IsLikelySQLWriteStatement('SET NOCOUNT ON; UPDATE dbo.Items SET Name = \'x\' WHERE ID = @p0')).toBe(true);
        expect(IsLikelySQLWriteStatement('IF EXISTS (SELECT 1 FROM dbo.Items WHERE ID = @p0) UPDATE dbo.Items SET Name = \'x\'')).toBe(true);
        expect(IsLikelySQLWriteStatement('SELECT 1; INSERT INTO dbo.Items (ID) VALUES (@p0)')).toBe(true);
        expect(IsLikelySQLWriteStatement('TRUNCATE TABLE dbo.Staging')).toBe(true);
    });

    it('classifies pure SELECT, DECLARE+SELECT, read-only CTEs, and write words inside strings/comments/quoted identifiers as non-writes', () => {
        expect(IsLikelySQLWriteStatement('SELECT * FROM __mj.vwUsers')).toBe(false);
        expect(IsLikelySQLWriteStatement('DECLARE @id UNIQUEIDENTIFIER = @p0; SELECT * FROM dbo.Items WHERE ID = @id')).toBe(false);
        expect(IsLikelySQLWriteStatement('-- UPDATE comment\n/* DELETE /* INSERT */ */ SELECT * FROM dbo.Items')).toBe(false);
        expect(IsLikelySQLWriteStatement("SELECT [Update], \"Delete\", [Create] FROM dbo.Items WHERE Action = 'INSERT' AND Note = 'don''t UPDATE'")).toBe(false);
        expect(IsLikelySQLWriteStatement('-- lead comment\nWITH cte AS (SELECT 1) SELECT * FROM cte')).toBe(false);
        expect(IsLikelySQLWriteStatement('EXPLAIN SELECT * FROM __mj."User"')).toBe(false);
        expect(IsLikelySQLWriteStatement('SHOW server_version')).toBe(false);
        expect(IsLikelySQLWriteStatement('   ')).toBe(false);
    });
});

describe('DatabaseProviderBase BuildSaveExecuteOptions & BuildDeleteExecuteOptions stampUserAudit', () => {
    it('stamps non-audited parent deletes when CascadeDeletes is true, and skips when CascadeDeletes is false', () => {
        const buildDeleteOpts = Reflect.get(DatabaseProviderBase.prototype, 'BuildDeleteExecuteOptions') as (
            entity: { EntityInfo: EntityInfo },
            sqlDetails: Record<string, unknown>
        ) => { stampUserAudit?: boolean };
        const buildSaveOpts = Reflect.get(DatabaseProviderBase.prototype, 'BuildSaveExecuteOptions') as (
            entity: { EntityInfo: EntityInfo },
            sqlDetails: Record<string, unknown>
        ) => { stampUserAudit?: boolean };

        const makeParentEntity = (cascadeDeletes: boolean, withAuditCols: boolean) => new EntityInfo({
            ID: 'e-parent',
            Name: 'Parent Entity',
            SchemaName: 'dbo',
            BaseTable: 'ParentEntity',
            BaseView: 'vwParentEntities',
            CascadeDeletes: cascadeDeletes,
            EntityFields: [
                { ID: 'f-id', EntityID: 'e-parent', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, IsVirtual: false, AllowsNull: false },
                ...(withAuditCols
                    ? [{ ID: 'f-ubu', EntityID: 'e-parent', Name: '__mj_UpdatedByUserID', Type: 'uniqueidentifier', IsPrimaryKey: false, IsVirtual: false, AllowsNull: true }]
                    : []),
            ],
        });

        const nonAuditedNoCascade = makeParentEntity(false, false);
        const nonAuditedWithCascade = makeParentEntity(true, false);
        const auditedNoCascade = makeParentEntity(false, true);

        // Save only stamps when entity itself has user-audit fields
        expect(buildSaveOpts.call({}, { EntityInfo: nonAuditedNoCascade }, {}).stampUserAudit).toBe(false);
        expect(buildSaveOpts.call({}, { EntityInfo: nonAuditedWithCascade }, {}).stampUserAudit).toBe(false);
        expect(buildSaveOpts.call({}, { EntityInfo: auditedNoCascade }, {}).stampUserAudit).toBe(true);

        // Delete stamps when entity has user-audit fields OR CascadeDeletes === true (child spUpdate* may be audited!)
        expect(buildDeleteOpts.call({}, { EntityInfo: nonAuditedNoCascade }, {}).stampUserAudit).toBe(false);
        expect(buildDeleteOpts.call({}, { EntityInfo: nonAuditedWithCascade }, {}).stampUserAudit).toBe(true);
        expect(buildDeleteOpts.call({}, { EntityInfo: auditedNoCascade }, {}).stampUserAudit).toBe(true);
    });
});
