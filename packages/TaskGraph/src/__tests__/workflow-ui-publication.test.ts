import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AuthorizationRoleType,
    DatabaseProviderBase,
    WellKnownUserSource,
    type UserInfo,
    type RunViewParams,
} from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import type { WorkflowOpenDraftOutput } from '@memberjunction/ai-core-plus';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { WorkflowDraftStore } from '../operations/workflow-draft-store';
import {
    WorkflowOpenDraftServerOperation,
    WorkflowPreparePublishServerOperation,
    WorkflowPublishServerOperation,
    WorkflowRebaseDraftServerOperation,
} from '../operations/WorkflowDraftOperations';

const caller = { ID: randomUUID(), Type: 'User', UserRoles: [{ Role: 'UI', RoleID: randomUUID() }] } as UserInfo;
const system = { ID: randomUUID(), Type: 'Owner' } as UserInfo;
const action = randomUUID();
const permitted = randomUUID();
const grant = randomUUID();
const agentEntity = randomUUID();
const artifactType = randomUUID();
const links = 'MJ: Record Artifacts';
const agents = 'MJ: AI Agents';
const steps = 'MJ: AI Agent Steps';
const paths = 'MJ: AI Agent Step Paths';
const versions = 'MJ: Artifact Versions';
const protectedRows = new Set([links, steps, paths, 'MJ: AI Prompts', 'MJ: AI Agent Actions']);
type Row = {
    ID: string;
    Name?: string;
    AgentID?: string;
    ArtifactID?: string;
    VersionNumber?: number;
    OwnerUserID?: string;
    BaseAgentID?: string;
    RecordID?: string;
    PinnedArtifactVersionID?: string;
    LinkedByUserID?: string;
    AuthorizationID?: string;
    ActionID?: string;
    TypeID?: string;
    Status?: string;
    InstantiationMode?: string;
    Configuration?: string;
    TemplateID?: string;
    TemplateText?: string;
};

/** Only the database and its permission boundary are simulated. The operations, hash,
 * authorization, transaction helper, link writes, graph persistence and imports are real. */
function storage() {
    let tables = new Map<string, Row[]>([
        [
            agents,
            [
                {
                    ID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
                    TypeID: FLOW_AGENT_TYPE_ID,
                    Name: 'Template',
                    Status: 'Active',
                    InstantiationMode: 'Required',
                },
            ],
        ],
        ['MJ: Artifact Types', [{ ID: artifactType }]],
        [
            'MJ: Actions',
            [
                { ID: action, Name: 'Restricted' },
                { ID: permitted, Name: 'Allowed' },
            ],
        ],
        ['MJ: Action Authorizations', [{ ID: randomUUID(), ActionID: permitted, AuthorizationID: grant }]],
        ['MJ: Scheduled Job Types', [{ ID: randomUUID() }]],
    ]);
    const rows = (name: string) => tables.get(name) ?? [];
    const events: string[] = [];
    let hidden = false;
    function entity(name: string, actor: UserInfo, loaded?: Row) {
        let privilege = false;
        const record = {
            ID: '',
            ...loaded,
            NewRecord: () => {
                record.ID = randomUUID();
            },
            Validate: () => ({ Success: true }),
            ValidateAsync: async () => ({ Success: true }),
            Load: async (id: string) => {
                const row = rows(name).find((item) => UUIDsEqual(item.ID, id));
                if (row) Object.assign(record, structuredClone(row));
                return !!row;
            },
            RunWithWorkflowDraftRolePrivilege: async (work: () => Promise<void>) => {
                privilege = true;
                try {
                    await work();
                } finally {
                    privilege = false;
                }
            },
            Save: async () => {
                if (protectedRows.has(name) && actor !== system) throw new Error('UI is read-only on ' + name);
                if (name === links && !privilege) throw new Error('Reserved role');
                if (
                    name === agents &&
                    (actor !== caller ||
                        !UUIDsEqual(record.OwnerUserID, caller.ID) ||
                        !UUIDsEqual(record.BaseAgentID, FLOW_WORKFLOW_BASE_TEMPLATE_ID))
                )
                    throw new Error('Not an owned derived workflow');
                if (!protectedRows.has(name)) expect(actor).toBe(caller);
                if (name === 'MJ: AI Prompts') record.TemplateID ??= randomUUID();
                events.push(name);
                const saved: Row = JSON.parse(JSON.stringify(record));
                tables.set(name, [...rows(name).filter((item) => !UUIDsEqual(item.ID, record.ID)), saved]);
                return true;
            },
        };
        return record;
    }
    function view(request: RunViewParams, actor: UserInfo) {
        const name = request.EntityName;
        const args = request.Parameters ?? {};
        const filter = String(request.ExtraFilter ?? '');
        // The prompt entity's virtual TemplateText persists on its linked template content.
        let results = rows(name === 'MJ: Template Contents' ? 'MJ: AI Prompts' : name);
        if (name === links) {
            // RLS hides the link from UI, even though the user can edit/share the artifact.
            results =
                actor !== system
                    ? []
                    : results
                          .filter((row) =>
                              UUIDsEqual(filter.includes('LOWER(RecordID)') ? row.RecordID : row.ArtifactID, String(args.id)),
                          )
                          .map((row) => entity(name, actor, row));
        } else {
            expect(actor).toBe(caller);
            if (name === agents && filter.includes('ParentID')) results = [];
            if (name === agents && hidden) results = results.filter((row) => !row.OwnerUserID);
            if (name === versions)
                results = results
                    .filter(
                        (row) =>
                            UUIDsEqual(row.ArtifactID, String(args.id)) && (!args.pin || UUIDsEqual(row.ID, String(args.pin))),
                    )
                    .sort((a, b) => b.VersionNumber - a.VersionNumber)
                    .slice(0, 1);
            if (name === 'MJ: Action Authorizations') events.push('authorize');
        }
        return { Success: true, Results: results, RowCount: results.length };
    }
    const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype, {
        Authorizations: { value: [{ ID: grant, Name: 'Allowed', IsActive: true }] },
        AuthorizationRoles: {
            value: [
                {
                    RoleID: caller.UserRoles[0].RoleID,
                    AuthorizationID: grant,
                    AuthorizationType: () => AuthorizationRoleType.Allow,
                },
            ],
        },
        SupportsEntityTransactions: { value: true },
        PlatformKey: { value: 'sqlserver' },
        BeginEntityTransaction: {
            value: async () => {
                const snapshot = structuredClone(tables);
                events.push('begin');
                return {
                    Commit: async () => events.push('commit'),
                    Rollback: async () => {
                        tables = snapshot;
                        events.push('rollback');
                    },
                };
            },
        },
        BuildParameterPlaceholder: { value: () => '@p0' },
        ExecuteSQL: {
            value: async () => {
                events.push('lock');
                return [{ LockResult: 0 }];
            },
        },
        EntityByName: { value: () => ({ ID: agentEntity }) },
        GetEntityObject: { value: async (name: string, actor: UserInfo) => entity(name, actor) },
        RunView: { value: async (request: RunViewParams, actor: UserInfo) => view(request, actor) },
        RunViews: {
            value: async (requests: RunViewParams[], actor: UserInfo) => requests.map((request) => view(request, actor)),
        },
    });
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
        CanRead: true,
        CanEdit: true,
        CanShare: true,
        CanDelete: false,
        Source: 'Owner',
    } as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>);
    const context = { provider, user: caller, emitProgress: vi.fn() };
    const store = new WorkflowDraftStore(provider, caller);
    const save = (draft: WorkflowOpenDraftOutput, changes: (doc: WorkflowDraftDocument) => void) => {
        const document = structuredClone(draft.Draft);
        changes(document);
        document.Revision++;
        return store.Atomic(() => store.Append(draft.ArtifactID, document, draft.VersionNumber + 1));
    };
    return {
        rows,
        events,
        context,
        save,
        hideAgent: () => {
            hidden = true;
        },
        unlink: () => tables.delete(links),
    };
}

async function firstPublish(db: ReturnType<typeof storage>, fixtureID?: string) {
    const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ Name: 'Review' }, db.context);
    expect(opened.Success, opened.ErrorMessage).toBe(true);
    const { ArtifactID } = await db.save(opened.Output, (draft) => {
        draft.StepsByID.review = { Name: 'Review', StepType: 'Human', StartingStep: true };
        draft.StepsByID.approve = { Name: 'Approve', StepType: 'Human', StartingStep: false };
        if (fixtureID) draft.FixtureRefsByStepID.review = { FixtureID: fixtureID, SchemaVersion: 1, Provenance: 'Synthetic' };
        draft.PathsByID.next = { OriginStepID: 'review', DestinationStepID: 'approve', Priority: 1, Sequence: 0 };
    });
    const prepared = await new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID }, db.context);
    expect(prepared.Output?.CanPublish, prepared.ErrorMessage ?? JSON.stringify(prepared.Output?.Diagnostics)).toBe(true);
    const published = await new WorkflowPublishServerOperation().ExecuteServer(prepared.Output, db.context);
    expect(published.Success, published.ErrorMessage).toBe(true);
    return published.Output;
}

describe('UI-only workflow author', () => {
    afterEach(() => vi.restoreAllMocks());
    it('publishes inline instructions, reopens the receipt and edits the same prompt as a UI user', async () => {
        const db = storage();
        const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ Name: 'Summarize' }, db.context);
        const publish = async (draft: WorkflowOpenDraftOutput) => {
            const review = await new WorkflowPreparePublishServerOperation().ExecuteServer(draft, db.context);
            expect(review.Output?.CanPublish, review.ErrorMessage ?? JSON.stringify(review.Output?.Diagnostics)).toBe(true);
            const saved = await new WorkflowPublishServerOperation().ExecuteServer(review.Output, db.context);
            expect(saved.Success, saved.ErrorMessage).toBe(true);
            return saved.Output;
        };
        const first = await publish(
            await db.save(opened.Output, (draft) => {
                draft.StepsByID.summary = { Name: 'Summary', StepType: 'Prompt', StartingStep: true, PromptText: 'Summarize.' };
            }),
        );
        const existing = db.rows('MJ: AI Prompts')[0];
        const reopened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID: first.AgentID }, db.context);
        const key = Object.keys(reopened.Output.Draft.StepsByID)[0];
        expect(reopened.Output.Draft.StepsByID[key]).toMatchObject({ OwnedPromptID: existing.ID, PromptText: 'Summarize.' });
        const second = await publish(
            await db.save(reopened.Output, (draft) => {
                draft.StepsByID[key].PromptText = 'Summarize in one paragraph.';
            }),
        );
        expect(second.Draft.StepsByID[key]).toMatchObject({
            OwnedPromptID: existing.ID,
            PromptText: 'Summarize in one paragraph.',
        });
        expect(db.rows('MJ: AI Prompts')).toMatchObject([
            {
                ID: existing.ID,
                TemplateID: existing.TemplateID,
                TemplateText: 'Summarize in one paragraph.',
            },
        ]);
    });

    it('creates, opens, republishes and authorizes the steps and rollback under the caller', async () => {
        const db = storage();
        const first = await firstPublish(db);
        const { AgentID, ArtifactID } = first;
        const stepIDs = db.rows(steps).map((row) => row.ID);
        expect(stepIDs).toHaveLength(2);
        expect(db.rows(paths)).toHaveLength(1);
        expect(db.rows(links)).toMatchObject([
            { RecordID: AgentID, ArtifactID, LinkedByUserID: caller.ID, PinnedArtifactVersionID: first.ArtifactVersionID },
        ]);
        const open = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
        expect(open.Output?.ArtifactID, open.ErrorMessage).toBe(ArtifactID);
        await db.save(open.Output, (draft) => {
            draft.Agent.Name = 'Reviewed';
        });
        const prepared = await new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID }, db.context);
        expect(prepared.Output?.CanPublish, prepared.ErrorMessage ?? JSON.stringify(prepared.Output?.Diagnostics)).toBe(true);
        const published = await new WorkflowPublishServerOperation().ExecuteServer(prepared.Output, db.context);
        expect(published.Output?.AgentID, published.ErrorMessage).toBe(AgentID);
        expect(db.rows(agents)[1]).toMatchObject({ Name: 'Reviewed', OwnerUserID: caller.ID });
        expect(
            db
                .rows(steps)
                .map((row) => row.ID)
                .sort(),
        ).toEqual(stepIDs.sort());
        expect(db.rows(paths)).toHaveLength(1);
        expect(db.rows(links)[0].PinnedArtifactVersionID).toBe(published.Output.ArtifactVersionID);

        let head: WorkflowOpenDraftOutput = published.Output;
        for (const compensation of [true, false]) {
            head = await db.save(head, (draft) => {
                const step = Object.values(draft.StepsByID).find((row) => row.StartingStep);
                step.StepType = 'Action';
                step.ActionID = compensation ? permitted : action;
                if (compensation)
                    step.Configuration = { failurePolicy: 'CompensateCompleted', compensation: { compensationActionId: action } };
                else delete step.Configuration;
            });
            const check = await new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID }, db.context);
            expect(check.Output?.CanPublish).toBe(false);
            expect(check.Output.Diagnostics.map((d) => d.Message).join(' ')).toContain('Not authorized');
            const rejected = await new WorkflowPublishServerOperation().ExecuteServer(check.Output, db.context);
            expect(rejected.ErrorMessage).toContain('Not authorized to run workflow action ' + action);
            expect(db.events.at(-1)).toBe('rollback');
        }
        expect(db.events.filter((event) => event === 'authorize')).toHaveLength(4);
        expect(db.rows(links)[0].PinnedArtifactVersionID).toBe(published.Output.ArtifactVersionID);
    });

    it('can import a pre-existing owned live workflow without a previous draft link', async () => {
        const db = storage();
        const { AgentID } = await firstPublish(db);
        db.unlink();
        const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
        expect(opened.Success, opened.ErrorMessage).toBe(true);
        expect(db.rows(links)[0]).toMatchObject({
            RecordID: AgentID,
            LinkedByUserID: caller.ID,
            ArtifactID: opened.Output.ArtifactID,
        });
    });

    it('checks even a legacy rollback action before importing and pinning a live workflow', async () => {
        const db = storage();
        const { AgentID } = await firstPublish(db);
        db.unlink();
        db.rows(steps)[0].Configuration = JSON.stringify({ compensationActionId: action });
        const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
        expect(opened.ErrorMessage).toContain('Not authorized to run workflow action ' + action);
        expect(db.rows(links)).toHaveLength(0);
    });

    it('denies an artifact editor with an RLS-hidden agent and never follows the new-agent path', async () => {
        const db = storage();
        const first = await firstPublish(db);
        db.hideAgent();
        const input = { ...first, LiveFingerprint: first.Draft.Base.LiveFingerprint };
        for (const result of [
            await new WorkflowPreparePublishServerOperation().ExecuteServer(input, db.context),
            await new WorkflowPublishServerOperation().ExecuteServer(input, db.context),
            await new WorkflowRebaseDraftServerOperation().ExecuteServer({ ...input, Confirm: true }, db.context),
        ])
            expect(result.ResultCode, result.ErrorMessage).toBe('FORBIDDEN');
        expect(db.rows(agents)).toHaveLength(2);
        expect(db.rows(links)).toHaveLength(1);
    });
    it.each(['keep-draft', 'take-live', undefined] as const)(
        'rebases under lock, then publishes without losing independent changes (%s)',
        async (resolution) => {
            const db = storage();
            const fixtureID = randomUUID();
            const first = await firstPublish(db, fixtureID);
            expect(Object.values(first.Draft.FixtureRefsByStepID)[0]?.FixtureID).toBe(fixtureID);
            const { ArtifactID } = first;
            const head = await db.save(first, (draft) => {
                if (resolution) draft.Agent.Name = 'My name';
                draft.Agent.Description = 'My description';
            });
            db.rows(agents)[1].Name = 'Live name';
            const prepare = () => new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID }, db.context);
            const before = await prepare();
            expect(before.Output.CanPublish).toBe(false);
            expect(before.Output.Diagnostics).toContainEqual(expect.objectContaining({ Code: 'LiveDrift' }));
            const rebase = new WorkflowRebaseDraftServerOperation();
            const initial = await rebase.ExecuteServer({ ...before.Output, Confirm: !!resolution }, db.context);
            expect(initial.Output, initial.ErrorMessage).toEqual({ Conflicts: resolution ? ['Agent.Name'] : [] });
            expect(db.rows(versions)).toHaveLength(head.VersionNumber);
            const stale = await rebase.ExecuteServer(
                { ...before.Output, Confirm: true, ContentHash: 'changed', Resolution: resolution },
                db.context,
            );
            expect(stale.Success).toBe(false);
            expect(db.events.at(-1)).toBe('rollback');
            db.events.length = 0;
            const merged = await rebase.ExecuteServer({ ...before.Output, Confirm: true, Resolution: resolution }, db.context);
            expect(merged.Success, merged.ErrorMessage).toBe(true);
            expect(db.events).toEqual(['begin', 'lock', versions, links, versions, 'commit']);
            const current = merged.Output.Rebased;
            expect(current.Draft.Agent.Name).toBe(resolution === 'keep-draft' ? 'My name' : 'Live name');
            expect(current.Draft.Agent.Description).toBe('My description');
            expect(current.Draft.FixtureRefsByStepID).toEqual(first.Draft.FixtureRefsByStepID);
            expect(current.Draft.Base.LiveFingerprint).toBe(before.Output.LiveFingerprint);
            expect(db.rows(links)[0].PinnedArtifactVersionID).toBe(db.rows(versions).at(-2).ID);
            const after = await prepare();
            expect(after.Output.CanPublish, JSON.stringify(after.Output.Diagnostics)).toBe(true);
            const published = await new WorkflowPublishServerOperation().ExecuteServer(after.Output, db.context);
            expect(published.Success, published.ErrorMessage).toBe(true);
            expect(published.Output.AgentID).toBe(first.AgentID);
        },
    );

    it('refuses a stale candidate even when the current pin matches live and requires explicit resolution', async () => {
        const db = storage();
        const first = await firstPublish(db);
        const { ArtifactID } = first;
        const prepare = () => new WorkflowPreparePublishServerOperation().ExecuteServer({ ArtifactID }, db.context);
        await db.save(first, (draft) => {
            draft.Agent.Name = 'Newer';
        });
        const newer = await new WorkflowPublishServerOperation().ExecuteServer((await prepare()).Output, db.context);
        expect(newer.Success, newer.ErrorMessage).toBe(true);
        await db.save(newer.Output, (draft) => {
            Object.assign(draft, first.Draft);
        });
        const stale = await prepare();
        expect(stale.Output.Drift).toEqual([]);
        expect(stale.Output.CanPublish).toBe(false);
        expect(stale.Output.Diagnostics).toContainEqual(expect.objectContaining({ Code: 'StaleBase' }));
        const rejected = await new WorkflowPublishServerOperation().ExecuteServer(stale.Output, db.context);
        expect(rejected.ErrorMessage).toContain('Workflow.RebaseDraft');
        const unresolved = await new WorkflowRebaseDraftServerOperation().ExecuteServer(
            { ...stale.Output, Confirm: true },
            db.context,
        );
        expect(unresolved.Output.Conflicts).toContain('Agent.Name');
        expect(unresolved.Output.Rebased).toBeUndefined();
        expect(db.rows(agents)[1].Name).toBe('Newer');
    });

    it.each([
        ['direct', 'Disabled'],
        ['enqueue', 'Disabled'],
        ['direct', 'Active'],
        ['enqueue', 'Active'],
    ])('blocks %s references to an inaccessible %s sub-agent in both checks', async (mode, status) => {
        const db = storage();
        const first = await firstPublish(db);
        const id = randomUUID();
        db.rows(agents).push({
            ID: id,
            Name: 'Unavailable',
            Status: status,
            OwnerUserID: randomUUID(),
            BaseAgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
        });
        await db.save(first, (draft) => {
            const step = Object.values(draft.StepsByID).find((row) => row.StartingStep);
            if (mode === 'direct') {
                step.StepType = 'Sub-Agent';
                step.SubAgentID = id;
            } else {
                step.StepType = 'ForEach';
                step.Configuration = {
                    collectionPath: 'payload.items',
                    itemVariable: 'item',
                    enqueue: { subAgentName: 'Unavailable' },
                };
            }
        });
        const result = await new WorkflowPreparePublishServerOperation().ExecuteServer(first, db.context);
        expect(result.Output.CanPublish).toBe(false);
        expect(result.Output.Diagnostics.map((issue) => issue.Message).join(' ')).toMatch(/sub-agent/i);
        const refused = await new WorkflowPublishServerOperation().ExecuteServer(result.Output, db.context);
        expect(refused.ErrorMessage).toMatch(/sub-agent/i);
        expect(db.events.at(-1)).toBe('rollback');
    });
});
