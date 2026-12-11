import { describe, it, expect } from 'vitest';
import {
    DeriveIntegrationSchemaName,
    DeriveInstanceCodeSlug,
    IsValidInstanceCode,
    ValidateCompanyIntegrationMultiInstance,
    type MultiInstanceValidationInput,
} from '../custom/CompanyIntegrationMultiInstance';

describe('CompanyIntegration multi-instance validation helpers', () => {
    describe('IsValidInstanceCode', () => {
        it('accepts valid lowercase slugs up to 32 characters', () => {
            expect(IsValidInstanceCode('sidecar')).toBe(true);
            expect(IsValidInstanceCode('bluecypress')).toBe(true);
            expect(IsValidInstanceCode('pushingsend')).toBe(true);
            expect(IsValidInstanceCode('bc_acct_1')).toBe(true);
            expect(IsValidInstanceCode('a'.repeat(32))).toBe(true);
        });

        it('rejects uppercase, hyphens, pipe delimiters, leading underscores, and >32 chars', () => {
            expect(IsValidInstanceCode('')).toBe(false);
            expect(IsValidInstanceCode('Sidecar')).toBe(false);
            expect(IsValidInstanceCode('bc-main')).toBe(false);
            expect(IsValidInstanceCode('a|b')).toBe(false);
            expect(IsValidInstanceCode('_leading')).toBe(false);
            expect(IsValidInstanceCode('a'.repeat(33))).toBe(false);
        });
    });

    describe('DeriveInstanceCodeSlug', () => {
        it('normalizes connection names into SQL-safe lowercase slugs', () => {
            expect(DeriveInstanceCodeSlug('Blue Cypress - Rasa')).toBe('blue_cypress_rasa');
            expect(DeriveInstanceCodeSlug('  Pushing Send! ')).toBe('pushing_send');
            expect(DeriveInstanceCodeSlug('___')).toBe('default');
        });
    });

    describe('DeriveIntegrationSchemaName', () => {
        it('uses integration base schema in Shared mode', () => {
            expect(DeriveIntegrationSchemaName('rasa', 'sidecar', 'Shared')).toBe('rasa');
            expect(DeriveIntegrationSchemaName('rasa', null, 'Shared')).toBe('rasa');
        });

        it('appends instanceCode in PerInstance mode', () => {
            expect(DeriveIntegrationSchemaName('rasa', 'bluecypress', 'Per Instance')).toBe('rasa_bluecypress');
            expect(DeriveIntegrationSchemaName('rasa', 'pushingsend', 'Per Instance')).toBe('rasa_pushingsend');
            expect(DeriveIntegrationSchemaName('HubSpot CRM', 'eu_west', 'Per Instance')).toBe('hubspot_crm_eu_west');
        });
    });

    describe('ValidateCompanyIntegrationMultiInstance', () => {
        const baseInput = (over: Partial<MultiInstanceValidationInput> = {}): MultiInstanceValidationInput => ({
            IsNewRecord: true,
            IntegrationName: 'rasa',
            ConnectionName: 'Sidecar Rasa',
            InstanceCode: 'sidecar',
            StorageMode: 'Shared',
            PreviousInstanceCode: null,
            PreviousStorageMode: 'Shared',
            SiblingInstanceCodes: [],
            MappedEntitySchemas: [],
            MappedEntitiesHaveInstanceCodePK: false,
            ...over,
        });

        it('auto-defaults InstanceCode to "default" for the first new connection when omitted', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                InstanceCode: null,
                SiblingInstanceCodes: [],
            }));
            expect(res.Valid).toBe(true);
            expect(res.ResolvedInstanceCode).toBe('default');
        });

        it('auto-defaults InstanceCode from ConnectionName when another connection already exists', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                ConnectionName: 'Blue Cypress',
                InstanceCode: null,
                SiblingInstanceCodes: ['default'],
            }));
            expect(res.Valid).toBe(true);
            expect(res.ResolvedInstanceCode).toBe('blue_cypress');
        });

        it('requires InstanceCode in PerInstance mode when ConnectionName cannot produce a unique one', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: null,
                StorageMode: 'Per Instance',
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/InstanceCode/i);
        });

        it('rejects invalid InstanceCode slugs', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                InstanceCode: 'Bad|Slug',
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/lowercase/i);
        });

        it('rejects duplicate InstanceCode within the same Integration', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                InstanceCode: 'bluecypress',
                SiblingInstanceCodes: ['sidecar', 'bluecypress'],
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/already in use/i);
        });

        it('rejects Per Instance schema names exceeding PostgreSQL 63-byte identifier limit', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IntegrationName: 'very_long_enterprise_integration_platform_name',
                InstanceCode: 'north_america_production_01',
                StorageMode: 'Per Instance',
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors.some(e => /63/.test(e))).toBe(true);
        });

        it('blocks changing a previously set InstanceCode or StorageMode once entity maps exist', () => {
            const changeCode = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'other',
                PreviousInstanceCode: 'sidecar',
                StorageMode: 'Shared',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
            }));
            expect(changeCode.Valid).toBe(false);
            expect(changeCode.Errors[0]).toMatch(/cannot be changed/i);

            const changeMode = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'sidecar',
                PreviousInstanceCode: 'sidecar',
                StorageMode: 'Per Instance',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
            }));
            expect(changeMode.Valid).toBe(false);
            expect(changeMode.Errors[0]).toMatch(/cannot be changed/i);
        });

        it('allows in-place adoption (NULL -> bluecypress, PerInstance) when all mapped entities already live in rasa_bluecypress', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'bluecypress',
                PreviousInstanceCode: null,
                StorageMode: 'Per Instance',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa_bluecypress', 'rasa_bluecypress'],
            }));
            expect(res.Valid).toBe(true);
            expect(res.ResolvedInstanceCode).toBe('bluecypress');
        });

        it('blocks in-place PerInstance adoption when mapped entities live in a different schema', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'bluecypress',
                PreviousInstanceCode: null,
                StorageMode: 'Per Instance',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/rasa_bluecypress/);
        });

        it('allows in-place Shared adoption (NULL -> sidecar) when mapped entities live in rasa and carry __mj_integration_InstanceCode in PK', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'sidecar',
                PreviousInstanceCode: null,
                StorageMode: 'Shared',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
                MappedEntitiesHaveInstanceCodePK: true,
            }));
            expect(res.Valid).toBe(true);
        });

        it('blocks in-place Shared adoption when mapped entities in rasa lack __mj_integration_InstanceCode in PK', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'sidecar',
                PreviousInstanceCode: null,
                StorageMode: 'Shared',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
                MappedEntitiesHaveInstanceCodePK: false,
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/__mj_integration_InstanceCode/);
        });
    });
});
