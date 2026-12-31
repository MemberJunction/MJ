import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { AgentConfiguration, AgentSpec, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { TemplateEngineServer } from '@memberjunction/templates';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AgentBuilderAgent } from '../agents/builder-agent';
import { FLOW_AGENT_TYPE_ID } from '../agent-kind';
import { ComputeAgentSpecDiff } from '../agent-spec-diagnostics';
import { AgentSpecSync } from '../agent-spec-sync';
import { FLOW_WORKFLOW_BASE_TEMPLATE_ID, WorkflowAgentWriter } from '../workflow-agent-writer';

const author = { ID: randomUUID(), Name: 'Claire Dubois' } as UserInfo;
const system = { ID: randomUUID(), Name: 'System' } as UserInfo;
const editor = { ID: randomUUID(), Name: 'ICF' } as UserInfo;

function approved(): AgentSpec {
    return {
        ID: '', Name: 'ICF coffee review', TypeID: FLOW_AGENT_TYPE_ID, Status: 'Disabled',
        CategoryID: randomUUID(), BaseAgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID,
        AgentTypePromptParams: { sample: 'ICF' }, StartingPayloadValidationMode: 'Fail',
        Prompts: [], Steps: [{
            ID: '', Name: 'ICF sample', StartingStep: true, StepType: 'Custom',
            Status: 'Active', StepTypeID: randomUUID(), Configuration: { review: 'coffee' },
        }],
    };
}

class Builder extends AgentBuilderAgent {
    public async Build(payload: AgentSpec, provider: IMetadataProvider, contextUser = author, attached = false) {
        const inputArtifacts = attached ? [{typeName: 'Workflow', name: 'Visible draft', content: '{}'}] : [];
        const params = { payload, provider, contextUser, inputArtifacts } as ExecuteAgentParams<AgentSpec>;
        return (await this.executeAgentInternal(params, {} as AgentConfiguration)).finalStep;
    }
}

type Row = { ID: string; Name?: string; OwnerUserID?: string; AgentID?: string; ParentID?: string };

/** Snapshot only persisted data at the provider boundary. The Builder, sync and transaction helper are real. */
function storage(linked = false) {
    let tables = new Map<string, Row[]>();
    const rows = (name: string) => tables.get(name) ?? [];
    const Commit = vi.fn();
    const Rollback = vi.fn();
    const attempts: string[] = [];
    const BeginEntityTransaction = vi.fn(async () => {
        const snapshot = structuredClone(tables);
        return { Commit, Rollback: async () => { tables = snapshot; Rollback(); }, IsNested: false };
    });
    function entity(name: string) {
        const row = {
            ID: '', Name: '', LatestResult: { CompleteMessage: 'ICF persistence rejected' },
            NewRecord: () => { row.ID = randomUUID(); },
            Validate: () => ({ Success: true }),
            Load: async (id: string) => {
                const stored = rows(name).find(item => UUIDsEqual(item.ID, id));
                if (stored) Object.assign(row, structuredClone(stored));
                return !!stored;
            },
            Save: async () => {
                attempts.push(row.Name);
                if (row.Name === 'ICF rejected') return false;
                const retained = rows(name).filter(item => !UUIDsEqual(item.ID, row.ID));
                tables.set(name, [...retained, JSON.parse(JSON.stringify(row)) as Row]);
                return true;
            },
        };
        return row;
    }
    function view(params: RunViewParams, user: UserInfo) {
        expect(user).toBeDefined();
        if (params.EntityName === 'MJ: Record Artifacts') {
            expect(user).toBe(system);
            expect(params.ExtraFilter).toContain("Role='Workflow Draft'");
            return { Success: true, Results: linked ? [{ID: randomUUID()}] : [] };
        }
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter.match(/(ParentID|AgentID)='([^']+)'/) : null;
        const Results = params.EntityName === 'MJ: AI Agent Types' ? [{ ID: FLOW_AGENT_TYPE_ID }]
            : rows(params.EntityName).filter(row => !filter || UUIDsEqual(filter[1] === 'ParentID' ? row.ParentID : row.AgentID, filter[2]));
        return { Success: true, Results: structuredClone(Results), RowCount: Results.length };
    }
    const provider = Object.assign({} as IMetadataProvider, {
        EntityByName: () => ({ID: randomUUID()}), SupportsEntityTransactions: true, BeginEntityTransaction, Refresh: vi.fn(),
        GetEntityObject: async (name: string, user: UserInfo) => { expect(user).toBeDefined(); return entity(name); },
        RunView: async (params: RunViewParams, user: UserInfo) => view(params, user),
        RunViews: async (params: RunViewParams[], user: UserInfo) => params.map(param => view(param, user)),
    });
    return { provider, rows, attempts, Commit, Rollback, BeginEntityTransaction };
}

describe('approve, build, reload and compare a Flow', () => {
    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
        vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it.each(['link', 'attachment', 'child'])('blocks direct Builder persistence for a workflow %s', async mode => {
        const db = storage(mode !== 'attachment');
        const spec = approved();
        if (mode === 'link') spec.ID = randomUUID();
        if (mode === 'child') spec.SubAgents = [{Type:'child', SubAgent:{...approved(), ID: randomUUID()}}];
        const result = await new Builder().Build(spec, db.provider, author, mode === 'attachment');
        expect(result.step).toBe('Failed');
        expect(result.reasoning).toMatch(/WorkflowToolLibrary.*Workflow.Publish/);
        expect(db.BeginEntityTransaction).not.toHaveBeenCalled();
        expect(db.attempts).toHaveLength(0);
    });

    it('persists approved fields and compares a second user’s same-ID edit after reload', async () => {
        const db = storage();
        const builder = new Builder();
        const proposal = approved();
        const created = await builder.Build(proposal, db.provider);
        expect(created.step, created.reasoning).toBe('Success');
        const id = created.newPayload!.ID;
        const before = (await AgentSpecSync.LoadFromDatabase(id, editor, false, db.provider)).Spec;
        expect(before).toMatchObject({ CategoryID: proposal.CategoryID, BaseAgentID: proposal.BaseAgentID,
            AgentTypePromptParams: proposal.AgentTypePromptParams });
        const edit = structuredClone(before);
        edit.Name = 'ICF coffee sample review';
        edit.Steps![0].Configuration = { review: 'roast' };
        edit.Steps![0].Status = 'Disabled';
        const saved = await builder.Build(edit, db.provider, editor);
        expect(saved.step, saved.reasoning).toBe('Success');
        expect(saved.reasoning).toContain('Configuration');
        const after = (await AgentSpecSync.LoadFromDatabase(id, editor, false, db.provider)).Spec;
        expect(ComputeAgentSpecDiff(before, after)).toMatchObject({
            AgentIDPreserved: true, ChangedFields: ['Name'], StepsAdded: [], StepsRemoved: [],
            StepsChanged: [{ ID: before.Steps![0].ID, ChangedFields: ['Configuration', 'Status'] }],
        });
        expect(ComputeAgentSpecDiff(edit, after)).toMatchObject({ ChangedFields: [], StepsChanged: [], PathsChanged: [] });
        expect(after.Steps![0].StepTypeID).toBe(proposal.Steps![0].StepTypeID);
        expect(db.rows('MJ: AI Agents')).toMatchObject([{ OwnerUserID: author.ID }]);
        expect(db.Commit).toHaveBeenCalledTimes(2);
    });

    it('rolls back the parent and child on a failed child step and surfaces the entity error', async () => {
        const db = storage();
        const parent = approved(), child = approved();
        child.Name = 'ICF child';
        child.Steps![0].Name = 'ICF rejected';
        parent.SubAgents = [{ Type: 'child', SubAgent: child }];
        const result = await new Builder().Build(parent, db.provider);
        expect(result.step).toBe('Failed');
        expect(result.reasoning).toContain('ICF persistence rejected');
        expect(db.attempts).toEqual([parent.Name, child.Name, 'ICF rejected']);
        expect(db.rows('MJ: AI Agents')).toEqual([]);
        expect(db.rows('MJ: AI Agent Steps')).toEqual([]);
        expect(db.BeginEntityTransaction).toHaveBeenCalledOnce();
        expect(db.Rollback).toHaveBeenCalledOnce();
        expect(db.Commit).not.toHaveBeenCalled();
        expect(parent.ID).toBe('');
    });

    it('restores the existing graph and clears mutation receipts after a failed edit', async () => {
        const db = storage();
        const original = new AgentSpecSync(approved(), author, db.provider);
        const { agentId } = await original.SaveToDatabaseOrThrow({ RequireTransaction: true });
        const snapshot = (await AgentSpecSync.LoadFromDatabase(agentId, editor, false, db.provider)).Spec;
        const edit = new AgentSpecSync(structuredClone(snapshot), editor, db.provider);
        edit.MarkLoaded();
        edit.Spec.Name = 'ICF updated';
        edit.Spec.Steps![0].Name = 'ICF rejected';
        await expect(edit.SaveToDatabaseOrThrow({ RequireTransaction: true })).rejects.toThrow('ICF persistence rejected');
        expect(edit.GetMutations()).toEqual([]);
        expect((await AgentSpecSync.LoadFromDatabase(agentId, editor, false, db.provider)).Spec).toEqual(snapshot);
        expect(db.Rollback).toHaveBeenCalledOnce();
    });

    it('returns conversion losses and keeps routing sequence under the persisted path ID', async () => {
        const db = storage();
        const result = await new WorkflowAgentWriter().PersistFlowAgent({
            name: 'ICF', status: 'Draft', triggers: [], graph: { workflowName: 'ICF', tasks: [
                { kind: 'Wait', tempId: 'a', name: 'ICF wait', description: '', dependsOn: [],
                    configuration: { durationSeconds: 2 }, inputPayload: { sample: 'ICF' } },
                { kind: 'Wait', tempId: 'b', name: 'ICF check', description: '', dependsOn: [{ tempId: 'a', sequence: 4 }],
                    configuration: { durationSeconds: 3 } },
            ] },
        }, { Provider: db.provider, ContextUser: author });
        expect(result.Losses).toMatchObject([{ Kind: 'InputPayload', TempId: 'a' }]);
        const { Spec } = await AgentSpecSync.LoadFromDatabase(result.AgentID!, author, false, db.provider);
        expect(JSON.parse(Spec.TypeConfiguration!).paths).toEqual({ [Spec.Paths![0].ID.toLowerCase()]: { sequence: 4 } });
    });

    it('fails validation or missing transaction capability before any write', async () => {
        const db = storage();
        const spec = approved();
        const invalid = await new Builder().Build({ ...spec, Steps: [] }, db.provider);
        expect(invalid.step).toBe('Failed');
        expect(invalid.reasoning).toContain('Flow agents require at least one step');
        db.provider.SupportsEntityTransactions = false;
        await expect(new AgentSpecSync(spec, author, db.provider).SaveToDatabaseOrThrow({ RequireTransaction: true }))
            .rejects.toThrow(/transaction/);
        expect(db.attempts).toEqual([]);
    });

    it('creates a blank, disabled workflow from the shipped base without fabricating steps', async () => {
        const db = storage();
        const result = await new WorkflowAgentWriter().PersistFlowAgent({
            name: 'ICF', status: 'Draft', triggers: [], graph: { workflowName: 'ICF', tasks: [] },
        }, { Provider: db.provider, ContextUser: author });
        expect(result.AgentID).toBeTruthy();
        expect(result.Losses).toEqual([]);
        expect(db.rows('MJ: AI Agents')).toMatchObject([{ BaseAgentID: FLOW_WORKFLOW_BASE_TEMPLATE_ID, Status: 'Disabled' }]);
        expect(db.rows('MJ: AI Agent Steps')).toEqual([]);
    });
});
