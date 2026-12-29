import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExecuteServerPublishMediaRendition } from '../resolvers/mediaRenditionPublishHelper.js';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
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
const SRC_VER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_VER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FILE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const REND_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function createMockProvider(overrides: {
    versionOwnerArtifactId?: string;
    renditionVersionId?: string;
    renditionFileId?: string;
    renditionRestricted?: boolean;
    renditionPolicyJson?: string | null;
    callerCanReadFile?: boolean;
}) {
    const savedEntities: Array<{ entity: string; actorId: string; data: Record<string, unknown> }> = [];
    const provider = {
        ProviderType: 'Database',
        EntityByName: (name: string) =>
            name === 'MJ: Artifacts' ? { ID: '99999999-9999-4999-8999-999999999999', Name: name } : null,
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: SRC_VER_ID,
                            ArtifactID: overrides.versionOwnerArtifactId ?? SRC_ART_ID,
                            VersionNumber: 1,
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ EnvironmentID: '12345678-1234-4123-8123-123456789012' }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: REND_ID,
                            SourceArtifactVersionID: overrides.renditionVersionId ?? SRC_VER_ID,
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
                ContainsRestrictedData: overrides.renditionRestricted ?? false,
                DataPolicyJSON: overrides.renditionPolicyJson ?? null,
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

describe('ExecuteServerPublishMediaRendition (Pass2-H1, H3, M5)', () => {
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

    it('refuses publish when SourceArtifactVersionID belongs to a different artifact (Pass2-H1)', async () => {
        const { provider, savedEntities } = createMockProvider({ versionOwnerArtifactId: OTHER_ART_ID });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_ID,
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

    it('refuses publish when RenditionID belongs to a different artifact version (Pass2-H1)', async () => {
        const { provider, savedEntities } = createMockProvider({ renditionVersionId: OTHER_VER_ID });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'Cross-Rendition Overwrite',
            },
            CALLER,
            provider,
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('does not belong to SourceArtifactVersionID');
        expect(savedEntities).toHaveLength(0);
    });

    it('saves MJ: Artifact Renditions as SystemUser with RequestedByUserID = caller and preserves fail-closed null policy (H3 & M5)', async () => {
        const { provider, savedEntities } = createMockProvider({
            renditionRestricted: true,
            renditionPolicyJson: null,
        });
        const res = await ExecuteServerPublishMediaRendition(
            {
                SourceArtifactID: SRC_ART_ID,
                SourceArtifactVersionID: SRC_VER_ID,
                SourceFileID: FILE_ID,
                RenditionID: REND_ID,
                RecipeKey: 'image-var-1',
                TargetKind: 'Image',
                Format: 'png',
                MimeType: 'image/png',
                Title: 'ICF Summit Poster',
                ContainsRestrictedData: true,
                DataPolicyJSON: JSON.stringify({ EntitledRoleNames: ['Everyone'] }),
            },
            CALLER,
            provider,
        );
        expect(res.Success, res.ErrorMessage).toBe(true);
        const rendSave = savedEntities.find((s) => s.entity === 'MJ: Artifact Renditions');
        expect(rendSave).toBeDefined();
        expect(rendSave!.actorId).toBe(SYSTEM_USER.ID);
        expect(rendSave!.data.RequestedByUserID).toBe(CALLER.ID);
        expect(rendSave!.data.ContainsRestrictedData).toBe(true);
        // Fail-closed null policy MUST NOT be replaced by caller-supplied DataPolicyJSON!
        expect(rendSave!.data.DataPolicyJSON).toBeNull();
    });
});
