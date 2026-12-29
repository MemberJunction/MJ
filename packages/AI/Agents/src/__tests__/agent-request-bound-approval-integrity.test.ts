import { describe, it, expect, vi } from 'vitest';
import { ValidationResult } from '@memberjunction/global';
import { ServerOperationScopeManager } from '@memberjunction/core';
import {
    BOUND_APPROVAL_REQUEST_ATTACH_OPERATION,
    BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
    BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
} from '@memberjunction/ai-core-plus';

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
        public ResponseSchema: string | null = null;
        public ResponseByUserID: string | null = null;
        public OriginatingTaskID: string | null = null;
        public OriginatingAgentRunID: string | null = null;
        public OriginatingAgentRunStepID: string | null = null;
        public ResumingAgentRunID: string | null = null;
        public AgentID: string | null = null;
        public ID = '11111111-1111-4111-8111-111111111111';
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string | null } | null = null;
        public ResultHistory: Array<{ Message: string; CompleteMessage?: string }> = [];
        public get LatestResult(): { Message: string; CompleteMessage: string } | undefined {
            const last = this.ResultHistory[this.ResultHistory.length - 1];
            return last ? { Message: last.Message, CompleteMessage: last.CompleteMessage ?? last.Message } : undefined;
        }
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
        public async Save(): Promise<boolean> {
            return this.Validate().Success;
        }
    }
    return { ...actual, MJAIAgentRequestEntity: MockMJAIAgentRequestEntity };
});

import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';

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

describe('P2 — MJAIAgentRequestEntityServer bound approval integrity guards', () => {
    it('refuses creating any non-Canon or bound request directly in Approved status', () => {
        const directApproved = makeRequest();
        directApproved.IsSaved = false;
        directApproved.Status = 'Approved';
        directApproved.Request = 'Approve outbound email';
        const res1 = directApproved.Validate();
        expect(res1.Success).toBe(false);
        expect(res1.Errors.some((e) => e.Source === 'Status')).toBe(true);

        const boundApproved = makeRequest();
        boundApproved.IsSaved = false;
        boundApproved.Status = 'Approved';
        boundApproved.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        const res2 = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
            },
            () => boundApproved.Validate()
        );
        expect(res2.Success).toBe(false);
    });

    it('requires BOUND_APPROVAL_REQUEST_CREATE_OPERATION to create content-bound rows and blocks client-masked scopes', () => {
        const boundCreate = makeRequest();
        boundCreate.IsSaved = false;
        boundCreate.Status = 'Requested';
        boundCreate.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        boundCreate.Comments = JSON.stringify({ ApprovalBinding: { Version: 1, Digest: SAMPLE_DIGEST } });

        // Outside server authority scope -> refused
        expect(boundCreate.Validate().Success).toBe(false);

        // Inside client CRUD boundary masking outer scope -> refused
        const masked = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
            },
            () => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => boundCreate.Validate())
        );
        expect(masked.Success).toBe(false);

        // Inside genuine server authority scope -> allowed
        const allowed = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
            },
            () => boundCreate.Validate()
        );
        expect(allowed.Success).toBe(true);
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
            const res = r.Validate();
            expect(res.Success).toBe(false);
        }
    });

    it('refuses wiping ApprovalConsumption from ResponseData on an Approved row, while allowing server consumption scope', () => {
        const r = makeRequest();
        r.IsSaved = true;
        r.Status = 'Approved';
        r.SetFieldState('Status', { Dirty: false, OldValue: 'Approved' });
        r.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        r.ResponseData = JSON.stringify({ decision: 'approve' });
        r.SetFieldState('ResponseData', {
            Dirty: true,
            OldValue: JSON.stringify({
                decision: 'approve',
                ApprovalConsumption: { Consumed: true, BindingDigest: SAMPLE_DIGEST },
            }),
        });

        // Direct update outside server consume scope -> refused
        expect(r.Validate().Success).toBe(false);

        // Wrong targetRecordId -> refused
        const wrongTarget = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
                targetRecordId: '99999999-9999-4999-8999-999999999999',
            },
            () => r.Validate()
        );
        expect(wrongTarget.Success).toBe(false);

        // Server consumption scope bound to exact row ID adding consumption marker -> allowed
        const consumeRow = makeRequest();
        consumeRow.IsSaved = true;
        consumeRow.Status = 'Approved';
        consumeRow.SetFieldState('Status', { Dirty: false, OldValue: 'Approved' });
        consumeRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        consumeRow.ResponseData = JSON.stringify({
            decision: 'approve',
            ApprovalConsumption: { Consumed: true, BindingDigest: SAMPLE_DIGEST },
        });
        consumeRow.SetFieldState('ResponseData', {
            Dirty: true,
            OldValue: JSON.stringify({ decision: 'approve' }),
        });
        const serverConsume = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
                targetRecordId: consumeRow.ID,
            },
            () => consumeRow.Validate()
        );
        expect(serverConsume.Success).toBe(true);
    });

    it('allows human approval transition (Requested -> Approved) and server run attachment on pending bound rows', async () => {
        // 1. Server attaches run metadata / ResponseSchema onto pending bound row
        const attachRow = makeRequest();
        attachRow.IsSaved = true;
        attachRow.Status = 'Requested';
        attachRow.SetFieldState('Status', { Dirty: false, OldValue: 'Requested' });
        attachRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        attachRow.SetFieldState('Request', { Dirty: false, OldValue: attachRow.Request });
        attachRow.OriginatingAgentRunID = '22222222-2222-4222-8222-222222222222';
        attachRow.ResponseSchema = JSON.stringify({ variant: 'approval', questions: [] });
        attachRow.SetFieldState('OriginatingAgentRunID', { Dirty: true, OldValue: null });
        attachRow.SetFieldState('ResponseSchema', { Dirty: true, OldValue: null });
        const attachRes = ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_ATTACH_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: USER_ID,
                targetRecordId: attachRow.ID,
            },
            () => attachRow.Validate()
        );
        expect(attachRes.Success).toBe(true);

        // 2a. Server/agent Update Record-style approval (outside client CRUD boundary) -> refused (N-6)
        const agentApproveRow = makeRequest();
        agentApproveRow.IsSaved = true;
        agentApproveRow.Status = 'Approved';
        agentApproveRow.SetFieldState('Status', { Dirty: true, OldValue: 'Requested' });
        agentApproveRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        agentApproveRow.SetFieldState('Request', { Dirty: false, OldValue: agentApproveRow.Request });
        agentApproveRow.ResponseData = JSON.stringify({ decision: 'approve' });
        agentApproveRow.SetFieldState('ResponseData', { Dirty: true, OldValue: null });
        const agentRes = agentApproveRow.Validate();
        expect(agentRes.Success).toBe(false);
        expect(agentRes.Errors.some((e) => e.Source === 'Status')).toBe(true);

        // 2b. Owner user approves pending bound row inside direct client CRUD boundary -> allowed (N-6)
        const approveRow = makeRequest();
        approveRow.IsSaved = true;
        approveRow.Status = 'Approved';
        approveRow.SetFieldState('Status', { Dirty: true, OldValue: 'Requested' });
        approveRow.Request = `Approve email\n\n[approval-binding:${SAMPLE_DIGEST}]`;
        approveRow.SetFieldState('Request', { Dirty: false, OldValue: approveRow.Request });
        approveRow.ResponseData = JSON.stringify({ decision: 'approve' });
        approveRow.SetFieldState('ResponseData', { Dirty: true, OldValue: null });
        const humanRes = ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => approveRow.Validate());
        expect(humanRes.Success).toBe(true);

        // 2c. Real MJAIAgentRequestEntityServer.Save() refuses non-human approval and allows direct client approval (N-6)
        await expect(agentApproveRow.Save()).resolves.toBe(false);
        expect(agentApproveRow.LatestResult?.CompleteMessage ?? '').toMatch(/direct human client request/i);
        await expect(
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => approveRow.Save())
        ).resolves.toBe(true);
        expect(approveRow.ResponseByUserID).toBe(USER_ID);

        // 3. Smuggling a binding digest in ResponseData during approval transition is refused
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
