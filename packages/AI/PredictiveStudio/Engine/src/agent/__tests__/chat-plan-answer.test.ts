/**
 * `ChatPlanAnswer` — the plan card's answer read from the conversation (PR 6 Task 1): `ForRequest` (the person's
 * approving answer to one card, on the presenting branch, after the request), `PresentingRequests` and `MatchRequest`
 * (which open or claimed request an answer answers, by its plan text — never "newest", Review Focus 1).
 *
 * The database is a fixture table read through a fake `RunView` (`RunView.FromMetadataProvider` is spied); the code
 * under test filters the rows itself as well, so the fake returns an entity's rows, or the one an `ID='…'` filter names.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ChatPlanAnswer, type ChatAnswerableRequest, type PresentingRequest } from '../chat-plan-answer';

const MDA = 'A0000000-0000-4000-8000-000000000001';
const CONV = 'C0000000-0000-4000-8000-000000000001';
const R1 = 'B1000000-0000-4000-8000-000000000001';
const D_AI = 'DA000000-0000-4000-8000-000000000001'; // the presenting run's detail
const BRANCH = 'BB000000-0000-4000-8000-000000000001';
const Q1 = 'D1000000-0000-4000-8000-000000000001';
const S1 = 'C1000000-0000-4000-8000-000000000001';
const PERSON = 'E1000000-0000-4000-8000-000000000001';
const OTHER = 'E2000000-0000-4000-8000-000000000002';
const PLAN = '## Plan\nPredict Renewed from Tenure.';

type Row = Record<string, string | number | boolean | null>;
let db: Record<string, Row[]>;

function card(decision: string, plan: string = PLAN, reason?: string): string {
  const fields: Array<{ name: string; value: string }> = [{ name: 'plan', value: plan }];
  if (reason) fields.push({ name: 'reason', value: reason });
  fields.push({ name: 'decision', value: decision });
  return `@${JSON.stringify({ _mode: 'form', action: 'formSubmit', title: 'Review Plan', fields })}`;
}
function userDetail(id: string, message: string, at: string, overrides: Row = {}): Row {
  return { ID: id, ConversationID: CONV, Role: 'User', UserID: PERSON, Message: message, BranchID: BRANCH, __mj_CreatedAt: at, ...overrides };
}

const request: ChatAnswerableRequest = { ID: Q1, OriginatingAgentRunID: R1, RequestForUserID: PERSON, __mj_CreatedAt: '2026-12-04T09:01:00Z' };

function fakeRows(entityName: string, filter: string | undefined): Row[] {
  const rows = db[entityName] ?? [];
  const id = /^ID\s*=\s*'([^']+)'/i.exec(filter ?? '')?.[1];
  return id ? rows.filter((r) => String(r.ID).toUpperCase() === id.toUpperCase()) : rows;
}

const provider = {} as IMetadataProvider;
const caller = { ID: PERSON } as UserInfo;

beforeEach(() => {
  db = {
    'MJ: AI Agent Runs': [{ ID: R1, ConversationID: CONV, ConversationDetailID: D_AI, AgentID: MDA }],
    'MJ: Conversation Details': [{ ID: D_AI, ConversationID: CONV, Role: 'AI', UserID: null, Message: 'Here is the plan', BranchID: BRANCH, __mj_CreatedAt: '2026-12-04T09:00:30Z' }],
    'MJ: AI Agent Requests': [{ ID: Q1, Status: 'Requested', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S1, OriginatingTaskID: null, __mj_CreatedAt: '2026-12-04T09:01:00Z' }],
    'MJ: AI Agent Run Steps': [{ ID: S1, StepName: 'Plan Presented for Approval', StepType: 'Plan', InputData: JSON.stringify({ plan: PLAN }) }],
    'MJ: ML Build Approval Claims': [],
  };
  const rv = {
    RunView: vi.fn(async (p: { EntityName: string; ExtraFilter?: string }) => ({ Success: true, Results: fakeRows(p.EntityName, p.ExtraFilter) })),
    RunViews: vi.fn(async (ps: { EntityName: string; ExtraFilter?: string }[]) => ps.map((p) => ({ Success: true, Results: fakeRows(p.EntityName, p.ExtraFilter) }))),
  };
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);
});
afterEach(() => vi.restoreAllMocks());

const forRequest = (plan: string | null = PLAN) => ChatPlanAnswer.ForRequest(request, plan, provider, caller);

describe('ChatPlanAnswer.ForRequest', () => {
  it('an approve after the request, on the presenting branch, by the request user → the approval', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve', PLAN, 'looks good'), '2026-12-04T09:02:00Z'));
    const approval = await forRequest();
    expect(approval).toEqual({
      DetailID: 'D2', UserID: PERSON, RespondedAt: new Date('2026-12-04T09:02:00Z'),
      ResponseData: JSON.stringify({ plan: PLAN, decision: 'approve', reason: 'looks good' }),
    });
  });
  it('an approve made before the request → null', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:00:45Z'));
    expect(await forRequest()).toBeNull();
  });
  it('an approve on another branch → null (Review Focus 5)', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z', { BranchID: 'BB000000-0000-4000-8000-000000000999' }));
    expect(await forRequest()).toBeNull();
  });
  it('a main-line approve when the plan was presented on the main line (null matches null)', async () => {
    db['MJ: Conversation Details'][0].BranchID = null;
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z', { BranchID: null }));
    expect(await forRequest()).not.toBeNull();
  });
  it("another user's approve (a shared conversation) → null (Review Focus 4)", async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z', { UserID: OTHER }));
    expect(await forRequest()).toBeNull();
  });
  it('an approve whose plan text differs from the presented text (an edited card) → null', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve', `${PLAN}\nAnd also churn.`), '2026-12-04T09:02:00Z'));
    expect(await forRequest()).toBeNull();
  });
  it('a reject → null', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('reject', PLAN, 'no'), '2026-12-04T09:02:00Z'));
    expect(await forRequest()).toBeNull();
  });
  it("the card's newest answer decides: approve then reject of the same card → null", async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z'), userDetail('D3', card('reject'), '2026-12-04T09:03:00Z'));
    expect(await forRequest()).toBeNull();
  });
  it("another card's later answer does not hide this card's approve", async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z'), userDetail('D3', card('reject', 'another plan'), '2026-12-04T09:03:00Z'));
    expect((await forRequest())?.DetailID).toBe('D2');
  });
  it('plain text after the request is not an answer → null', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', 'yes build it', '2026-12-04T09:02:00Z'));
    expect(await forRequest()).toBeNull();
  });
  it('a presenting run with no conversation → null', async () => {
    db['MJ: AI Agent Runs'][0].ConversationID = null;
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z'));
    expect(await forRequest()).toBeNull();
  });
  it('no presented plan text → null', async () => {
    db['MJ: Conversation Details'].push(userDetail('D2', card('approve'), '2026-12-04T09:02:00Z'));
    expect(await forRequest(null)).toBeNull();
  });
});

describe('ChatPlanAnswer.PresentingRequests', () => {
  it('returns the Plan-step requests of the agent in the conversation, newest first, with plan text and claim', async () => {
    const Q2 = 'D2000000-0000-4000-8000-000000000002';
    const S2 = 'C2000000-0000-4000-8000-000000000002';
    db['MJ: AI Agent Requests'].push({ ID: Q2, Status: 'Responded', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S2, OriginatingTaskID: null, __mj_CreatedAt: '2026-12-04T09:05:00Z' });
    db['MJ: AI Agent Run Steps'].push({ ID: S2, StepName: 'Plan Presented for Approval', StepType: 'Plan', InputData: JSON.stringify({ plan: 'second' }) });
    db['MJ: ML Build Approval Claims'].push({ ID: 'K1', AgentRequestID: Q2 });
    const found = await ChatPlanAnswer.PresentingRequests(CONV, MDA, provider, caller);
    expect(found).toEqual([
      { RequestID: Q2, Status: 'Responded', OriginatingAgentRunID: R1, PlanText: 'second', HasClaim: true },
      { RequestID: Q1, Status: 'Requested', OriginatingAgentRunID: R1, PlanText: PLAN, HasClaim: false },
    ]);
  });
  it("leaves out a request raised by a step that is not the Plan step, and a workflow task's request", async () => {
    db['MJ: AI Agent Run Steps'][0].StepType = 'Chat';
    db['MJ: AI Agent Requests'].push({ ID: 'Q9', Status: 'Requested', AgentID: MDA, OriginatingAgentRunID: R1, OriginatingAgentRunStepID: S1, OriginatingTaskID: 'T1', __mj_CreatedAt: '2026-12-04T09:05:00Z' });
    expect(await ChatPlanAnswer.PresentingRequests(CONV, MDA, provider, caller)).toEqual([]);
  });
});

describe('ChatPlanAnswer.MatchRequest', () => {
  const older: PresentingRequest = { RequestID: 'OLD', Status: 'Requested', OriginatingAgentRunID: 'R-old', PlanText: 'plan A', HasClaim: false };
  const newer: PresentingRequest = { RequestID: 'NEW', Status: 'Requested', OriginatingAgentRunID: 'R-new', PlanText: 'plan B', HasClaim: false };
  it('two open requests: an answer to the older card picks the older request (Review Focus 1)', () => {
    expect(ChatPlanAnswer.MatchRequest([newer, older], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ RequestID: 'OLD' });
  });
  it('both open requests present the same text → ambiguous', () => {
    expect(ChatPlanAnswer.MatchRequest([{ ...newer, PlanText: 'plan A' }, older], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ Refusal: 'ambiguous' });
  });
  it('no request presents the text → no-match', () => {
    expect(ChatPlanAnswer.MatchRequest([newer, older], { Decision: 'approve', Plan: 'plan C', Reason: null })).toEqual({ Refusal: 'no-match' });
  });
  it('after a failed build: the re-presented open request wins over the claimed one with the same text (F-017)', () => {
    const failed: PresentingRequest = { ...older, RequestID: 'FAILED', Status: 'Responded', HasClaim: true };
    const represented: PresentingRequest = { ...older, RequestID: 'REPRESENTED', Status: 'Requested', HasClaim: false };
    expect(ChatPlanAnswer.MatchRequest([represented, failed], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ RequestID: 'REPRESENTED' });
  });
  it('two claimed requests with the same text and no open one → ambiguous', () => {
    const a1: PresentingRequest = { ...older, RequestID: 'C1', Status: 'Responded', HasClaim: true };
    const a2: PresentingRequest = { ...older, RequestID: 'C2', Status: 'Responded', HasClaim: true };
    expect(ChatPlanAnswer.MatchRequest([a1, a2], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ Refusal: 'ambiguous' });
  });
  it('a claimed, Responded request still matches (F-015)', () => {
    expect(ChatPlanAnswer.MatchRequest([{ ...older, Status: 'Responded', HasClaim: true }], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ RequestID: 'OLD' });
  });
  it('an answered, unclaimed request does not match', () => {
    expect(ChatPlanAnswer.MatchRequest([{ ...older, Status: 'Rejected' }], { Decision: 'approve', Plan: 'plan A', Reason: null })).toEqual({ Refusal: 'no-match' });
  });
});
