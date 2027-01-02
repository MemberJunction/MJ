import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, ValidationResult, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    DeriveInstanceCodeSlug,
    DeriveIntegrationSchemaName,
    IsValidInstanceCode,
    MJCompanyIntegrationEntity,
} from '@memberjunction/core-entities';
import { MJCompanyIntegrationEntityServer } from '../custom/MJCompanyIntegrationEntityServer.server';
import {
    ValidateCompanyIntegrationMultiInstance,
    type MultiInstanceValidationInput,
} from '../custom/CompanyIntegrationMultiInstance';

describe('CompanyIntegration multi-instance validation helpers', () => {
    describe('IsValidInstanceCode', () => {
        it('accepts valid lowercase slugs up to 32 characters', () => {
            expect(IsValidInstanceCode('sidecar')).toBe(true);
            expect(IsValidInstanceCode('northstar')).toBe(true);
            expect(IsValidInstanceCode('pushingsend')).toBe(true);
            expect(IsValidInstanceCode('bc_acct_1')).toBe(true);
            expect(IsValidInstanceCode('a'.repeat(32))).toBe(true);
        });

        it('rejects uppercase, hyphens, pipe delimiters, leading/trailing/doubled underscores, and >32 chars', () => {
            expect(IsValidInstanceCode('')).toBe(false);
            expect(IsValidInstanceCode('Sidecar')).toBe(false);
            expect(IsValidInstanceCode('bc-main')).toBe(false);
            expect(IsValidInstanceCode('a|b')).toBe(false);
            expect(IsValidInstanceCode('_leading')).toBe(false);
            expect(IsValidInstanceCode('trailing_')).toBe(false);
            expect(IsValidInstanceCode('eu__west')).toBe(false);
            expect(IsValidInstanceCode('a'.repeat(33))).toBe(false);
        });
    });

    describe('DeriveInstanceCodeSlug', () => {
        it('normalizes connection names into SQL-safe lowercase slugs', () => {
            expect(DeriveInstanceCodeSlug('Northstar Industrial - Rasa')).toBe('northstar_industrial_rasa');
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
            expect(DeriveIntegrationSchemaName('rasa', 'northstar', 'Per Instance')).toBe('rasa_northstar');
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
                ConnectionName: 'Northstar Industrial',
                InstanceCode: null,
                SiblingInstanceCodes: ['default'],
            }));
            expect(res.Valid).toBe(true);
            expect(res.ResolvedInstanceCode).toBe('northstar_industrial');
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
                InstanceCode: 'northstar',
                SiblingInstanceCodes: ['sidecar', 'northstar'],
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

        it('allows in-place adoption (NULL -> northstar, PerInstance) when all mapped entities already live in rasa_northstar', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'northstar',
                PreviousInstanceCode: null,
                StorageMode: 'Per Instance',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa_northstar', 'rasa_northstar'],
            }));
            expect(res.Valid).toBe(true);
            expect(res.ResolvedInstanceCode).toBe('northstar');
        });

        it('blocks in-place PerInstance adoption when mapped entities live in a different schema', () => {
            const res = ValidateCompanyIntegrationMultiInstance(baseInput({
                IsNewRecord: false,
                InstanceCode: 'northstar',
                PreviousInstanceCode: null,
                StorageMode: 'Per Instance',
                PreviousStorageMode: 'Shared',
                MappedEntitySchemas: ['rasa'],
            }));
            expect(res.Valid).toBe(false);
            expect(res.Errors[0]).toMatch(/rasa_northstar/);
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

    describe('MJCompanyIntegrationEntityServer.ValidateAsync fail-closed guards', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        function makeEntityStub(opts: {
            isSaved: boolean;
            instanceCode: string | null;
            oldInstanceCode: string | null;
            storageMode: 'Shared' | 'Per Instance';
            oldStorageMode: 'Shared' | 'Per Instance';
            contextUser?: UserInfo;
            provider?: IMetadataProvider;
        }): MJCompanyIntegrationEntityServer {
            const entity = Object.create(MJCompanyIntegrationEntityServer.prototype) as MJCompanyIntegrationEntityServer & Record<string, unknown>;
            const fields = [
                { Name: 'InstanceCode', Value: opts.instanceCode, OldValue: opts.oldInstanceCode },
                { Name: 'StorageMode', Value: opts.storageMode, OldValue: opts.oldStorageMode },
            ];
            Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
            Object.defineProperty(entity, 'IsSaved', { value: opts.isSaved, configurable: true });
            Object.defineProperty(entity, 'ID', { value: 'ci-1', configurable: true });
            Object.defineProperty(entity, 'IntegrationID', { value: 'int-1', configurable: true });
            Object.defineProperty(entity, 'Integration', { value: 'rasa', configurable: true });
            Object.defineProperty(entity, 'Name', { value: 'Sidecar', configurable: true });
            Object.defineProperty(entity, 'InstanceCode', {
                get: () => fields[0].Value,
                set: (v: string | null) => { fields[0].Value = v; },
                configurable: true,
            });
            Object.defineProperty(entity, 'StorageMode', {
                get: () => fields[1].Value,
                set: (v: 'Shared' | 'Per Instance') => { fields[1].Value = v; },
                configurable: true,
            });
            Object.defineProperty(entity, 'ContextCurrentUser', { value: opts.contextUser, configurable: true });
            Object.defineProperty(entity, 'ProviderToUse', { value: opts.provider, configurable: true });
            vi.spyOn(MJCompanyIntegrationEntity.prototype, 'ValidateAsync').mockResolvedValue(new ValidationResult());
            return entity;
        }

        const mockUser = { ID: 'u-1', Name: 'Admin' } as UserInfo;

        it('fails closed when sibling lookup fails', async () => {
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
                if (params.EntityName === 'MJ: Company Integrations') {
                    return { Success: false, ErrorMessage: 'db offline', Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
                }
                return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            });
            const entity = makeEntityStub({
                isSaved: false,
                instanceCode: 'sidecar',
                oldInstanceCode: null,
                storageMode: 'Shared',
                oldStorageMode: 'Shared',
                contextUser: mockUser,
            });
            const res = await entity.ValidateAsync();
            expect(res.Success).toBe(false);
            expect(res.Errors[0].Message).toMatch(/Unable to verify InstanceCode uniqueness/i);
        });

        it('fails closed when entity-map lookup fails while changing InstanceCode or StorageMode', async () => {
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
                if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                    return { Success: false, ErrorMessage: 'timeout', Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
                }
                return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            });
            const entity = makeEntityStub({
                isSaved: true,
                instanceCode: 'renamed',
                oldInstanceCode: 'sidecar',
                storageMode: 'Shared',
                oldStorageMode: 'Shared',
                contextUser: mockUser,
            });
            const res = await entity.ValidateAsync();
            expect(res.Success).toBe(false);
            expect(res.Errors[0].Message).toMatch(/Unable to verify existing entity maps/i);
        });

        it('fails closed when a mapped entity is missing from metadata while mutating InstanceCode', async () => {
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
                if (params.EntityName === 'MJ: Company Integration Entity Maps') {
                    return { Success: true, Results: [{ EntityID: 'ent-missing' }] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
                }
                return { Success: true, Results: [] } as unknown as Awaited<ReturnType<RunView['RunView']>>;
            });
            const provider = { EntityByID: () => undefined } as unknown as IMetadataProvider;
            const entity = makeEntityStub({
                isSaved: true,
                instanceCode: 'sidecar',
                oldInstanceCode: null,
                storageMode: 'Per Instance',
                oldStorageMode: 'Shared',
                contextUser: mockUser,
                provider,
            });
            const res = await entity.ValidateAsync();
            expect(res.Success).toBe(false);
            expect(res.Errors[0].Message).toMatch(/<unknown>/);
        });

        it('fails closed on the offline path (no ContextCurrentUser) when changing InstanceCode or StorageMode on a saved record', async () => {
            const entity = makeEntityStub({
                isSaved: true,
                instanceCode: 'renamed',
                oldInstanceCode: 'sidecar',
                storageMode: 'Shared',
                oldStorageMode: 'Shared',
                contextUser: undefined,
            });
            const res = await entity.ValidateAsync();
            expect(res.Success).toBe(false);
            expect(res.Errors[0].Message).toMatch(/ContextCurrentUser/i);
        });
    });
});
