import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo
} from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine, type MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { configInfo } from '../config.js';
import { CreateGuestShareLinkServerOperation } from '../operations/ArtifactGuestShareServerOperations.js';

vi.mock('../config.js', () => ({
    configInfo: {
        apiBasePath: '/',
        cors: { allowedOrigins: ['*'] },
        magicLink: {
            enabled: true,
            audience: 'mj-magic-link',
            restrictedRoleName: 'Magic Link Baseline',
            explorerUrl: 'https://explorer.icf.example',
            artifactGuestSharing: {
                enabled: true,
                maxExpiresInHours: 168,
                maxUses: 100
            }
        }
    }
}));

const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';
const CLAIRE_ID = '11111111-1111-4111-8111-111111111111';
const ANALYST_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const VERSION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const RENDITION_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const TYPE_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

function makeUser(id: string, email: string, roles: Array<{ RoleID: string; Role: string }>): UserInfo {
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

describe('CreateGuestShareLinkServerOperation restricted-data guard (F-1)', () => {
    const systemUser = makeUser(SYSTEM_ID, 'system@icf.example', []);
    const clairePublisher = makeUser(CLAIRE_ID, 'claire.dubois@icf.example', [
        { RoleID: '44444444-4444-4444-8444-444444444441', Role: 'ICF HR Analyst' },
        { RoleID: '44444444-4444-4444-8444-444444444442', Role: 'ICF Publisher' }
    ]);
    const restrictedAnalyst = makeUser(ANALYST_ID, 'analyst@icf.example', [
        { RoleID: '44444444-4444-4444-8444-444444444443', Role: 'UI' }
    ]);

    const compensationEntity = {
        Name: 'ICF: Compensation Records',
        Fields: [
            { Name: 'ID', CodeName: 'ID' },
            { Name: 'Salary', CodeName: 'Salary' }
        ],
        FieldByName: (name: string) =>
            name.trim().toLowerCase() === 'salary'
                ? { Name: 'Salary', CodeName: 'Salary' }
                : name.trim().toLowerCase() === 'id'
                  ? { Name: 'ID', CodeName: 'ID' }
                  : undefined,
        FieldLevelSecurityApplies: true,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: (u: UserInfo) =>
            u.UserRoles.some((r) => r.Role === 'ICF HR Analyst') ? new Set<string>() : new Set<string>(['salary'])
    } as unknown as EntityInfo;

    let origGuestEnabled: boolean | undefined;

    beforeEach(() => {
        vi.restoreAllMocks();
        origGuestEnabled = configInfo.magicLink?.artifactGuestSharing?.enabled;
        if (configInfo.magicLink?.artifactGuestSharing) {
            configInfo.magicLink.artifactGuestSharing.enabled = true;
        }
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue();
        vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([
            {
                ID: TYPE_ID,
                Name: 'Markdown',
                DriverClass: 'MarkdownArtifactViewerPlugin'
            } as unknown as MJArtifactTypeEntity
        ]);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: true,
            Source: 'Owner',
            Reason: 'Owner'
        });
    });

    afterEach(() => {
        if (configInfo.magicLink?.artifactGuestSharing && origGuestEnabled !== undefined) {
            configInfo.magicLink.artifactGuestSharing.enabled = origGuestEnabled;
        }
        vi.restoreAllMocks();
    });

    function createProvider(dataPolicyJson: string | null): IMetadataProvider & IRunViewProvider {
        const handleRunView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: VERSION_ID,
                            ArtifactID: ARTIFACT_ID,
                            VersionNumber: 1,
                            Content: '# Frozen Executive Summary',
                            Configuration: null,
                            ContentMode: 'Text'
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: ARTIFACT_ID, TypeID: TYPE_ID, Name: 'Compensation Briefing' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Types') {
                return {
                    Success: true,
                    Results: [{ ID: TYPE_ID, Name: 'Document', DriverClass: 'DocumentArtifactViewerPlugin' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: RENDITION_ID,
                            SourceArtifactVersionID: VERSION_ID,
                            OutputArtifactVersionID: null,
                            ContainsRestrictedData: true,
                            DataPolicyJSON: dataPolicyJson
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: ''
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        };

        return {
            ProviderType: 'Database',
            Entities: [compensationEntity],
            Authorizations: [],
            EntityByName: (name: string) =>
                name.trim().toLowerCase() === 'icf: compensation records' ? compensationEntity : undefined,
            RunView: handleRunView as IRunViewProvider['RunView'],
            RunViews: (async (paramsList: RunViewParams[]) => {
                const results: RunViewResult[] = [];
                for (const p of paramsList) {
                    results.push(await handleRunView(p));
                }
                return results;
            }) as IRunViewProvider['RunViews']
        } as unknown as IMetadataProvider & IRunViewProvider;
    }

    it('blocks unentitled callers from issuing an anonymous guest share link on an artifact with restricted renditions', async () => {
        const provider = createProvider(
            JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }]
            })
        );
        const op = new CreateGuestShareLinkServerOperation();
        const res = await op.ExecuteServer(
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
            { provider, user: restrictedAnalyst, emitProgress: () => undefined }
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.ErrorMessage).toContain('anonymous external guest share link');
        expect(res.ErrorMessage).not.toContain('Salary');
    });

    it('blocks issuing an anonymous guest share link even for an entitled publisher when RequireGranteeEntitlement is true', async () => {
        const provider = createProvider(
            JSON.stringify({
                RestrictedFields: [{ EntityName: 'ICF: Compensation Records', Fields: ['Salary'] }],
                PublisherPolicy: {
                    AllowWidening: true,
                    AllowedRoleNames: ['ICF Publisher'],
                    RequireGranteeEntitlement: true
                }
            })
        );
        const op = new CreateGuestShareLinkServerOperation();
        const res = await op.ExecuteServer(
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
            { provider, user: clairePublisher, emitProgress: () => undefined }
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.ErrorMessage).toContain('anonymous external guest share link');
    });
});
