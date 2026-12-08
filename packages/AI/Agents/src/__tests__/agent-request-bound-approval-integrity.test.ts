/**
 * MJAIAgentRequestEntityServer — content-bound, single-use approval requests stay intact.
 *
 * Only server code inside the bound-approval authority scope may create a content-bound request or
 * mark one consumed; once a request has left Requested, its content, status and response are frozen.
 */
import { describe, it, expect, vi } from 'vitest';
import { ValidationResult } from '@memberjunction/global';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: vi.fn(async () => undefined), AgentTypes: [] }; } },
}));

interface FieldState {
    Dirty?: boolean;
    OldValue?: unknown;
}

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    class MockMJAIAgentRequestEntity {
        public RequestForUserID: string | null = null;
        public Status = 'Requested';
        public Request: string | null = null;
        public Comments: string | null = null;
        public ResponseData: string | null = null;
        public AgentID: string | null = null;
        public ID = '11111111-1111-4111-8111-111111111111';
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string | null } | null = null;
        private fieldState: Record<string, FieldState> = {};
        public SetFieldState(name: string, state: FieldState): void {
            this.fieldState[name] = state;
        }
        public GetFieldByName(name: string): FieldState {
            return this.fieldState[name] ?? { Dirty: false, OldValue: null };
        }
        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }
    }
    return { ...actual, MJAIAgentRequestEntity: MockMJAIAgentRequestEntity };
});

import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';
import { RunInBoundApprovalConsumeScope, RunInBoundApprovalCreateScope } from '../BoundApprovalRequestGuard';

interface MockHooks {
    IsSaved: boolean;
    ContextCurrentUser: { ID: string; Type: string | null } | null;
    SetFieldState(name: string, state: FieldState): void;
}

const USER_ID = 'AAAAAAAA-0000-4000-8000-00000000000A';
const AGENT_ID = 'CCCCCCCC-0000-4000-8000-00000000000C';
const SAMPLE_DIGEST = 'a'.repeat(64);

function makeRequest(): MJAIAgentRequestEntityServer & MockHooks {
    const r = new MJAIAgentRequestEntityServer() as MJAIAgentRequestEntityServer & MockHooks;
    r.AgentID = AGENT_ID;
    r.RequestForUserID = USER_ID;
    r.ContextCurrentUser = { ID: USER_ID, Type: 'User' };
    return r;
}

describe('MJAIAgentRequestEntityServer — bound approval integrity guards', () => {
    it('refuses creating a request directly in Approved status, even inside the create scope', async () => {
        const directApproved = makeRequest();
        directApproved.Status = 'Approved';
        directApproved.Request = 'Approve outbound email';
        const res1 = directApproved.Validate();
        expect(res1.Success).toBe(false);
        expect(res1.Errors.some((e) => e.Source === 'Status')).toBe(true);

        const boundApproved = makeRequest();
        boundApproved.Status = 'Approved';
        boundApproved.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        const res2 = await RunInBoundApprovalCreateScope(async () => boundApproved.Validate());
        expect(res2.Success).toBe(false);
    });

    it('creates content-bound rows only inside the server create scope', async () => {
        const boundCreate = makeRequest();
        boundCreate.Status = 'Requested';
        boundCreate.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        boundCreate.Comments = JSON.stringify({ ApprovalBinding: { Version: 1, Digest: SAMPLE_DIGEST } });

        expect(boundCreate.Validate().Success).toBe(false);

        const allowed = await RunInBoundApprovalCreateScope(async () => boundCreate.Validate());
        expect(allowed.Success).toBe(true);

        // The scope ends with the work: a later save outside it is refused again.
        expect(boundCreate.Validate().Success).toBe(false);
    });

    it('refuses retrofitting binding markers onto an existing unbound Approved row (Request, Comments, or ResponseData)', () => {
        for (const field of ['Request', 'Comments', 'ResponseData'] as const) {
            const r = makeRequest();
            r.IsSaved = true;
            r.Status = 'Approved';
            r.SetFieldState('Status', { Dirty: false, OldValue: 'Approved' });
            if (field === 'Request') {
                r.Request = `Generic approval\n\n[approval-binding:${SAMPLE_DIGEST}]`;
                r.SetFieldState('Request', { Dirty: true, OldValue: 'Generic approval' });
            } else if (field === 'Comments') {
                r.Comments = JSON.stringify({ ApprovalBinding: { Version: 1, Digest: SAMPLE_DIGEST } });
                r.SetFieldState('Comments', { Dirty: true, OldValue: null });
            } else {
                r.ResponseData = JSON.stringify({ BindingDigest: SAMPLE_DIGEST });
                r.SetFieldState('ResponseData', { Dirty: true, OldValue: '{"decision":"approve"}' });
            }
            expect(r.Validate().Success).toBe(false);
        }
    });

    it('refuses editing Request or Comments of a pending bound row', () => {
        const r = makeRequest();
        r.IsSaved = true;
        r.Status = 'Requested';
        r.SetFieldState('Status', { Dirty: false, OldValue: 'Requested' });
        const original = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        r.Request = 'Approve a different email';
        r.SetFieldState('Request', { Dirty: true, OldValue: original });
        expect(r.Validate().Success).toBe(false);
    });

    it('refuses changing ResponseData on an Approved row except in the consume scope for that exact row', async () => {
        const r = makeRequest();
        r.IsSaved = true;
        r.Status = 'Approved';
        r.SetFieldState('Status', { Dirty: false, OldValue: 'Approved' });
        r.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        r.ResponseData = JSON.stringify({ decision: 'approve' });
        r.SetFieldState('ResponseData', {
            Dirty: true,
            OldValue: JSON.stringify({ decision: 'approve', ApprovalConsumption: { Consumed: true, BindingDigest: SAMPLE_DIGEST } }),
        });

        // Wiping the consumption mark outside the consume scope -> refused
        expect(r.Validate().Success).toBe(false);

        // Consume scope for a different row -> refused
        const wrongTarget = await RunInBoundApprovalConsumeScope('99999999-9999-4999-8999-999999999999', async () => r.Validate());
        expect(wrongTarget.Success).toBe(false);

        // Create scope does not grant consumption -> refused
        const createScope = await RunInBoundApprovalCreateScope(async () => r.Validate());
        expect(createScope.Success).toBe(false);

        // Consume scope bound to this row adding the consumption mark -> allowed
        const consumeRow = makeRequest();
        consumeRow.IsSaved = true;
        consumeRow.Status = 'Approved';
        consumeRow.SetFieldState('Status', { Dirty: false, OldValue: 'Approved' });
        consumeRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        consumeRow.ResponseData = JSON.stringify({
            decision: 'approve',
            ApprovalConsumption: { Consumed: true, BindingDigest: SAMPLE_DIGEST },
        });
        consumeRow.SetFieldState('ResponseData', { Dirty: true, OldValue: JSON.stringify({ decision: 'approve' }) });
        const serverConsume = await RunInBoundApprovalConsumeScope(consumeRow.ID, async () => consumeRow.Validate());
        expect(serverConsume.Success).toBe(true);
    });

    it('treats a saved Approved row with no tracked old Status as decided', () => {
        const r = makeRequest();
        r.IsSaved = true;
        r.Status = 'Approved';
        r.ResponseData = JSON.stringify({ decision: 'approve' });
        r.SetFieldState('ResponseData', { Dirty: true, OldValue: '{"ApprovalConsumption":{"Consumed":true}}' });
        expect(r.Validate().Success).toBe(false);
    });

    it('refuses changing Status once a request has left Requested', () => {
        const r = makeRequest();
        r.IsSaved = true;
        r.Status = 'Approved';
        r.SetFieldState('Status', { Dirty: true, OldValue: 'Rejected' });
        expect(r.Validate().Success).toBe(false);
    });

    it('allows the human approval transition (Requested -> Approved) and refuses smuggling a digest during it', () => {
        const approveRow = makeRequest();
        approveRow.IsSaved = true;
        approveRow.Status = 'Approved';
        approveRow.SetFieldState('Status', { Dirty: true, OldValue: 'Requested' });
        approveRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        approveRow.SetFieldState('Request', { Dirty: false, OldValue: approveRow.Request });
        approveRow.ResponseData = JSON.stringify({ decision: 'approve' });
        approveRow.SetFieldState('ResponseData', { Dirty: true, OldValue: null });
        expect(approveRow.Validate().Success).toBe(true);

        const smuggled = makeRequest();
        smuggled.IsSaved = true;
        smuggled.Status = 'Approved';
        smuggled.SetFieldState('Status', { Dirty: true, OldValue: 'Requested' });
        smuggled.Request = 'Unbound ask';
        smuggled.ResponseData = JSON.stringify({ decision: 'approve', BindingDigest: SAMPLE_DIGEST });
        smuggled.SetFieldState('ResponseData', { Dirty: true, OldValue: null });
        expect(smuggled.Validate().Success).toBe(false);
    });
});
