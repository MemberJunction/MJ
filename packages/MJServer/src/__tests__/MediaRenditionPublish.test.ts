import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExecuteServerPublishMediaRendition } from '../resolvers/mediaRenditionPublishHelper.js';
import { ArtifactFileResolver } from '../resolvers/ArtifactFileResolver.js';
import { ArtifactPermissionEngine, ParseRenditionDataPolicy } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

const CALLER: UserInfo = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'UI Editor',
    Email: 'ui.editor@icf-example.org',
    UserRoles: [{ Role: 'UI' }],
} as unknown as UserInfo;

const SYSTEM_USER: UserInfo = {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'System',
    Email: 'system@mj.local',
    UserRoles: [{ Role: 'Administrator' }],
} as unknown as UserInfo;

const SRC_ART_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ART_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SRC_VER_V1_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const SRC_VER_V2_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const OTHER_VER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
const REND_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function createMockProvider(overrides: {
    versionOwnerByVersionId?: Record<string, string>;
    renditionExists?: boolean;
    renditionVersionId?: string;
    renditionFileId?: string;
    renditionRestricted?: boolean;
    renditionPolicyJson?: string | null;
    callerCanReadFile?: boolean;
}) {
    const versionOwners: Record<string, string> = {
        [SRC_VER_V1_ID]: SRC_ART_ID,
        [SRC_VER_V2_ID]: SRC_ART_ID,
        [OTHER_VER_ID]: OTHER_ART_ID,
        ...(overrides.versionOwnerByVersionId ?? {}),
    };
    const savedEntities: Array<{ entity: string; actorId: string; data: Record<string, unknown> }> = [];
    const provider = {
        ProviderType: 'Database',
        EntityByName: (name: string) =>
            name === 'MJ: Artifacts' ? { ID: '99999999-9999-4999-8999-999999999999', Name: name } : null,
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                const idMatch = /ID\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                const queriedId = idMatch?.[1] ?? SRC_VER_V2_ID;
                const owner = versionOwners[queriedId];
                return {
                    Success: true,
                    Results: owner ? [{ ID: queriedId, ArtifactID: owner, VersionNumber: 1 }] : [],
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ EnvironmentID: '12345678-1234-4123-8123-123456789012' }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                if (overrides.renditionExists === false) {
                    return { Success: true, Results: [] };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: REND_ID,
                            SourceArtifactVersionID: overrides.renditionVersionId ?? SRC_VER_V1_ID,
                            FileID: overrides.renditionFileId ?? FILE_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: overrides.renditionRestricted ?? false,
                            DataPolicyJSON: overrides.renditionPolicyJson ?? null,
                        },
                    ],
                };
            }
            return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (entityName: string, actor: UserInfo) => {
            const state: Record<string, unknown> = {
                ID: entityName === 'MJ: Artifact Renditions' ? REND_ID : '88888888-8888-4888-8888-888888888888',
                ContainsRestrictedData: overrides.renditionExists === false ? false : (overrides.renditionRestricted ?? false),
                DataPolicyJSON: overrides.renditionExists === false ? null : (overrides.renditionPolicyJson ?? null),
                FileID: overrides.renditionFileId ?? FILE_ID,
                LatestResult: { Success: true, CompleteMessage: '' },
                NewRecord: vi.fn(),
                Load: vi.fn(async () => (entityName === 'MJ: Files' ? overrides.callerCanReadFile ?? true : true)),
                Save: vi.fn(async () => {
                    savedEntities.push({ entity: entityName, actorId: actor.ID, data: { ...state } });
                    return true;
                }),
                Delete: vi.fn(async () => true),
            };
            return state;
        }),
    };
    return { provider: provider as unknown as IMetadataProvider, savedEntities };
}

describe('ExecuteServerPublishMediaRendition (Pass2-H1, Pass3-H1, H3, M1, M2, M5)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM_USER);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: false,
            CanDelete: false,
        } as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>);
    });

    it('allows publishing a v1 rendition from v2 of the SAME artifact (Pass3-H1)', async () => {
        const { provider, savedEntities } = createMockProvider({
            renditionVersionId: SRC_VER_V1_ID,
        });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V2_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'ICF Summit Poster (Edited on v2)',
            },
            CALLER,
            provider,
        );
        expect(res.Success, res.ErrorMessage).toBe(true);
        expect(savedEntities.some((s) => s.entity === 'MJ: Artifact Renditions')).toBe(true);
    });

    it('refuses publish when SourceArtifactVersionID belongs to a different artifact (Pass2-H1)', async () => {
        const { provider, savedEntities } = createMockProvider({});
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: OTHER_VER_ID,
                SourceFileID: FILE_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Hijack Attempt',
            },
            CALLER,
            provider,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('does not belong to SourceArtifactID');
        expect(savedEntities).toHaveLength(0);
    });

    it('refuses publish when RenditionID belongs to a different artifact (Pass3-H1)', async () => {
        const { provider, savedEntities } = createMockProvider({ renditionVersionId: OTHER_VER_ID });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V2_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Cross-Artifact Rendition Hijack',
            },
            CALLER,
            provider,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('does not belong to SourceArtifactID');
        expect(savedEntities).toHaveLength(0);
    });

    it('refuses publish when SourceFileID mismatches RenditionID.FileID or caller cannot read file (Pass2-H1)', async () => {
        const mismatch = createMockProvider({ renditionFileId: OTHER_FILE_ID });
        const r1 = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'File Swap Attempt',
            },
            CALLER,
            mismatch.provider,
        );
        expect(r1.Success).toBe(false);
        expect(r1.ErrorMessage).toContain('does not match the persisted FileID');

        const unreadable = createMockProvider({ callerCanReadFile: false });
        const r2 = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Unreadable File Attempt',
            },
            CALLER,
            unreadable.provider,
        );
        expect(r2.Success).toBe(false);
        expect(r2.ErrorMessage).toContain('cannot read the specified SourceFileID');
    });

    it('preserves valid DataPolicyJSON on newly restricted rows instead of dropping it to null (Pass3-M1)', async () => {
        const { provider, savedEntities } = createMockProvider({ renditionExists: false });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RecipeKey: 'image-var-new',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Newly Restricted Poster',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({
                    RestrictedFields: [{ EntityName: 'MJ: Employees', Fields: ['Salary'] }],
                }),
            },
            CALLER,
            provider,
        );
        expect(res.Success, res.ErrorMessage).toBe(true);
        const rendSave = savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions')!;
        expect(rendSave.data.ContainsRestrictedData).toBe(true);
        expect(ParseRenditionDataPolicy(String(rendSave.data.DataPolicyJSON))).toEqual({
            RestrictedFields: [{ EntityName: 'MJ: Employees', Fields: ['Salary'] }],
            PublisherPolicy: { RequireGranteeEntitlement: true },
        });
    });

    it('preserves existing fail-closed null policy and prevents loosening existing PublisherPolicy while unioning RestrictedFields (Pass2-M5 & Pass3-M2)', async () => {
        // Case A: Existing restricted row with fail-closed null policy stays null
        const nullCase = createMockProvider({ renditionRestricted: true, renditionPolicyJson: null });
        const rNull = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Null Policy Check',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({ EntitledRoleNames: ['Everyone'] }),
            },
            CALLER,
            nullCase.provider,
        );
        expect(rNull.Success, rNull.ErrorMessage).toBe(true);
        const nullSave = nullCase.savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions')!;
        expect(nullSave.actorId).toBe(SYSTEM_USER.ID);
        expect(nullSave.data.RequestedByUserID).toBe(CALLER.ID);
        expect(nullSave.data.DataPolicyJSON).toBeNull();

        // Case B: Existing strict PublisherPolicy cannot be loosened; incoming RestrictedFields are unioned
        const strictCase = createMockProvider({
            renditionRestricted: true,
            renditionPolicyJson: JSON.stringify({
                RestrictedFields: [{ EntityName: 'MJ: Employees', Fields: ['Salary'] }],
                PublisherPolicy: { AllowWidening: false, AllowedRoleNames: ['Finance'] },
            }),
        });
        const rStrict = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Tightened Policy Check',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({
                    RestrictedFields: [{ EntityName: 'MJ: Deals', Fields: ['Margin'] }],
                    PublisherPolicy: { AllowWidening: true, AllowedRoleNames: ['Everyone'] },
                }),
            },
            CALLER,
            strictCase.provider,
        );
        expect(rStrict.Success, rStrict.ErrorMessage).toBe(true);
        const strictSave = strictCase.savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions')!;
        const parsed = ParseRenditionDataPolicy(String(strictSave.data.DataPolicyJSON));
        expect(parsed?.PublisherPolicy?.AllowWidening).toBe(false);
        expect(parsed?.PublisherPolicy?.AllowedRoleNames).toEqual(['Finance']);
        expect(parsed?.PublisherPolicy?.RequireGranteeEntitlement).toBe(true);
        expect(parsed?.RestrictedFields).toEqual([
            { EntityName: 'MJ: Employees', Fields: ['Salary'] },
            { EntityName: 'MJ: Deals', Fields: ['Margin'] },
        ]);
    });

    it('Pass4-H1 & malformed policy: preserves existing RestrictedFields field lists when incoming omits Fields, and fails closed on malformed existing policy', async () => {
        // Case 1 (Pass4-H1): Existing has {MJ: Employees, Fields: ['Salary']}; incoming omits Fields for MJ: Employees.
        // Field-level requirement MUST NOT be stripped!
        const fieldPreservation = createMockProvider({
            renditionRestricted: true,
            renditionPolicyJson: JSON.stringify({
                RestrictedFields: [{ EntityName: 'MJ: Employees', Fields: ['Salary'] }],
                PublisherPolicy: { AllowWidening: false, RequireGranteeEntitlement: true },
            }),
        });
        const rPreserve = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Preserve Field List',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({
                    RestrictedFields: [{ EntityName: 'MJ: Employees' }],
                }),
            },
            CALLER,
            fieldPreservation.provider,
        );
        expect(rPreserve.Success, rPreserve.ErrorMessage).toBe(true);
        const savedPreserve = fieldPreservation.savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions')!;
        const parsedPreserve = ParseRenditionDataPolicy(String(savedPreserve.data.DataPolicyJSON));
        expect(parsedPreserve?.RestrictedFields).toEqual([
            { EntityName: 'MJ: Employees', Fields: ['Salary'] },
        ]);

        // Case 2: Malformed existing DataPolicyJSON fails closed (persists null fail-closed policy instead of accepting caller policy)
        const malformedCase = createMockProvider({
            renditionRestricted: true,
            renditionPolicyJson: '{not-valid-json',
        });
        const rMalformed = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Malformed Existing Policy',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({
                    PublisherPolicy: { AllowWidening: true },
                }),
            },
            CALLER,
            malformedCase.provider,
        );
        expect(rMalformed.Success, rMalformed.ErrorMessage).toBe(true);
        const savedMalformed = malformedCase.savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions')!;
        expect(savedMalformed.data.DataPolicyJSON).toBeNull();
    });

    it('Pass4-M3/M4: rejects CanEdit=false callers and blocks unauthenticated, impersonated, and magic-link sessions at ArtifactFileResolver.PublishMediaRendition', async () => {
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValueOnce({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
        } as never);
        const denyEdit = createMockProvider({});
        const denyRes = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_V1_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Unauthorized Viewer Attempt',
            },
            CALLER,
            denyEdit.provider,
        );
        expect(denyRes.Success).toBe(false);
        expect(denyRes.ErrorMessage).toMatch(/permission|edit/i);
        expect(denyEdit.savedEntities).toHaveLength(0);

        const resolver = new ArtifactFileResolver();
        const baseInput = {
            SourceArtifactID: SRC_ART_ID,
            SourceArtifactVersionID: SRC_VER_V1_ID,
            SourceFileID: FILE_ID,
            RenditionID: REND_ID,
            RecipeKey: 'image-var-1',
            TargetKind: 'Image',
            Format: 'png',
            MimeType: 'image/png',
            Title: 'Resolver Auth Gate Test',
        };

        // 1. Unauthenticated caller -> throws Unauthorized
        const getUserSpy = vi.spyOn(resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }, 'GetUserFromPayload');
        getUserSpy.mockReturnValueOnce(null);
        await expect(
            resolver.PublishMediaRendition(baseInput, { userPayload: {}, providers: [] } as never),
        ).rejects.toThrow(/Unauthorized/i);

        // 2. Impersonation session -> refused before touching provider
        await expect(
            resolver.PublishMediaRendition(baseInput, {
                userPayload: { userRecord: CALLER, impersonationSession: { apiKeyId: 'imp-1', actorUserId: SYSTEM_USER.ID, targetUserId: CALLER.ID, mode: 'RW' } },
                providers: [],
            } as never),
        ).rejects.toThrow(/impersonat/i);

        // 3. Magic-link anonymous caller -> refused
        const magicUser = {
            ...CALLER,
            ID: '33333333-3333-4333-8333-333333333333',
            Name: 'Guest Link',
            Email: 'guest@icf.example',
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;
        getUserSpy.mockReturnValueOnce(magicUser);
        await expect(
            resolver.PublishMediaRendition(baseInput, { userPayload: {}, providers: [] } as never),
        ).rejects.toThrow(/access denied|not permitted|permission/i);
    });
});
