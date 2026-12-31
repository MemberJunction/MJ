import { afterEach, describe, it, expect, vi } from 'vitest';
import { WellKnownUserSource, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJRecordDigestTypeEntity } from '@memberjunction/core-entities';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
    BaseRecordDigestBuildDelegate,
    type DigestBuildAuthDecision,
    type RecordDigestBuildAuthContext,
} from '@memberjunction/record-digests-base';
import {
    RecordDigestEngine,
    RecordDigestRefreshServerOperation,
    RecordDigestSecurityService,
} from '../index.js';

const READER_ROLE_ID = 'R1000000-0000-4000-8000-000000000001';
const BUILDER_ROLE_ID = 'R2000000-0000-4000-8000-000000000002';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ENTITY_ID = 'E1000000-0000-4000-8000-000000000001';
const DIGEST_TYPE_ID = 'DT100000-0000-4000-8000-000000000001';
const DOC_ID = 'D1000000-0000-4000-8000-000000000001';
const LATEST_DIGEST_ID = 'DG100000-0000-4000-8000-000000000001';

function makeUser(id: string, roleIds: string[], type: 'User' | 'Owner' = 'User', isActive = true): UserInfo {
    return {
        ID: id,
        Name: `User ${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.test`,
        Type: type,
        IsActive: isActive,
        UserRoles: roleIds.map((RoleID) => ({ RoleID, Role: RoleID === BUILDER_ROLE_ID ? 'Builder' : 'UI' })),
    } as unknown as UserInfo;
}

function makeDigestType(overrides?: Partial<MJRecordDigestTypeEntity>): MJRecordDigestTypeEntity {
    return {
        ID: DIGEST_TYPE_ID,
        EntityID: ENTITY_ID,
        TypeKey: 'core.account.dossier',
        Name: 'Account Dossier',
        Purpose: 'Summarize account',
        Status: 'Active',
        ReaderRoleID: READER_ROLE_ID,
        BuilderRoleID: BUILDER_ROLE_ID,
        RunAsUserID: null,
        TargetWords: 300,
        MaxCostUSD: 0.35,
        MaxDurationSeconds: 60,
        MaxDepth: 2,
        MaxRecords: 50,
        IdentityMatchThreshold: 0.85,
        Revision: 1,
        AllowPartialResults: true,
        ...overrides,
    } as unknown as MJRecordDigestTypeEntity;
}

// Controllable delegate registered strictly by TargetEntityName
let delegateHandler: (ctx: RecordDigestBuildAuthContext, user: UserInfo) => Promise<DigestBuildAuthDecision> = async () => 'Defer';

@RegisterClass(BaseRecordDigestBuildDelegate, 'Test: Delegated Accounts')
class TestDelegatedAccountsBuildDelegate extends BaseRecordDigestBuildDelegate {
    public override async CanBuild(
        context: RecordDigestBuildAuthContext,
        user: UserInfo,
    ): Promise<DigestBuildAuthDecision> {
        return delegateHandler(context, user);
    }
}
void TestDelegatedAccountsBuildDelegate;

describe('RecordDigest M4: BuilderRoleID & BaseRecordDigestBuildDelegate', () => {
    afterEach(() => {
        delegateHandler = async () => 'Defer';
        vi.restoreAllMocks();
    });

    it('enforces Layer 1 BuilderRoleID before Layer 2 delegate (delegate Allow cannot override missing BuilderRoleID)', async () => {
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const builder = makeUser('U2000000-0000-4000-8000-000000000002', [READER_ROLE_ID, BUILDER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const delegateSpy = vi.fn(async () => 'Allow' as const);
        delegateHandler = delegateSpy;

        const denied = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-1',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: readerOnly,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(denied.Authorized).toBe(false);
        expect(denied.DenialReason).toBe('InsufficientBuilderRole');
        // Delegate was not even invoked because Layer 1 rejected first
        expect(delegateSpy).not.toHaveBeenCalled();

        const allowed = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-1',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(allowed.Authorized).toBe(true);
        expect(delegateSpy).toHaveBeenCalledTimes(1);
    });

    it('evaluates Layer 2 BaseRecordDigestBuildDelegate: Deny blocks builder, throw fails closed, Defer defers to Layer 1', async () => {
        const builder = makeUser('U2000000-0000-4000-8000-000000000002', [READER_ROLE_ID, BUILDER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');

        delegateHandler = async () => 'Deny';
        const denied = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-2',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(denied.Authorized).toBe(false);
        expect(denied.DenialReason).toBe('BuildDelegateDenied');

        delegateHandler = async () => {
            throw new Error('upstream scope check unavailable');
        };
        const errored = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-2',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(errored.Authorized).toBe(false);
        expect(errored.DenialReason).toBe('BuildDelegateError');

        delegateHandler = async () => 'Defer';
        const deferred = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-2',
            ForceRefresh: false,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(deferred.Authorized).toBe(true);
    });

    it('exempts well-known System user ONLY when TriggerSource === Process, never on Interactive', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const delegateSpy = vi.fn(async () => 'Deny' as const);
        delegateHandler = delegateSpy;

        const processResult = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Process',
            Caller: sysUser,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(processResult.Authorized).toBe(true);
        expect(delegateSpy).not.toHaveBeenCalled();

        const interactiveResult = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: sysUser,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(interactiveResult.Authorized).toBe(false);
        expect(interactiveResult.DenialReason).toBe('BuildDelegateDenied');
        expect(delegateSpy).toHaveBeenCalledTimes(1);
    });

    it('GetOrBuild returns fresh cache, returns stale cache with BuildSkippedReason at $0, and refuses ForceRefresh/cache-miss for ReaderRole-only caller', async () => {
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const digestType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        vi.spyOn(RecordDigestSecurityService, 'VerifyEpochVectorCurrent').mockResolvedValue({ Authorized: true });

        const staleCompletedAt = new Date(Date.now() - 3_600_000); // 1 hour ago
        const freshCompletedAt = new Date(Date.now() - 5_000); // 5 seconds ago
        let currentLatestDigest: Record<string, unknown> | null = {
            ID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-1',
            VersionNumber: 2,
            Status: 'Ready',
            LimitReason: 'None',
            SourceHash: 'hash-1',
            ActualCostUSD: 0.12,
            EpochVectorJSON: '{}',
            CompletedAt: freshCompletedAt,
            AsOfAt: freshCompletedAt,
            PendingDisambiguationsJSON: '[]',
            ErrorMessage: null,
            Load: async () => true,
        };
        let currentDoc: Record<string, unknown> = {
            ID: DOC_ID,
            ArtifactID: 'ART-1',
            LatestDigestID: LATEST_DIGEST_ID,
        };

        const engine = RecordDigestEngine.Instance;
        vi.spyOn(engine as never, 'loadDigestType' as never).mockResolvedValue(digestType as never);
        vi.spyOn(engine as never, 'resolveBuildUser' as never).mockResolvedValue(readerOnly as never);
        vi.spyOn(engine as never, 'getOrCreateDocument' as never).mockImplementation(async () => currentDoc as never);
        vi.spyOn(engine as never, 'loadCitations' as never).mockResolvedValue([{ ID: 'c1' }, { ID: 'c2' }] as never);
        const executePipelineSpy = vi.spyOn(engine as never, 'executeBuildPipeline' as never);

        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
            GetEntityObject: vi.fn(async () => currentLatestDigest),
        } as unknown as IMetadataProvider;

        // 1. Fresh cache hit: allowed without BuilderRoleID, BuildSkippedReason absent
        const fresh = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey, MaxAgeSeconds: 60 },
            readerOnly,
            provider,
        );
        expect(fresh.ReusedExisting).toBe(true);
        expect(fresh.ActualCostUSD).toBe(0);
        expect(fresh.BuildSkippedReason).toBeUndefined();
        expect(executePipelineSpy).not.toHaveBeenCalled();

        // 2. Stale cache on non-forced GetOrBuild: returns cached digest at $0 with BuildSkippedReason set & LimitReason unchanged
        currentLatestDigest.CompletedAt = staleCompletedAt;
        const stale = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey, MaxAgeSeconds: 60 },
            readerOnly,
            provider,
        );
        expect(stale.ReusedExisting).toBe(true);
        expect(stale.ActualCostUSD).toBe(0);
        expect(stale.LimitReason).toBe('None');
        expect(stale.BuildSkippedReason).toBe('InsufficientBuilderAuthorization');
        expect(stale.CitationCount).toBe(2);
        expect(executePipelineSpy).not.toHaveBeenCalled();

        // 3. ForceRefresh: true for ReaderRole-only caller: REFUSED before pipeline runs
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey, ForceRefresh: true },
                readerOnly,
                provider,
            ),
        ).rejects.toThrow(/not authorized to build.*InsufficientBuilderRole/i);
        expect(executePipelineSpy).not.toHaveBeenCalled();

        // 4. Cache miss (no LatestDigestID) for ReaderRole-only caller: REFUSED before pipeline runs
        currentDoc = { ID: DOC_ID, ArtifactID: 'ART-1', LatestDigestID: null };
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toThrow(/not authorized to build.*InsufficientBuilderRole/i);
        expect(executePipelineSpy).not.toHaveBeenCalled();
    });

    it('RecordDigestRefreshServerOperation.Authorize rejects unauthenticated or inactive callers immediately', async () => {
        const op = new RecordDigestRefreshServerOperation();
        const inactive = makeUser('U3000000-0000-4000-8000-000000000003', [BUILDER_ROLE_ID], 'User', false);
        const active = makeUser('U4000000-0000-4000-8000-000000000004', [BUILDER_ROLE_ID], 'User', true);
        const authorize = (op as unknown as { Authorize: (i: unknown, u: UserInfo | null) => Promise<boolean> }).Authorize.bind(op);

        expect(await authorize({}, null)).toBe(false);
        expect(await authorize({}, inactive)).toBe(false);
        expect(await authorize({}, active)).toBe(true);
    });
});
