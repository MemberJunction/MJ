import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, RemoteOperationError, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactPermissionEngine, type MJAIAgentEntity, type MJAIAgentPermissionEntity, type MJActionEntity } from '@memberjunction/core-entities';
import { FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import type { WorkflowOpenDraftInput, WorkflowPreviewInput } from '@memberjunction/ai-core-plus';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { WorkflowCatalog, WorkflowReader } from '../operations/workflow-live-state';
import { WorkflowContentHash, WorkflowDraftStore } from '../operations/workflow-draft-store';
import { WorkflowOpenDraftServerOperation } from '../operations/WorkflowDraftOperations';
import { WorkflowPreviewServerOperation } from '../preview/WorkflowPreviewServerOperation';

const AGENT_ID = '2513162d-0513-409f-b021-9631a05de552';
const OWNER_USER_ID = '11111111-1111-4111-8111-111111111111';
const VIEWER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ROLE_ID = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_ID = '395eea1a-8a30-4c8a-800b-b7233d4e9388';
const VERSION_ID = 'ff793941-9aae-446c-9419-e8f770a9032d';

class OpenOp extends WorkflowOpenDraftServerOperation {
    public Invoke(input: WorkflowOpenDraftInput, db: DatabaseProviderBase, actor: UserInfo) {
        return this.InternalExecute(input, db, actor);
    }
}

class PreviewOp extends WorkflowPreviewServerOperation {
    public Invoke(input: WorkflowPreviewInput, db: DatabaseProviderBase, actor: UserInfo) {
        return this.InternalExecute(input, db, actor);
    }
}

function makeUser(opts: { id?: string; type: string; roles?: Array<{ Role: string; RoleID: string }> }): UserInfo {
    return new UserInfo(undefined, {
        ID: opts.id ?? VIEWER_USER_ID,
        Name: 'Test User',
        Type: opts.type,
        UserRoles: opts.roles ?? [],
    });
}

function makeProvider(): DatabaseProviderBase {
    return Object.create(DatabaseProviderBase.prototype, {
        Authorizations: { value: [] },
        SupportsEntityTransactions: { value: true },
        PlatformKey: { value: 'sqlserver' },
        BeginEntityTransaction: {
            value: async () => ({
                Commit: async () => undefined,
                Rollback: async () => undefined,
            }),
        },
        BuildParameterPlaceholder: { value: () => '@p0' },
        ExecuteSQL: { value: async () => [{ LockResult: 0 }] },
        RunViews: {
            value: async (_requests: RunViewParams[]) => [
                { Success: true, Results: [] },
                { Success: true, Results: [] },
            ],
        },
        RunView: { value: async () => ({ Success: true, Results: [] }) },
    });
}

/** An Everyone grant on the template that lets every signed-in user instantiate (clone) it. */
const TEMPLATE_EVERYONE_GRANT: Partial<MJAIAgentPermissionEntity> = {
    AgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, Type: 'Everyone', UserID: null, RoleID: null,
    CanView: true, CanRun: true, CanInstantiate: true, CanEdit: false, CanDelete: false,
};

function setupCatalogHarness(actor: UserInfo, permissions: Partial<MJAIAgentPermissionEntity>[] = [], templateMode = 'Optional') {
    const provider = makeProvider();
    const template = {
        ID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
        TypeID: FLOW_AGENT_TYPE_ID,
        Status: 'Active',
        InstantiationMode: templateMode,
        OwnerUserID: OWNER_USER_ID,
        DefaultAccessLevel: 'Instantiate',
    } as MJAIAgentEntity;
    const liveAgent = {
        ID: AGENT_ID,
        TypeID: FLOW_AGENT_TYPE_ID,
        Status: 'Active',
        OwnerUserID: OWNER_USER_ID,
        DefaultAccessLevel: 'None',
    } as MJAIAgentEntity;
    const reader = new WorkflowDraftStore(provider, actor);
    const catalog = new WorkflowCatalog(
        reader,
        [template, liveAgent],
        permissions as MJAIAgentPermissionEntity[],
        [] as MJActionEntity[],
        [],
    );
    const draft = CreateWorkflowDraft({ Name: 'Quarterly Brief', TypeID: FLOW_AGENT_TYPE_ID, Status: 'Active' });
    draft.StepsByID.review = { Name: 'Review', StepType: 'Human', StartingStep: true };
    const stored = {
        ArtifactID: ARTIFACT_ID,
        ArtifactVersionID: VERSION_ID,
        VersionNumber: 1,
        Draft: draft,
        ContentHash: WorkflowContentHash(JSON.stringify(draft)),
    };
    const proto = WorkflowDraftStore.prototype;
    vi.spyOn(proto, 'Catalog').mockResolvedValue(catalog);
    const locked = vi.spyOn(proto, 'Locked');
    const link = vi.spyOn(proto, 'Link').mockResolvedValue(undefined);
    const create = vi.spyOn(proto, 'Create').mockResolvedValue(stored);
    const pin = vi.spyOn(proto, 'Pin').mockResolvedValue(undefined);
    const live = vi.spyOn(proto, 'Live').mockResolvedValue({
        Draft: { ...draft, Base: { AgentID: AGENT_ID, LiveFingerprint: 'fp-1' } },
        Spec: {
            ID: AGENT_ID,
            Name: 'Quarterly Brief',
            TypeID: FLOW_AGENT_TYPE_ID,
            StartingPayloadValidationMode: 'Fail',
            Steps: [{ ID: 'review', Name: 'Review', StepType: 'Human', StartingStep: true }],
        },
        Fingerprint: 'fp-1',
    });
    return { provider, catalog, locked, link, create, pin, live, draft };
}

describe('WorkflowReader.IsAdmin SQL Server NCHAR(15) padding & role trimming', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('treats SQL Server NCHAR(15) right-padded Owner user as admin via UserInfo.IsOwner', () => {
        const provider = { Authorizations: [] } as unknown as IMetadataProvider;
        const paddedOwner = makeUser({ type: 'Owner          ' });
        expect(paddedOwner.IsOwner).toBe(true);
        expect(new WorkflowReader(provider, paddedOwner).IsAdmin()).toBe(true);
    });

    it('treats mixed-case and whitespace-padded admin roles as admin', () => {
        const provider = { Authorizations: [] } as unknown as IMetadataProvider;
        for (const role of ['Administrator   ', '  System Administrator  ', 'ADMIN   ', 'Agent Administrator ']) {
            const user = makeUser({ type: 'User           ', roles: [{ Role: role, RoleID: ROLE_ID }] });
            expect(new WorkflowReader(provider, user).IsAdmin(), `role=${JSON.stringify(role)}`).toBe(true);
        }
    });

    it('returns false for regular non-admin users with padded Type and non-admin roles', () => {
        const provider = { Authorizations: [] } as unknown as IMetadataProvider;
        const regular = makeUser({ type: 'User           ', roles: [{ Role: 'UI             ', RoleID: ROLE_ID }] });
        expect(regular.IsOwner).toBe(false);
        expect(new WorkflowReader(provider, regular).IsAdmin()).toBe(false);
    });
});

describe('Workflow.OpenDraft & Workflow.Preview with padded Owner and read-only viewers', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('allows a SQL Server padded Owner to open another user workflow in full edit mode', async () => {
        const paddedOwner = makeUser({ id: VIEWER_USER_ID, type: 'Owner          ' });
        const { provider, create, pin } = setupCatalogHarness(paddedOwner);
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, paddedOwner);
        expect(result.ReadOnly).toBe(false);
        expect(result.CanEdit).toBe(true);
        expect(result.CanPreview).toBe(true);
        expect(result.ArtifactID).toBe(ARTIFACT_ID);
        expect(create).toHaveBeenCalledOnce();
        expect(pin).toHaveBeenCalledOnce();
    });

    it('allows a padded Administrator role user to open another user workflow in full edit mode', async () => {
        const paddedAdmin = makeUser({
            id: VIEWER_USER_ID,
            type: 'User           ',
            roles: [{ Role: 'Administrator   ', RoleID: ROLE_ID }],
        });
        const { provider, create } = setupCatalogHarness(paddedAdmin);
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, paddedAdmin);
        expect(result.ReadOnly).toBe(false);
        expect(result.CanEdit).toBe(true);
        expect(create).toHaveBeenCalledOnce();
    });

    it('falls back to read-only live view when an Owner opens a workflow whose linked draft artifact is owned by another user without edit share', async () => {
        const paddedOwner = makeUser({ id: VIEWER_USER_ID, type: 'Owner          ' });
        const { provider, link, create, pin } = setupCatalogHarness(paddedOwner);
        link.mockResolvedValue({
            RecordID: AGENT_ID,
            ArtifactID: ARTIFACT_ID,
            PinnedArtifactVersionID: VERSION_ID,
        } as Awaited<ReturnType<WorkflowDraftStore['Link']>>);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: false,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            IsOwner: false,
        });
        const readSpy = vi.spyOn(WorkflowDraftStore.prototype, 'Read');
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, paddedOwner);
        expect(result.ReadOnly).toBe(true);
        expect(result.CanEdit).toBe(false);
        expect(result.CanPreview).toBe(true);
        expect(result.CanClone).toBe(true);
        expect(result.ArtifactID).toBe('');
        expect(result.Draft.Agent.Name).toBe('Quarterly Brief');
        expect(readSpy).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(pin).not.toHaveBeenCalled();
    });

    it('opens a read-only live snapshot without writing or locking for a canView+canRun viewer without canEdit', async () => {
        const viewer = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider, locked, create, pin } = setupCatalogHarness(viewer, [
            { AgentID: AGENT_ID, Type: 'User', UserID: VIEWER_USER_ID, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
            TEMPLATE_EVERYONE_GRANT,
        ]);
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, viewer);
        expect(result.ReadOnly).toBe(true);
        expect(result.CanEdit).toBe(false);
        expect(result.CanPreview).toBe(true);
        expect(result.CanClone).toBe(true);
        expect(result.ArtifactID).toBe('');
        expect(result.ArtifactVersionID).toBe('');
        expect(result.Draft.Agent.Name).toBe('Quarterly Brief');
        expect(locked).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
        expect(pin).not.toHaveBeenCalled();
    });

    it('offers no clone to a viewer when the template carries no grant (no rows means owner only)', async () => {
        const viewer = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider } = setupCatalogHarness(viewer, [
            { AgentID: AGENT_ID, Type: 'User', UserID: VIEWER_USER_ID, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
        ]);
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, viewer);
        expect(result.ReadOnly).toBe(true);
        expect(result.CanClone).toBe(false);
    });

    it('sets CanPreview=false when a viewer only has canView without canRun', async () => {
        const viewer = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider, create } = setupCatalogHarness(viewer, [
            { AgentID: AGENT_ID, Type: 'User', UserID: VIEWER_USER_ID, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
        ]);
        const result = await new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, viewer);
        expect(result.ReadOnly).toBe(true);
        expect(result.CanEdit).toBe(false);
        expect(result.CanPreview).toBe(false);
        expect(create).not.toHaveBeenCalled();
    });

    it('rejects a user with no view permission with FORBIDDEN', async () => {
        const stranger = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider, create, locked } = setupCatalogHarness(stranger, [
            { AgentID: AGENT_ID, Type: 'User', UserID: OWNER_USER_ID, CanView: true, CanRun: true, CanEdit: true, CanDelete: true },
        ]);
        await expect(new OpenOp().Invoke({ AgentID: AGENT_ID }, provider, stranger)).rejects.toThrow(RemoteOperationError);
        expect(locked).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('allows Safe Preview by AgentID for a read-only canView+canRun viewer but refuses paid AI execution', async () => {
        const viewer = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider } = setupCatalogHarness(viewer, [
            { AgentID: AGENT_ID, Type: 'User', UserID: VIEWER_USER_ID, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
        ]);
        const safe = await new PreviewOp().Invoke({ AgentID: AGENT_ID, AllowAIExecution: false }, provider, viewer);
        expect(safe.Status).toBe('NeedsInput');
        expect(safe.Trace).toHaveLength(1);
        expect(safe.Trace[0].Kind).toBe('Human');

        await expect(
            new PreviewOp().Invoke({ AgentID: AGENT_ID, AllowAIExecution: true, MaxBudgetUSD: 0.25 }, provider, viewer),
        ).rejects.toThrow(/Insufficient workflow permissions for Edit/);
    });

    it('rejects Safe Preview by AgentID when viewer lacks canRun', async () => {
        const viewer = makeUser({ id: VIEWER_USER_ID, type: 'User           ' });
        const { provider } = setupCatalogHarness(viewer, [
            { AgentID: AGENT_ID, Type: 'User', UserID: VIEWER_USER_ID, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
        ]);
        await expect(
            new PreviewOp().Invoke({ AgentID: AGENT_ID, AllowAIExecution: false }, provider, viewer),
        ).rejects.toThrow(/Insufficient workflow permissions for Preview/);
    });
});
