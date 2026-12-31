import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    AuthorizationRoleType,
    DatabaseProviderBase,
    WellKnownUserSource,
    type UserInfo,
    type RunViewParams,
} from '@memberjunction/core';
import { ArtifactPermissionEngine, type MJAIAgentStepEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { FLOW_AGENT_TYPE_ID, FLOW_WORKFLOW_BASE_TEMPLATE_ID } from '@memberjunction/ai-agent-manager';
import type { WorkflowOpenDraftOutput, WorkflowSpec } from '@memberjunction/ai-core-plus';
import type { WorkflowDraftDocument, WorkflowDraftTrigger } from '@memberjunction/workflow-studio-core';
import { BuildChangeFilterCode } from '@memberjunction/actions-base';
import { WorkflowSpecSync } from '../WorkflowSpecSync';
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
const jobs = 'MJ: Scheduled Jobs';
const bindings = 'MJ: Entity Actions';
const invocations = 'MJ: Entity Action Invocations';
const params = 'MJ: Entity Action Params';
const filters = 'MJ: Action Filters';
const filterLinks = 'MJ: Entity Action Filters';
const eventRows = new Set([bindings, invocations, params, filters, filterLinks]);
const triggerRows = new Set([jobs, ...eventRows]);
const protectedRows = new Set([links, steps, paths, 'MJ: AI Prompts', 'MJ: AI Agent Actions', ...triggerRows]);
const executeAgent = randomUUID();
const watched = 'Invoices';
const scope = 'Customers';
const customer = randomUUID();
const scopedTrigger = {
    Type: 'EntityEvent', EntityName: watched, InvocationType: 'Update', Filter: "DidFieldChange('Status')",
    ScopeEntityName: scope, ScopeRecordID: customer,
} satisfies WorkflowDraftTrigger;
type Row = {
    ID: string;
    Name?: string;
    Description?: string;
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
    ActionParamID?: string;
    ActionParam?: string;
    ActionFilterID?: string;
    UserDescription?: string;
    Code?: string;
    EntityActionID?: string;
    Entity?: string;
    ScopeEntity?: string;
    ScopeEntityID?: string;
    InvocationType?: string;
    Value?: string;
    StepType?: MJAIAgentStepEntity['StepType'];
    SubAgentID?: string;
    StartingStep?: boolean;
    TypeID?: string;
    Status?: string;
    InstantiationMode?: string;
    Configuration?: string;
    TemplateID?: string;
    TemplateText?: string;
    Type?: 'Everyone' | 'Role' | 'User';
    UserID?: string | null;
    RoleID?: string | null;
    CanView?: boolean;
    CanRun?: boolean;
    CanEdit?: boolean;
    CanDelete?: boolean;
    CanInstantiate?: boolean;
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
        // The shipped template's Everyone grant: a user may instantiate it only through a grant.
        [
            'MJ: AI Agent Permissions',
            [
                {
                    ID: randomUUID(), AgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, Type: 'Everyone', UserID: null, RoleID: null,
                    CanView: true, CanRun: true, CanInstantiate: true, CanEdit: false, CanDelete: false,
                },
            ],
        ],
        ['MJ: Artifact Types', [{ ID: artifactType }]],
        [
            'MJ: Actions',
            [
                { ID: action, Name: 'Restricted' },
                { ID: permitted, Name: 'Allowed' },
                { ID: executeAgent, Name: 'Execute Agent' },
            ],
        ],
        ['MJ: Action Authorizations', [{ ID: randomUUID(), ActionID: permitted, AuthorizationID: grant }]],
        ['MJ: Scheduled Job Types', [{ ID: randomUUID() }]],
        ['MJ: Entity Action Invocation Types', [{ ID: randomUUID(), Name: 'AfterUpdate' }]],
        ['MJ: Action Params', ['AgentID', 'Data'].map(Name => ({ ID: randomUUID(), Name, ActionID: executeAgent }))],
    ]);
    const rows = (name: string) => tables.get(name) ?? [];
    const events: string[] = [];
    const writes: string[] = [];
    const elevatedEventAccess: string[] = [];
    const elevatedJobReads: string[] = [];
    const eventWriteGrants = new Set<string>();
    let hidden = false;
    let canWatch = true;
    let canReadScope = true;
    const watchedID = randomUUID();
    const scopeID = randomUUID();
    function entity(name: string, actor: UserInfo, loaded?: Row) {
        if (eventRows.has(name) && actor !== caller) elevatedEventAccess.push(name);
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
            Delete: async () => {
                writes.push(name);
                expect(actor).toBe(system);
                tables.set(name, rows(name).filter((item) => !UUIDsEqual(item.ID, record.ID)));
                return true;
            },
            Save: async () => {
                writes.push(name);
                if (protectedRows.has(name) && actor !== system && !eventWriteGrants.has(name))
                    throw new Error('UI is read-only on ' + name);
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
                if (name === bindings) {
                    record.Entity = watched;
                    if (record.ScopeEntityID) record.ScopeEntity = scope;
                }
                if (name === invocations) record.InvocationType = 'AfterUpdate';
                if (name === params)
                    record.ActionParam = rows('MJ: Action Params').find(p => UUIDsEqual(p.ID, record.ActionParamID))?.Name;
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
        } else if (triggerRows.has(name)) {
            if (eventRows.has(name) && actor !== caller) elevatedEventAccess.push(name);
            if (name === jobs && actor === system) elevatedJobReads.push(filter);
            if (args.filterID) results = results.filter(row => UUIDsEqual(row.ActionFilterID, String(args.filterID)));
            if (filter.includes('EntityActionID IN') || filter.includes("EntityActionID='"))
                results = results.filter(row => filter.includes(row.EntityActionID));
            if (filter.startsWith('ID IN') || filter.includes(' AND ID IN')) results = results.filter(row => filter.includes(row.ID));
            if (filter.includes("ActionParam='AgentID'")) results = results.filter(row => row.ActionParam === 'AgentID');
            if (filter.includes('ActionParamID=')) results = results.filter(row => filter.includes(row.ActionParamID));
            if (filter.includes("Status='Active'")) results = results.filter(row => row.Status === 'Active');
            if (filter.includes("Status<>'Disabled'")) results = results.filter(row => row.Status !== 'Disabled');
            if (request.ResultType === 'entity_object') results = results.map(row => entity(name, actor, row));
        } else {
            expect(actor).toBe(caller);
            if (name === scope) {
                expect(request.BypassCache).toBe(true);
                expect(request.Fields).toEqual(['CustomerKey']);
                expect(filter).toContain(customer);
                events.push('read-scope');
                const scoped = canReadScope ? [{ CustomerKey: customer }] : [];
                return { Success: true, Results: scoped, RowCount: scoped.length };
            }
            if (name === 'MJ: Actions' && filter.includes("Name='Execute Agent'"))
                results = results.filter(row => UUIDsEqual(row.ID, executeAgent));
            if (name === 'MJ: Action Params') results = results.filter(row => filter.includes("Name='" + row.Name + "'"));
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
        EntityByName: { value: (name: string) => ({
            ID: name === watched ? watchedID : name === scope ? scopeID : agentEntity,
            Name: name,
            PrimaryKeys: [{ Name: 'CustomerKey', Type: 'uniqueidentifier', NeedsQuotes: true }],
            GetUserPermisions: (actor: UserInfo) => {
                expect(actor).toBe(caller);
                return { CanRead: name === scope || (name === watched && canWatch) };
            },
        }) },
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
        writes,
        elevatedEventAccess,
        elevatedJobReads,
        grantEventWrites: (names = eventRows) => { for (const name of names) eventWriteGrants.add(name); },
        context,
        save,
        denyWatch: () => { canWatch = false; },
        hideScope: () => { canReadScope = false; },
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

async function publish(db: ReturnType<typeof storage>, draft: WorkflowOpenDraftOutput) {
    const review = await new WorkflowPreparePublishServerOperation().ExecuteServer(draft, db.context);
    expect(review.Output?.CanPublish, review.ErrorMessage ?? JSON.stringify(review.Output?.Diagnostics)).toBe(true);
    const saved = await new WorkflowPublishServerOperation().ExecuteServer(review.Output, db.context);
    expect(saved.Success, saved.ErrorMessage).toBe(true);
    return saved.Output;
}

async function withTrigger(db: ReturnType<typeof storage>, trigger: WorkflowDraftTrigger) {
    const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ Name: 'Review invoices' }, db.context);
    return db.save(opened.Output, draft => {
        draft.Agent.Status = 'Active';
        draft.StepsByID.review = { Name: 'Review', StepType: 'Human', StartingStep: true };
        draft.TriggersByID.start = trigger;
    });
}

// Exercise the lower-level reconciler independently of Studio's publication policy.
function syncEvent(db: ReturnType<typeof storage>, agentID: string, status: WorkflowSpec['status'], filter?: string) {
    const sync = new WorkflowSpecSync({ PersistFlowAgent: async () => agentID });
    return sync.Persist({
        name: 'Review invoices', status,
        graph: { workflowName: 'Review invoices', tasks: [
            { tempId: 'review', name: 'Review', description: 'Review invoice', kind: 'Agent',
                configuration: { agentName: 'Review' }, dependsOn: [] },
        ] },
        triggers: filter === undefined ? [] : [{
            type: 'EntityEvent', entityName: watched, invocationType: 'Update', filter,
            scopeEntityName: scope, scopeRecordID: customer,
        }],
    }, { Provider: db.context.provider, ContextUser: caller }, { ThrowOnReconcileError: true, TriggerWriter: system });
}

async function expectBlockedEvent(db: ReturnType<typeof storage>, draft: WorkflowOpenDraftOutput, unsafe = false) {
    db.writes.length = 0;
    const review = await new WorkflowPreparePublishServerOperation().ExecuteServer(draft, db.context);
    expect(review.Success, review.ErrorMessage).toBe(true);
    expect(review.Output.CanPublish).toBe(false);
    const message = /EntityEvent.*Schedule.*On-Demand/i;
    expect(review.Output.Diagnostics).toContainEqual(expect.objectContaining({ Severity: 'error', Message: expect.stringMatching(message) }));
    if (unsafe) expect(review.Output.Diagnostics).toContainEqual(expect.objectContaining({ Code: 'InvalidFilter', Severity: 'error' }));
    // Even a client claiming approval must pass the locked review of the stored draft.
    const claimedApproval = { ...review.Output, CanPublish: true };
    const result = await new WorkflowPublishServerOperation().ExecuteServer(claimedApproval, db.context);
    expect(result.Success).toBe(false);
    expect(result.ErrorMessage).toMatch(message);
    if (unsafe) expect(result.ErrorMessage).toMatch(/filter/i);
    expect(db.writes).toEqual([]);
    expect(db.elevatedEventAccess).toEqual([]);
    expect(db.events.at(-1)).toBe('rollback');
}

describe('UI-only workflow author', () => {
    afterEach(() => vi.restoreAllMocks());
    it('creates, republishes, pauses and removes a caller-owned schedule without UI write access', async () => {
        const db = storage();
        const first = await publish(db, await withTrigger(db, { Type: 'Schedule', Cron: '0 8 * * 1-5', Timezone: 'UTC' }));
        const job = db.rows(jobs)[0];
        expect(job).toMatchObject({ OwnerUserID: caller.ID, Status: 'Active', CronExpression: '0 8 * * 1-5' });
        expect(JSON.parse(job.Configuration)).toMatchObject({ WorkflowAgentID: first.AgentID, AgentID: first.AgentID });
        // Existing schedules may carry a previous publisher's identity.
        job.OwnerUserID = randomUUID();
        const again = await publish(db, await db.save(first, draft => { draft.Agent.Name = 'Morning'; }));
        expect(db.rows(jobs)).toMatchObject([{ ID: job.ID, OwnerUserID: caller.ID, Status: 'Active', Name: 'Workflow: Morning' }]);
        const paused = await publish(db, await db.save(again, draft => { draft.Agent.Status = 'Disabled'; }));
        expect(db.rows(jobs)).toMatchObject([{ ID: job.ID, OwnerUserID: caller.ID, Status: 'Disabled' }]);
        expect(paused.Draft.TriggersByID[job.ID]).toMatchObject({ Type: 'Schedule' });
        const removed = await publish(db, await db.save(paused, draft => { draft.TriggersByID = {}; }));
        expect(JSON.parse(db.rows(jobs)[0].Configuration)).toMatchObject({ Removed: true });
        expect(Object.values(removed.Draft.TriggersByID)).toEqual([{ Type: 'OnDemand' }]);
        expect(db.elevatedEventAccess).toEqual([]);
        expect(db.elevatedJobReads).toEqual(Array(3).fill(expect.stringContaining(job.ID)));
    });

    it.each([
        'process.env', 'globalThis', "({}).constructor.constructor('return process')()",
        '(() => true)()', 'ActionFilterContext.params.ContextUser',
    ])('refuses the unsafe filter %s in both publication operations without writing', async Filter => {
        const db = storage();
        await expectBlockedEvent(db, await withTrigger(db, { ...scopedTrigger, Filter }), true);
    });

    it('blocks even unfiltered events and allows replacing them with On-Demand', async () => {
        const db = storage();
        const draft = await withTrigger(db, { Type: 'EntityEvent', EntityName: watched, InvocationType: 'Update' });
        await expectBlockedEvent(db, draft);
        const repaired = await publish(db, await db.save(draft, doc => { doc.TriggersByID = { start: { Type: 'OnDemand' } }; }));
        expect(Object.values(repaired.Draft.TriggersByID)).toEqual([{ Type: 'OnDemand' }]);
        expect(db.rows(jobs)).toHaveLength(0);
        expect(db.elevatedJobReads).toEqual([]);
        expect(db.elevatedEventAccess).toEqual([]);
    });

    it('blocks a paused draft with both an event and a schedule before writing either', async () => {
        const db = storage();
        const draft = await withTrigger(db, scopedTrigger);
        await expectBlockedEvent(db, await db.save(draft, doc => {
            doc.Agent.Status = 'Disabled';
            doc.TriggersByID.daily = { Type: 'Schedule', Cron: '0 8 * * *' };
        }));
    });

    it.each(['watched entity', 'scope record'])('retains the caller read checks for the %s', async target => {
        const db = storage();
        const draft = await withTrigger(db, scopedTrigger);
        if (target === 'watched entity') db.denyWatch();
        else db.hideScope();
        await expectBlockedEvent(db, draft);
        const denied = await new WorkflowPreparePublishServerOperation().ExecuteServer(draft, db.context);
        expect(denied.Output.Diagnostics.map(i => i.Message).join(' ')).toContain(target);
    });

    it('does not elevate UI callers even for direct, transactional event sync', async () => {
        const db = storage();
        await expect(syncEvent(db, randomUUID(), 'Active', scopedTrigger.Filter)).rejects.toThrow('UI is read-only on ' + bindings);
        expect(db.elevatedEventAccess).toEqual([]);
        expect(db.rows(bindings)).toHaveLength(0);
        expect(db.events.at(-1)).toBe('rollback');
    });

    it('rolls back caller-created bindings when the caller cannot write Action Filters', async () => {
        const db = storage();
        db.grantEventWrites(new Set([bindings, invocations, params]));
        await expect(syncEvent(db, randomUUID(), 'Active', scopedTrigger.Filter)).rejects.toThrow('UI is read-only on ' + filters);
        expect(db.writes).toContain(filters);
        expect(db.elevatedEventAccess).toEqual([]);
        for (const name of eventRows) expect(db.rows(name)).toEqual([]);
        expect(db.events.at(-1)).toBe('rollback');
    });

    it('uses only the authorized caller for event creation, edits, shared filters, pausing and retirement', async () => {
        const db = storage();
        db.grantEventWrites();
        const id = randomUUID();
        await syncEvent(db, id, 'Active', scopedTrigger.Filter);
        const binding = db.rows(bindings)[0];
        const invocation = db.rows(invocations)[0];
        expect(binding).toMatchObject({ ActionID: executeAgent, ScopeRecordID: customer, Status: 'Active' });
        expect(db.rows(params)).toMatchObject([
            { EntityActionID: binding.ID, ActionParam: 'AgentID', Value: id },
            { EntityActionID: binding.ID, ActionParam: 'Data', ValueType: 'Entity Object Data' },
        ]);
        const filter = db.rows(filters)[0];
        expect(db.rows(filterLinks)).toMatchObject([{ EntityActionID: binding.ID, ActionFilterID: filter.ID }]);
        await syncEvent(db, id, 'Active', "DidFieldChange('Total')");
        expect(db.rows(filters)).toMatchObject([{ ID: filter.ID }]);
        const shared = structuredClone(db.rows(filters)[0]);
        expect(shared.UserDescription).toBe("DidFieldChange('Total')");
        expect(shared.Code).toBe(BuildChangeFilterCode('DidFieldChange("Total")'));
        const other = { ID: randomUUID(), EntityActionID: randomUUID(), ActionFilterID: shared.ID, Status: 'Active' };
        db.rows(filterLinks).push(other);
        await syncEvent(db, id, 'Paused', "DidFieldChange('Balance')");
        expect(db.rows(filters)).toContainEqual(shared);
        expect(db.rows(filterLinks)).toContainEqual(other);
        expect(db.rows(filters)).toHaveLength(2);
        expect(db.rows(params)).toHaveLength(2);
        expect(db.rows(bindings)).toMatchObject([{ ID: binding.ID, Status: 'Disabled' }]);
        expect(db.rows(invocations)).toMatchObject([{ ID: invocation.ID, Status: 'Active' }]);
        await syncEvent(db, id, 'Active');
        expect(db.rows(invocations)).toMatchObject([{ ID: invocation.ID, Status: 'Disabled' }]);
        expect(db.elevatedEventAccess).toEqual([]);
    });

    it.each([false, true])('opens and rebases events with a warning (unsafe legacy filter: %s)', async unsafe => {
        const db = storage();
        const { AgentID } = await firstPublish(db);
        db.unlink();
        db.grantEventWrites();
        await syncEvent(db, AgentID, 'Active', scopedTrigger.Filter);
        const filter = db.rows(filters)[0];
        if (unsafe) {
            filter.UserDescription = 'ActionFilterContext.params.ContextUser';
            filter.Code = BuildChangeFilterCode(filter.UserDescription);
        }
        const open = () => new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
        const opened = await open();
        expect(opened.Success, opened.ErrorMessage).toBe(true);
        const warning = expect.objectContaining({ Severity: 'warning', Message: expect.stringMatching(/EntityEvent.*Schedule.*On-Demand/i) });
        expect(opened.Output.Diagnostics).toContainEqual(warning);
        expect((await open()).Output.Diagnostics).toContainEqual(warning);
        await expectBlockedEvent(db, opened.Output, unsafe);
        db.rows(agents)[1].Description = 'Live change';
        const drift = await new WorkflowPreparePublishServerOperation().ExecuteServer(opened.Output, db.context);
        const rebase = new WorkflowRebaseDraftServerOperation();
        expect((await rebase.ExecuteServer(drift.Output, db.context)).Output.Diagnostics).toContainEqual(warning);
        const merged = await rebase.ExecuteServer({ ...drift.Output, Confirm: true }, db.context);
        expect(merged.Success, merged.ErrorMessage).toBe(true);
        expect(merged.Output.Diagnostics).toContainEqual(warning);
        expect(Object.values(merged.Output.Rebased.Draft.TriggersByID)).toMatchObject([{ Type: 'EntityEvent', Filter: filter.UserDescription }]);
        const replacement = await db.save(merged.Output.Rebased, draft => { draft.TriggersByID = {}; });
        expect((await publish(db, replacement)).AgentID).toBe(AgentID);
        expect(db.rows(bindings)[0].Status).toBe('Disabled');
        expect(db.elevatedEventAccess).toEqual([]);
    });

    it('publishes inline instructions, reopens the receipt and edits the same prompt as a UI user', async () => {
        const db = storage();
        const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ Name: 'Summarize' }, db.context);
        const first = await publish(db,
            await db.save(opened.Output, (draft) => {
                draft.StepsByID.summary = { Name: 'Summary', StepType: 'Prompt', StartingStep: true, PromptText: 'Summarize.' };
            }),
        );
        const existing = db.rows('MJ: AI Prompts')[0];
        const reopened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID: first.AgentID }, db.context);
        const key = Object.keys(reopened.Output.Draft.StepsByID)[0];
        expect(reopened.Output.Draft.StepsByID[key]).toMatchObject({ OwnedPromptID: existing.ID, PromptText: 'Summarize.' });
        const second = await publish(db,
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

    it('warns about a legacy rollback action while importing and pinning a live workflow', async () => {
        const db = storage();
        const { AgentID } = await firstPublish(db);
        db.unlink();
        db.rows(steps)[0].Configuration = JSON.stringify({ compensationActionId: action });
        const opened = await new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
        expect(opened.Output.Diagnostics).toContainEqual(expect.objectContaining({
            Severity: 'warning', Message: expect.stringContaining('Not authorized to run workflow action ' + action),
        }));
        expect(db.rows(links)).toHaveLength(1);
    });

    it.each(['inactive sub-agent', 'unbound sub-agent', 'restricted action'])(
        'opens and rebases a live %s for repair but refuses publication until removed', async problem => {
            const db = storage();
            const { AgentID } = await firstPublish(db);
            db.unlink();
            const broken = db.rows(steps).find(step => !step.StartingStep);
            const expected = problem === 'restricted action' ? /workflow action/ : /sub-agent/i;
            if (problem === 'restricted action') {
                broken.StepType = 'Action';
                broken.ActionID = action;
            } else {
                broken.StepType = 'Sub-Agent';
                if (problem === 'inactive sub-agent') {
                    broken.SubAgentID = randomUUID();
                    db.rows(agents).push({ ID: broken.SubAgentID, Status: 'Disabled', Name: 'Offline', OwnerUserID: caller.ID });
                }
            }
            const open = () => new WorkflowOpenDraftServerOperation().ExecuteServer({ AgentID }, db.context);
            const opened = await open();
            expect(opened.Success, opened.ErrorMessage).toBe(true);
            const warning = expect.objectContaining({ Severity: 'warning', Message: expect.stringMatching(expected) });
            expect(opened.Output.Diagnostics).toContainEqual(warning);
            expect((await open()).Output.Diagnostics).toContainEqual(warning);
            const prepare = () => new WorkflowPreparePublishServerOperation().ExecuteServer(opened.Output, db.context);
            const denied = await prepare();
            expect(denied.Output.CanPublish).toBe(false);
            const blocked = await new WorkflowPublishServerOperation().ExecuteServer(denied.Output, db.context);
            expect(blocked.ErrorMessage).toMatch(expected);
            await db.save(opened.Output, draft => {
                delete draft.StepsByID[broken.ID];
                draft.PathsByID = {};
            });
            db.rows(agents)[1].Description = 'Live change';
            const drift = await prepare();
            expect(drift.Output.Diagnostics).toContainEqual(expect.objectContaining({ Code: 'LiveDrift' }));
            const rebase = new WorkflowRebaseDraftServerOperation();
            const preview = await rebase.ExecuteServer(drift.Output, db.context);
            expect(preview.Output.Diagnostics).toContainEqual(warning);
            const merged = await rebase.ExecuteServer({ ...drift.Output, Confirm: true }, db.context);
            expect(merged.Success, merged.ErrorMessage).toBe(true);
            expect(merged.Output.Diagnostics).toContainEqual(warning);
            const repaired = await publish(db, merged.Output.Rebased);
            expect(repaired.AgentID).toBe(AgentID);
            expect(db.rows(steps)).toHaveLength(1);
        },
    );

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
