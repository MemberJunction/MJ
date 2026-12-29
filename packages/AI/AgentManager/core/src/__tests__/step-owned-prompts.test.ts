import { describe, expect, it, vi } from 'vitest';
import { AgentSpecToWorkflowDraft, WorkflowDraftToAgentSpec, type AgentSpec, type AgentStep } from '@memberjunction/ai-core-plus';
import { type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { AgentSpecSync } from '../agent-spec-sync';
import { FLOW_AGENT_TYPE_ID } from '../agent-spec-diagnostics';

const caller = { ID: '10000000-0000-4000-8000-000000000001' } as UserInfo;
const system = { ID: '10000000-0000-4000-8000-000000000002' } as UserInfo;
const foreignID = '20000000-0000-4000-8000-000000000003';
const templateID = '20000000-0000-4000-8000-000000000004';
const publication = { WorkflowChildWriter: system, RequireTransaction: true, PreserveReferencedDefinitions: true };

type Row = {
    ID: string;
    AgentID?: string;
    OwnerUserID?: string;
    PromptID?: string;
    TemplateID?: string;
    TemplateText?: string;
    Configuration?: string;
};

/** Exercise the real sync, import, strict publish adapter and provider transactions with in-memory rows. */
function database() {
    let serial = 0;
    const rows: Record<string, Row[]> = {};
    const rollback = vi.fn();
    const commit = vi.fn();
    const save = vi.fn((name: string, user: UserInfo, row: Row) => {
        const parent = name === 'MJ: AI Agents';
        if (user !== (parent ? caller : system)) throw new Error('Unauthorized writer');
        const table = rows[name] ??= [];
        const match = table.find(record => UUIDsEqual(record.ID, row.ID));
        if (match) Object.assign(match, row);
        else table.push(row);
        return true;
    });
    function entity(name: string, user: UserInfo) {
        const row: Row = { ID: '' };
        return Object.assign(row, {
            NewRecord: () => { row.ID = '30000000-0000-4000-8000-' + String(++serial).padStart(12, '0'); },
            Load: async (id: string) => {
                const found = rows[name]?.find(record => UUIDsEqual(record.ID, id));
                if (found) Object.assign(row, found);
                return !!found;
            },
            Validate: () => ({ Success: true }),
            Save: async () => {
                if (name === 'MJ: AI Prompts') row.TemplateID ??= templateID;
                return save(name, user, JSON.parse(JSON.stringify(row)));
            },
        });
    }
    function query({ EntityName }: RunViewParams, user: UserInfo) {
        expect(user).toBe(caller);
        const table = EntityName === 'MJ: Template Contents' ? 'MJ: AI Prompts' : EntityName;
        // The only AI Agents collection read here is for child agents.
        const Results = table === 'MJ: AI Agents' ? [] : rows[table] ?? [];
        return { Success: true, Results: structuredClone(Results) };
    }
    const provider = Object.assign({} as IMetadataProvider, {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: async () => ({ Commit: commit, Rollback: rollback }),
        GetEntityObject: async (name: string, user: UserInfo) => entity(name, user),
        RunView: async (params: RunViewParams, user: UserInfo) => query(params, user),
        RunViews: async (params: RunViewParams[], user: UserInfo) => params.map(p => query(p, user)),
    });
    return { provider, rows, rollback, commit, save };
}

function flow(step: Partial<AgentStep> = {}): AgentSpec {
    return {
        ID: '', Name: 'Check expenses', TypeID: FLOW_AGENT_TYPE_ID, StartingPayloadValidationMode: 'Fail',
        Steps: [{ ID: 'review', Name: 'Review', StepType: 'Prompt', StartingStep: true, PromptText: 'Review this claim.', ...step }],
    };
}

describe('Workflow step-owned prompts', () => {
    it.each([false, true])('reopens inline instructions and updates the same row on republication (loop: %s)', async loop => {
        const db = database();
        const spec = flow(loop ? {
            StepType: 'ForEach', LoopBodyType: 'Prompt', Configuration: { collectionPath: 'payload.claims' }
        } : {});
        spec.Steps![0].PromptName = 'Review guidance';
        spec.Steps![0].PromptDescription = 'For claims staff.';
        const sync = new AgentSpecSync(spec, caller, db.provider);
        const first = await sync.SaveToDatabaseOrThrow(publication);
        const promptID = db.rows['MJ: AI Prompts'][0].ID;
        const reload = async () => AgentSpecToWorkflowDraft((await AgentSpecSync.LoadFromDatabase(
            first.agentId, caller, false, db.provider
        )).Spec);
        const live = await reload();
        const draft = structuredClone(live);
        const step = Object.values(draft.StepsByID)[0];
        expect(step).toMatchObject({ OwnedPromptID: promptID, PromptText: 'Review this claim.' });
        expect(step.PromptID).toBeUndefined();
        expect(JSON.stringify(draft)).not.toContain('workflowOwnedPrompt');
        step.PromptText = 'Flag duplicates.';
        const { Spec } = WorkflowDraftToAgentSpec(draft, { ServerBaseline: live, StrictForPublish: true });
        const edit = new AgentSpecSync(Spec, caller, db.provider);
        edit.MarkLoaded();
        const second = await edit.SaveToDatabaseOrThrow(publication);
        expect(second.mutations).toContainEqual(expect.objectContaining({ Entity: 'MJ: AI Prompts', Operation: 'Update', ID: promptID }));
        expect(db.rows['MJ: AI Prompts']).toHaveLength(1);
        expect(db.rows['MJ: AI Prompts'][0]).toMatchObject({ Name: 'Review guidance', Description: 'For claims staff.' });
        expect(db.rows['MJ: AI Agents'][0].OwnerUserID).toBe(caller.ID);
        expect(db.rows['MJ: AI Agent Steps'][0].PromptID).toBe(promptID);
        expect(Object.values((await reload()).StepsByID)[0]).toMatchObject({ PromptText: 'Flag duplicates.', OwnedPromptID: promptID });
        expect(db.commit).toHaveBeenCalledTimes(2);
        expect(db.rollback).not.toHaveBeenCalled();
    });

    it.each(['cloned workflow', 'copied step', 'different agent', 'form-edited PromptID'])(
        'loads a %s as a shared reference and discards stale ownership on save', async change => {
            const db = database();
            const spec = flow({ StepType: 'ForEach', LoopBodyType: 'Prompt', Configuration: { collectionPath: 'payload.claims' } });
            await new AgentSpecSync(spec, caller, db.provider).SaveToDatabaseOrThrow(publication);
            const sourcePrompt = structuredClone(db.rows['MJ: AI Prompts'][0]);
            const agent = db.rows['MJ: AI Agents'][0];
            const row = db.rows['MJ: AI Agent Steps'][0];
            // A deep clone copies the JSON marker verbatim while assigning new row identities.
            if (change === 'cloned workflow' || change === 'different agent') {
                agent.ID = foreignID;
                row.AgentID = agent.ID;
            }
            if (change === 'cloned workflow' || change === 'copied step') row.ID = '20000000-0000-4000-8000-000000000005';
            if (change === 'form-edited PromptID') row.PromptID = foreignID;
            const expectedPrompt = row.PromptID;
            const loaded = await AgentSpecSync.LoadFromDatabase(agent.ID, caller, false, db.provider);
            const step = loaded.Spec.Steps![0];
            expect(step.PromptID).toBe(expectedPrompt);
            expect(step.PromptText).toBeUndefined();
            expect(step.OwnedPromptID).toBeUndefined();
            expect(JSON.parse(String(step.Configuration))).toEqual({ collectionPath: 'payload.claims' });
            expect(row.Configuration).toContain('workflowOwnedPrompt');
            const live = AgentSpecToWorkflowDraft(loaded.Spec);
            const { Spec } = WorkflowDraftToAgentSpec(live, { ServerBaseline: live, StrictForPublish: true });
            const edit = new AgentSpecSync(Spec, caller, db.provider);
            edit.MarkLoaded();
            const result = await edit.SaveToDatabaseOrThrow(publication);
            expect(result.mutations.some(mutation => mutation.Entity === 'MJ: AI Prompts')).toBe(false);
            expect(db.rows['MJ: AI Prompts']).toEqual([sourcePrompt]);
            expect(row.PromptID).toBe(expectedPrompt);
            expect(JSON.parse(String(row.Configuration))).toEqual({ collectionPath: 'payload.claims' });
        }
    );

    it('never grants a draft write access to a referenced shared prompt or accepts a fabricated ownership marker', async () => {
        const db = database();
        const sync = new AgentSpecSync(flow({ PromptID: foreignID, PromptText: undefined }), caller, db.provider);
        const first = await sync.SaveToDatabaseOrThrow(publication);
        const loaded = await AgentSpecSync.LoadFromDatabase(first.agentId, caller, false, db.provider);
        const live = AgentSpecToWorkflowDraft(loaded.Spec);
        const forged = structuredClone(live);
        const step = Object.values(forged.StepsByID)[0];
        expect(step.PromptID).toBe(foreignID);
        expect(step.OwnedPromptID).toBeUndefined();
        delete step.PromptID;
        step.OwnedPromptID = foreignID;
        step.PromptText = 'Replace a shared prompt.';
        const options = { StrictForPublish: true, ServerBaseline: live };
        expect(() => WorkflowDraftToAgentSpec(forged, options)).toThrow(/does not belong/);
        const edit = new AgentSpecSync(WorkflowDraftToAgentSpec(forged).Spec, caller, db.provider);
        edit.MarkLoaded();
        await expect(edit.SaveToDatabaseOrThrow(publication)).rejects.toThrow(/does not belong/);
        delete step.OwnedPromptID;
        step.Configuration = { workflowOwnedPrompt: { PromptID: foreignID, TemplateID: templateID } };
        expect(() => WorkflowDraftToAgentSpec(forged, options)).toThrow(/ownership/);
        expect(db.rows['MJ: AI Prompts']).toBeUndefined();
        expect(db.rollback).toHaveBeenCalledOnce();
    });

    it.each(['step', 'path', 'action', 'endpoint'])('rejects cross-workflow %s identities before the first write', async kind => {
        const db = database();
        const spec = flow();
        if (kind === 'step') spec.Steps![0].ID = foreignID;
        if (kind === 'path' || kind === 'endpoint') spec.Paths = [{
            ID: kind === 'path' ? foreignID : 'path', OriginStepID: 'review',
            DestinationStepID: kind === 'path' ? 'review' : foreignID, Priority: 1
        }];
        if (kind === 'action') spec.Actions = [{ AgentActionID: foreignID, ActionID: foreignID, Status: 'Active' }];
        const sync = new AgentSpecSync(spec, caller, db.provider);
        await expect(sync.SaveToDatabaseOrThrow(publication)).rejects.toThrow(/does not belong/);
        expect(db.save).not.toHaveBeenCalled();
        expect(db.rollback).toHaveBeenCalledOnce();
    });
});
