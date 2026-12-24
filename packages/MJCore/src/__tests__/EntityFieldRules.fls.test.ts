import { describe, expect, it, vi } from 'vitest';
import type { FieldRuleSet } from '@memberjunction/global';
import { BaseEntity } from '../generic/baseEntity';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo } from '../generic/entityInfo';
import { EntityFieldRules } from '../generic/EntityFieldRules';
import type { IMetadataProvider } from '../generic/interfaces';
import { UserInfo } from '../generic/securityInfo';
import { RunView } from '../views/runView';

function makeField(overrides: Partial<EntityFieldInfo> & { Name: string }): EntityFieldInfo {
    return {
        DisplayName: overrides.Name,
        CodeName: overrides.Name,
        ReadOnly: false,
        IsPrimaryKey: false,
        AutoIncrement: false,
        IsVirtual: false,
        Encrypt: false,
        AllowUpdateAPI: true,
        TSType: EntityFieldTSType.String,
        ...overrides,
    } as EntityFieldInfo;
}

function makeEntity(opts: {
    name?: string;
    allowUpdateAPI?: boolean;
    canRead?: boolean;
    canUpdate?: boolean;
    deniedRead?: string[];
    deniedUpdate?: string[];
    fields?: EntityFieldInfo[];
} = {}): EntityInfo {
    const fields = opts.fields ?? [
        makeField({ Name: 'ID', IsPrimaryKey: true }),
        makeField({ Name: 'SeqNo', AutoIncrement: true, TSType: EntityFieldTSType.Number }),
        makeField({ Name: 'FullName', IsVirtual: true }),
        makeField({ Name: 'SSN', Encrypt: true }),
        makeField({ Name: 'NoApiUpdate', AllowUpdateAPI: false }),
        makeField({ Name: 'ReadOnlyCol', ReadOnly: true }),
        makeField({ Name: 'Status' }),
        makeField({ Name: 'LastName' }),
        makeField({ Name: 'SecretSalary', TSType: EntityFieldTSType.Number }),
        makeField({ Name: 'LockedTier' }),
    ];
    const entity = new EntityInfo({
        ID: 'ent-1',
        Name: opts.name ?? 'Contacts',
        AllowUpdateAPI: opts.allowUpdateAPI ?? true,
    });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    entity.GetUserPermisions = vi.fn().mockReturnValue({
        CanCreate: true,
        CanRead: opts.canRead ?? true,
        CanUpdate: opts.canUpdate ?? true,
        CanDelete: false,
    });
    entity.GetDeniedReadFields = vi.fn().mockReturnValue(
        new Set((opts.deniedRead ?? []).map((f) => f.toLowerCase())),
    );
    entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(
        new Set((opts.deniedUpdate ?? []).map((f) => f.toLowerCase())),
    );
    return entity;
}

function makeUser(): UserInfo {
    return { ID: 'user-restricted', Name: 'Restricted User', IsActive: true } as UserInfo;
}

function makeProvider(entities: EntityInfo[]): IMetadataProvider {
    return {
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    } as unknown as IMetadataProvider;
}

describe('EntityFieldRules — FLS & Metadata Hardening', () => {
    it('rejects non-writable metadata targets (PK, AutoIncrement, Virtual, Encrypt, ReadOnly, AllowUpdateAPI=false)', () => {
        const entity = makeEntity();
        const provider = makeProvider([entity]);
        const user = makeUser();

        const ruleSet: FieldRuleSet = {
            Rules: [
                { TargetField: 'ID', Source: { Kind: 'static', Value: 'x' } },
                { TargetField: 'SeqNo', Source: { Kind: 'static', Value: 9 } },
                { TargetField: 'FullName', Source: { Kind: 'static', Value: 'x' } },
                { TargetField: 'SSN', Source: { Kind: 'static', Value: '000' } },
                { TargetField: 'NoApiUpdate', Source: { Kind: 'static', Value: 'x' } },
                { TargetField: 'ReadOnlyCol', Source: { Kind: 'static', Value: 'x' } },
            ],
        };

        const res = EntityFieldRules.Validate('Contacts', ruleSet, provider, user);
        expect(res.Valid).toBe(false);
        expect(res.Errors.length).toBe(6);
    });

    it('rejects FLS update-denied and read-denied targets, source fields, formulas, and conditions', () => {
        const entity = makeEntity({
            deniedRead: ['SecretSalary'],
            deniedUpdate: ['LockedTier', 'SecretSalary'],
        });
        const provider = makeProvider([entity]);
        const user = makeUser();

        const ruleSet: FieldRuleSet = {
            Rules: [
                { TargetField: 'LockedTier', Source: { Kind: 'static', Value: 'Gold' } },
                { TargetField: 'SecretSalary', Source: { Kind: 'static', Value: 999 } },
                { TargetField: 'Status', Source: { Kind: 'field', Field: 'SecretSalary' } },
                { TargetField: 'LastName', Source: { Kind: 'formula', Expression: 'String(fields.SecretSalary)' } },
                { TargetField: 'Status', Source: { Kind: 'static', Value: 'VIP' }, Condition: 'SecretSalary > 100' },
            ],
        };

        const res = EntityFieldRules.Validate('Contacts', ruleSet, provider, user);
        expect(res.Valid).toBe(false);
        expect(res.Errors.length).toBe(5);
        expect(res.Errors[0]).toContain('FLS');
        expect(res.Errors[1]).toContain('does not exist or is not accessible');
    });

    it('strips FLS read-denied fields from record snapshots BEFORE evaluating formulas and prompts', async () => {
        const entityInfo = makeEntity({
            deniedRead: ['SecretSalary'],
            deniedUpdate: ['LockedTier'],
        });
        const user = makeUser();
        const provider = makeProvider([entityInfo]);

        const mockRecord = {
            EntityInfo: entityInfo,
            ContextCurrentUser: user,
            GetAll: () => ({
                ID: 'c-1',
                LastName: 'Chen',
                Status: 'Lead',
                SecretSalary: 250000,
                LockedTier: 'Silver',
            }),
        } as unknown as BaseEntity;

        let promptReceivedData: Record<string, unknown> | undefined;
        const rules = new EntityFieldRules(
            user,
            async ({ Data }) => {
                promptReceivedData = Data;
                return 'SafeSummary';
            },
            undefined,
            provider,
        );

        const changes = await rules.ComputeForEntity(mockRecord, {
            Rules: [
                { TargetField: 'LastName', Source: { Kind: 'formula', Expression: "COALESCE(fields.SecretSalary, 'REDACTED')" } },
                { TargetField: 'Status', Source: { Kind: 'prompt', Prompt: { PromptID: 'p-1' } } },
                { TargetField: 'LockedTier', Source: { Kind: 'static', Value: 'Gold' } },
            ],
        });

        expect(changes[0].NewValue).toBe('REDACTED');
        expect(changes[1].NewValue).toBe('SafeSummary');
        expect(promptReceivedData).toBeDefined();
        expect('SecretSalary' in (promptReceivedData ?? {})).toBe(false);
        expect(changes[2].Error).toContain('FLS');
        expect(changes[2].Applied).toBe(false);
    });

    it('validates lookup MatchField/ReturnField against real metadata and uses caller provider', async () => {
        const contacts = makeEntity({ name: 'Contacts' });
        const accounts = makeEntity({
            name: 'Accounts',
            deniedRead: ['InternalNotes'],
            fields: [
                makeField({ Name: 'ID', IsPrimaryKey: true }),
                makeField({ Name: 'Code' }),
                makeField({ Name: 'OwnerName' }),
                makeField({ Name: 'InternalNotes' }),
            ],
        });
        const provider = makeProvider([contacts, accounts]);
        const user = makeUser();

        // SQL injection attempt in MatchField must fail Validate
        const badLookup = EntityFieldRules.Validate(
            'Contacts',
            {
                Rules: [{
                    TargetField: 'Status',
                    Source: {
                        Kind: 'lookup',
                        Lookup: {
                            Entity: 'Accounts',
                            MatchField: 'Code] = 1 OR 1=1 --',
                            MatchValue: { Kind: 'field', Field: 'LastName' },
                            ReturnField: 'OwnerName',
                        },
                    },
                }],
            },
            provider,
            user,
        );
        expect(badLookup.Valid).toBe(false);

        // FLS read-denied lookup ReturnField must fail Validate
        const deniedLookup = EntityFieldRules.Validate(
            'Contacts',
            {
                Rules: [{
                    TargetField: 'Status',
                    Source: {
                        Kind: 'lookup',
                        Lookup: {
                            Entity: 'Accounts',
                            MatchField: 'Code',
                            MatchValue: { Kind: 'field', Field: 'LastName' },
                            ReturnField: 'InternalNotes',
                        },
                    },
                }],
            },
            provider,
            user,
        );
        expect(deniedLookup.Valid).toBe(false);

        // Valid lookup uses RunView.FromMetadataProvider(provider) and passes contextUser
        const runViewMock = vi.fn().mockResolvedValue({ Success: true, Results: [{ OwnerName: 'Alice' }] });
        const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewMock,
        } as unknown as RunView);

        const mockRecord = {
            EntityInfo: contacts,
            ContextCurrentUser: user,
            GetAll: () => ({ ID: 'c-1', LastName: "O'Brien", Status: 'Lead' }),
        } as unknown as BaseEntity;

        const rules = new EntityFieldRules(user, undefined, undefined, provider);
        const changes = await rules.ComputeForEntity(mockRecord, {
            Rules: [{
                TargetField: 'Status',
                Source: {
                    Kind: 'lookup',
                    Lookup: {
                        Entity: 'Accounts',
                        MatchField: 'Code',
                        MatchValue: { Kind: 'field', Field: 'LastName' },
                        ReturnField: 'OwnerName',
                    },
                },
            }],
        });

        expect(fromProviderSpy).toHaveBeenCalledWith(provider);
        expect(runViewMock).toHaveBeenCalledWith(
            expect.objectContaining({
                EntityName: 'Accounts',
                ExtraFilter: "[Code] = 'O''Brien'",
                Fields: ['OwnerName'],
            }),
            user,
        );
        expect(changes[0].NewValue).toBe('Alice');
        fromProviderSpy.mockRestore();
    });

    it('uses PostgreSQL identifier quoting, boolean literals, IS NULL, and throws on failed lookup RunView (F-6)', async () => {
        const contacts = makeEntity({ name: 'Contacts' });
        const accounts = makeEntity({
            name: 'Accounts',
            fields: [
                makeField({ Name: 'ID', IsPrimaryKey: true }),
                makeField({ Name: 'IsActive', TSType: EntityFieldTSType.Boolean }),
                makeField({ Name: 'Code' }),
                makeField({ Name: 'OwnerName' }),
            ],
        });
        const pgProvider = {
            PlatformKey: 'postgresql',
            EntityByName: (name: string) => [contacts, accounts].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        } as unknown as IMetadataProvider;
        const user = makeUser();

        const runViewMock = vi.fn()
            .mockResolvedValueOnce({ Success: true, Results: [{ OwnerName: 'PgOwner' }] })
            .mockResolvedValueOnce({ Success: true, Results: [{ OwnerName: 'NullOwner' }] })
            .mockResolvedValueOnce({ Success: false, ErrorMessage: 'db unavailable', Results: [] });
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);

        const mockRecord = {
            EntityInfo: contacts,
            ContextCurrentUser: user,
            GetAll: () => ({ ID: 'c-1', LastName: null, Status: 'Lead' }),
        } as unknown as BaseEntity;

        const rules = new EntityFieldRules(user, undefined, undefined, pgProvider);
        const changes = await rules.ComputeForEntity(mockRecord, {
            Rules: [
                {
                    TargetField: 'Status',
                    Source: {
                        Kind: 'lookup',
                        Lookup: { Entity: 'Accounts', MatchField: 'IsActive', MatchValue: { Kind: 'static', Value: true }, ReturnField: 'OwnerName' },
                    },
                },
                {
                    TargetField: 'LastName',
                    Source: {
                        Kind: 'lookup',
                        Lookup: { Entity: 'Accounts', MatchField: 'Code', MatchValue: { Kind: 'field', Field: 'LastName' }, ReturnField: 'OwnerName' },
                    },
                },
            ],
        });

        expect(runViewMock.mock.calls[0][0].ExtraFilter).toBe('"IsActive" = true');
        expect(runViewMock.mock.calls[1][0].ExtraFilter).toBe('"Code" IS NULL');
        expect(changes[0].NewValue).toBe('PgOwner');
        expect(changes[1].NewValue).toBe('NullOwner');

        // Failed lookup surfaces an explicit rule error instead of silently returning undefined
        const failedChanges = await rules.ComputeForEntity(mockRecord, {
            Rules: [{
                TargetField: 'Status',
                Source: {
                    Kind: 'lookup',
                    Lookup: { Entity: 'Accounts', MatchField: 'Code', MatchValue: { Kind: 'static', Value: 'X' }, ReturnField: 'OwnerName' },
                },
            }],
        });
        expect(failedChanges[0].Error).toContain('db unavailable');
        spy.mockRestore();
    });
});
