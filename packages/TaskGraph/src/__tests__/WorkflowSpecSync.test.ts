/**
 * Tests for `WorkflowSpecSync` — persisting a workflow by reconciling substrates that already exist.
 *
 * The behavior worth defending is the **guard order**. A workflow that fails validation, or that has
 * no agent writer, must write *nothing* — a partially-persisted workflow is worse than a refused one,
 * because a schedule pointing at an agent that was never created is a job that fires forever and
 * does nothing, with no error anyone sees.
 *
 * The substrate reconciliation itself needs a live provider, so it is covered by the integration
 * tier. What is unit-testable is everything that decides *whether* to touch a substrate at all.
 */
import { describe, it, expect, vi } from 'vitest';
import { WorkflowSpecSync, RUN_WORKFLOW_JOB_TYPE, WORKFLOW_OWNER_KEY, EXECUTE_AGENT_ACTION, GroupEntityEventTriggers, type WorkflowAgentWriter } from '../WorkflowSpecSync';
import { ValidateSafeTriggerFilter, ValidateWorkflowSpec, type WorkflowEntityEventTrigger, type WorkflowSpec } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';

const spec = (over: Partial<WorkflowSpec> = {}): WorkflowSpec => ({
    name: 'Weekly digest',
    status: 'Draft',
    graph: {
        workflowName: 'Weekly digest',
        tasks: [{ tempId: 'a', name: 'Summarize', description: 's', kind: 'Agent' as const, configuration: { agentName: 'ICF Review' }, dependsOn: [] }],
    },
    triggers: [{ type: 'OnDemand' }],
    ...over,
});

const context = () => ({
    ContextUser: { ID: 'user-1' } as UserInfo,
    Provider: {} as IMetadataProvider,
});

/** A writer that records whether it was asked to do anything. */
function writerSpy(agentID = 'agent-1'): WorkflowAgentWriter & { calls: number } {
    const w = {
        calls: 0,
        async PersistFlowAgent() {
            w.calls++;
            return agentID;
        },
    };
    return w;
}

describe('WorkflowSpecSync.Persist — guards run before anything is written', () => {
    it.each([
        'process.env', 'globalThis', "({}).constructor.constructor('return process')()",
        '(() => true)()', 'ActionFilterContext.params.ContextUser',
    ])('refuses %s before the agent write, with or without a schedule writer', async filter => {
        const workflow = spec({ triggers: [{ type: 'EntityEvent', entityName: 'Invoices', invocationType: 'Update', filter }] });
        const writer = writerSpy();
        const sync = new WorkflowSpecSync(writer);
        expect(ValidateWorkflowSpec(workflow).Errors).toContainEqual(expect.objectContaining({ Code: 'InvalidFilter' }));
        expect(ValidateSafeTriggerFilter(filter).Valid).toBe(false);
        expect((await sync.Persist(workflow, context())).ErrorMessage).toContain('InvalidFilter');
        await expect(sync.Persist(workflow, context(), {
            ThrowOnReconcileError: true, TriggerWriter: { ID: 'system' } as UserInfo,
        })).rejects.toThrow('InvalidFilter');
        expect(writer.calls).toBe(0);
    });

    it('refuses an invalid workflow WITHOUT calling the agent writer', () => {
        // The order matters: persisting the agent first and validating after would leave an orphan
        // agent behind every rejected save.
        const writer = writerSpy();
        return new WorkflowSpecSync(writer).Persist(spec({ name: '' }), context()).then((r) => {
            expect(r.Success).toBe(false);
            expect(writer.calls).toBe(0);
        });
    });

    it('names every validation problem in the error, not just the first', async () => {
        const r = await new WorkflowSpecSync(writerSpy()).Persist(
            spec({ name: '', triggers: [{ type: 'Schedule', cron: '' }] }),
            context(),
        );
        expect(r.ErrorMessage).toContain('MissingName');
        expect(r.ErrorMessage).toContain('MissingCron');
    });

    it('rejects a workflow whose GRAPH is invalid — the graph check is delegated, not skipped', async () => {
        const bad = spec({
            graph: {
                workflowName: 'W',
                tasks: [{ tempId: 'a', name: 'A', description: 'a', kind: 'Agent' as const, configuration: { agentName: 'ICF Review' }, dependsOn: ['ghost'] }],
            },
        });
        const r = await new WorkflowSpecSync(writerSpy()).Persist(bad, context());
        expect(r.Success).toBe(false);
        expect(r.ErrorMessage).toContain('UnknownDependency');
    });

    it('fails honestly when no agent writer is registered, rather than half-saving', async () => {
        // A schedule pointing at an agent that was never created is a job that fires forever and does
        // nothing, with no error anyone sees.
        const r = await new WorkflowSpecSync(null).Persist(spec(), context());
        expect(r.Success).toBe(false);
        expect(r.ErrorMessage).toMatch(/agent writer/i);
        expect(r.ScheduledJobIDs).toEqual([]);
    });

    it('reports a thrown agent write as a failed save, not an exception', async () => {
        const writer: WorkflowAgentWriter = {
            async PersistFlowAgent() { throw new Error('agent save exploded'); },
        };
        const r = await new WorkflowSpecSync(writer).Persist(spec(), context());
        expect(r.Success).toBe(false);
        expect(r.ErrorMessage).toContain('agent save exploded');
    });

    it('persists the agent BEFORE reconciling triggers', async () => {
        // A Scheduled Job needs the agent's ID to point at. Reversing the order would produce a job
        // referencing an agent that does not exist yet.
        const order: string[] = [];
        const writer: WorkflowAgentWriter = {
            async PersistFlowAgent() { order.push('agent'); return 'agent-1'; },
        };
        const sync = new WorkflowSpecSync(writer);
        // Reconciliation needs a live provider; stub it out and record that it ran second.
        vi.spyOn(sync as unknown as { reconcileTriggers: () => Promise<unknown> }, 'reconcileTriggers')
            .mockImplementation(async () => { order.push('triggers'); return { ScheduledJobIDs: [], Unreconciled: [] }; });

        await sync.Persist(spec(), context());
        expect(order).toEqual(['agent', 'triggers']);
    });

    it('returns the agent ID as the workflow handle', async () => {
        const sync = new WorkflowSpecSync(writerSpy('agent-42'));
        vi.spyOn(sync as unknown as { reconcileTriggers: () => Promise<unknown> }, 'reconcileTriggers')
            .mockResolvedValue({ ScheduledJobIDs: [], Unreconciled: [] });

        const r = await sync.Persist(spec(), context());
        expect(r.Success).toBe(true);
        expect(r.AgentID).toBe('agent-42');
    });

    it('SURFACES a trigger that failed to bind rather than dropping it', async () => {
        // "Run this when an invoice changes" silently doing nothing is the failure a user cannot
        // debug from the UI, so a binding failure is reported on the result rather than swallowed.
        const sync = new WorkflowSpecSync(writerSpy());
        vi.spyOn(sync as unknown as { reconcileTriggers: () => Promise<unknown> }, 'reconcileTriggers')
            .mockResolvedValue({ ScheduledJobIDs: [], Unreconciled: ['EntityEvent on Invoices: entity "Invoices" not found in metadata'] });

        const r = await sync.Persist(
            spec({ triggers: [{ type: 'EntityEvent', entityName: 'Invoices', invocationType: 'Update' }] }),
            context(),
        );
        expect(r.Success).toBe(true);
        expect(r.Unreconciled[0]).toContain('Invoices');
    });
});

describe('reconciliation contract', () => {
    it('names the seeded job type it reconciles against', () => {
        // A rename here silently orphans every workflow's schedule, so it is pinned.
        expect(RUN_WORKFLOW_JOB_TYPE).toBe('Agent');
    });

    it('dispatches entity-change triggers through the existing Execute Agent action', () => {
        // Entity-action INVOCATION was already fully wired — the save pipeline fires validate,
        // before/after save and before/after delete through HandleEntityActions. What was missing
        // was the binding row, not the machinery, so this reuses the action written for exactly
        // this purpose rather than adding another.
        expect(EXECUTE_AGENT_ACTION).toBe('Execute Agent');
    });

    it('marks owned rows by agent ID, so ownership survives a workflow rename', () => {
        // Matching on name would orphan the old schedule and leave two firing.
        expect(WORKFLOW_OWNER_KEY).toBe('WorkflowAgentID');
    });
});

describe('record-change triggers follow the workflow (gap 5)', () => {
    type Internals = {
        reconcileEntityEvent: (group: unknown, agentID: string, status: string) => Promise<string>;
        disableUnwantedBindings: (agentID: string, keep: string[]) => Promise<void>;
        resolveJobTypeID: () => Promise<string>;
        findOwnedJobs: () => Promise<unknown[]>;
    };

    function stubbed(sync: WorkflowSpecSync) {
        const internals = sync as unknown as Internals;
        const reconcile = vi.spyOn(internals, 'reconcileEntityEvent').mockResolvedValue('binding-1');
        const disable = vi.spyOn(internals, 'disableUnwantedBindings').mockResolvedValue();
        vi.spyOn(internals, 'resolveJobTypeID').mockResolvedValue('type-1');
        vi.spyOn(internals, 'findOwnedJobs').mockResolvedValue([]);
        return { reconcile, disable };
    }

    const invoiceTrigger: WorkflowEntityEventTrigger = { type: 'EntityEvent', entityName: 'Invoices', invocationType: 'Update' };

    it('binds a DRAFT workflow\'s trigger Disabled, so it does not fire before the workflow is ready', async () => {
        const sync = new WorkflowSpecSync(writerSpy());
        const { reconcile } = stubbed(sync);
        await sync.Persist(spec({ status: 'Draft', triggers: [invoiceTrigger] }), context());
        expect(reconcile.mock.calls[0][2]).toBe('Disabled');
    });

    it('binds a PAUSED workflow\'s trigger Disabled', async () => {
        const sync = new WorkflowSpecSync(writerSpy());
        const { reconcile } = stubbed(sync);
        await sync.Persist(spec({ status: 'Paused', triggers: [invoiceTrigger] }), context());
        expect(reconcile.mock.calls[0][2]).toBe('Disabled');
    });

    it('binds an ACTIVE workflow\'s trigger Active', async () => {
        const sync = new WorkflowSpecSync(writerSpy());
        const { reconcile } = stubbed(sync);
        await sync.Persist(spec({ status: 'Active', triggers: [invoiceTrigger] }), context());
        expect(reconcile.mock.calls[0][2]).toBe('Active');
    });

    it('disables every owned binding the spec no longer names, keeping the ones it does', async () => {
        const sync = new WorkflowSpecSync(writerSpy('agent-7'));
        const { disable } = stubbed(sync);
        await sync.Persist(spec({ status: 'Active', triggers: [invoiceTrigger] }), context());
        expect(disable).toHaveBeenCalledWith('agent-7', ['binding-1'], expect.anything());
    });

    it('disables ALL owned bindings when the last record-change trigger is removed', async () => {
        const sync = new WorkflowSpecSync(writerSpy('agent-7'));
        const { reconcile, disable } = stubbed(sync);
        await sync.Persist(spec({ status: 'Active', triggers: [{ type: 'OnDemand' }] }), context());
        expect(reconcile).not.toHaveBeenCalled();
        expect(disable).toHaveBeenCalledWith('agent-7', [], expect.anything());
    });

    it('reports a failure to disable removed bindings rather than dropping it', async () => {
        const sync = new WorkflowSpecSync(writerSpy());
        const { disable } = stubbed(sync);
        disable.mockRejectedValue(new Error('db down'));
        const r = await sync.Persist(spec({ status: 'Active', triggers: [invoiceTrigger] }), context());
        expect(r.Unreconciled.some((u) => u.includes('db down'))).toBe(true);
    });
});

describe('GroupEntityEventTriggers', () => {
    const t = (over: Partial<WorkflowEntityEventTrigger>): WorkflowEntityEventTrigger => ({
        type: 'EntityEvent', entityName: 'Invoices', invocationType: 'Update', ...over,
    });

    it('puts two change types on one entity and scope onto ONE binding', () => {
        const groups = GroupEntityEventTriggers([t({ invocationType: 'Create' }), t({ invocationType: 'Update' })]);
        expect(groups).toHaveLength(1);
        expect(groups[0].Triggers.map((x) => x.invocationType)).toEqual(['Create', 'Update']);
    });

    it('keeps different entities and different scopes apart', () => {
        const groups = GroupEntityEventTriggers([
            t({}),
            t({ entityName: 'Orders' }),
            t({ scopeEntityName: 'Invoices', scopeRecordID: 'abc' }),
        ]);
        expect(groups).toHaveLength(3);
    });

    it('reports a second trigger whose filter would overwrite the first, instead of losing it silently', () => {
        const groups = GroupEntityEventTriggers([
            t({ invocationType: 'Create', filter: "NewValues.Status === 'Open'" }),
            t({ invocationType: 'Update', filter: "DidFieldChangeToValue('Status', 'Paid')" }),
        ]);
        expect(groups).toHaveLength(1);
        expect(groups[0].Triggers).toHaveLength(1);
        expect(groups[0].Conflicts).toHaveLength(1);
        expect(groups[0].Conflicts[0]).toContain('one binding can carry only one filter');
    });
});

describe('workflow save outcomes', () => {
    const scheduled = (notifications?: WorkflowSpec['notifications']) => spec({
        triggers: [{ type: 'Schedule', cron: '0 9 * * *' }], notifications,
    });

    function scheduler(existing = false) {
        const ctx = context();
        const job = {
            ID: 'job', Status: 'Active', NotifyViaEmail: true, CronExpression: '0 9 * * *',
            Configuration: JSON.stringify({ WorkflowAgentID: 'agent-1' }),
            LatestResult: { CompleteMessage: 'ICF schedule rejected' },
            NewRecord: vi.fn(), Save: vi.fn(async () => true),
        };
        const Commit = vi.fn(), Rollback = vi.fn();
        Object.assign(ctx.Provider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({ Commit, Rollback, IsNested: false }),
            GetEntityObject: async () => job,
            RunView: async (params: RunViewParams, user: UserInfo) => {
                expect(user).toBe(ctx.ContextUser);
                const Results = params.EntityName === 'MJ: Scheduled Job Types' ? [{ ID: 'agent-job' }]
                    : params.EntityName === 'MJ: Scheduled Jobs' && existing ? [job] : [];
                return { Success: true, Results };
            },
        });
        return { ctx, job, Commit, Rollback };
    }

    it('sets and clears scheduler delivery and retains the requested policy', async () => {
        const { ctx, job } = scheduler(true);
        const sync = new WorkflowSpecSync(writerSpy());
        const notifications = { condition: 'Always' as const, recipients: [ctx.ContextUser.ID] };
        const result = await sync.Persist(scheduled(notifications), ctx, { ThrowOnReconcileError: true });
        expect(result.Unreconciled).toEqual([]);
        expect(JSON.parse(job.Configuration).Notifications).toEqual(notifications);
        expect(job).toMatchObject({ NotifyViaInApp: true, NotifyViaEmail: false, NotifyUserID: ctx.ContextUser.ID, NotifyOnFailure: true, NotifyOnSuccess: true });
        await sync.Persist(scheduled({ condition: 'OnFailure', recipients: [] }), ctx);
        expect(job).toMatchObject({ NotifyUserID: null, NotifyOnFailure: true, NotifyOnSuccess: false });
        await sync.Persist(scheduled(), ctx);
        expect(job).toMatchObject({ NotifyViaInApp: false, NotifyUserID: null, NotifyOnFailure: false, NotifyOnSuccess: false });
    });

    it('reports unsupported delivery without notifying the wrong recipient', async () => {
        const { ctx, job } = scheduler();
        const result = await new WorkflowSpecSync(writerSpy()).Persist(scheduled({
            condition: 'OnChange', recipients: ['icf-1', 'icf-2'],
        }), ctx);
        expect(result.Unreconciled.join(' ')).toMatch(/OnChange.*single/);
        expect(job).toMatchObject({ NotifyViaInApp: false, NotifyUserID: null });
    });

    it('distinguishes removal from pausing and clears the removal marker on reactivation', async () => {
        const { ctx, job } = scheduler(true);
        job.Status = 'Disabled';
        const sync = new WorkflowSpecSync(writerSpy());
        await sync.Persist(spec(), ctx, { ThrowOnReconcileError: true });
        expect(JSON.parse(job.Configuration)).toMatchObject({ WorkflowAgentID: 'agent-1', Removed: true });
        await sync.Persist(scheduled(), ctx, { ThrowOnReconcileError: true });
        expect(JSON.parse(job.Configuration).Removed).toBeUndefined();
    });

    it('rolls back strict saves when a removed job cannot be disabled', async () => {
        const { ctx, job, Commit, Rollback } = scheduler(true);
        job.Save.mockResolvedValue(false);
        const sync = new WorkflowSpecSync(writerSpy());
        await expect(sync.Persist(spec(), ctx, { ThrowOnReconcileError: true })).rejects.toThrow('ICF schedule rejected');
        expect(Rollback).toHaveBeenCalledOnce();
        expect(Commit).not.toHaveBeenCalled();
    });

    it('rolls back an unreconciled event when binding discovery fails', async () => {
        const { ctx, Commit, Rollback } = scheduler();
        const failure = 'ICF bindings unavailable';
        Object.assign(ctx.Provider, {
            RunView: async (params: RunViewParams) => ({
                Success: params.EntityName !== 'MJ: Entity Action Params', ErrorMessage: failure,
                Results: params.EntityName === 'MJ: Scheduled Job Types' ? [{ ID: 'agent-job' }] : [],
            }),
        });
        await expect(new WorkflowSpecSync(writerSpy()).Persist(spec(), { ...ctx, ThrowOnReconcileError: true }))
            .rejects.toThrow(failure);
        expect(Rollback).toHaveBeenCalledOnce();
        expect(Commit).not.toHaveBeenCalled();
    });

    it('refuses a strict save before writing when no transaction is available', async () => {
        const writer = writerSpy();
        await expect(new WorkflowSpecSync(writer).Persist(spec(), context(), { ThrowOnReconcileError: true })).rejects.toThrow(/transaction/);
        expect(writer.calls).toBe(0);
    });

    it('returns conversion losses to draft callers and rolls back in strict mode', async () => {
        const { ctx, Commit, Rollback } = scheduler();
        const loss = { Kind: 'Continuation' as const, Detail: 'ICF continuation cannot be saved' };
        const sync = new WorkflowSpecSync({ PersistFlowAgent: async () => ({ AgentID: 'agent-1', Losses: [loss] }) });
        expect((await sync.Persist(spec(), ctx)).Losses).toEqual([loss]);
        await expect(sync.Persist(spec(), ctx, { ThrowOnReconcileError: true })).rejects.toThrow(loss.Detail);
        expect(Commit).toHaveBeenCalledOnce();
        expect(Rollback).toHaveBeenCalledOnce();
    });
});
