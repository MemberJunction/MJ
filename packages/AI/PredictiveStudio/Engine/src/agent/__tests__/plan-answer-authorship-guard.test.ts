/**
 * `PlanAnswerAuthorshipGuard` — only the person may write a plan card's approve answer into a conversation with an open
 * Model Development Agent plan request (PR 6 Task 1, F-005, F-009). `MJ: Conversation Details` keeps no Record
 * Changes, so this save-time check is what makes a stored approve answer a person's own.
 *
 * Test doubles at the framework boundary: the conversation detail entity (its prototype, with the fields the guard
 * reads defined on the instance), the provider (`EntityByName`, `Entities`) and `RunView` (spied, fixture rows).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, ServerOperationScopeManager, WellKnownUserSource, type BaseEntity, type UserInfo } from '@memberjunction/core';
import { MJConversationDetailEntity } from '@memberjunction/core-entities';
import { PlanAnswerAuthorshipGuard } from '../plan-answer-authorship-guard';

const MDA = 'A0000000-0000-4000-8000-000000000001';
const CONV = 'C0000000-0000-4000-8000-000000000001';
const R1 = 'B1000000-0000-4000-8000-000000000001';
const Q1 = 'D1000000-0000-4000-8000-000000000001';
const S1 = 'C1000000-0000-4000-8000-000000000001';
const PERSON = 'E1000000-0000-4000-8000-000000000001';
const SYSTEM = 'E3000000-0000-4000-8000-000000000003';
const PLAN = '## Plan\nPredict Renewed from Tenure.';

type Row = Record<string, string | number | boolean | null>;
let db: Record<string, Row[]>;
/** The user IDs every read ran as; and a user whose reads see no rows (row-level security hiding them). */
let readers: string[];
let hiddenFrom: string | null;

/** Exposes the guard's protected body. */
class TestGuard extends PlanAnswerAuthorshipGuard {
  public static Run(entity: BaseEntity, user: UserInfo | undefined): boolean | string | Promise<boolean | string> {
    return PlanAnswerAuthorshipGuard.Check(entity, user);
  }
}

function card(decision: string, plan: string = PLAN): string {
  return `@${JSON.stringify({ _mode: 'form', action: 'formSubmit', title: 'Review Plan', fields: [{ name: 'plan', value: plan }, { name: 'decision', value: decision }] })}`;
}

const person = { ID: PERSON, Type: 'User', Name: 'p', Email: 'p@example.com' } as unknown as UserInfo;
const system = { ID: SYSTEM, Type: 'Owner', Name: 's', Email: 's@example.com' } as unknown as UserInfo;
const provider = { EntityByName: () => undefined, Entities: [] };

function detail(over: { message: string; role?: string; user?: UserInfo; saved?: boolean; messageDirty?: boolean; dirty?: readonly string[] }): MJConversationDetailEntity {
  const e = Object.create(MJConversationDetailEntity.prototype) as MJConversationDetailEntity;
  const user = over.user ?? person;
  Object.defineProperty(e, 'EntityInfo', { get: () => ({ Name: 'MJ: Conversation Details' }) });
  Object.defineProperty(e, 'Role', { get: () => over.role ?? 'User' });
  Object.defineProperty(e, 'Message', { get: () => over.message });
  Object.defineProperty(e, 'ConversationID', { get: () => CONV });
  Object.defineProperty(e, 'ContextCurrentUser', { get: () => user });
  Object.defineProperty(e, 'ProviderToUse', { get: () => provider });
  Object.defineProperty(e, 'IsSaved', { get: () => over.saved ?? false });
  Object.defineProperty(e, 'GetFieldByName', { value: (n: string) => (n === 'Message' ? { Dirty: over.messageDirty ?? true } : { Dirty: (over.dirty ?? []).includes(n) }) });
  return e;
}

function fakeRows(entityName: string, filter: string | undefined): Row[] {
  const rows = db[entityName] ?? [];
  const id = /^ID\s*=\s*'([^']+)'/i.exec(filter ?? '')?.[1];
  return id ? rows.filter((r) => String(r.ID).toUpperCase() === id.toUpperCase()) : rows;
}

beforeEach(() => {
  db = {
    'MJ: AI Agents': [{ ID: MDA, Name: 'Model Development Agent' }],
    'MJ: AI Agent Runs': [{ ID: R1, ConversationID: CONV, AgentID: MDA }],
    'MJ: AI Agent Requests': [{ ID: Q1, Status: 'Requested', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S1, OriginatingTaskID: null, __mj_CreatedAt: '2026-12-04T09:01:00Z' }],
    'MJ: AI Agent Run Steps': [{ ID: S1, StepName: 'Plan Presented for Approval', StepType: 'Plan', InputData: JSON.stringify({ plan: PLAN }) }],
    'MJ: ML Build Approval Claims': [],
  };
  readers = [];
  const rows = (p: { EntityName: string; ExtraFilter?: string }, u: UserInfo | undefined): Row[] => {
    readers.push(u?.ID ?? 'none');
    return hiddenFrom !== null && u?.ID === hiddenFrom ? [] : fakeRows(p.EntityName, p.ExtraFilter);
  };
  hiddenFrom = null;
  const rv = {
    RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }, u?: UserInfo) => ({ Success: true, Results: rows(p, u) })),
    RunViews: vi.fn(async (ps: { EntityName: string; ExtraFilter?: string }[], u?: UserInfo) => ps.map((p) => ({ Success: true, Results: rows(p, u) }))),
  };
  vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);
  vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u: UserInfo) => u?.ID === SYSTEM);
});
afterEach(() => vi.restoreAllMocks());

describe('PlanAnswerAuthorshipGuard', () => {
  it("reads the open requests as the system user: a saver whose own read sees no request is still refused", async () => {
    hiddenFrom = PERSON;
    const result = await TestGuard.Run(detail({ message: card('approve') }), person);
    expect(String(result)).toMatch(/only the person/i);
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.every((r) => r === SYSTEM)).toBe(true);
  });
  it('refuses a non-person approve when the system user is not available (fails closed)', async () => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
    const result = await TestGuard.Run(detail({ message: card('approve') }), person);
    expect(String(result)).toMatch(/system user/i);
  });
  it.each(['Role', 'UserID', 'ConversationID', 'BranchID'])("an update that changes only %s re-runs the check (a non-person edit into an approve is refused)", async (field) => {
    const result = await TestGuard.Run(detail({ message: card('approve'), saved: true, messageDirty: false, dirty: [field], user: system }), system);
    expect(String(result)).toMatch(/only the person/i);
  });
  it('server code writing an approve answer into a conversation with an open PS plan request → refused', async () => {
    const result = await TestGuard.Run(detail({ message: card('approve'), user: system }), system);
    expect(typeof result).toBe('string');
    expect(String(result)).toMatch(/only the person/i);
  });
  it("server code acting as the person (outside the person's client save) → refused", async () => {
    const result = await TestGuard.Run(detail({ message: card('approve') }), person);
    expect(typeof result).toBe('string');
  });
  it("the person's own client save → true", async () => {
    const result = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => TestGuard.Run(detail({ message: card('approve') }), person));
    expect(result).toBe(true);
  });
  it("the inbox resume's server-written approve message (its request already Responded) → true", async () => {
    db['MJ: AI Agent Requests'][0].Status = 'Responded';
    expect(await TestGuard.Run(detail({ message: `Approved.\n\n${card('approve')}`, user: system }), system)).toBe(true);
  });
  it("an inbox resume of one request while another open request presents a different plan → true", async () => {
    expect(await TestGuard.Run(detail({ message: card('approve', 'a different, already answered plan'), user: system }), system)).toBe(true);
  });
  it('a non-person approve while another open request presents the same text is refused, an inbox resume included (deliberate, F-018: allowing it would let a non-person message approve the open one)', async () => {
    db['MJ: AI Agent Requests'].push({ ID: 'Q2', Status: 'Responded', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S1, OriginatingTaskID: null, __mj_CreatedAt: '2026-12-04T09:00:00Z' });
    expect(typeof (await TestGuard.Run(detail({ message: `Approved.\n\n${card('approve')}`, user: system }), system))).toBe('string');
  });
  it('a non-person approve while the only same-text answered request is already claimed → refused (F-018)', async () => {
    db['MJ: AI Agent Requests'].push({ ID: 'Q2', Status: 'Responded', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S1, OriginatingTaskID: null, __mj_CreatedAt: '2026-12-04T09:00:00Z' });
    db['MJ: ML Build Approval Claims'] = [{ ID: 'CL1', AgentRequestID: 'Q2' }];
    expect(typeof (await TestGuard.Run(detail({ message: card('approve'), user: system }), system))).toBe('string');
  });
  it('a conversation with no PS plan request (another agent, an adapter) → true', async () => {
    db['MJ: AI Agent Requests'] = [];
    expect(await TestGuard.Run(detail({ message: card('approve'), user: system }), system)).toBe(true);
  });
  it('a message with no approve token returns plain true, not a Promise', () => {
    expect(TestGuard.Run(detail({ message: 'hello', user: system }), system)).toBe(true);
    expect(TestGuard.Run(detail({ message: card('reject'), user: system }), system)).toBe(true);
  });
  it('an AI detail, and a saved detail whose message did not change, return plain true', () => {
    expect(TestGuard.Run(detail({ message: card('approve'), role: 'AI', user: system }), system)).toBe(true);
    expect(TestGuard.Run(detail({ message: card('approve'), saved: true, messageDirty: false, user: system }), system)).toBe(true);
  });
  it('another entity returns plain true', () => {
    const other = { EntityInfo: { Name: 'MJ: AI Agent Notes' } } as unknown as BaseEntity;
    expect(TestGuard.Run(other, system)).toBe(true);
  });
});
