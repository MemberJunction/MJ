import { afterEach, describe, it, expect, vi } from 'vitest';
import {
    PermissionDeniedError,
    RemoteOperationError,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type EntityInfo,
    type IMetadataProvider,
} from '@memberjunction/core';
import type { ActionParam } from '@memberjunction/actions-base';
import type { MJRecordDigestTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseRecordDigestBuildDelegate,
    type DigestBuildAuthDecision,
    type RecordDigestBuildAuthContext,
} from '@memberjunction/record-digests-base';
import {
    BuildRecordDigestAction,
    RecordDigestAdvanceEpochServerOperation,
    RecordDigestEngine,
    RecordDigestGetOrBuildServerOperation,
    RecordDigestGetStatusServerOperation,
    RecordDigestRecordProcessor,
    RecordDigestRefreshServerOperation,
    RecordDigestResolveDisambiguationServerOperation,
    RecordDigestSecurityService,
} from '../index.js';

const READER_ROLE_ID = 'R1000000-0000-4000-8000-000000000001';
const BUILDER_ROLE_ID = 'R2000000-0000-4000-8000-000000000002';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const ENTITY_ID = 'E1000000-0000-4000-8000-000000000001';
const DIGEST_TYPE_ID = 'DT100000-0000-4000-8000-000000000001';
const DOC_ID = 'D1000000-0000-4000-8000-000000000001';
const LATEST_DIGEST_ID = 'DG100000-0000-4000-8000-000000000001';

function makeUser(id: string, roleIds: string[], type = 'User', isActive = true): UserInfo {
    const user = new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.test`,
        Type: type,
        IsActive: isActive,
        UserRoles: roleIds.map((RoleID) => ({
            UserID: id,
            RoleID,
            Role: RoleID === BUILDER_ROLE_ID ? 'Builder' : 'UI',
        })),
    });
    return user;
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

let delegateHandler: (ctx: RecordDigestBuildAuthContext, user: UserInfo) => Promise<DigestBuildAuthDecision> = async () => 'Defer';
let throwingCtorEnabled = false;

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

@RegisterClass(BaseRecordDigestBuildDelegate, 'Test: Throwing Constructor Accounts')
class TestThrowingCtorBuildDelegate extends BaseRecordDigestBuildDelegate {
    public constructor() {
        super();
        if (throwingCtorEnabled) {
            throw new Error('constructor initialization boom');
        }
    }

    public override async CanBuild(): Promise<DigestBuildAuthDecision> {
        return 'Allow';
    }
}
void TestThrowingCtorBuildDelegate;

describe('RecordDigest M4: BuilderRoleID & BaseRecordDigestBuildDelegate', () => {
    afterEach(() => {
        delegateHandler = async () => 'Defer';
        throwingCtorEnabled = false;
        vi.restoreAllMocks();
    });

    it('UserHoldsRole recognizes space-padded NCHAR(15) Owner Type via UserInfo.IsOwner', () => {
        const paddedOwner = makeUser('U9000000-0000-4000-8000-000000000009', [], 'Owner          ');
        expect(paddedOwner.IsOwner).toBe(true);
        expect(RecordDigestSecurityService.UserHoldsRole(paddedOwner, BUILDER_ROLE_ID)).toBe(true);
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

    it('evaluates Layer 2 delegate: Deny, invalid decision, CanBuild throw, constructor throw all fail closed; Defer allows', async () => {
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

        // Invalid decision return value fails closed
        delegateHandler = async () => 'Maybe' as unknown as DigestBuildAuthDecision;
        const invalid = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-2',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(invalid.Authorized).toBe(false);
        expect(invalid.DenialReason).toBe('BuildDelegateInvalidDecision');

        // CanBuild throwing fails closed with BuildDelegateError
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

        // Delegate constructor throwing fails closed with BuildDelegateError
        throwingCtorEnabled = true;
        const ctorErr = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Throwing Constructor Accounts',
            TargetRecordID: 'REC-2',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: builder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(ctorErr.Authorized).toBe(false);
        expect(ctorErr.DenialReason).toBe('BuildDelegateError');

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

    it('exempts well-known System user ONLY on Process; non-System on Process enforces Layer 1 & 2; System interactive obeys Layer 2', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const delegateSpy = vi.fn(async () => 'Deny' as const);
        delegateHandler = delegateSpy;

        // 1. System on Process -> exempt from Layer 1 and Layer 2
        const processSys = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Process',
            Caller: sysUser,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(processSys.Authorized).toBe(true);
        expect(delegateSpy).not.toHaveBeenCalled();

        // 2a. Non-System user on Process without BuilderRoleID -> NOT exempt, Layer 1 refuses
        const processNonSys = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Process',
            Caller: readerOnly,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(processNonSys.Authorized).toBe(false);
        expect(processNonSys.DenialReason).toBe('InsufficientBuilderRole');
        expect(delegateSpy).not.toHaveBeenCalled();

        // 2b. Non-System user on Process WITH BuilderRoleID -> passes Layer 1, Layer 2 delegate still runs and denies
        const processNonSysBuilder = makeUser('U2000000-0000-4000-8000-000000000002', [READER_ROLE_ID, BUILDER_ROLE_ID]);
        const processNonSysL2 = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Process',
            Caller: processNonSysBuilder,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(processNonSysL2.Authorized).toBe(false);
        expect(processNonSysL2.DenialReason).toBe('BuildDelegateDenied');
        expect(delegateSpy).toHaveBeenCalledTimes(1);

        // 3. System on Interactive WITH denying delegate -> refused by Layer 2
        const interactiveDenied = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Test: Delegated Accounts',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: sysUser,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(interactiveDenied.Authorized).toBe(false);
        expect(interactiveDenied.DenialReason).toBe('BuildDelegateDenied');
        expect(delegateSpy).toHaveBeenCalledTimes(2);

        // 4. System on Interactive with NO delegate -> passes Layer 1 via IsOwner
        const interactiveNoDelegate = await RecordDigestSecurityService.CanBuildRecordDigest({
            DigestType: makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID }),
            TargetEntityName: 'Plain Unregistered Entity',
            TargetRecordID: 'REC-3',
            ForceRefresh: true,
            TriggerSource: 'Interactive',
            Caller: sysUser,
            Provider: {} as IMetadataProvider,
            SystemUser: sysUser,
        });
        expect(interactiveNoDelegate.Authorized).toBe(true);
    });

    it('GetOrBuild: NULL BuilderRoleID builds; BuilderRole holder builds; ProcessRunID maps to Process; refused caller creates zero docs and cannot join in-flight build; idempotency replay works', async () => {
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const builder = makeUser('U2000000-0000-4000-8000-000000000002', [READER_ROLE_ID, BUILDER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        vi.spyOn(RecordDigestSecurityService, 'VerifyEpochVectorCurrent').mockResolvedValue({ Authorized: true });

        const builtOutput = {
            RecordDigestID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-NEW',
            ArtifactID: 'ART-1',
            VersionNumber: 3,
            Status: 'Ready',
            LimitReason: 'None',
            SourceHash: 'hash-new',
            ReusedExisting: false,
            ActualCostUSD: 0,
            CitationCount: 1,
            PendingDisambiguationCount: 0,
            AsOfAt: new Date().toISOString(),
            ErrorMessage: null,
        };

        const engine = RecordDigestEngine.Instance;
        let activeType = makeDigestType({ BuilderRoleID: null });
        let foundDoc: Record<string, unknown> | null = null;

        vi.spyOn(engine as never, 'loadDigestType' as never).mockImplementation(async () => activeType as never);
        vi.spyOn(engine as never, 'resolveBuildUser' as never).mockResolvedValue(readerOnly as never);
        vi.spyOn(engine as never, 'findDocument' as never).mockImplementation(async () => foundDoc as never);
        const getOrCreateDocSpy = vi.spyOn(engine as never, 'getOrCreateDocument' as never).mockImplementation(async () => ({
            ID: DOC_ID,
            ArtifactID: 'ART-1',
            LatestDigestID: null,
        }) as never);
        vi.spyOn(engine as never, 'recordRequestOutcome' as never).mockResolvedValue(undefined as never);
        const executePipelineSpy = vi.spyOn(engine as never, 'executeBuildPipeline' as never).mockResolvedValue(builtOutput as never);

        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        // 1. Regression: NULL BuilderRoleID allows readerOnly to build
        const nullRoleOut = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-NULL', DigestTypeKey: activeType.TypeKey },
            readerOnly,
            provider,
        );
        expect(nullRoleOut.Status).toBe('Ready');
        expect(executePipelineSpy).toHaveBeenCalledTimes(1);
        expect(getOrCreateDocSpy).toHaveBeenCalledTimes(1);

        // 2. BuilderRoleID set: role holder builds through GetOrBuild
        activeType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });
        const builderOut = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-BUILDER', DigestTypeKey: activeType.TypeKey },
            builder,
            provider,
        );
        expect(builderOut.Status).toBe('Ready');
        expect(executePipelineSpy).toHaveBeenCalledTimes(2);

        // 3. ProcessRunID maps to TriggerSource: 'Process' in CanBuildRecordDigest
        const canBuildSpy = vi.spyOn(RecordDigestSecurityService, 'CanBuildRecordDigest');
        await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-PROC', DigestTypeKey: activeType.TypeKey },
            sysUser,
            provider,
            { ProcessRunID: 'PR-100' },
        );
        expect(canBuildSpy).toHaveBeenLastCalledWith(expect.objectContaining({ TriggerSource: 'Process' }));
        canBuildSpy.mockRestore();

        // 4. Refused caller with NO existing document creates ZERO document rows and throws PermissionDeniedError
        getOrCreateDocSpy.mockClear();
        executePipelineSpy.mockClear();
        foundDoc = null;
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-REFUSED', DigestTypeKey: activeType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
        expect(getOrCreateDocSpy).not.toHaveBeenCalled();
        expect(executePipelineSpy).not.toHaveBeenCalled();

        // 5. Refused caller CANNOT join an in-flight build on an existing document
        foundDoc = { ID: DOC_ID, ArtifactID: 'ART-1', LatestDigestID: null };
        let releaseFlight!: (v: typeof builtOutput) => void;
        const inFlightPromise = new Promise<typeof builtOutput>((resolve) => {
            releaseFlight = resolve;
        });
        executePipelineSpy.mockReturnValueOnce(inFlightPromise as never);
        const builderFlight = engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-FLIGHT', DigestTypeKey: activeType.TypeKey },
            builder,
            provider,
        );
        await new Promise((r) => setTimeout(r, 10));
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-FLIGHT', DigestTypeKey: activeType.TypeKey, ForceRefresh: true },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
        releaseFlight(builtOutput);
        await builderFlight;

        // 6. Idempotency replay still returns earlier result with read-only findDocument lookup (without calling getOrCreateDocument)
        getOrCreateDocSpy.mockClear();
        foundDoc = { ID: DOC_ID, ArtifactID: 'ART-1', LatestDigestID: LATEST_DIGEST_ID };
        vi.spyOn(engine as never, 'findRequestByIdempotency' as never).mockResolvedValue({
            RecordDigestID: LATEST_DIGEST_ID,
            Status: 'Completed',
        } as never);
        vi.spyOn(engine as never, 'loadCitations' as never).mockResolvedValue([{ ID: 'c1' }] as never);
        const storedDigest = {
            ID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-IDEM',
            VersionNumber: 3,
            Status: 'Ready',
            LimitReason: 'None',
            SourceHash: 'hash-idem',
            ActualCostUSD: 0.1,
            EpochVectorJSON: '{}',
            CompletedAt: new Date(),
            AsOfAt: new Date(),
            PendingDisambiguationsJSON: '[]',
            ErrorMessage: null,
            Load: async () => true,
        };
        (provider.GetEntityObject as ReturnType<typeof vi.fn>).mockResolvedValue(storedDigest);
        const replay = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-IDEM', DigestTypeKey: activeType.TypeKey, IdempotencyKey: 'key-123' },
            readerOnly,
            provider,
        );
        expect(replay.ReusedExisting).toBe(true);
        expect(replay.ActualCostUSD).toBe(0);
        expect(replay.ArtifactVersionID).toBe('AV-IDEM');
        expect(getOrCreateDocSpy).not.toHaveBeenCalled();
    });

    it('GetOrBuild returns fresh cache, stale cache with BuildSkippedReason at $0, and throws PermissionDeniedError on ForceRefresh/cache-miss', async () => {
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const digestType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        vi.spyOn(RecordDigestSecurityService, 'VerifyEpochVectorCurrent').mockResolvedValue({ Authorized: true });

        const staleCompletedAt = new Date(Date.now() - 3_600_000);
        const freshCompletedAt = new Date(Date.now() - 5_000);
        const currentLatestDigest: Record<string, unknown> = {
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
        vi.spyOn(engine as never, 'findDocument' as never).mockImplementation(async () => currentDoc as never);
        vi.spyOn(engine as never, 'loadCitations' as never).mockResolvedValue([{ ID: 'c1' }, { ID: 'c2' }] as never);
        const executePipelineSpy = vi.spyOn(engine as never, 'executeBuildPipeline' as never);

        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
            GetEntityObject: vi.fn(async () => currentLatestDigest),
        } as unknown as IMetadataProvider;

        const fresh = await engine.GetOrBuild(
            { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey, MaxAgeSeconds: 60 },
            readerOnly,
            provider,
        );
        expect(fresh.ReusedExisting).toBe(true);
        expect(fresh.ActualCostUSD).toBe(0);
        expect(fresh.BuildSkippedReason).toBeUndefined();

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

        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey, ForceRefresh: true },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);

        currentDoc = { ID: DOC_ID, ArtifactID: 'ART-1', LatestDigestID: null };
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
        expect(executePipelineSpy).not.toHaveBeenCalled();
    });

    it('BuildRecordDigestAction maps PermissionDeniedError to ACCESS_DENIED and emits BuildSkippedReason output param', async () => {
        const action = new BuildRecordDigestAction();
        const runInternal = (action as unknown as {
            InternalRunAction: (p: { Params: ActionParam[]; ContextUser: UserInfo }) => Promise<{ Success: boolean; ResultCode: string; Message?: string }>;
        }).InternalRunAction.bind(action);
        const caller = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);

        // 1. PermissionDeniedError -> ACCESS_DENIED
        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockRejectedValueOnce(
            new PermissionDeniedError({
                Allowed: false,
                DomainName: 'Record Digest Permissions',
                ResourceType: 'core.account.dossier',
                ResourceID: 'REC-1',
                Action: 'Create',
                Reason: 'Caller is not authorized to build digest type',
            }),
        );
        const deniedParams: ActionParam[] = [
            { Name: 'EntityName', Value: 'Plain Accounts', Type: 'Input' },
            { Name: 'RecordID', Value: 'REC-1', Type: 'Input' },
            { Name: 'DigestTypeKey', Value: 'core.account.dossier', Type: 'Input' },
        ];
        const deniedRes = await runInternal({ Params: deniedParams, ContextUser: caller });
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ResultCode).toBe('ACCESS_DENIED');

        // 2. Non-permission Error -> FAILED
        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockRejectedValueOnce(new Error('database timeout'));
        const failedRes = await runInternal({ Params: [...deniedParams], ContextUser: caller });
        expect(failedRes.Success).toBe(false);
        expect(failedRes.ResultCode).toBe('FAILED');

        // 3. Stale cache with BuildSkippedReason -> SUCCESS + BuildSkippedReason output param
        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockResolvedValueOnce({
            RecordDigestID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-1',
            VersionNumber: 2,
            Status: 'Ready',
            ReusedExisting: true,
            ActualCostUSD: 0,
            CitationCount: 2,
            PendingDisambiguationCount: 0,
            BuildSkippedReason: 'InsufficientBuilderAuthorization',
        });
        const staleParams: ActionParam[] = [
            { Name: 'EntityName', Value: 'Plain Accounts', Type: 'Input' },
            { Name: 'RecordID', Value: 'REC-1', Type: 'Input' },
            { Name: 'DigestTypeKey', Value: 'core.account.dossier', Type: 'Input' },
        ];
        const staleRes = await runInternal({ Params: staleParams, ContextUser: caller });
        expect(staleRes.Success).toBe(true);
        expect(staleRes.ResultCode).toBe('SUCCESS');
        const skippedOut = staleParams.find((p) => p.Name === 'BuildSkippedReason' && p.Type === 'Output');
        expect(skippedOut?.Value).toBe('InsufficientBuilderAuthorization');
    });

    it('RecordDigestRecordProcessor returns Skipped (not Succeeded) when BuildSkippedReason is set', async () => {
        const processor = new RecordDigestRecordProcessor({ DigestTypeKey: 'core.account.dossier' });
        const caller = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
        } as unknown as IMetadataProvider;

        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockResolvedValueOnce({
            RecordDigestID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-1',
            VersionNumber: 2,
            Status: 'Ready',
            ReusedExisting: true,
            ActualCostUSD: 0,
            CitationCount: 2,
            PendingDisambiguationCount: 0,
            BuildSkippedReason: 'InsufficientBuilderAuthorization',
        });

        const res = await processor.ProcessRecord(
            { EntityID: ENTITY_ID, RecordID: 'REC-1' },
            { ContextUser: caller, Provider: provider, DryRun: false, ProcessRunID: 'PR-1' } as never,
        );
        expect(res.Status).toBe('Skipped');
        expect((res.ResultPayload as { BuildSkippedReason?: string })?.BuildSkippedReason).toBe('InsufficientBuilderAuthorization');
    });

    it('BuildRecordDigestAction maps real engine root-record and ReaderRoleID read denials to ACCESS_DENIED', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const noRolesUser = makeUser('U9000000-0000-4000-8000-000000000009', []);
        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
        } as unknown as IMetadataProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const engine = RecordDigestEngine.Instance;
        const origGetOrBuild = engine.GetOrBuild.bind(engine);
        vi.spyOn(engine, 'GetOrBuild').mockImplementation((input, caller) => origGetOrBuild(input, caller, provider));

        const action = new BuildRecordDigestAction();
        const runInternal = (action as unknown as {
            InternalRunAction: (p: { Params: ActionParam[]; ContextUser: UserInfo }) => Promise<{ Success: boolean; ResultCode: string; Message?: string }>;
        }).InternalRunAction.bind(action);
        const makeInputParams = (): ActionParam[] => [
            { Name: 'EntityName', Value: 'Plain Accounts', Type: 'Input' },
            { Name: 'RecordID', Value: 'REC-READ-DENIED', Type: 'Input' },
            { Name: 'DigestTypeKey', Value: 'core.account.dossier', Type: 'Input' },
        ];

        // 1. Root record read denied -> real engine throws PermissionDeniedError -> action returns ACCESS_DENIED
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValueOnce(false);
        const rootRes = await runInternal({ Params: makeInputParams(), ContextUser: noRolesUser });
        expect(rootRes.Success).toBe(false);
        expect(rootRes.ResultCode).toBe('ACCESS_DENIED');

        // 2. ReaderRoleID missing -> real engine throws PermissionDeniedError -> action returns ACCESS_DENIED
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValueOnce(true);
        vi.spyOn(engine as never, 'loadDigestType' as never).mockResolvedValueOnce(makeDigestType() as never);
        const roleRes = await runInternal({ Params: makeInputParams(), ContextUser: noRolesUser });
        expect(roleRes.Success).toBe(false);
        expect(roleRes.ResultCode).toBe('ACCESS_DENIED');
    });

    it('throws DB error (not PermissionDeniedError) when findDocument RunView fails (N2)', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
        } as unknown as IMetadataProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        const engine = RecordDigestEngine.Instance;
        vi.spyOn(engine as never, 'loadDigestType' as never).mockResolvedValue(makeDigestType() as never);
        vi.spyOn(engine as never, 'resolveBuildUser' as never).mockResolvedValue(readerOnly as never);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: false, ErrorMessage: 'transient db timeout', Results: [] })),
        } as never);

        let caught: unknown = null;
        try {
            await engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-DB-ERR', DigestTypeKey: 'core.account.dossier' },
                readerOnly,
                provider,
            );
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught).not.toBeInstanceOf(PermissionDeniedError);
        expect((caught as Error).message).toContain('transient db timeout');
    });

    it('RecordDigest server operations enforce consistent Authorize and map PermissionDeniedError to FORBIDDEN (N1)', async () => {
        const getOrBuildOp = new RecordDigestGetOrBuildServerOperation();
        const refreshOp = new RecordDigestRefreshServerOperation();
        const getStatusOp = new RecordDigestGetStatusServerOperation();
        const resolveDisambigOp = new RecordDigestResolveDisambiguationServerOperation();

        const inactive = makeUser('U3000000-0000-4000-8000-000000000003', [BUILDER_ROLE_ID], 'User', false);
        const active = makeUser('U4000000-0000-4000-8000-000000000004', [BUILDER_ROLE_ID], 'User', true);

        const authGetOrBuild = (getOrBuildOp as unknown as { Authorize: (i: unknown, u: UserInfo | null) => Promise<boolean> }).Authorize.bind(getOrBuildOp);
        const authRefresh = (refreshOp as unknown as { Authorize: (i: unknown, u: UserInfo | null) => Promise<boolean> }).Authorize.bind(refreshOp);
        expect(await authGetOrBuild({}, null)).toBe(false);
        expect(await authGetOrBuild({}, inactive)).toBe(false);
        expect(await authGetOrBuild({}, active)).toBe(true);
        expect(await authRefresh({}, null)).toBe(false);
        expect(await authRefresh({}, inactive)).toBe(false);
        expect(await authRefresh({}, active)).toBe(true);

        const deniedErr = new PermissionDeniedError({
            Allowed: false,
            DomainName: 'Record Digest Permissions',
            ResourceType: 'core.account.dossier',
            ResourceID: 'REC-1',
            Action: 'Create',
            Reason: 'Caller is not authorized to build digest type',
        });
        const mockCtx = { emitProgress: vi.fn() } as never;
        const mockProvider = {} as IMetadataProvider;

        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockRejectedValueOnce(deniedErr);
        const execGetOrBuild = (getOrBuildOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(getOrBuildOp);
        await expect(
            execGetOrBuild({ EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: 'core.account.dossier' }, mockProvider, active, mockCtx),
        ).rejects.toMatchObject({
            name: 'RemoteOperationError',
            ResultCode: 'FORBIDDEN',
            message: 'You do not have permission to generate or refresh this digest.',
        });

        vi.spyOn(RecordDigestEngine.Instance, 'GetOrBuild').mockRejectedValueOnce(deniedErr);
        const execRefresh = (refreshOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(refreshOp);
        await expect(
            execRefresh({ EntityName: 'Plain Accounts', RecordID: 'REC-1', DigestTypeKey: 'core.account.dossier' }, mockProvider, active, mockCtx),
        ).rejects.toMatchObject({
            name: 'RemoteOperationError',
            ResultCode: 'FORBIDDEN',
            message: 'You do not have permission to generate or refresh this digest.',
        });

        vi.spyOn(RecordDigestEngine.Instance, 'GetStatus').mockRejectedValueOnce(
            new PermissionDeniedError({
                Allowed: false,
                DomainName: 'Record Digest Permissions',
                ResourceType: 'core.account.dossier',
                ResourceID: 'DG-1',
                Action: 'Read',
                Reason: 'Caller is not a member of ReaderRole',
            }),
        );
        const execGetStatus = (getStatusOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(getStatusOp);
        await expect(execGetStatus({ RecordDigestID: 'DG-1' }, mockProvider, active)).rejects.toBeInstanceOf(RemoteOperationError);

        vi.spyOn(RecordDigestEngine.Instance, 'ResolveDisambiguation').mockRejectedValueOnce(
            new PermissionDeniedError({
                Allowed: false,
                DomainName: 'Record Digest Permissions',
                ResourceType: 'core.account.dossier',
                ResourceID: 'DG-1',
                Action: 'Update',
                Reason: 'Access denied',
            }),
        );
        const execResolve = (resolveDisambigOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(resolveDisambigOp);
        await expect(execResolve({ RecordDigestID: 'DG-1', CandidateID: 'C-1', Decision: 'Exclude' }, mockProvider, active)).rejects.toMatchObject({
            ResultCode: 'FORBIDDEN',
        });
    });

    it('GetOrBuild interactive System call passes TriggerSource Interactive and is refused by a denying Layer 2 delegate', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const digestType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });
        const entityInfo = { ID: ENTITY_ID, Name: 'Test: Delegated Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Test: Delegated Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
        } as unknown as IMetadataProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        const canBuildSpy = vi.spyOn(RecordDigestSecurityService, 'CanBuildRecordDigest');
        const engine = RecordDigestEngine.Instance;
        vi.spyOn(engine as never, 'loadDigestType' as never).mockResolvedValue(digestType as never);
        vi.spyOn(engine as never, 'resolveBuildUser' as never).mockResolvedValue(sysUser as never);
        vi.spyOn(engine as never, 'findDocument' as never).mockResolvedValue(null as never);
        const executePipelineSpy = vi.spyOn(engine as never, 'executeBuildPipeline' as never);

        const delegateSpy = vi.fn(async () => 'Deny' as const);
        delegateHandler = delegateSpy;

        await expect(
            engine.GetOrBuild(
                { EntityName: 'Test: Delegated Accounts', RecordID: 'REC-SYS-INTERACTIVE', DigestTypeKey: digestType.TypeKey },
                sysUser,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);
        expect(canBuildSpy).toHaveBeenLastCalledWith(expect.objectContaining({ TriggerSource: 'Interactive' }));
        expect(delegateSpy).toHaveBeenCalledTimes(1);
        expect(executePipelineSpy).not.toHaveBeenCalled();
    });

    it('GetOrBuild stale-cache fallback refuses revoked document, revoked epoch, and non-Ready/Limited digest status', async () => {
        const readerOnly = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const digestType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        vi.spyOn(RecordDigestSecurityService, 'CanReadRootRecord').mockResolvedValue(true);
        const epochSpy = vi.spyOn(RecordDigestSecurityService, 'VerifyEpochVectorCurrent').mockResolvedValue({ Authorized: true });

        let currentDoc: Record<string, unknown> = {
            ID: DOC_ID,
            ArtifactID: 'ART-1',
            LatestDigestID: LATEST_DIGEST_ID,
            Status: 'Revoked',
        };
        const currentLatestDigest: Record<string, unknown> = {
            ID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            ArtifactVersionID: 'AV-1',
            VersionNumber: 2,
            Status: 'Ready',
            LimitReason: 'None',
            SourceHash: 'hash-1',
            ActualCostUSD: 0.12,
            EpochVectorJSON: '{}',
            CompletedAt: new Date(Date.now() - 3_600_000),
            AsOfAt: new Date(Date.now() - 3_600_000),
            PendingDisambiguationsJSON: '[]',
            ErrorMessage: null,
            Load: async () => true,
        };

        const engine = RecordDigestEngine.Instance;
        vi.spyOn(engine as never, 'loadDigestType' as never).mockResolvedValue(digestType as never);
        vi.spyOn(engine as never, 'resolveBuildUser' as never).mockResolvedValue(readerOnly as never);
        vi.spyOn(engine as never, 'findDocument' as never).mockImplementation(async () => currentDoc as never);
        vi.spyOn(engine as never, 'loadCitations' as never).mockResolvedValue([] as never);
        const executePipelineSpy = vi.spyOn(engine as never, 'executeBuildPipeline' as never);

        const entityInfo = { ID: ENTITY_ID, Name: 'Plain Accounts' } as unknown as EntityInfo;
        const provider = {
            Entities: [entityInfo],
            EntityByName: (n: string) => (n === 'Plain Accounts' ? entityInfo : undefined),
            EntityByID: (id: string) => (id === ENTITY_ID ? entityInfo : undefined),
            GetEntityObject: vi.fn(async () => currentLatestDigest),
        } as unknown as IMetadataProvider;

        // 1. Revoked document must NOT be returned as stale fallback
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-REVOKED-DOC', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);

        // 2. Active document + revoked epoch must NOT be returned as stale fallback
        currentDoc = { ID: DOC_ID, ArtifactID: 'ART-1', LatestDigestID: LATEST_DIGEST_ID, Status: 'Active' };
        epochSpy.mockResolvedValueOnce({ Authorized: false, DenialReason: 'EpochRevoked' });
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-REVOKED-EPOCH', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);

        // 3. Active document + current epoch + non-Ready/Limited digest status (Failed, Queued) must NOT be returned
        currentLatestDigest.Status = 'Failed';
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-FAILED-DIGEST', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);

        currentLatestDigest.Status = 'Queued';
        await expect(
            engine.GetOrBuild(
                { EntityName: 'Plain Accounts', RecordID: 'REC-QUEUED-DIGEST', DigestTypeKey: digestType.TypeKey },
                readerOnly,
                provider,
            ),
        ).rejects.toBeInstanceOf(PermissionDeniedError);

        expect(executePipelineSpy).not.toHaveBeenCalled();
    });

    it('Cancel and RecordDigestAdvanceEpochServerOperation recognize space-padded Owner Type via UserInfo.IsOwner', async () => {
        const paddedOwner = makeUser('U9000000-0000-4000-8000-000000000009', [], 'Owner          ');
        const otherUserId = 'U1000000-0000-4000-8000-000000000001';
        const plainUser = makeUser(otherUserId, [READER_ROLE_ID], 'User');
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        expect(paddedOwner.IsOwner).toBe(true);
        expect(paddedOwner.Type).toBe('Owner          ');

        // 1. AdvanceEpoch Authorize allows padded Owner with empty UserRoles, denies plain User
        const advanceOp = new RecordDigestAdvanceEpochServerOperation();
        const authAdvance = (advanceOp as unknown as { Authorize: (i: unknown, u: UserInfo | null) => Promise<boolean> }).Authorize.bind(advanceOp);
        expect(await authAdvance({}, paddedOwner)).toBe(true);
        expect(await authAdvance({}, plainUser)).toBe(false);

        // 2. Cancel by RequestID allows padded Owner to cancel another user's pending request
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const engine = RecordDigestEngine.Instance;
        vi.spyOn(engine as never, 'cancelLinkedRequestsForDigest' as never).mockResolvedValue(undefined as never);

        const reqRow = {
            ID: 'REQ-1',
            DocumentID: DOC_ID,
            RecordDigestID: null,
            RequestedByUserID: otherUserId,
            Status: 'Pending',
            CompletedAt: null as Date | null,
            Load: async () => true,
            Save: vi.fn(async () => true),
        };
        const digestRow = {
            ID: LATEST_DIGEST_ID,
            DocumentID: DOC_ID,
            RequestedByUserID: otherUserId,
            Status: 'Queued',
            CompletedAt: null as Date | null,
            Load: async () => true,
            Save: vi.fn(async () => true),
        };
        const provider = {
            ProviderType: 'Network',
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Record Digest Requests') return reqRow;
                if (entityName === 'MJ: Record Digests') return digestRow;
                return { Load: async () => false };
            }),
        } as unknown as IMetadataProvider;

        const reqCancel = await engine.Cancel({ RequestID: 'REQ-1' }, paddedOwner, provider);
        expect(reqCancel).toEqual({ Cancelled: true, Status: 'Cancelled' });
        expect(reqRow.Save).toHaveBeenCalledTimes(1);

        // 3. Cancel by RecordDigestID allows padded Owner to cancel another user's queued digest
        const digestCancel = await engine.Cancel({ RecordDigestID: LATEST_DIGEST_ID }, paddedOwner, provider);
        expect(digestCancel).toEqual({ Cancelled: true, Status: 'Cancelled' });
        expect(digestRow.Save).toHaveBeenCalledTimes(1);
    });

    it('GetStatus and ResolveDisambiguation enforce AssertDigestReadAccess with identical anti-enumeration PermissionDeniedError and FORBIDDEN mapping', async () => {
        const reader = makeUser('U1000000-0000-4000-8000-000000000001', [READER_ROLE_ID]);
        const sysUser = makeUser(SYSTEM_USER_ID, [], 'Owner');
        const digestId = 'DG999999-0000-4000-8000-000000000099';
        const digestType = makeDigestType({ BuilderRoleID: BUILDER_ROLE_ID });

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const engine = RecordDigestEngine.Instance;
        const resolveSpy = vi.spyOn(engine as never, 'resolveDigestForRead' as never);
        const assertReadSpy = vi.spyOn(RecordDigestSecurityService, 'AssertDigestReadAccess');

        const mockDigest = {
            ID: digestId,
            DocumentID: DOC_ID,
            RecordDigestTypeID: DIGEST_TYPE_ID,
            Status: 'Ready',
            LimitReason: 'None',
            RecordsExamined: 5,
            SourceCount: 2,
            ActualCostUSD: 0.04,
            ErrorMessage: null,
            ArtifactVersionID: 'AV-9',
            PendingDisambiguationsJSON: JSON.stringify([
                { CandidateID: 'cand-1', DisplayName: 'Namesake', Status: 'Pending', MatchScore: 0.5 },
            ]),
        };
        const mockDocument = { ID: DOC_ID, Status: 'Active' };
        const provider = {
            EntityByID: () => undefined,
        } as unknown as IMetadataProvider;

        const captureError = async (fn: () => Promise<unknown>): Promise<PermissionDeniedError> => {
            try {
                await fn();
                throw new Error('Expected PermissionDeniedError');
            } catch (err) {
                expect(err).toBeInstanceOf(PermissionDeniedError);
                return err as PermissionDeniedError;
            }
        };

        // 1. GetStatus: missing digest vs AssertDigestReadAccess denied throw identical anti-enumeration PermissionDeniedError
        resolveSpy.mockResolvedValueOnce(null as never);
        const statusNotFound = await captureError(() => engine.GetStatus({ RecordDigestID: digestId }, reader, provider));

        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: false, DenialReason: 'RootRecordDenied' });
        const statusDenied = await captureError(() => engine.GetStatus({ RecordDigestID: digestId }, reader, provider));

        expect(statusNotFound.Reason).toBe('Record digest does not exist or you do not have access to it');
        expect(statusNotFound.ResourceID).toBeNull();
        expect(statusNotFound.message).toBe(statusDenied.message);
        expect(statusNotFound.ResourceType).toBe(statusDenied.ResourceType);
        expect(statusNotFound.ResourceID).toBe(statusDenied.ResourceID);
        expect(statusNotFound.Reason).toBe(statusDenied.Reason);
        expect(statusDenied.message).not.toContain(digestId);
        expect(statusDenied.message).not.toContain('RootRecordDenied');

        // 2. GetStatus succeeds when AssertDigestReadAccess returns Authorized: true
        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: true });
        const statusOk = await engine.GetStatus({ RecordDigestID: digestId }, reader, provider);
        expect(statusOk.RecordDigestID).toBe(digestId);
        expect(statusOk.Status).toBe('Ready');

        // 3. GetStatus remote operation maps both not-found and denied to identical FORBIDDEN message
        const getStatusOp = new RecordDigestGetStatusServerOperation();
        const execGetStatus = (getStatusOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(getStatusOp);
        resolveSpy.mockResolvedValueOnce(null as never);
        const opStatusNotFound = await execGetStatus({ RecordDigestID: digestId }, provider, reader).catch((e: unknown) => e) as RemoteOperationError;
        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: false, DenialReason: 'EpochRevoked' });
        const opStatusDenied = await execGetStatus({ RecordDigestID: digestId }, provider, reader).catch((e: unknown) => e) as RemoteOperationError;
        expect(opStatusNotFound).toBeInstanceOf(RemoteOperationError);
        expect(opStatusNotFound.ResultCode).toBe('FORBIDDEN');
        expect(opStatusDenied).toBeInstanceOf(RemoteOperationError);
        expect(opStatusDenied.ResultCode).toBe('FORBIDDEN');
        expect(opStatusNotFound.message).toBe(opStatusDenied.message);

        // 4. ResolveDisambiguation: missing vs read-denied throw identical anti-enumeration PermissionDeniedError
        resolveSpy.mockResolvedValueOnce(null as never);
        const disambigNotFound = await captureError(() =>
            engine.ResolveDisambiguation({ RecordDigestID: digestId, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' }, reader, provider),
        );

        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: false, DenialReason: 'AudienceRoleDenied' });
        const disambigReadDenied = await captureError(() =>
            engine.ResolveDisambiguation({ RecordDigestID: digestId, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' }, reader, provider),
        );

        expect(disambigNotFound.Reason).toBe('Record digest does not exist or you do not have access to it');
        expect(disambigNotFound.ResourceID).toBeNull();
        expect(disambigNotFound.message).toBe(disambigReadDenied.message);
        expect(disambigNotFound.ResourceType).toBe(disambigReadDenied.ResourceType);
        expect(disambigNotFound.Reason).toBe(disambigReadDenied.Reason);
        expect(disambigReadDenied.message).not.toContain(digestId);
        expect(disambigReadDenied.message).not.toContain('AudienceRoleDenied');

        // 5. ResolveDisambiguation: read-authorized caller lacking Owner/Builder/Update throws PermissionDeniedError
        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: true });
        const disambigBuilderDenied = await captureError(() =>
            engine.ResolveDisambiguation({ RecordDigestID: digestId, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' }, reader, provider),
        );
        expect(disambigBuilderDenied.message).toMatch(/requires Builder role or Update permission/);

        // 6. ResolveDisambiguation remote operation maps not-found, read-denied, and builder-denied to identical FORBIDDEN message
        const resolveOp = new RecordDigestResolveDisambiguationServerOperation();
        const execResolve = (resolveOp as unknown as { InternalExecute: (...a: unknown[]) => Promise<unknown> }).InternalExecute.bind(resolveOp);
        resolveSpy.mockResolvedValueOnce(null as never);
        const opDisambigNotFound = await execResolve({ RecordDigestID: digestId, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' }, provider, reader).catch((e: unknown) => e) as RemoteOperationError;
        resolveSpy.mockResolvedValueOnce({ digest: mockDigest, digestType, document: mockDocument } as never);
        assertReadSpy.mockResolvedValueOnce({ Authorized: false, DenialReason: 'AudienceRoleDenied' });
        const opDisambigReadDenied = await execResolve({ RecordDigestID: digestId, CandidateID: 'cand-1', Decision: 'ConfirmDifferent' }, provider, reader).catch((e: unknown) => e) as RemoteOperationError;
        expect(opDisambigNotFound).toBeInstanceOf(RemoteOperationError);
        expect(opDisambigNotFound.ResultCode).toBe('FORBIDDEN');
        expect(opDisambigReadDenied).toBeInstanceOf(RemoteOperationError);
        expect(opDisambigReadDenied.ResultCode).toBe('FORBIDDEN');
        expect(opDisambigNotFound.message).toBe(opDisambigReadDenied.message);
    });
});
