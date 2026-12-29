import { describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, type UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { WorkflowPreparePublishOutput, AgentSpec } from '@memberjunction/ai-core-plus';
import { CollectWorkflowActionIDs } from '../operations/workflow-live-state';
import { CheckWorkflowApproval } from '../operations/WorkflowDraftOperations';
import { WorkflowContentHash, WorkflowDraftStore } from '../operations/workflow-draft-store';
import { UUIDSet } from '@memberjunction/global';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { RebaseWorkflowDraft } from '../operations/workflow-rebase';

const id = 'df286018-0db9-4dc7-97b3-17b2eee541c1';
const other = '428af543-8be9-4cb0-8fb6-0411f2fc2181';
const action = '94ba8965-ea81-49af-a473-c5623afea973';
const approval: WorkflowPreparePublishOutput = {
    ArtifactID: id,
    ArtifactVersionID: other,
    ContentHash: WorkflowContentHash('ICF'),
    LiveFingerprint: null,
    CanPublish: true,
    Diff: [],
    Drift: [],
    Diagnostics: [],
};

describe('workflow publication boundaries', () => {
    it('keeps draft edits but refreshes read-only references on a stale rebase', () => {
        const baseline = CreateWorkflowDraft({ Name: 'Baseline' });
        baseline.Base.LiveFingerprint = 'pinned';
        const draft = CreateWorkflowDraft({ Name: 'Local edit' });
        draft.Base.LiveFingerprint = 'old';
        draft.SubAgentsByID.old = { Type: 'child', SubAgent: { ID: other } };
        draft.PromptsByID.old = { PromptID: id };
        const live = CreateWorkflowDraft({ Name: 'Live edit' });
        live.Base.LiveFingerprint = 'current';
        live.SubAgentsByID.current = { Type: 'related', SubAgent: { ID: id } };
        live.PromptsByID.current = { PromptID: other };
        const { Draft } = RebaseWorkflowDraft(baseline, draft, live, 'keep-draft');
        expect(Draft.Agent.Name).toBe('Local edit');
        expect(Draft.SubAgentsByID).toEqual(live.SubAgentsByID);
        expect(Draft.PromptsByID).toEqual(live.PromptsByID);
        expect(Draft.Base).toEqual(live.Base);
    });
    it('compares every part of the approval with the authoritative version', () => {
        expect(() => CheckWorkflowApproval(approval, approval)).not.toThrow();
        for (const change of [
            { ArtifactID: other },
            { ContentHash: 'forged' },
            { ArtifactVersionID: id },
            { LiveFingerprint: 'stale' },
        ]) {
            expect(() => CheckWorkflowApproval({ ...approval, ...change }, approval)).toThrow(/changed/);
        }
        expect(() => CheckWorkflowApproval(approval, { ...approval, CanPublish: false })).toThrow();
    });
    it.each(['While', 'ForEach'] as const)('requires every %s body, bound action and compensation', (StepType) => {
        const spec: AgentSpec = {
            ID: id,
            Name: 'ICF',
            StartingPayloadValidationMode: 'Fail',
            Steps: [
                {
                    StepType,
                    ID: 'step',
                    StartingStep: true,
                    Name: 'Cup',
                    ActionID: action,
                    LoopBodyType: 'Action',
                    Configuration: JSON.stringify({ steps: [{ name: 'Score' }], compensation: { compensationActionId: id } }),
                },
            ],
        };
        expect(() => CollectWorkflowActionIDs(spec, [])).toThrow('Score'.toLowerCase());
        const ids = new UUIDSet(CollectWorkflowActionIDs(spec, [{ Name: 'Score', ID: other }]));
        expect(ids.Size).toBe(3);
        for (const key of [id, other, action]) expect(ids.Has(key)).toBe(true);
    });
    it.each(['postgresql', 'sqlserver'])('locks on %s inside the same transaction and rolls back a pin failure', async (platform) => {
        const events: string[] = [];
        const user = { ID: id } as UserInfo;
        const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype, {
            SupportsEntityTransactions: { value: true },
            PlatformKey: { value: platform },
            BeginEntityTransaction: {
                value: async () => {
                    events.push('begin');
                    return { Commit: async () => events.push('commit'), Rollback: async () => events.push('rollback') };
                },
            },
            BuildParameterPlaceholder: { value: () => (platform === 'postgresql' ? '$1' : '@p0') },
            ExecuteSQL: {
                value: async (sql: string, params: string[], options: object, actor: UserInfo) => {
                    expect(actor).toBe(user);
                    if (sql.includes('SET LOCAL') || sql.includes("set_config('lock_timeout'")) return [];
                    expect(sql).toContain(platform === 'postgresql' ? 'pg_advisory_xact_lock' : 'sp_getapplock');
                    expect(params).toEqual(['mj_workflow_draft_' + id]);
                    events.push('lock');
                    return [{ LockResult: 0 }];
                },
            },
        });
        const store = new WorkflowDraftStore(provider, user);
        await expect(
            store.Locked(id.toUpperCase(), async () => {
                events.push('save');
                throw new Error('Pin failed');
            })
        ).rejects.toThrow('Pin failed');
        expect(events).toEqual(['begin', 'lock', 'save', 'rollback']);
        await store.Locked(id, async () => events.push('pin'));
        expect(events.slice(-4)).toEqual(['begin', 'lock', 'pin', 'commit']);
    });
    it('rejects unauthenticated work and refuses the in-process lock fallback', async () => {
        const provider = {} as IMetadataProvider;
        expect(() => new WorkflowDraftStore(provider, undefined)).toThrow(/authenticated/);
        const store = new WorkflowDraftStore(provider, { ID: id } as UserInfo);
        const work = vi.fn();
        await expect(store.Locked(id, work)).rejects.toThrow(/transactional/);
        expect(work).not.toHaveBeenCalled();
    });
});
