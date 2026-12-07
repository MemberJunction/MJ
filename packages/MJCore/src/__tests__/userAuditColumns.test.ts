import { describe, it, expect } from 'vitest';
import {
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    RELATED_ROLE_SCORE,
    ResolveTrackUserAuditColumns,
    ResolveUserAuditColumnsNullable,
    ScoreRelatedFormRole,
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

    it('exposes canonical field name constants and HasUserAuditFields', () => {
        expect(EntityInfo.CreatedByUserIDFieldName).toBe('__mj_CreatedByUserID');
        expect(EntityInfo.UpdatedByUserIDFieldName).toBe('__mj_UpdatedByUserID');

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
    });

    it('marks user-audit fields as ReadOnly, non-SP-parameter, SkipValidation, and IsUnrestrictableField', () => {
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

        expect(createdBy.IsCreatedByUserIDField).toBe(true);
        expect(createdBy.IsUpdatedByUserIDField).toBe(false);
        expect(createdBy.IsSpecialUserAuditField).toBe(true);
        expect(createdBy.ReadOnly).toBe(true);
        expect(createdBy.IsSPParameter(false)).toBe(false);
        expect(createdBy.IsSPParameter(true)).toBe(false);
        expect(createdBy.SkipValidation).toBe(true);
        expect(createdBy.IsUnrestrictableField).toBe(true);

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
        expect(updatedBy.IsUnrestrictableField).toBe(true);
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
