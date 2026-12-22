/**
 * MJAIAgentRequestEntityServer — a request naming a workflow step (`OriginatingTaskID`) is created by the task graph,
 * which saves it inside `SaveAsTaskGraph`; outside it, its question and a given answer stay as they are.
 * The scope is entered the way `SaveAsTaskGraph` (`@memberjunction/task-graph`) enters it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, vi } from 'vitest';
import { MJGlobal, ValidationResult } from '@memberjunction/global';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: vi.fn(async () => undefined), AgentTypes: [] }; } },
}));

interface FieldState {
    Dirty: boolean;
    OldValue: unknown;
    Value: unknown;
}

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    class MockMJAIAgentRequestEntity {
        public IsSaved = false;
        public ContextCurrentUser: { ID: string; Type: string | null } | null = null;
        public Fields = new Map<string, FieldState>();
        private value(name: string): unknown {
            return this.Fields.get(name)?.Value ?? null;
        }
        public get OriginatingTaskID() { return this.value('OriginatingTaskID'); }
        public get RequestForUserID() { return this.value('RequestForUserID'); }
        public get Status() { return this.value('Status'); }
        public GetFieldByName(name: string): FieldState | null {
            return this.Fields.get(name) ?? null;
        }
        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }
    }
    return { ...actual, MJAIAgentRequestEntity: MockMJAIAgentRequestEntity };
});

// The bound-approval rules are tested on their own; held off here so each case shows the workflow-request rule alone.
vi.mock('../BoundApprovalRequestGuard', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../BoundApprovalRequestGuard')>();
    return { ...actual, ValidateBoundApprovalIntegrity: () => undefined };
});

import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { MJAIAgentRequestEntityServer } from '../MJAIAgentRequestEntityServer';

const ASSIGNEE = { ID: 'AAAAAAAA-0000-4000-8000-00000000000A', Type: 'User' };
const STEP = 'CCCCCCCC-0000-4000-8000-00000000000C';
const FIELDS = ['OriginatingTaskID', 'RequestForUserID', 'Status', 'Request', 'ResponseSchema', 'Response', 'ResponseData', 'Comments'];

/** A request: stored values, then the fields this save changes. `saved: false` makes it a new row. */
function request(stored: Record<string, unknown>, changes: Record<string, unknown> = {}, saved = true): MJAIAgentRequestEntityServer {
    const r = new MJAIAgentRequestEntityServer();
    const stub = r as unknown as { IsSaved: boolean; ContextCurrentUser: unknown; Fields: Map<string, FieldState> };
    stub.IsSaved = saved;
    stub.ContextCurrentUser = ASSIGNEE;
    for (const name of FIELDS) {
        const old = saved ? (stored[name] ?? null) : null;
        const value = name in changes ? changes[name] : (stored[name] ?? null);
        stub.Fields.set(name, { Dirty: name in changes || (!saved && value != null), OldValue: old, Value: value });
    }
    return r;
}

const open = { OriginatingTaskID: STEP, RequestForUserID: ASSIGNEE.ID, Status: 'Requested', Request: 'Approve?' };
const answered = { ...open, Status: 'Approved', Response: 'yes' };

function asTaskGraph<T>(work: () => T): T {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] ??= new AsyncLocalStorage<true>();
    return (store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as AsyncLocalStorage<true>).run(true, work);
}

const refusedFields = (r: MJAIAgentRequestEntityServer) => r.Validate().Errors.map((e) => e.Source);

describe('MJAIAgentRequestEntityServer — requests for a workflow step', () => {
    it('refuses creating a request for a workflow step outside the task graph', () => {
        expect(refusedFields(request(open, {}, false))).toEqual(['OriginatingTaskID']);
    });

    it('accepts creating it inside the task graph', () => {
        expect(asTaskGraph(() => request(open, {}, false).Validate().Success)).toBe(true);
    });

    it('accepts creating a request that names no step', () => {
        expect(request({ ...open, OriginatingTaskID: null }, {}, false).Validate().Success).toBe(true);
    });

    it('refuses changing OriginatingTaskID, inside the task graph too', () => {
        expect(refusedFields(request({ ...open, OriginatingTaskID: null }, { OriginatingTaskID: STEP }))).toEqual(['OriginatingTaskID']);
        expect(asTaskGraph(() => refusedFields(request(open, { OriginatingTaskID: null })))).toEqual(['OriginatingTaskID']);
    });

    it('lets the assignee answer it in one save', () => {
        const r = request(open, { Status: 'Approved', Response: 'yes', ResponseData: '{"ok":true}' });
        expect(r.Validate().Success).toBe(true);
    });

    it('lets the assignee reassign it', () => {
        expect(request(open, { RequestForUserID: 'BBBBBBBB-0000-4000-8000-00000000000B', Comments: 'over to you' }).Validate().Success).toBe(true);
    });

    it('refuses changing its question outside the task graph', () => {
        expect(refusedFields(request(open, { Request: 'Something else?', ResponseSchema: '{}' }))).toEqual(['Request', 'ResponseSchema']);
    });

    it('refuses writing an answer to an open request without answering it', () => {
        expect(refusedFields(request(open, { Response: 'pre-filled', ResponseData: '{}' }))).toEqual(['Response', 'ResponseData']);
    });

    it('refuses changing an answer once given', () => {
        expect(refusedFields(request(answered, { Response: 'no' }))).toEqual(['Response']);
        expect(refusedFields(request(answered, { Status: 'Rejected' }))).toEqual(['Status']);
    });

    it('keeps the status of an answered request', () => {
        for (const status of ['Requested', 'Rejected', 'Canceled', 'Expired']) {
            expect(refusedFields(request(answered, { Status: status }))).toEqual(['Status']);
        }
    });

    it('lets the task graph cancel or expire an open request', () => {
        expect(asTaskGraph(() => request(open, { Status: 'Expired' }).Validate().Success)).toBe(true);
        expect(asTaskGraph(() => request(open, { Status: 'Canceled', Comments: 'withdrawn' }).Validate().Success)).toBe(true);
    });

    it('leaves requests that name no step as they were', () => {
        const plain = { ...open, OriginatingTaskID: null };
        expect(request(plain, { Response: 'pre-filled', Request: 'changed' }).Validate().Success).toBe(true);
        expect(request(plain, {}, false).Validate().Success).toBe(true);
    });
});
