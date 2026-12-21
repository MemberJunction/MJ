import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
    DeriveConnectionSchemaName,
    BuildSchemaInfoPrefixForConnection,
    ApplyMultiInstancePrimaryKeys,
    CheckLegacySharedTableOverwriteConflict,
    CheckNullInstanceCodeCompositePKConflict,
    ClassifyLegacySiblingMaps,
    IsTypeFamilyConflict,
    ShouldSkipReconciledFieldMap,
} from '../integration/MultiInstanceResolverHelpers.js';
import type { TargetTableConfig } from '@memberjunction/integration-schema-builder';

const INSTANCE_COL = '__mj_integration_InstanceCode';

function makeTargetConfig(overrides: Partial<TargetTableConfig> = {}): TargetTableConfig {
    return {
        SourceObjectName: 'Blast',
        SchemaName: 'rasa',
        TableName: 'Blast',
        EntityName: 'Rasa Blasts',
        PrimaryKeyFields: ['id'],
        Columns: [],
        SoftForeignKeys: [],
        ...overrides,
    };
}

describe('MultiInstanceResolverHelpers', () => {
    describe('DeriveConnectionSchemaName', () => {
        it('returns shared base schema in Shared mode even when InstanceCode is set', () => {
            expect(DeriveConnectionSchemaName('rasa', 'sidecar', 'Shared')).toBe('rasa');
            expect(DeriveConnectionSchemaName('rasa', null, 'Shared')).toBe('rasa');
        });

        it('returns <base>_<instanceCode> in PerInstance mode when InstanceCode is set', () => {
            expect(DeriveConnectionSchemaName('rasa', 'bluecypress', 'Per Instance')).toBe('rasa_bluecypress');
            expect(DeriveConnectionSchemaName('rasa', 'pushingsend', 'Per Instance')).toBe('rasa_pushingsend');
        });

        it('falls back to base schema in PerInstance mode if InstanceCode is missing', () => {
            expect(DeriveConnectionSchemaName('rasa', null, 'Per Instance')).toBe('rasa');
        });
    });

    describe('BuildSchemaInfoPrefixForConnection', () => {
        it('returns undefined in Shared mode', () => {
            expect(BuildSchemaInfoPrefixForConnection('rasa', 'sidecar', 'Shared', 'rasa')).toBeUndefined();
        });

        it('returns a <=25-char prefix ending with ": " in PerInstance mode', () => {
            const prefixes = BuildSchemaInfoPrefixForConnection('Rasa', 'bluecypress', 'Per Instance', 'rasa_bluecypress');
            expect(prefixes).toBeDefined();
            const val = prefixes!['rasa_bluecypress'];
            expect(val).toBeDefined();
            expect(val.length).toBeLessThanOrEqual(25);
            expect(val.endsWith(': ')).toBe(true);
            expect(val.toLowerCase()).toContain('rasa');
        });

        it('caps long integration + instance prefixes at 25 characters while preserving ": "', () => {
            const prefixes = BuildSchemaInfoPrefixForConnection(
                'Very Long Integration Platform Name',
                'enterprise_north_america_01',
                'Per Instance',
                'very_long_enterprise'
            );
            const val = prefixes!['very_long_enterprise'];
            expect(val.length).toBeLessThanOrEqual(25);
            expect(val.endsWith(': ')).toBe(true);
        });

        it('keeps prefixes distinct across instances even when integration name exceeds 22 characters', () => {
            const dAlpha = BuildSchemaInfoPrefixForConnection('Microsoft Dynamics 365', 'alpha', 'Per Instance', 'microsoft_dynamics_365_alpha');
            const dBeta = BuildSchemaInfoPrefixForConnection('Microsoft Dynamics 365', 'beta', 'Per Instance', 'microsoft_dynamics_365_beta');
            expect(dAlpha!['microsoft_dynamics_365_alpha']).not.toBe(dBeta!['microsoft_dynamics_365_beta']);
            expect(dAlpha!['microsoft_dynamics_365_alpha'].length).toBeLessThanOrEqual(25);
            expect(dBeta!['microsoft_dynamics_365_beta'].length).toBeLessThanOrEqual(25);
            expect(dAlpha!['microsoft_dynamics_365_alpha'].toLowerCase()).toContain('alpha');
            expect(dBeta!['microsoft_dynamics_365_beta'].toLowerCase()).toContain('beta');

            const sfAlpha = BuildSchemaInfoPrefixForConnection('Salesforce Marketing Cloud', 'alpha', 'Per Instance', 'sfmc_alpha');
            const sfBeta = BuildSchemaInfoPrefixForConnection('Salesforce Marketing Cloud', 'beta', 'Per Instance', 'sfmc_beta');
            expect(sfAlpha!['sfmc_alpha']).not.toBe(sfBeta!['sfmc_beta']);
        });

        it('keeps prefixes distinct across different integrations sharing the same long instance slug', () => {
            const hub = BuildSchemaInfoPrefixForConnection('HubSpot', 'enterprise_north_america_01', 'Per Instance');
            const sfmc = BuildSchemaInfoPrefixForConnection('Salesforce Marketing Cloud', 'enterprise_north_america_01', 'Per Instance');
            const hubVal = hub!['hubspot_enterprise_north_america_01'];
            const sfmcVal = sfmc!['salesforce_marketing_cloud_enterprise_north_america_01'];
            expect(hubVal).not.toBe(sfmcVal);
            expect(hubVal.length).toBeLessThanOrEqual(25);
            expect(sfmcVal.length).toBeLessThanOrEqual(25);
        });

        it('keeps prefixes distinct across integrations sharing a long leading name and the same short slug', () => {
            const us = BuildSchemaInfoPrefixForConnection('Salesforce Marketing Cloud', 'alpha', 'Per Instance');
            const eu = BuildSchemaInfoPrefixForConnection('Salesforce Marketing Cloud EU', 'alpha', 'Per Instance');
            const usVal = us!['salesforce_marketing_cloud_alpha'];
            const euVal = eu!['salesforce_marketing_cloud_eu_alpha'];
            expect(usVal).not.toBe(euVal);
            expect(usVal.length).toBeLessThanOrEqual(25);
            expect(euVal.length).toBeLessThanOrEqual(25);
            expect(usVal.toLowerCase()).toContain('alpha');
            expect(euVal.toLowerCase()).toContain('alpha');
        });
    });

    describe('ApplyMultiInstancePrimaryKeys', () => {
        it('appends __mj_integration_InstanceCode on new Shared tables when InstanceCode is set', () => {
            const existing = new Map();
            const out = ApplyMultiInstancePrimaryKeys([makeTargetConfig()], 'Shared', existing, 'sidecar');
            expect(out[0].PrimaryKeyFields).toEqual(['id', INSTANCE_COL]);
        });

        it('does not add __mj_integration_InstanceCode to PK on new Shared tables when InstanceCode is null', () => {
            const existing = new Map();
            const out = ApplyMultiInstancePrimaryKeys([makeTargetConfig()], 'Shared', existing, null);
            expect(out[0].PrimaryKeyFields).toEqual(['id']);
        });

        it('preserves single-column PK on existing legacy Shared tables lacking __mj_integration_InstanceCode', () => {
            const existing = new Map([
                ['rasa|blast', { PrimaryKeys: [{ Name: 'id' }] }],
            ]);
            const out = ApplyMultiInstancePrimaryKeys([makeTargetConfig()], 'Shared', existing);
            expect(out[0].PrimaryKeyFields).toEqual(['id']);
        });

        it('keeps composite PK on existing Shared tables that already include __mj_integration_InstanceCode', () => {
            const existing = new Map([
                ['rasa|blast', { PrimaryKeys: [{ Name: 'id' }, { Name: INSTANCE_COL }] }],
            ]);
            const out = ApplyMultiInstancePrimaryKeys([makeTargetConfig()], 'Shared', existing);
            expect(out[0].PrimaryKeyFields).toEqual(['id', INSTANCE_COL]);
        });

        it('keeps single-column natural PK in PerInstance mode', () => {
            const existing = new Map();
            const out = ApplyMultiInstancePrimaryKeys(
                [makeTargetConfig({ SchemaName: 'rasa_bluecypress' })],
                'Per Instance',
                existing
            );
            expect(out[0].PrimaryKeyFields).toEqual(['id']);
        });
    });

    describe('CheckLegacySharedTableOverwriteConflict', () => {
        const legacyMap = new Map([
            ['rasa|blast', { ID: 'ent-blast', Name: 'Rasa Blasts', SchemaName: 'rasa', BaseTable: 'Blast', PrimaryKeys: [{ Name: 'id' }] }],
        ]);
        const compositeMap = new Map([
            ['rasa|blast', { ID: 'ent-blast', Name: 'Rasa Blasts', SchemaName: 'rasa', BaseTable: 'Blast', PrimaryKeys: [{ Name: 'id' }, { Name: INSTANCE_COL }] }],
        ]);

        it('blocks a second Shared connection targeting a legacy single-PK table already mapped by another connection', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-bluecypress',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(['ent-blast'])
            );
            expect(err).toMatch(/LEGACY_SHARED_TABLE_CONFLICT/);
        });

        it('allows the sole connection on a legacy single-PK table (no other connection mapped)', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-sidecar',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set()
            );
            expect(err).toBeNull();
        });

        it('allows multiple Shared connections when the table has a composite PK with __mj_integration_InstanceCode', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-bluecypress',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                compositeMap,
                new Set(['ent-blast'])
            );
            expect(err).toBeNull();
        });

        it('always allows PerInstance mode', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-bluecypress',
                'Per Instance',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(['ent-blast'])
            );
            expect(err).toBeNull();
        });

        it('ignores legacy single-PK tables outside the connection derived schema (cross-integration)', () => {
            const sharedCoreMap = new Map([
                ['dbo|contact', { ID: 'ent-contact', Name: 'Contacts', SchemaName: 'dbo', BaseTable: 'Contact', PrimaryKeys: [{ Name: 'ID' }] }],
            ]);
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-rasa',
                'Shared',
                [{ SchemaName: 'dbo', TableName: 'Contact' }],
                sharedCoreMap,
                new Set(['ent-contact']),
                'rasa'
            );
            expect(err).toBeNull();
        });

        it('grandfathers NULL-code legacy connections when all active siblings on the table are also NULL-code', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-legacy-1',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(['ent-blast']),
                'rasa',
                null,
                new Set()
            );
            expect(err).toBeNull();
        });

        it('still blocks a coded connection on a legacy table even when active siblings are NULL-code', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-new-10',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(['ent-blast']),
                'rasa',
                'company_10',
                new Set()
            );
            expect(err).toMatch(/LEGACY_SHARED_TABLE_CONFLICT/);
            expect(err).toMatch(/upgrade-shared/);
        });

        it('still blocks a coded connection on a legacy table when the only sibling is paused (in otherMappedEntityIDs but not otherActiveEntityIDs)', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-new-10',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(),
                'rasa',
                'company_10',
                new Set(),
                new Set(['ent-blast'])
            );
            expect(err).toMatch(/LEGACY_SHARED_TABLE_CONFLICT/);
        });

        it('allows a NULL-code connection on a legacy table when the only sibling is paused (in otherMappedEntityIDs only)', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-legacy-1',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(),
                'rasa',
                null,
                new Set(),
                new Set(['ent-blast'])
            );
            expect(err).toBeNull();
        });

        it('still blocks a NULL-code connection when an active sibling on the legacy table has an InstanceCode', () => {
            const err = CheckLegacySharedTableOverwriteConflict(
                'ci-legacy-1',
                'Shared',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                legacyMap,
                new Set(['ent-blast']),
                'rasa',
                null,
                new Set(['ent-blast'])
            );
            expect(err).toMatch(/LEGACY_SHARED_TABLE_CONFLICT/);
        });
    });

    describe('CheckNullInstanceCodeCompositePKConflict', () => {
        const compositeMap = new Map([
            ['rasa|blast', { ID: 'ent-blast', Name: 'Rasa Blasts', SchemaName: 'rasa', BaseTable: 'Blast', PrimaryKeys: [{ Name: 'id' }, { Name: INSTANCE_COL }] }],
        ]);
        const legacyMap = new Map([
            ['rasa|blast', { ID: 'ent-blast', Name: 'Rasa Blasts', SchemaName: 'rasa', BaseTable: 'Blast', PrimaryKeys: [{ Name: 'id' }] }],
        ]);

        it('blocks a NULL-code Shared connection targeting a composite-PK table', () => {
            const err = CheckNullInstanceCodeCompositePKConflict(
                'ci-legacy-null',
                'Shared',
                null,
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                compositeMap,
                'rasa'
            );
            expect(err).toMatch(/NULL_INSTANCE_CODE_COMPOSITE_PK_CONFLICT/);
        });

        it('allows a coded Shared connection targeting a composite-PK table', () => {
            const err = CheckNullInstanceCodeCompositePKConflict(
                'ci-sidecar',
                'Shared',
                'sidecar',
                [{ SchemaName: 'rasa', TableName: 'Blast' }],
                compositeMap,
                'rasa'
            );
            expect(err).toBeNull();
        });

        it('allows a NULL-code Shared connection targeting a legacy single-PK table or out-of-schema table', () => {
            expect(
                CheckNullInstanceCodeCompositePKConflict(
                    'ci-legacy-null',
                    'Shared',
                    null,
                    [{ SchemaName: 'rasa', TableName: 'Blast' }],
                    legacyMap,
                    'rasa'
                )
            ).toBeNull();
            expect(
                CheckNullInstanceCodeCompositePKConflict(
                    'ci-legacy-null',
                    'Shared',
                    null,
                    [{ SchemaName: 'other', TableName: 'Blast' }],
                    new Map([['other|blast', { ID: 'ent-other', Name: 'Other', SchemaName: 'other', BaseTable: 'Blast', PrimaryKeys: [{ Name: 'id' }, { Name: INSTANCE_COL }] }]]),
                    'rasa'
                )
            ).toBeNull();
        });
    });

    describe('ShouldSkipReconciledFieldMap', () => {
        it('does NOT skip newly added columns that are not yet in entity metadata', () => {
            expect(ShouldSkipReconciledFieldMap('string', 'new_col', undefined, undefined)).toEqual({ Skip: false });
            expect(ShouldSkipReconciledFieldMap('string', 'new_col', undefined, new Set(['other_deferred']))).toEqual({ Skip: false });
        });

        it('skips columns explicitly deferred by the SchemaEvolution row-size/column budget', () => {
            expect(ShouldSkipReconciledFieldMap('string', 'WideCol', undefined, new Set(['widecol']))).toEqual({
                Skip: true,
                Reason: 'deferred',
            });
        });

        it('skips existing columns whose SQL type family conflicts with the incoming source field', () => {
            expect(ShouldSkipReconciledFieldMap('integer', 'code', 'NVARCHAR(255)', undefined)).toEqual({
                Skip: true,
                Reason: 'type_family_conflict',
            });
            expect(ShouldSkipReconciledFieldMap('string', 'code', 'NVARCHAR(255)', undefined)).toEqual({
                Skip: false,
            });
        });
    });

    describe('IsTypeFamilyConflict', () => {
        it('returns true for cross-family mismatches (integer vs nvarchar, boolean vs decimal)', () => {
            expect(IsTypeFamilyConflict('integer', 'NVARCHAR(255)')).toBe(true);
            expect(IsTypeFamilyConflict('string', 'INT')).toBe(true);
            expect(IsTypeFamilyConflict('boolean', 'DECIMAL(18,2)')).toBe(true);
            expect(IsTypeFamilyConflict('datetime', 'INT')).toBe(true);
        });

        it('returns false for same-family types (string vs nvarchar, integer vs bigint, datetime vs datetimeoffset)', () => {
            expect(IsTypeFamilyConflict('string', 'NVARCHAR(500)')).toBe(false);
            expect(IsTypeFamilyConflict('text', 'VARCHAR(MAX)')).toBe(false);
            expect(IsTypeFamilyConflict('integer', 'BIGINT')).toBe(false);
            expect(IsTypeFamilyConflict('datetime', 'DATETIMEOFFSET')).toBe(false);
            expect(IsTypeFamilyConflict('boolean', 'BIT')).toBe(false);
        });
    });

    describe('IntegrationDiscoveryResolver multi-instance wiring', () => {
        const resolverSrc = readFileSync(
            join(__dirname, '..', 'resolvers', 'IntegrationDiscoveryResolver.ts'),
            'utf-8'
        );
        const sliceMethod = (signature: string): string => {
            const start = resolverSrc.indexOf(signature);
            expect(start).toBeGreaterThan(-1);
            const end = resolverSrc.indexOf('\n    }\n', start);
            expect(end).toBeGreaterThan(start);
            return resolverSrc.slice(start, end);
        };

        it('treats IsActive=null as active, excludes explicit IsActive=false from active sets while keeping OtherMappedEntityIDs, and fails closed when sibling lookup fails', () => {
            const maps = [
                { CompanyIntegrationID: 'ci-null-active', EntityID: 'ent-1', SyncEnabled: true },
                { CompanyIntegrationID: 'ci-paused', EntityID: 'ent-2', SyncEnabled: true },
            ];
            const conns = [
                { ID: 'ci-null-active', InstanceCode: 'alpha', IsActive: null },
                { ID: 'ci-paused', InstanceCode: 'beta', IsActive: false },
            ];
            const res = ClassifyLegacySiblingMaps(maps, conns, true);
            expect(res.OtherMappedEntityIDs).toEqual(new Set(['ent-1', 'ent-2']));
            expect(res.OtherActiveEntityIDs).toEqual(new Set(['ent-1']));
            expect(res.OtherActiveCodedEntityIDs).toEqual(new Set(['ent-1']));

            const failed = ClassifyLegacySiblingMaps(maps, [], false);
            expect(failed.OtherActiveEntityIDs).toEqual(new Set(['ent-1', 'ent-2']));
            expect(failed.OtherActiveCodedEntityIDs).toEqual(new Set(['ent-1', 'ent-2']));
        });

        it('wires CheckNullInstanceCodeCompositePKConflict, ClassifyLegacySiblingMaps, paused-sibling blocking for coded connections, and fail-closed lookups into assertNoLegacySharedTableConflict', () => {
            const body = sliceMethod('private async assertNoLegacySharedTableConflict(');
            const nullCheckIdx = body.indexOf('CheckNullInstanceCodeCompositePKConflict(');
            const earlyReturnIdx = body.indexOf('if (candidateEntityIDs.length === 0) return;');
            expect(nullCheckIdx).toBeGreaterThan(-1);
            expect(earlyReturnIdx).toBeGreaterThan(nullCheckIdx);
            expect(body).toMatch(/if\s*\(nullCodeConflict\)\s*\{\s*throw new Error\(nullCodeConflict\);/);
            // Must NOT drop IsActive IS NULL rows with IsActive=1
            expect(body).not.toMatch(/IsActive\s*=\s*1/i);
            // Must fail closed if the entity-map lookup itself fails
            expect(body).toMatch(/if\s*\(!otherMaps\.Success\)/);
            // Must pass companyIntegration.InstanceCode directly into CheckLegacySharedTableOverwriteConflict
            expect(body).toContain('ClassifyLegacySiblingMaps(');
            expect(body).toMatch(
                /CheckLegacySharedTableOverwriteConflict\(\s*companyIntegration\.ID,\s*companyIntegration\.StorageMode,\s*targetConfigs,\s*existingByKey,\s*classified\.OtherActiveEntityIDs,\s*derivedSchemaName,\s*companyIntegration\.InstanceCode,\s*classified\.OtherActiveCodedEntityIDs,\s*classified\.OtherMappedEntityIDs\s*\)/
            );
        });

        it('collects diff.DeferredColumns in Phase 5 and passes deferredCols to reconcileFieldMapsForEntityMap in Phase 6', () => {
            expect(resolverSrc).toContain('diff.DeferredColumns');
            expect(resolverSrc).toMatch(
                /this\.reconcileFieldMapsForEntityMap\(\s*em,\s*io\.ID,\s*user,\s*md,\s*autoEnableNewColumns,\s*scopedFields,\s*deferredCols(?:\s*,[\s\S]*?)?\s*\)/
            );
        });

        it('uses ShouldSkipReconciledFieldMap(…, deferredColumns) in reconcileFieldMapsForEntityMap without skipping newly added columns absent from pre-RSU metadata', () => {
            const body = sliceMethod('private async reconcileFieldMapsForEntityMap(');
            expect(body).toMatch(/ShouldSkipReconciledFieldMap\([\s\S]*?deferredColumns\s*\)/);
            expect(body).not.toContain('physicalColByName.size > 0 && !existingCol');
        });
    });
});
