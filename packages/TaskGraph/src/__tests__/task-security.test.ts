import { describe, it, expect } from 'vitest';
import { UserInfo, UserRoleInfo, type IMetadataProvider, type TenantContext } from '@memberjunction/core';
import { SerializeTaskSecurityEnvelope, TASK_SECURITY_ENVELOPE_VERSION, type TaskSecurityEnvelope } from '@memberjunction/ai-core-plus';
import {
    CloneUserWithTenantContext,
    ComputeNodeInputTaint,
    EnvelopeConstrains,
    EnvelopeWithCallerAPIKeyScope,
    EnvelopeWithCallerTenantContext,
    ExecutionUserForEnvelope,
    HumanReviewClearsTaint,
    RecordedOutputTaint,
    ResolveStoredNodeSecurity,
    UpstreamCarriesTaint,
    WithInputTaint,
    type UpstreamTaskTaintFields,
} from '../task-security';

const provider = {} as IMetadataProvider;

function upstream(fields: Partial<UpstreamTaskTaintFields>): UpstreamTaskTaintFields {
    return { ID: 'aaaaaaaa-0000-4000-8000-000000000099', StepType: 'Action', UserID: null, Status: 'Complete', Configuration: null, ...fields };
}

/** A prerequisite lookup: each task ID to the rows it depends on. */
function lookup(prereqs: Record<string, UpstreamTaskTaintFields[]>): (id: string) => UpstreamTaskTaintFields[] | undefined {
    return (id) => prereqs[id];
}

const ranTainted = JSON.stringify({ runtime: { isOutputTainted: true } });
const ranClean = JSON.stringify({ runtime: { isOutputTainted: false } });
/** The graph's submitter: the user its work runs as, and the assignee of its Human steps. */
const RUN_USER = 'aaaaaaaa-0000-4000-8000-0000000000a1';
/** Another Human step assignee. */
const REVIEWER = 'aaaaaaaa-0000-4000-8000-0000000000b2';
const completedBy = (userID: string): string => JSON.stringify({ runtime: { completedByUserID: userID } });
/** A Human step its assignee completed. */
const reviewed = (fields: Partial<UpstreamTaskTaintFields> = {}): UpstreamTaskTaintFields =>
    upstream({ StepType: 'Human', UserID: REVIEWER, Configuration: completedBy(REVIEWER), ...fields });

describe('CloneUserWithTenantContext', () => {
    it('stamps the clone, keeps identity and roles, and leaves the shared user untouched', () => {
        const shared = new UserInfo(provider, {
            ID: '00000000-0000-4000-8000-000000000001',
            Name: 'Shared',
            Email: 'shared@example.com',
            IsActive: true,
            UserRoles: [new UserRoleInfo({ UserID: '00000000-0000-4000-8000-000000000001', RoleID: 'R1', Role: 'Admin' })],
        });
        const clone = CloneUserWithTenantContext(shared, { TenantID: 'org-A', Source: 'header' }, provider);

        expect(clone).not.toBe(shared);
        expect(clone.ID).toBe(shared.ID);
        expect(clone.Email).toBe('shared@example.com');
        expect(clone.UserRoles.map((r) => r.Role)).toEqual(['Admin']);
        expect(clone.TenantContext).toEqual({ TenantID: 'org-A', Source: 'header' });
        expect(shared.TenantContext).toBeUndefined();
    });
});

describe('HumanReviewClearsTaint', () => {
    it('clears taint when the assignee completed the step', () => {
        expect(HumanReviewClearsTaint(reviewed())).toBe(true);
    });

    it('does not when someone other than the assignee completed it', () => {
        expect(HumanReviewClearsTaint(reviewed({ Configuration: completedBy('aaaaaaaa-0000-4000-8000-0000000000c3') }))).toBe(false);
    });

    it("clears taint when the assignee is the graph's submitter, as in every real graph", () => {
        expect(HumanReviewClearsTaint(reviewed({ UserID: RUN_USER, Configuration: completedBy(RUN_USER) }))).toBe(true);
    });

    it('does not when nobody is recorded as completing it (the row was edited to Complete without the server stamp)', () => {
        expect(HumanReviewClearsTaint(reviewed({ Configuration: null }))).toBe(false);
        expect(HumanReviewClearsTaint(reviewed({ Configuration: ranClean }))).toBe(false);
    });

    it("counts only StepType 'Human': not a row with a null StepType and a UserID, and not one that is not Complete", () => {
        expect(HumanReviewClearsTaint(reviewed({ StepType: null }))).toBe(false);
        expect(HumanReviewClearsTaint(reviewed({ Status: 'In Progress' }))).toBe(false);
    });
});

describe('UpstreamCarriesTaint', () => {
    it('never carries taint through a Human step its assignee completed', () => {
        expect(UpstreamCarriesTaint(reviewed(), true)).toBe(false);
    });

    it('carries it through a Human step anyone other than its assignee completed', () => {
        expect(UpstreamCarriesTaint(reviewed({ Configuration: completedBy(RUN_USER) }), true)).toBe(true);
        expect(UpstreamCarriesTaint(upstream({ StepType: null, UserID: REVIEWER, Configuration: completedBy(REVIEWER) }), true)).toBe(true);
    });

    it("carries the graph's taint through a step that never ran", () => {
        expect(UpstreamCarriesTaint(upstream({ Status: 'Skipped' }), true)).toBe(true);
        // A Human step that never completed reviewed nothing.
        expect(UpstreamCarriesTaint(reviewed({ Status: 'Skipped' }), true)).toBe(true);
    });

    it('never reads a step that recorded nothing as clean when what could reach it is unknown', () => {
        expect(UpstreamCarriesTaint(upstream({ Status: 'Skipped' }), false)).toBe(true);
    });

    it('follows a step that ended without recording back to what it depends on, transitively', () => {
        const fetch = upstream({ ID: 'fetch', Configuration: ranTainted });
        const clean = upstream({ ID: 'clean', Configuration: ranClean });
        // A Decision that failed before recording; a Decision that ran records like any step.
        const decision = upstream({ ID: 'decision', StepType: 'Decision', Status: 'Failed' });
        const skipped = upstream({ ID: 'skipped', Status: 'Skipped' });
        const prereqs = lookup({ decision: [fetch], skipped: [decision], 'clean-decision': [clean], root: [] });

        expect(UpstreamCarriesTaint(decision, false, prereqs)).toBe(true);
        expect(UpstreamCarriesTaint(skipped, false, prereqs)).toBe(true);
        expect(UpstreamCarriesTaint(upstream({ ID: 'clean-decision', StepType: 'Decision', Status: 'Failed' }), false, prereqs)).toBe(false);
        expect(UpstreamCarriesTaint(upstream({ ID: 'root', Status: 'Skipped' }), false, prereqs)).toBe(false);
        // A dependency the lookup does not know reads as tainted.
        expect(UpstreamCarriesTaint(upstream({ ID: 'orphan', StepType: 'Decision', Status: 'Failed' }), false, prereqs)).toBe(true);
    });

    it('treats a step Complete with nothing recorded as tainted, whatever ran before it', () => {
        // Completed outside the dispatcher (forced, or saved by code): nobody vouches for its output.
        expect(UpstreamCarriesTaint(upstream({ ID: 'forced' }), false, lookup({ forced: [] }))).toBe(true);
        // A Human step completed by server code before the fetch feeding it ran: the fetch, still Pending and
        // recording nothing, would otherwise read as clean, and so would the answer the step was given.
        const fetchNotRunYet = upstream({ ID: 'fetch', Status: 'Pending' });
        const settledEarly = upstream({ ID: 'approve', StepType: 'Human', UserID: RUN_USER });
        expect(UpstreamCarriesTaint(settledEarly, false, lookup({ approve: [fetchNotRunYet], fetch: [] }))).toBe(true);
        // Its assignee's own review still clears it.
        const reviewedEarly = upstream({ ID: 'approve', StepType: 'Human', UserID: RUN_USER, Configuration: completedBy(RUN_USER) });
        expect(UpstreamCarriesTaint(reviewedEarly, false, lookup({ approve: [fetchNotRunYet], fetch: [] }))).toBe(false);
    });

    it('reads such a step through to what fed it in a graph from before steps recorded taint', () => {
        const fetchClean = upstream({ ID: 'fetch', Configuration: ranClean });
        const forcedEarlier = upstream({ ID: 'step' });
        expect(UpstreamCarriesTaint(forcedEarlier, false, lookup({ step: [fetchClean] }), false)).toBe(false);
        expect(UpstreamCarriesTaint(forcedEarlier, false, lookup({ step: [upstream({ ID: 'fetch', Configuration: ranTainted })] }), false)).toBe(true);
        expect(ComputeNodeInputTaint({ EnvelopeTainted: false, IsCompensation: false, Upstream: [forcedEarlier], UpstreamOf: lookup({ step: [fetchClean] }), RecordsTaint: false })).toBe(false);
        expect(ComputeNodeInputTaint({ EnvelopeTainted: false, IsCompensation: false, Upstream: [forcedEarlier], UpstreamOf: lookup({ step: [fetchClean] }) })).toBe(true);
    });

    it('passes what fed it through a Human step a person other than its assignee completed (a delegated approval)', () => {
        const delegated = upstream({ ID: 'approve', StepType: 'Human', UserID: REVIEWER, Configuration: completedBy(RUN_USER) });
        expect(UpstreamCarriesTaint(delegated, false, lookup({ approve: [upstream({ ID: 'fetch', Configuration: ranClean })] }))).toBe(false);
        expect(UpstreamCarriesTaint(delegated, false, lookup({ approve: [upstream({ ID: 'fetch', Configuration: ranTainted })] }))).toBe(true);
        expect(UpstreamCarriesTaint(delegated, true, lookup({ approve: [] }))).toBe(true);
    });

    it("stops at an assignee's review on the way back, not at anyone else's, and fails closed on a cycle", () => {
        const fetch = upstream({ ID: 'fetch', Configuration: ranTainted });
        const decision = upstream({ ID: 'decision', StepType: 'Decision', Status: 'Skipped' });
        expect(UpstreamCarriesTaint(decision, false, lookup({ decision: [reviewed({ ID: 'review' })], review: [fetch] }))).toBe(false);
        const othersReview = reviewed({ ID: 'review', Configuration: completedBy(RUN_USER) });
        expect(UpstreamCarriesTaint(decision, false, lookup({ decision: [othersReview], review: [fetch] }))).toBe(true);

        const a = upstream({ ID: 'a', Status: 'Skipped' });
        const b = upstream({ ID: 'b', Status: 'Skipped' });
        expect(UpstreamCarriesTaint(a, false, lookup({ a: [b], b: [a] }))).toBe(true);
    });

    it('carries what a step that ran recorded', () => {
        expect(UpstreamCarriesTaint(upstream({ Configuration: ranTainted }), false)).toBe(true);
        expect(UpstreamCarriesTaint(upstream({ Configuration: ranClean }), true)).toBe(false);
    });
});

describe('ComputeNodeInputTaint', () => {
    it("gives a root node the envelope's taint", () => {
        expect(ComputeNodeInputTaint({ EnvelopeTainted: true, IsCompensation: false, Upstream: [] })).toBe(true);
    });

    it('taints a node whose only prerequisite is a Decision fed by tainted output', () => {
        const fetch = upstream({ ID: 'fetch', Configuration: ranTainted });
        const decision = upstream({ ID: 'decision', StepType: 'Decision' });
        expect(ComputeNodeInputTaint({
            EnvelopeTainted: false, IsCompensation: false, Upstream: [decision], UpstreamOf: lookup({ decision: [fetch] }),
        })).toBe(true);
    });

    it('lets a compensation task keep the taint it inherited from its forward task', () => {
        expect(ComputeNodeInputTaint({ EnvelopeTainted: true, IsCompensation: true, Upstream: [upstream({ Configuration: ranClean })] })).toBe(true);
        expect(ComputeNodeInputTaint({ EnvelopeTainted: true, IsCompensation: false, Upstream: [upstream({ Configuration: ranClean })] })).toBe(false);
    });
});

describe('RecordedOutputTaint', () => {
    it('tells "ran clean" from "never recorded"', () => {
        expect(RecordedOutputTaint(ranClean)).toBe(false);
        expect(RecordedOutputTaint(JSON.stringify({ runtime: {} }))).toBeUndefined();
        expect(RecordedOutputTaint('not json')).toBeUndefined();
    });
});

describe('ResolveStoredNodeSecurity / WithInputTaint / EnvelopeConstrains', () => {
    it('refuses an unreadable column on either row', () => {
        expect('Refusal' in ResolveStoredNodeSecurity('{', null)).toBe(true);
        expect('Refusal' in ResolveStoredNodeSecurity(null, '{"Version":3,"IsRunTainted":false}')).toBe(true);
    });

    it('merges the two columns', () => {
        const parent = SerializeTaskSecurityEnvelope({ Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true });
        const resolved = ResolveStoredNodeSecurity(parent, null);
        expect('Envelope' in resolved && resolved.Envelope?.IsRunTainted).toBe(true);
    });

    it('builds a taint-only envelope and treats it as a constraint', () => {
        const env = WithInputTaint(undefined, true);
        expect(env).toEqual({ Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true });
        expect(EnvelopeConstrains(env)).toBe(true);
        expect(WithInputTaint(undefined, false)).toBeUndefined();
        expect(EnvelopeConstrains({ Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false })).toBe(false);
    });
});

describe('EnvelopeWithCallerAPIKeyScope / ExecutionUserForEnvelope — API-key scope across the durable boundary (H7)', () => {
    const BINDING = { EntityID: 'eeeeeeee-0000-4000-8000-000000000001', PermissionType: 'Read' as const, FilterID: 'ffffffff-0000-4000-8000-000000000001' };
    const SCOPE = { RowFilters: [BINDING], ActingContext: { ActingPersonID: 'P1' } };
    const shared = () => new UserInfo(provider, { ID: RUN_USER, Name: 'Shared', Email: 'shared@example.org', IsActive: true });

    it('adds the submitter\'s API-key scope to the envelope, and leaves an unscoped submitter\'s envelope alone', () => {
        const scoped = shared();
        scoped.APIKeyRowFilters = [BINDING];
        scoped.APIKeyActingContext = { ActingPersonID: 'P1' };
        const added = EnvelopeWithCallerAPIKeyScope(undefined, scoped);
        expect('Envelope' in added && added.Envelope).toEqual({ Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false, CallerAPIKeyScope: SCOPE });
        const tainted = { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true } as const;
        expect(EnvelopeWithCallerAPIKeyScope(tainted, shared())).toEqual({ Envelope: tainted });
        expect(EnvelopeWithCallerAPIKeyScope(undefined, undefined)).toEqual({ Envelope: undefined });
    });

    it('refuses (fail closed) an envelope that already names a DIFFERENT API-key scope', () => {
        const scoped = shared();
        scoped.APIKeyActingContext = { ActingPersonID: 'P1' };
        const conflicting = { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false, CallerAPIKeyScope: { ActingContext: { ActingPersonID: 'P2' } } } as const;
        expect('Refusal' in EnvelopeWithCallerAPIKeyScope(conflicting, scoped)).toBe(true);
    });

    it('stamps the scope on a per-task CLONE and never on the shared user; no caller context → the user itself', () => {
        const user = shared();
        const execution = ExecutionUserForEnvelope(user, { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false, CallerAPIKeyScope: SCOPE }, provider);
        expect(execution).not.toBe(user);
        expect(execution.ID).toBe(user.ID);
        expect(execution.APIKeyRowFilters).toEqual([BINDING]);
        expect(execution.APIKeyActingContext).toEqual({ ActingPersonID: 'P1' });
        expect(user.APIKeyRowFilters).toBeUndefined();
        expect(user.APIKeyActingContext).toBeUndefined();
        expect(ExecutionUserForEnvelope(user, { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true }, provider)).toBe(user);
        expect(ExecutionUserForEnvelope(user, undefined, provider)).toBe(user);
        expect(EnvelopeConstrains({ Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false, CallerAPIKeyScope: SCOPE })).toBe(true);
    });

    it('stamps tenant AND API-key scope together', () => {
        const execution = ExecutionUserForEnvelope(
            shared(),
            { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false, CallerTenantContext: { TenantID: 'T1', Source: 'header' }, CallerAPIKeyScope: SCOPE },
            provider,
        );
        expect(execution.TenantContext).toEqual({ TenantID: 'T1', Source: 'header' });
        expect(execution.APIKeyRowFilters).toEqual([BINDING]);
    });
});

describe('EnvelopeWithCallerTenantContext — M6 & M7 hardening', () => {
    const shared = () => new UserInfo(provider, { ID: RUN_USER, Name: 'Shared', Email: 'shared@example.org', IsActive: true });

    it('refuses an incoming unsupported envelope version instead of coercing it to v1 (M6)', () => {
        const user = shared();
        user.TenantContext = { TenantID: 'T1', Source: 'header' };
        const futureEnvelope = { Version: 2, NewConstraint: 'A' } as unknown as TaskSecurityEnvelope;

        const tenantResult = EnvelopeWithCallerTenantContext(futureEnvelope, user);
        expect('Refusal' in tenantResult).toBe(true);

        user.APIKeyActingContext = { ActingPersonID: 'P1' };
        const apiKeyResult = EnvelopeWithCallerAPIKeyScope(futureEnvelope, user);
        expect('Refusal' in apiKeyResult).toBe(true);
    });

    it('refuses cyclic or non-JSON tenant contexts cleanly without throwing (M7)', () => {
        interface CustomTenantContext extends TenantContext {
            Extra?: unknown;
        }
        const cyclicTenant: CustomTenantContext = { TenantID: 'T1', Source: 'custom' };
        cyclicTenant.Extra = cyclicTenant;
        const cyclicUser = shared();
        cyclicUser.TenantContext = cyclicTenant;

        const cyclicResult = EnvelopeWithCallerTenantContext(undefined, cyclicUser);
        expect('Refusal' in cyclicResult).toBe(true);

        const dateUser = shared();
        const dateTenant: CustomTenantContext = { TenantID: 'T1', Source: 'custom', Extra: new Date('2026-01-01T00:00:00Z') };
        dateUser.TenantContext = dateTenant;

        const dateResult = EnvelopeWithCallerTenantContext(undefined, dateUser);
        expect('Refusal' in dateResult).toBe(true);
    });

    it('accepts equivalent tenant contexts with different key order and rejects genuinely different nested values (M7)', () => {
        interface NestedCustomTenant extends TenantContext {
            Meta: Record<string, number>;
        }
        const envelopeTenant: NestedCustomTenant = { TenantID: 'T1', Source: 'custom', Meta: { b: 2, a: 1 } };
        const callerTenant: NestedCustomTenant = { Source: 'custom', TenantID: 'T1', Meta: { a: 1, b: 2 } };
        const user = shared();
        user.TenantContext = callerTenant;

        const existingEnvelope: TaskSecurityEnvelope = {
            Version: TASK_SECURITY_ENVELOPE_VERSION,
            IsRunTainted: false,
            CallerTenantContext: envelopeTenant,
        };

        const merged = EnvelopeWithCallerTenantContext(existingEnvelope, user);
        expect('Envelope' in merged).toBe(true);
        if ('Envelope' in merged) {
            expect(merged.Envelope?.CallerTenantContext).toEqual({ TenantID: 'T1', Source: 'custom', Meta: { a: 1, b: 2 } });
        }

        const conflictingUser = shared();
        const conflictingTenant: NestedCustomTenant = { TenantID: 'T1', Source: 'custom', Meta: { a: 1, b: 3 } };
        conflictingUser.TenantContext = conflictingTenant;
        const conflict = EnvelopeWithCallerTenantContext(existingEnvelope, conflictingUser);
        expect('Refusal' in conflict).toBe(true);

        // ResolveStoredNodeSecurity also merges parent and node envelopes with different tenant key orders
        const parentJson = JSON.stringify({ Version: 1, IsRunTainted: false, CallerTenantContext: envelopeTenant });
        const nodeJson = JSON.stringify({ Version: 1, IsRunTainted: false, CallerTenantContext: callerTenant });
        const resolved = ResolveStoredNodeSecurity(parentJson, nodeJson);
        expect('Envelope' in resolved).toBe(true);
    });
});
