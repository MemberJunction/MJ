import { describe, it, expect } from 'vitest';
import {
    DeriveConnectionSchemaName,
    BuildSchemaInfoPrefixForConnection,
    ApplyMultiInstancePrimaryKeys,
    CheckLegacySharedTableOverwriteConflict,
    IsTypeFamilyConflict,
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
});
