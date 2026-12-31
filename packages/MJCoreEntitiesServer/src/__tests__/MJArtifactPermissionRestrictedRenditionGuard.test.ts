import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo
} from '@memberjunction/core';
import {
    EvaluateRestrictedRenditionEntitlement,
    MJArtifactPermissionEntityExtended,
    ParseRenditionDataPolicy
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    IsArtifactPermissionWidening,
    MJArtifactPermissionEntityServer
} from '../custom/MJArtifactPermissionEntityServer.server';

const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const CLAIRE_USER_ID = '11111111-1111-4111-8111-111111111111';
const ANALYST_USER_ID = '22222222-2222-4222-8222-222222222222';
const GRANTEE_USER_ID = '33333333-3333-4333-8333-333333333333';
const ROLE_HR_ID = '44444444-4444-4444-8444-444444444441';
const ROLE_PUBLISHER_ID = '44444444-4444-4444-8444-444444444442';
const ROLE_UI_ID = '44444444-4444-4444-8444-444444444443';
const ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const SOURCE_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const OUTPUT_VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const RENDITION_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

function makeUser(
    id: string,
    email: string,
    roles: Array<{ RoleID: string; Role: string }> = []
): UserInfo {
    const user = new UserInfo();
    user.ID = id;
    user.Email = email;
    user.Name = email;
    user.IsActive = true;
    Object.defineProperty(user, 'UserRoles', {
        value: roles.map((r) => ({ RoleID: r.RoleID, Role: r.Role })),
        configurable: true
    });
    return user;
}

function makeMockEntityInfo(options: {
    Name: string;
    Fields?: Array<{ Name: string; CodeName?: string }>;
    CanRead: (user: UserInfo) => boolean;
    FieldLevelSecurityApplies?: boolean;
    DeniedReadFields?: (user: UserInfo) => Set<string>;
}): EntityInfo {
    const fieldList = (options.Fields ?? []).map((f) => ({
        Name: f.Name,
        CodeName: f.CodeName ?? f.Name.replace(/[^a-zA-Z0-9_]/g, '_')
    }));
    const byName = new Map(fieldList.map((f) => [f.Name.trim().toLowerCase(), f]));
    return {
        Name: options.Name,
        Fields: fieldList,
        FieldByName: (name: string) => byName.get(name.trim().toLowerCase()),
        FieldLevelSecurityApplies: options.FieldLevelSecurityApplies ?? false,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        GetUserPermisions: (user: UserInfo) => ({
            CanRead: options.CanRead(user),
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false
        }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: (user: UserInfo) =>
            options.DeniedReadFields ? options.DeniedReadFields(user) : new Set<string>()
    } as unknown as EntityInfo;
}

type RunViewHandler = (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>;

function createMockProvider(
    handler: RunViewHandler,
    entities: EntityInfo[] = [],
    providerType: 'Database' | 'Network' = 'Database'
): IMetadataProvider & IRunViewProvider {
    const byName = new Map<string, EntityInfo>();
    for (const entity of entities) {
        byName.set(entity.Name.toLowerCase(), entity);
    }
    return {
        ProviderType: providerType,
        Entities: entities,
        EntityByName: (name: string) => byName.get(name.trim().toLowerCase()),
        RunView: (async <T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> => {
            return (await handler(params, contextUser)) as RunViewResult<T>;
        }) as IRunViewProvider['RunView'],
        RunViews: (async <T>(paramsArray: RunViewParams[], contextUser?: UserInfo): Promise<RunViewResult<T>[]> => {
            const results: RunViewResult<T>[] = [];
            for (const params of paramsArray) {
                results.push((await handler(params, contextUser)) as RunViewResult<T>);
            }
            return results;
        }) as IRunViewProvider['RunViews']
    } as unknown as IMetadataProvider & IRunViewProvider;
}

function createPermissionEntity(
    provider: IMetadataProvider,
    actor: UserInfo,
    options: {
        artifactId?: string;
        targetUserId?: string;
        isSaved: boolean;
        canRead?: boolean;
        canEdit?: boolean;
        canDelete?: boolean;
        canShare?: boolean;
        oldFlags?: Partial<Record<'CanRead' | 'CanEdit' | 'CanDelete' | 'CanShare', boolean>>;
    }
): MJArtifactPermissionEntityServer {
    const entity = Object.create(MJArtifactPermissionEntityServer.prototype) as MJArtifactPermissionEntityServer;
    const history: MJArtifactPermissionEntityServer['ResultHistory'] = [];
    const currentFlags = {
        CanRead: options.canRead ?? true,
        CanEdit: options.canEdit ?? false,
        CanDelete: options.canDelete ?? false,
        CanShare: options.canShare ?? false
    };
    const oldFlags = options.oldFlags ?? {};
    const fieldMap = new Map<string, { Name: string; Value: unknown; OldValue: unknown }>([
        ['CanRead', { Name: 'CanRead', Value: currentFlags.CanRead, OldValue: oldFlags.CanRead }],
        ['CanEdit', { Name: 'CanEdit', Value: currentFlags.CanEdit, OldValue: oldFlags.CanEdit }],
        ['CanDelete', { Name: 'CanDelete', Value: currentFlags.CanDelete, OldValue: oldFlags.CanDelete }],
        ['CanShare', { Name: 'CanShare', Value: currentFlags.CanShare, OldValue: oldFlags.CanShare }]
    ]);

    Object.defineProperty(entity, '_resultHistory', { value: history, writable: true });
    Object.defineProperty(entity, 'ResultHistory', { get: () => history, configurable: true });
    Object.defineProperty(entity, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true
    });
    Object.defineProperty(entity, 'IsSaved', { value: options.isSaved, writable: true });
    Object.defineProperty(entity, 'ArtifactID', { value: options.artifactId ?? ARTIFACT_ID, writable: true });
    Object.defineProperty(entity, 'UserID', { value: options.targetUserId ?? GRANTEE_USER_ID, writable: true });
    Object.defineProperty(entity, 'SharedByUserID', { value: actor.ID, writable: true });
    Object.defineProperty(entity, 'CanRead', { value: currentFlags.CanRead, writable: true });
    Object.defineProperty(entity, 'CanEdit', { value: currentFlags.CanEdit, writable: true });
    Object.defineProperty(entity, 'CanDelete', { value: currentFlags.CanDelete, writable: true });
    Object.defineProperty(entity, 'CanShare', { value: currentFlags.CanShare, writable: true });
    Object.defineProperty(entity, 'ContextCurrentUser', { value: actor, writable: true });
    Object.defineProperty(entity, 'ProviderToUse', { value: provider, configurable: true });
    Object.defineProperty(entity, 'GetFieldByName', {
        value: (name: string) => fieldMap.get(name),
        configurable: true
    });
    return entity;
}

describe('MJArtifactPermissionEntityServer Restricted-Data Entitlement Guard', () => {
    const systemUser = makeUser(SYSTEM_USER_ID, 'system@icf.example');
    const claireHr = makeUser(CLAIRE_USER_ID, 'claire.dubois@icf.example', [
        { RoleID: ROLE_HR_ID, Role: 'ICF HR Analyst' },
        { RoleID: ROLE_PUBLISHER_ID, Role: 'ICF Publisher' }
    ]);
    const restrictedAnalyst = makeUser(ANALYST_USER_ID, 'analyst@icf.example', [
        { RoleID: ROLE_UI_ID, Role: 'UI' }
    ]);
    const unentitledGrantee = makeUser(GRANTEE_USER_ID, 'guest@icf.example', [
        { RoleID: ROLE_UI_ID, Role: 'UI' }
    ]);

    const compensationEntity = makeMockEntityInfo({
        Name: 'ICF: Compensation Records',
        Fields: [{ Name: 'ID' }, { Name: 'Salary' }, { Name: 'BonusAmount' }, { Name: 'Base Salary', CodeName: 'Base_Salary' }],
        CanRead: (u) => u.UserRoles.some((r) => r.Role === 'ICF HR Analyst' || r.Role === 'UI'),
        FieldLevelSecurityApplies: true,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        DeniedReadFields: (u) =>
            u.UserRoles.some((r) => r.Role === 'ICF HR Analyst')
                ? new Set<string>()
                : new Set<string>(['salary', 'bonusamount', 'base salary', 'base_salary'])
    });
    const nonFlsEntity = makeMockEntityInfo({
        Name: 'ICF: Briefing Notes',
        Fields: [{ Name: 'ID' }, { Name: 'Summary' }],
        CanRead: () => true,
        FieldLevelSecurityApplies: false
    });

    beforeEach(() => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(UserCache.Instance, 'UserByID').mockImplementation((id) => {
            if (id === GRANTEE_USER_ID) return unentitledGrantee;
            if (id === CLAIRE_USER_ID) return claireHr;
            return undefined;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('ParseRenditionDataPolicy', () => {
        it('returns null for blank, non-object, or malformed JSON', () => {
            expect(ParseRenditionDataPolicy(null)).toBeNull();
            expect(ParseRenditionDataPolicy('   ')).toBeNull();
            expect(ParseRenditionDataPolicy('not-json')).toBeNull();
            expect(ParseRenditionDataPolicy('[]')).toBeNull();
            expect(ParseRenditionDataPolicy('"string"')).toBeNull();
        });

        it('parses structured DataPolicyJSON objects', () => {
            const parsed = ParseRenditionDataPolicy(
                JSON.stringify({
                    RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                    PublisherPolicy: { AllowWidening: true, AllowedRoleNames: ['ICF Publisher'] }
                })
            );
            expect(parsed?.RestrictedFields?.[0].EntityName).toBe('ICF: Compensation Records');
            expect(parsed?.PublisherPolicy?.AllowWidening).toBe(true);
        });

        it('rejects malformed allowlist and Fields shapes at parse time', () => {
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: true, AllowedRoleNames: 'ICF Publisher' }
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: true, AllowedRoleIDs: 123 }
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: true, AllowedUserIDs: [''] }
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: true, AllowedEmails: [null] }
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: 'true' }
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: 'Salary' }]
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: [] }]
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary', '   '] }]
                    })
                )
            ).toBeNull();
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        EntitledRoleNames: 'ICF HR Analyst'
                    })
                )
            ).toBeNull();
        });

        it('rejects unknown keys at top-level, RestrictedFields entry, and PublisherPolicy levels (F-2)', () => {
            // Misspelled scope key inside PublisherPolicy (e.g. AllowedRoles instead of AllowedRoleNames)
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        PublisherPolicy: { AllowWidening: true, AllowedRoles: ['Compliance'] }
                    })
                )
            ).toBeNull();

            // Unknown top-level key (e.g. misspelled EntitledRoles)
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                        EntitledRoles: ['ICF HR Analyst']
                    })
                )
            ).toBeNull();

            // Unknown key inside a RestrictedFields entry (e.g. Field instead of Fields)
            expect(
                ParseRenditionDataPolicy(
                    JSON.stringify({
                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Field: ['Salary'] }]
                    })
                )
            ).toBeNull();
        });
    });

    describe('IsArtifactPermissionWidening', () => {
        it('treats creating a new share with any flag enabled as widening', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult));
            const newGrant = createPermissionEntity(provider, claireHr, { isSaved: false, canRead: true });
            expect(IsArtifactPermissionWidening(newGrant)).toBe(true);

            const emptyGrant = createPermissionEntity(provider, claireHr, {
                isSaved: false,
                canRead: false,
                canEdit: false,
                canDelete: false,
                canShare: false
            });
            expect(IsArtifactPermissionWidening(emptyGrant)).toBe(false);
        });

        it('distinguishes widening updates from narrowing updates', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult));
            const widened = createPermissionEntity(provider, claireHr, {
                isSaved: true,
                canRead: true,
                canEdit: true,
                oldFlags: { CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }
            });
            expect(IsArtifactPermissionWidening(widened)).toBe(true);

            const narrowed = createPermissionEntity(provider, claireHr, {
                isSaved: true,
                canRead: true,
                canEdit: false,
                oldFlags: { CanRead: true, CanEdit: true, CanDelete: false, CanShare: false }
            });
            expect(IsArtifactPermissionWidening(narrowed)).toBe(false);

            const unhydratedOldValue = createPermissionEntity(provider, claireHr, {
                isSaved: true,
                canRead: true,
                canEdit: false,
                oldFlags: {}
            });
            expect(IsArtifactPermissionWidening(unhydratedOldValue)).toBe(true);
        });
    });

    describe('EvaluateRestrictedRenditionEntitlement', () => {
        it('fails closed when DataPolicyJSON is missing or empty object', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult), [
                compensationEntity
            ]);
            expect(EvaluateRestrictedRenditionEntitlement(null, claireHr, provider).Allowed).toBe(false);
            expect(EvaluateRestrictedRenditionEntitlement('{}', claireHr, provider).Allowed).toBe(false);
        });

        it('enforces FLS RestrictedFields entitlement per caller', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult), [
                compensationEntity
            ]);
            const policyJson = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
            });
            expect(EvaluateRestrictedRenditionEntitlement(policyJson, claireHr, provider).Allowed).toBe(true);
            const denied = EvaluateRestrictedRenditionEntitlement(policyJson, restrictedAnalyst, provider);
            expect(denied.Allowed).toBe(false);
            expect(denied.Reason).toContain('Salary');
        });

        it('enforces explicit PublisherPolicy allow, deny, and RequireGranteeEntitlement', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult), [
                compensationEntity
            ]);

            const denyPolicy = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                PublisherPolicy: { AllowWidening: false }
            });
            expect(EvaluateRestrictedRenditionEntitlement(denyPolicy, claireHr, provider).Allowed).toBe(false);

            const publisherAllowPolicy = JSON.stringify({
                PublisherPolicy: { AllowWidening: true, AllowedRoleNames: ['ICF Publisher'] }
            });
            expect(EvaluateRestrictedRenditionEntitlement(publisherAllowPolicy, claireHr, provider).Allowed).toBe(true);
            expect(EvaluateRestrictedRenditionEntitlement(publisherAllowPolicy, restrictedAnalyst, provider).Allowed).toBe(
                false
            );

            const requireGranteePolicy = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                PublisherPolicy: {
                    AllowWidening: true,
                    AllowedRoleNames: ['ICF Publisher'],
                    RequireGranteeEntitlement: true
                }
            });
            expect(
                EvaluateRestrictedRenditionEntitlement(requireGranteePolicy, claireHr, provider, unentitledGrantee).Allowed
            ).toBe(false);
            expect(EvaluateRestrictedRenditionEntitlement(requireGranteePolicy, claireHr, provider, claireHr).Allowed).toBe(
                true
            );

            // RequireGranteeEntitlement: true must also be enforced on the direct-entitlement path
            // when PublisherPolicy.AllowWidening is omitted
            const directRequireGranteePolicy = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                PublisherPolicy: {
                    RequireGranteeEntitlement: true
                }
            });
            expect(
                EvaluateRestrictedRenditionEntitlement(directRequireGranteePolicy, claireHr, provider, unentitledGrantee).Allowed
            ).toBe(false);
            expect(
                EvaluateRestrictedRenditionEntitlement(directRequireGranteePolicy, claireHr, provider, null).Allowed
            ).toBe(false);
            expect(
                EvaluateRestrictedRenditionEntitlement(directRequireGranteePolicy, claireHr, provider, claireHr).Allowed
            ).toBe(true);
        });

        it('fails closed for non-array and present-but-empty allowlists and malformed RestrictedFields.Fields', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult), [
                compensationEntity
            ]);

            // String instead of array on PublisherPolicy.AllowedRoleNames must deny (never fail open)
            const stringRoleNames = JSON.stringify({
                PublisherPolicy: { AllowWidening: true, AllowedRoleNames: 'ICF Publisher' }
            });
            expect(EvaluateRestrictedRenditionEntitlement(stringRoleNames, claireHr, provider).Allowed).toBe(false);
            expect(EvaluateRestrictedRenditionEntitlement(stringRoleNames, restrictedAnalyst, provider).Allowed).toBe(false);

            // Present-but-empty publisher allowlists must match nobody
            for (const emptyPublisherPolicy of [
                { PublisherPolicy: { AllowWidening: true, AllowedRoleNames: [] } },
                { PublisherPolicy: { AllowWidening: true, AllowedRoleIDs: [] } },
                { PublisherPolicy: { AllowWidening: true, AllowedUserIDs: [] } },
                { PublisherPolicy: { AllowWidening: true, AllowedEmails: [] } }
            ]) {
                expect(
                    EvaluateRestrictedRenditionEntitlement(JSON.stringify(emptyPublisherPolicy), claireHr, provider).Allowed
                ).toBe(false);
                expect(
                    EvaluateRestrictedRenditionEntitlement(JSON.stringify(emptyPublisherPolicy), restrictedAnalyst, provider)
                        .Allowed
                ).toBe(false);
            }

            // RestrictedFields[].Fields as string or empty array must deny instead of falling back to entity-level read
            const stringFields = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: 'Salary' }]
            });
            expect(EvaluateRestrictedRenditionEntitlement(stringFields, restrictedAnalyst, provider).Allowed).toBe(false);
            expect(EvaluateRestrictedRenditionEntitlement(stringFields, claireHr, provider).Allowed).toBe(false);

            const emptyFields = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: [] }]
            });
            expect(EvaluateRestrictedRenditionEntitlement(emptyFields, restrictedAnalyst, provider).Allowed).toBe(false);

            // Present-but-empty direct EntitledRoleNames alongside RestrictedFields must match nobody
            const emptyEntitledRoles = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                EntitledRoleNames: []
            });
            expect(EvaluateRestrictedRenditionEntitlement(emptyEntitledRoles, claireHr, provider).Allowed).toBe(false);
        });

        it('fails closed on misspelled DataPolicyJSON keys and nonexistent/renamed entity fields (F-2)', () => {
            const provider = createMockProvider(async () => ({ Success: true, Results: [] } as RunViewResult), [
                compensationEntity,
                nonFlsEntity
            ]);

            // Unknown key in PublisherPolicy must fail closed even when AllowWidening is true
            const typoPublisherPolicy = JSON.stringify({
                PublisherPolicy: { AllowWidening: true, AllowedRoles: ['Compliance'] }
            });
            expect(EvaluateRestrictedRenditionEntitlement(typoPublisherPolicy, claireHr, provider).Allowed).toBe(false);
            expect(EvaluateRestrictedRenditionEntitlement(typoPublisherPolicy, restrictedAnalyst, provider).Allowed).toBe(
                false
            );

            // Unknown top-level key must fail closed
            const typoTopLevel = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                UnknownTopKey: true
            });
            expect(EvaluateRestrictedRenditionEntitlement(typoTopLevel, claireHr, provider).Allowed).toBe(false);

            // Unknown key on RestrictedFields entry must fail closed
            const typoFieldEntry = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Field: ['Salary'] }]
            });
            expect(EvaluateRestrictedRenditionEntitlement(typoFieldEntry, claireHr, provider).Allowed).toBe(false);

            // Nonexistent/misspelled/renamed field on FLS-enabled entity must deny even for entitled HR analyst & restricted analyst
            const misspelledFieldFls = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salry'] }]
            });
            const deniedMisspelledAnalyst = EvaluateRestrictedRenditionEntitlement(
                misspelledFieldFls,
                restrictedAnalyst,
                provider
            );
            expect(deniedMisspelledAnalyst.Allowed).toBe(false);
            expect(deniedMisspelledAnalyst.Reason).toContain('Salry');
            expect(deniedMisspelledAnalyst.Reason).toContain('does not exist');

            const deniedMisspelledHr = EvaluateRestrictedRenditionEntitlement(misspelledFieldFls, claireHr, provider);
            expect(deniedMisspelledHr.Allowed).toBe(false);
            expect(deniedMisspelledHr.Reason).toContain('Salry');

            // Nonexistent field on entity WITHOUT FLS enabled must also fail closed
            const nonexistentFieldNoFls = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Briefing Notes', Fields: ['RemovedColumn'] }]
            });
            const deniedNonFls = EvaluateRestrictedRenditionEntitlement(nonexistentFieldNoFls, claireHr, provider);
            expect(deniedNonFls.Allowed).toBe(false);
            expect(deniedNonFls.Reason).toContain('RemovedColumn');

            // Valid field on entity with spaces/CodeName resolves cleanly and still enforces FLS
            const spacedFieldPolicy = JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Base Salary'] }]
            });
            expect(EvaluateRestrictedRenditionEntitlement(spacedFieldPolicy, claireHr, provider).Allowed).toBe(true);
            expect(EvaluateRestrictedRenditionEntitlement(spacedFieldPolicy, restrictedAnalyst, provider).Allowed).toBe(
                false
            );
        });
    });

    describe('Save() integration with restricted ArtifactRenditions', () => {
        it('blocks creating a share on restricted output linked via OutputArtifactVersionID for non-entitled callers', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const provider = createMockProvider(
                async (params) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return { Success: true, Results: [{ ID: OUTPUT_VERSION_ID }] } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: OUTPUT_VERSION_ID,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: JSON.stringify({
                                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
                                    })
                                }
                            ]
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
                [compensationEntity]
            );

            const entity = createPermissionEntity(provider, restrictedAnalyst, {
                isSaved: false,
                canRead: true
            });
            const saved = await entity.Save();

            expect(saved).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();
            expect(entity.LatestResult?.Success).toBe(false);
            expect(entity.LatestResult?.Message).toContain('Salary');
        });

        it('pushes a fresh update refusal entry onto ResultHistory without mutating prior load results when widening fails', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const provider = createMockProvider(
                async (params) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return { Success: true, Results: [{ ID: SOURCE_VERSION_ID }] } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: null,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: JSON.stringify({
                                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
                                    })
                                }
                            ]
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
                [compensationEntity]
            );

            const entity = createPermissionEntity(provider, restrictedAnalyst, {
                isSaved: true,
                canRead: true,
                canEdit: true,
                oldFlags: { CanRead: true, CanEdit: false, CanDelete: false, CanShare: false }
            });
            entity.ResultHistory.push({ Success: true, Type: 'load', Message: 'Loaded' } as unknown as MJArtifactPermissionEntityServer['ResultHistory'][number]);

            const saved = await entity.Save();

            expect(saved).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();
            expect(entity.ResultHistory).toHaveLength(2);
            expect(entity.ResultHistory[0].Success).toBe(true);
            expect(entity.ResultHistory[0].Type).toBe('load');
            expect(entity.LatestResult?.Success).toBe(false);
            expect(entity.LatestResult?.Type).toBe('update');
            expect(entity.LatestResult?.Message).toContain('Salary');
        });

        it('allows creating a share on restricted output when caller is entitled via DataPolicyJSON', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const provider = createMockProvider(
                async (params) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return { Success: true, Results: [{ ID: SOURCE_VERSION_ID }] } as RunViewResult;
                    }
                    if (params.EntityName === 'MJ: Artifact Renditions') {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: RENDITION_ID,
                                    SourceArtifactVersionID: SOURCE_VERSION_ID,
                                    OutputArtifactVersionID: null,
                                    ContainsRestrictedData: true,
                                    DataPolicyJSON: JSON.stringify({
                                        RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
                                    })
                                }
                            ]
                        } as RunViewResult;
                    }
                    return { Success: true, Results: [] } as RunViewResult;
                },
                [compensationEntity]
            );

            const entity = createPermissionEntity(provider, claireHr, {
                isSaved: false,
                canRead: true
            });
            const saved = await entity.Save();

            expect(saved).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
        });

        it('allows narrowing an existing share even on restricted rendered output without entitlement', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const runViewSpy = vi.fn(async () => ({ Success: true, Results: [] }) as RunViewResult);
            const provider = createMockProvider(runViewSpy, [compensationEntity]);

            const entity = createPermissionEntity(provider, restrictedAnalyst, {
                isSaved: true,
                canRead: true,
                canEdit: false,
                oldFlags: { CanRead: true, CanEdit: true, CanDelete: false, CanShare: false }
            });
            const saved = await entity.Save();

            expect(saved).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
            expect(runViewSpy).not.toHaveBeenCalled();
        });

        it('fails closed when querying MJ: Artifact Renditions errors', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const provider = createMockProvider(
                async (params) => {
                    if (params.EntityName === 'MJ: Artifact Versions') {
                        return { Success: true, Results: [{ ID: SOURCE_VERSION_ID }] } as RunViewResult;
                    }
                    return { Success: false, ErrorMessage: 'db unavailable', Results: [] } as RunViewResult;
                },
                [compensationEntity]
            );

            const entity = createPermissionEntity(provider, claireHr, {
                isSaved: false,
                canRead: true
            });
            const saved = await entity.Save();

            expect(saved).toBe(false);
            expect(superSaveSpy).not.toHaveBeenCalled();
        });

        it('allows system user saves without triggering non-system entitlement block', async () => {
            const superSaveSpy = vi
                .spyOn(MJArtifactPermissionEntityExtended.prototype, 'Save')
                .mockResolvedValue(true);

            const runViewSpy = vi.fn(async () => ({ Success: true, Results: [] }) as RunViewResult);
            const provider = createMockProvider(runViewSpy, [compensationEntity]);

            const entity = createPermissionEntity(provider, systemUser, {
                isSaved: false,
                canRead: true
            });
            const saved = await entity.Save();

            expect(saved).toBe(true);
            expect(superSaveSpy).toHaveBeenCalledTimes(1);
            expect(runViewSpy).not.toHaveBeenCalled();
        });
    });
});
