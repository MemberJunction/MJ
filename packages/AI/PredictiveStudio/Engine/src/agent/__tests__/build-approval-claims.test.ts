/**
 * A2 attack list — the approval claim (`BuildApprovalClaims`, D5-23) and its write guard: attacks 15 and 17.
 *
 * The claim table is an in-memory fake with the migration's unique index on `AgentRequestID`; each fake row's `Save()`
 * runs the registered guard's `CheckSave` first (as `BaseEntity.Save` runs `PreSave` hooks), then the index. Test doubles:
 * the claim entity (`Object.create` on the generated class, so the guard's `instanceof` holds, with its fields as
 * plain properties), the provider (`GetEntityObject`) and `RunView` (spied); each is cast where it is handed over.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, UserInfo, type BaseEntity, type IMetadataProvider } from '@memberjunction/core';
import { MJMLBuildApprovalClaimEntity } from '@memberjunction/core-entities';
import { BuildApprovalClaims } from '../build-approval-claims';
import { BuildApprovalClaimWriteAuthorisations } from '../build-approval-claim-write-authorisations';

type Outcome = MJMLBuildApprovalClaimEntity['Outcome'];
interface Stored { ID: string; AgentRequestID: string; ClaimingAgentRunID: string; PlanHash: string; Outcome: Outcome; MLTrainingPipelineID: string | null }

let table: Stored[];
let nextId: number;
const user = { ID: 'U1', Type: 'User' } as unknown as UserInfo;

/** A claim row double: the generated class's prototype, its fields, dirty tracking and a Save through the guard. */
function claimRow(stored: Stored | null): MJMLBuildApprovalClaimEntity {
  const e = Object.create(MJMLBuildApprovalClaimEntity.prototype) as MJMLBuildApprovalClaimEntity;
  const values: Stored = stored ? { ...stored } : { ID: '', AgentRequestID: '', ClaimingAgentRunID: '', PlanHash: '', Outcome: 'claimed', MLTrainingPipelineID: null };
  const old: Stored = { ...values };
  let saved = stored !== null;
  const fields = Object.keys(values) as (keyof Stored)[];
  for (const f of fields) {
    Object.defineProperty(e, f, { get: () => values[f], set: (v: never) => { values[f] = v; }, configurable: true });
  }
  Object.defineProperty(e, 'EntityInfo', { get: () => ({ Name: 'MJ: ML Build Approval Claims' }) });
  Object.defineProperty(e, 'IsSaved', { get: () => saved });
  Object.defineProperty(e, 'Fields', { get: () => fields.map((f) => ({ Name: f, Dirty: values[f] !== old[f], OldValue: old[f] })) });
  Object.defineProperty(e, 'GetFieldByName', { value: (n: keyof Stored) => ({ Name: n, Dirty: values[n] !== old[n], OldValue: old[n], Value: values[n] }) });
  Object.defineProperty(e, 'NewRecord', { value: () => true });
  Object.defineProperty(e, 'LatestResult', { get: () => ({ CompleteMessage: lastMessage }) });
  let lastMessage = '';
  Object.defineProperty(e, 'Save', {
    value: async () => {
      await Promise.resolve(); // a save is asynchronous: other work interleaves before it reaches the hook
      const verdict = BuildApprovalClaims.CheckSave(e as unknown as BaseEntity);
      if (verdict !== true) { lastMessage = String(verdict); return false; }
      if (!saved) {
        if (table.some((r) => r.AgentRequestID === values.AgentRequestID)) { lastMessage = 'Cannot insert duplicate key row (UQ_MLBuildApprovalClaim_AgentRequestID)'; return false; }
        values.ID = `CL${nextId++}`;
        table.push({ ...values });
        saved = true;
      } else {
        const i = table.findIndex((r) => r.ID === values.ID);
        table[i] = { ...values };
      }
      Object.assign(old, values);
      return true;
    },
  });
  Object.defineProperty(e, 'Load', { value: async (id: string) => { const r = table.find((x) => x.ID === id); if (!r) return false; Object.assign(values, r); Object.assign(old, r); saved = true; return true; } });
  return e;
}

const provider = {
  GetEntityObject: vi.fn(async () => claimRow(null)),
} as unknown as IMetadataProvider;

beforeEach(() => {
  table = [];
  nextId = 1;
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: vi.fn(async (p: { ExtraFilter?: string }) => {
      const id = /AgentRequestID\s*=\s*'([^']+)'/i.exec(p.ExtraFilter ?? '')?.[1];
      return { Success: true, Results: table.filter((r) => r.AgentRequestID === id) };
    }),
  } as unknown as RunView);
});
afterEach(() => vi.restoreAllMocks());

describe('BuildApprovalClaims.Claim', () => {
  it('claims an unclaimed approval once, Outcome claimed', async () => {
    const r = await BuildApprovalClaims.Claim('REQ1', 'RUN1', 'a'.repeat(64), provider, user);
    expect(r).toEqual({ Claimed: true, ClaimID: 'CL1' });
    expect(table).toEqual([{ ID: 'CL1', AgentRequestID: 'REQ1', ClaimingAgentRunID: 'RUN1', PlanHash: 'a'.repeat(64), Outcome: 'claimed', MLTrainingPipelineID: null }]);
  });

  it('a second claim of the same request → consumed, naming the first claim', async () => {
    await BuildApprovalClaims.Claim('REQ1', 'RUN1', 'a'.repeat(64), provider, user);
    expect(await BuildApprovalClaims.Claim('REQ1', 'RUN2', 'a'.repeat(64), provider, user)).toEqual({ kind: 'consumed', claimId: 'CL1' });
    expect(table).toHaveLength(1);
  });

  it('attack 15: two concurrent claims of one Approved request → exactly one claim row, one Claimed, one consumed', async () => {
    const [a, b] = await Promise.all([
      BuildApprovalClaims.Claim('REQ1', 'RUN1', 'a'.repeat(64), provider, user),
      BuildApprovalClaims.Claim('REQ1', 'RUN2', 'a'.repeat(64), provider, user),
    ]);
    const claimed = [a, b].filter((x) => 'Claimed' in x);
    const consumed = [a, b].filter((x) => 'kind' in x && x.kind === 'consumed');
    expect(claimed).toHaveLength(1);
    expect(consumed).toHaveLength(1);
    expect(table).toHaveLength(1);
  });
});

describe('BuildApprovalClaims.Settle', () => {
  it('records built or failed and the pipeline, once', async () => {
    const c = await BuildApprovalClaims.Claim('REQ1', 'RUN1', 'a'.repeat(64), provider, user);
    if (!('Claimed' in c)) throw new Error('not claimed');
    await BuildApprovalClaims.Settle(c.ClaimID, 'failed', null, provider, user);
    expect(table[0].Outcome).toBe('failed');
    await expect(BuildApprovalClaims.Settle(c.ClaimID, 'built', 'P1', provider, user)).rejects.toThrow();
    expect(table[0].Outcome).toBe('failed');
  });
});

describe('attack 17: every other writer of a claim row is refused by the guard', () => {
  beforeEach(async () => {
    await BuildApprovalClaims.Claim('REQ1', 'RUN1', 'a'.repeat(64), provider, user);
  });

  it('a create outside Claim (GraphQL create, an Update Record action, any server save) is refused', async () => {
    const row = claimRow(null);
    row.AgentRequestID = 'REQ2';
    row.ClaimingAgentRunID = 'RUN9';
    row.PlanHash = 'b'.repeat(64);
    expect(await row.Save()).toBe(false);
    expect(row.LatestResult.CompleteMessage).toMatch(/build approval claim/i);
    expect(table).toHaveLength(1);
  });

  it('an update of Outcome outside Settle (a GraphQL update, a loaded row saved by server code) is refused', async () => {
    const row = claimRow(table[0]);
    row.Outcome = 'built';
    expect(await row.Save()).toBe(false);
    expect(table[0].Outcome).toBe('claimed');
  });

  it('a delete is refused', () => {
    const row = claimRow(table[0]);
    expect(BuildApprovalClaims.CheckDelete(row as unknown as BaseEntity)).not.toBe(true);
  });

  it('Settle cannot change anything but Outcome and the pipeline', () => {
    const row = claimRow(table[0]);
    BuildApprovalClaimWriteAuthorisations.Instance.AuthoriseSettle(row);
    row.PlanHash = 'c'.repeat(64);
    row.Outcome = 'built';
    expect(BuildApprovalClaims.CheckSave(row as unknown as BaseEntity)).not.toBe(true);
  });

  it('a client save interleaved with a Claim in flight (same process) is still refused: the authorisation is the instance', async () => {
    const intruder = claimRow(null);
    intruder.AgentRequestID = 'REQ3';
    intruder.ClaimingAgentRunID = 'RUN9';
    intruder.PlanHash = 'b'.repeat(64);
    const [claim, intruded] = await Promise.all([
      BuildApprovalClaims.Claim('REQ4', 'RUN4', 'a'.repeat(64), provider, user),
      intruder.Save(),
    ]);
    expect(claim).toMatchObject({ Claimed: true });
    expect(intruded).toBe(false);
    expect(table.map((r) => r.AgentRequestID).sort()).toEqual(['REQ1', 'REQ4']);
  });

  it('another entity is never checked', () => {
    const other = { EntityInfo: { Name: 'MJ: ML Models' } } as unknown as BaseEntity;
    expect(BuildApprovalClaims.CheckSave(other)).toBe(true);
    expect(BuildApprovalClaims.CheckDelete(other)).toBe(true);
  });
});

describe('HeldApproval: the builder re-reads the claim and its request\'s answer', () => {
  const CLAIM = 'CL000000-0000-4000-8000-000000000001';
  const PARENT = 'B1000000-0000-4000-8000-000000000001';
  const REQ = 'D1000000-0000-4000-8000-000000000001';
  const PERSON = 'E1000000-0000-4000-8000-000000000001';
  const respondedAt = new Date('2026-12-02T19:20:00Z');

  interface ClaimAndRequestInput {
    Status: string;
    ResponseData: string | null;
    claimLoaded?: boolean;
    outcome?: string;
    claimingAgentRunId?: string;
    claimPlanHash?: string;
    requestLoaded?: boolean;
    responseByUserId?: string | null;
  }

  /** A provider whose claim and request load as given; request fields are the answer under test. */
  function providerWith(input: ClaimAndRequestInput): IMetadataProvider {
    const claim = {
      Load: async () => input.claimLoaded ?? true,
      Outcome: input.outcome ?? 'claimed',
      ClaimingAgentRunID: input.claimingAgentRunId ?? PARENT,
      PlanHash: input.claimPlanHash ?? 'H1',
      AgentRequestID: REQ,
      ClaimedAt: respondedAt,
    };
    const req = {
      Load: async () => input.requestLoaded ?? true,
      ResponseByUserID: input.responseByUserId === undefined ? PERSON : input.responseByUserId,
      RespondedAt: respondedAt,
      Status: input.Status,
      ResponseData: input.ResponseData,
    };
    return {
      GetEntityObject: async (name: string) => (name === 'MJ: AI Agent Requests' ? req : claim),
    } as unknown as IMetadataProvider;
  }
  const held = (p: IMetadataProvider) => BuildApprovalClaims.HeldApproval(CLAIM, PARENT, 'H1', 'P1', p, user);

  it('an Approved request → the approval', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null }))).toMatchObject({ requestId: REQ, approvedBy: { kind: 'human', userId: PERSON } });
  });
  it('the Agent Requests inbox answer (Responded, decision approve) → the approval', async () => {
    const p = providerWith({ Status: 'Responded', ResponseData: JSON.stringify({ plan: 'x', decision: 'approve' }) });
    expect(await held(p)).toMatchObject({ requestId: REQ, planHash: 'H1' });
  });
  it('Responded with decision reject → null', async () => {
    expect(await held(providerWith({ Status: 'Responded', ResponseData: JSON.stringify({ decision: 'reject' }) }))).toBeNull();
  });
  it('missing claim → null', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, claimLoaded: false }))).toBeNull();
  });
  it.each(['built', 'failed'])('claim with Outcome %s → null', async (outcome) => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, outcome }))).toBeNull();
  });
  it('claim held by another parent run → null', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, claimingAgentRunId: 'B2000000-0000-4000-8000-000000000002' }))).toBeNull();
  });
  it('claim for a different PlanHash → null', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, claimPlanHash: 'H2' }))).toBeNull();
  });
  it('missing request → null', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, requestLoaded: false }))).toBeNull();
  });
  it('request with no ResponseByUserID → null', async () => {
    expect(await held(providerWith({ Status: 'Approved', ResponseData: null, responseByUserId: null }))).toBeNull();
  });
  it.each(['Requested', 'Rejected'])('request in non-approving status %s → null', async (Status) => {
    expect(await held(providerWith({ Status, ResponseData: null }))).toBeNull();
  });
});

describe('PR 6 Task 3: a chat approval is recorded on its request and honoured by HeldApproval', () => {
  const CLAIM = 'CL000000-0000-4000-8000-0000000000C1';
  const CLAIMING_RUN = 'B3000000-0000-4000-8000-000000000003';
  const PRESENTING_RUN = 'B1000000-0000-4000-8000-000000000001';
  const STEP = 'C1000000-0000-4000-8000-000000000001';
  const REQ = 'D1000000-0000-4000-8000-000000000001';
  const CONV = 'C0000000-0000-4000-8000-0000000000C1';
  const DETAIL = 'DB000000-0000-4000-8000-000000000001';
  const PERSON = 'E1000000-0000-4000-8000-000000000001';
  const PLAN = '## Plan\nPredict Renewed from Tenure.';
  const answeredAt = new Date('2026-12-04T09:04:00Z');
  const approval = { DetailID: DETAIL, UserID: PERSON, RespondedAt: answeredAt, ResponseData: JSON.stringify({ plan: PLAN, decision: 'approve' }) };

  interface RequestState { Status: string; ResponseData: string | null; ResponseByUserID: string | null; RespondedAt: Date | null; ResumingAgentRunID: string | null; ResponseSource: string | null }
  let request: RequestState;
  let requestSaves: RequestState[];
  let saveSucceeds: boolean;
  let rows: Record<string, Array<Record<string, string | null>>>;

  function card(decision: string, plan: string = PLAN): string {
    return `@${JSON.stringify({ _mode: 'form', action: 'formSubmit', title: 'Review Plan', fields: [{ name: 'plan', value: plan }, { name: 'decision', value: decision }] })}`;
  }
  function requestDouble(): object {
    const e = {
      Load: async () => true,
      ID: REQ, OriginatingAgentRunID: PRESENTING_RUN, OriginatingAgentRunStepID: STEP, RequestForUserID: PERSON, __mj_CreatedAt: new Date('2026-12-04T09:01:00Z'),
      LatestResult: { CompleteMessage: 'the save failed' },
      Save: async () => { if (!saveSucceeds) return false; requestSaves.push({ ...state }); Object.assign(request, state); return true; },
    };
    const state: RequestState = { ...request };
    for (const f of Object.keys(state) as (keyof RequestState)[]) {
      Object.defineProperty(e, f, { get: () => state[f], set: (v: never) => { state[f] = v; }, enumerable: true });
    }
    return e;
  }
  function chatProvider(claimOutcome = 'claimed'): IMetadataProvider {
    const claim = { Load: async () => true, ID: CLAIM, Outcome: claimOutcome, ClaimingAgentRunID: CLAIMING_RUN, PlanHash: 'H1', AgentRequestID: REQ, ClaimedAt: new Date('2026-12-04T09:05:00Z') };
    return { GetEntityObject: async (name: string) => (name === 'MJ: AI Agent Requests' ? requestDouble() : claim) } as unknown as IMetadataProvider;
  }

  beforeEach(() => {
    request = { Status: 'Requested', ResponseData: null, ResponseByUserID: null, RespondedAt: null, ResumingAgentRunID: null, ResponseSource: null };
    requestSaves = [];
    saveSucceeds = true;
    rows = {
      'MJ: AI Agent Run Steps': [{ ID: STEP, StepName: 'Plan Presented for Approval', StepType: 'Plan', InputData: JSON.stringify({ plan: PLAN }) }],
      'MJ: AI Agent Runs': [{ ID: PRESENTING_RUN, ConversationID: CONV, ConversationDetailID: null }],
      'MJ: Conversation Details': [{ ID: DETAIL, ConversationID: CONV, Role: 'User', UserID: PERSON, Message: card('approve'), BranchID: null, __mj_CreatedAt: answeredAt.toISOString() }],
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (p: { EntityName: string }) => ({ Success: true, Results: rows[p.EntityName] ?? [] })),
      RunViews: vi.fn(async (ps: { EntityName: string }[]) => ps.map((p) => ({ Success: true, Results: rows[p.EntityName] ?? [] }))),
    } as unknown as RunView);
  });

  it('RecordChatAnswer on a Requested request saves Responded with the answer and ResumingAgentRunID = the claiming run (no second run)', async () => {
    expect(await BuildApprovalClaims.RecordChatAnswer(REQ, CLAIMING_RUN, approval, chatProvider(), user)).toBe(true);
    expect(requestSaves).toEqual([expect.objectContaining({
      Status: 'Responded', ResponseData: approval.ResponseData, RespondedAt: answeredAt, ResumingAgentRunID: CLAIMING_RUN, ResponseSource: 'Conversation',
    })]);
  });
  it('RecordChatAnswer on an answered request saves nothing and returns false (idempotent)', async () => {
    request.Status = 'Responded';
    expect(await BuildApprovalClaims.RecordChatAnswer(REQ, CLAIMING_RUN, approval, chatProvider(), user)).toBe(false);
    expect(requestSaves).toEqual([]);
  });
  it('RecordChatAnswer whose save fails returns false (the next turn repairs it)', async () => {
    saveSucceeds = false;
    expect(await BuildApprovalClaims.RecordChatAnswer(REQ, CLAIMING_RUN, approval, chatProvider(), user)).toBe(false);
  });
  it('RepairChatAnswer: a claim on a still-Requested request records the chat answer (F-004)', async () => {
    expect(await BuildApprovalClaims.RepairChatAnswer(CLAIM, chatProvider(), user)).toBe(true);
    expect(requestSaves).toEqual([expect.objectContaining({ Status: 'Responded', ResumingAgentRunID: CLAIMING_RUN })]);
  });
  it('RepairChatAnswer: a claim whose request is already answered changes nothing', async () => {
    request.Status = 'Responded';
    expect(await BuildApprovalClaims.RepairChatAnswer(CLAIM, chatProvider(), user)).toBe(false);
    expect(requestSaves).toEqual([]);
  });
  it('HeldApproval: a chat-approved claim (request recorded Responded with no responder) → the approval, by the person who answered', async () => {
    request = { ...request, Status: 'Responded', ResponseData: approval.ResponseData, RespondedAt: answeredAt, ResumingAgentRunID: CLAIMING_RUN };
    expect(await BuildApprovalClaims.HeldApproval(CLAIM, CLAIMING_RUN, 'H1', 'P1', chatProvider(), user)).toEqual({
      planId: 'P1', planHash: 'H1', approvedBy: { kind: 'human', userId: PERSON }, conversationDetailId: DETAIL, approvedAt: answeredAt.toISOString(), requestId: REQ,
    });
  });
  it('HeldApproval: a chat-approved claim whose request is still Requested (the record save failed) → the approval', async () => {
    expect(await BuildApprovalClaims.HeldApproval(CLAIM, CLAIMING_RUN, 'H1', 'P1', chatProvider(), user)).toMatchObject({ approvedBy: { kind: 'human', userId: PERSON }, requestId: REQ });
  });
  it('HeldApproval: a chat approval whose detail was edited after the claim (now a reject) → null', async () => {
    rows['MJ: Conversation Details'][0].Message = card('reject');
    expect(await BuildApprovalClaims.HeldApproval(CLAIM, CLAIMING_RUN, 'H1', 'P1', chatProvider(), user)).toBeNull();
  });
  it('HeldApproval: a chat approval whose detail was edited after the claim (its plan text changed) → null', async () => {
    rows['MJ: Conversation Details'][0].Message = card('approve', `${PLAN}\nand churn`);
    expect(await BuildApprovalClaims.HeldApproval(CLAIM, CLAIMING_RUN, 'H1', 'P1', chatProvider(), user)).toBeNull();
  });
  it('HeldApproval: a settled claim is not held, whatever the chat says', async () => {
    expect(await BuildApprovalClaims.HeldApproval(CLAIM, CLAIMING_RUN, 'H1', 'P1', chatProvider('failed'), user)).toBeNull();
  });
});
