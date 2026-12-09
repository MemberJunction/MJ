// Runs under vitest.db.config.ts against the PR's private database, never the unit run.
//
// PR 6 Tasks 2–3 — a plan approved on the card in Chat, under bad timing (F-015, review r1). A chat turn's run has no
// LastRunID; it joins its conversation's presenting session, takes the claim, then records the answer on the request
// (`BuildApprovalClaims.RecordChatAnswer`). Each case seeds a scratch conversation through the generated entities — the
// presenting run, its Plan step and request, the person's card answer (saved by the person, inside a client CRUD
// boundary, so `PlanAnswerAuthorshipGuard` lets it through) — and drives the Engine's own seams (`Resolve`, `Claim`,
// `RecordChatAnswer`, the session lock, `SessionOf`). A dispatched build is a taken claim: only the run holding a claim
// dispatches the Pipeline Builder. Teardown deletes every scratch row by the file's tag (claim and decision-log rows
// refuse entity deletes, so teardown is SQL).
//
//  Task 2 (1) a second chat turn while the claiming run is live → session-busy, no new present-plan row;
//  Task 2 (2) the same follow-up after the build settled → consumed (built), one decision-log session;
//  Task 3 (a) chat approve, then a stale inbox save of the same request → one claim, one build;
//  Task 3 (b) two concurrent chat turns with the same answer → one claim.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import sql from 'mssql';
import { ServerOperationScopeManager, type BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  MJAIAgentRequestEntity, MJAIAgentRunEntity, MJAIAgentRunStepEntity, MJConversationDetailEntity, MJConversationEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import {
  AgentControlPath, AgentDecisionLog, AgentSessionLease, BuildApprovalClaims, BuildApprovalResolver, ChatPlanAnswer,
} from '@memberjunction/predictive-studio';
import type { BuildApproval, ModelingPlanSpec } from '@memberjunction/predictive-studio-core';
import { BootstrapIntegrationServer, type IntegrationBootstrapContext } from '@memberjunction/testing-integration';
import { TruthConnection } from '../db/connection';
import { ConsoleCapture } from './fixtures/console-capture';

const TAG = `PSChatRace-${Date.now()}`;
const BOOTSTRAP_TIMEOUT_MS = 120_000;
/** The person who presents, approves and builds (a `User`, not the system user; may create ML pipelines and models). */
const PERSON_EMAIL = 'ps-demo@ps-demo.test';
/** How long a resumed run the framework may start is given to settle before the case reads the rows. */
const RESUME_SETTLE_MS = 180_000;
/** The poll interval while waiting for a resumed run to settle. */
const RESUME_POLL_MS = 2_000;

let server: IntegrationBootstrapContext;
let pool: sql.ConnectionPool;
let person: UserInfo;
let agentId: string;

const PLAN: ModelingPlanSpec = {
  Goal: `Predict renewal (${TAG})`,
  TargetDefinition: { EntityName: 'PS Truth: W1_MembershipYear', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
  CandidateSources: [], CandidateFeatures: [{ Name: 'Plan', SourceRef: 'Plan', Kind: 'categorical', Why: 'membership plan' }], LeakageNotes: [],
  ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: ['Plan'], Rationale: 'baseline', Priority: 1 }],
  ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 }, ProposedBudget: {},
};
const HASH = AgentControlPath.PlanHash(PLAN);
const PLAN_TEXT = AgentControlPath.RenderPlan(PLAN);

/** One seeded conversation: the presenting run, its request, and the conversation. */
interface Seeded {
  readonly ConversationID: string;
  readonly PresentingRunID: string;
  readonly RequestID: string;
}

/** `[schema].[table]` of an entity, read from metadata so no schema name is written here. */
function tableOf(provider: IMetadataProvider, entityName: string): string {
  const entity = provider.EntityByName(entityName);
  if (!entity) throw new Error(`entity ${entityName} is not in metadata`);
  return `[${entity.SchemaName}].[${entity.BaseTable}]`;
}

/** Saves a new row of `entityName` as `user` with `fill` applied; throws with the provider's message when it fails. */
async function createRow<T extends BaseEntity>(entityName: string, user: UserInfo, fill: (row: T) => void): Promise<T> {
  const row = await server.Provider.GetEntityObject<T>(entityName, user);
  row.NewRecord();
  fill(row);
  if (!(await row.Save())) throw new Error(`fixture ${entityName} did not save: ${row.LatestResult?.CompleteMessage}`);
  return row;
}

/** A plan card's answer as the card writes it. */
function card(decision: 'approve' | 'reject', plan: string = PLAN_TEXT): string {
  return `@${JSON.stringify({ _mode: 'form', action: 'formSubmit', title: 'Review Plan', fields: [{ name: 'plan', value: plan }, { name: 'decision', value: decision }] })}`;
}

/** Seeds a conversation whose presenting run presented `PLAN` and raised an open Plan-step request, with its log row. */
async function seedPresented(label: string): Promise<Seeded> {
  const conversation = await createRow<MJConversationEntity>('MJ: Conversations', person, (c) => { c.Name = `${TAG} ${label}`; c.UserID = person.ID; });
  const presenting = await createRow<MJAIAgentRunEntity>('MJ: AI Agent Runs', server.User, (r) => {
    r.AgentID = agentId; r.UserID = person.ID; r.ConversationID = conversation.ID; r.Status = 'AwaitingFeedback'; r.StartedAt = new Date();
    r.FinalPayload = JSON.stringify({ ...PLAN, PlanHash: HASH, PlanId: `${TAG}-${label}` });
  });
  const step = await createRow<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', server.User, (s) => {
    s.AgentRunID = presenting.ID; s.StepNumber = 1; s.StepName = ChatPlanAnswer.PLAN_STEP_NAME; s.StepType = 'Plan'; s.Status = 'Completed';
    s.StartedAt = new Date(); s.InputData = JSON.stringify({ plan: PLAN_TEXT });
  });
  const request = await createRow<MJAIAgentRequestEntity>('MJ: AI Agent Requests', server.User, (q) => {
    q.AgentID = agentId; q.RequestForUserID = person.ID; q.Status = 'Requested'; q.Request = `Approve the plan (${TAG})`; q.RequestedAt = new Date();
    q.OriginatingAgentRunID = presenting.ID; q.OriginatingAgentRunStepID = step.ID;
  });
  const appended = await AgentDecisionLog.Append({
    sessionRunId: presenting.ID, agentRunId: presenting.ID, agentRunStepId: null, step: 1, decision: 'present-plan',
    inputs: { promptRunId: null, toolCalls: [], payloadHash: HASH }, resultingPayloadHash: HASH, rationale: `presented (${TAG})`,
    replay: { promptId: null, promptVersionHash: null, parameters: null }, buildApprovalRequestId: null,
  }, server.Provider, server.User);
  if (typeof appended !== 'string') throw new Error(`the present-plan row was refused: ${JSON.stringify(appended)}`);
  return { ConversationID: conversation.ID, PresentingRunID: presenting.ID, RequestID: request.ID };
}

/** The person's Approve on the card: their own client save of a `Role='User'` detail. */
async function personApproves(conversationId: string): Promise<void> {
  await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => createRow<MJConversationDetailEntity>('MJ: Conversation Details', person, (d) => {
    d.ConversationID = conversationId; d.Role = 'User'; d.UserID = person.ID; d.Message = card('approve');
  }));
}

/** A chat turn's run: no LastRunID, in the conversation, `Running` (as the framework leaves a turn in progress). */
async function chatTurnRun(conversationId: string): Promise<MJAIAgentRunEntity> {
  return createRow<MJAIAgentRunEntity>('MJ: AI Agent Runs', server.User, (r) => {
    r.AgentID = agentId; r.UserID = person.ID; r.ConversationID = conversationId; r.Status = 'Running'; r.StartedAt = new Date(); r.LastRunID = null;
  });
}

/** One chat turn's approval path, as the orchestrator runs it: resolve, then (when approved) claim → record. */
async function chatTurn(run: MJAIAgentRunEntity): Promise<{ Approval: Awaited<ReturnType<typeof BuildApprovalResolver.Resolve>>; Claimed: boolean }> {
  const approval = await BuildApprovalResolver.Resolve(run, HASH, server.Provider, person);
  if (!isApproval(approval)) return { Approval: approval, Claimed: false };
  const claim = await BuildApprovalClaims.Claim(approval.requestId, run.ID, HASH, server.Provider, person);
  if (!('Claimed' in claim)) return { Approval: approval, Claimed: false };
  await BuildApprovalClaims.RepairChatAnswer(claim.ClaimID, server.Provider, person);
  return { Approval: approval, Claimed: true };
}

function isApproval(value: Awaited<ReturnType<typeof BuildApprovalResolver.Resolve>>): value is BuildApproval {
  return 'planHash' in value;
}

/** Sets a run's status (a turn ends, or the build settles). */
async function setRunStatus(runId: string, status: MJAIAgentRunEntity['Status']): Promise<void> {
  const run = await server.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', server.User);
  if (!(await run.Load(runId))) throw new Error(`run ${runId} not found`);
  run.Status = status;
  if (status !== 'Running') run.CompletedAt = new Date();
  if (!(await run.Save())) throw new Error(`run ${runId} did not save: ${run.LatestResult?.CompleteMessage}`);
}

async function count(query: string, id: string): Promise<number> {
  const r = await pool.request().input('ID', sql.UniqueIdentifier, id).query<{ N: number }>(query);
  return r.recordset[0]?.N ?? 0;
}
const claimsOf = (requestId: string): Promise<number> => count(`SELECT COUNT(*) AS N FROM ${tableOf(server.Provider, 'MJ: ML Build Approval Claims')} WHERE AgentRequestID = @ID`, requestId);
const presentPlanRowsOf = (sessionRunId: string): Promise<number> =>
  count(`SELECT COUNT(*) AS N FROM ${tableOf(server.Provider, 'MJ: Agent Decision Logs')} WHERE SessionRunID = @ID AND Decision = 'present-plan'`, sessionRunId);

/** The runs the framework started by resuming `presentingRunId` (LastRunID = it), once none is `Running`. */
async function settledResumedRuns(presentingRunId: string): Promise<Array<{ ID: string; Status: string }>> {
  const runs = tableOf(server.Provider, 'MJ: AI Agent Runs');
  const deadline = Date.now() + RESUME_SETTLE_MS;
  for (;;) {
    const r = await pool.request().input('ID', sql.UniqueIdentifier, presentingRunId)
      .query<{ ID: string; Status: string }>(`SELECT CAST(ID AS NVARCHAR(36)) AS ID, Status FROM ${runs} WHERE LastRunID = @ID`);
    if (r.recordset.every((x) => x.Status !== 'Running') || Date.now() > deadline) return r.recordset;
    await new Promise((resolve) => setTimeout(resolve, RESUME_POLL_MS));
  }
}

/** Pipeline Builder runs started under any of `parentRunIds`. */
async function builderRunsUnder(parentRunIds: readonly string[]): Promise<number> {
  if (parentRunIds.length === 0) return 0;
  const runs = tableOf(server.Provider, 'MJ: AI Agent Runs');
  const ids = parentRunIds.map((id) => `'${id.replace(/[^0-9A-Fa-f-]/g, '')}'`).join(', ');
  const r = await pool.request().query<{ N: number }>(`SELECT COUNT(*) AS N FROM ${runs} WHERE ParentRunID IN (${ids})`);
  return r.recordset[0]?.N ?? 0;
}

/** Deletes every scratch row of the file (children first), by the tagged conversations. */
async function deleteScratch(): Promise<void> {
  const t = (entityName: string): string => tableOf(server.Provider, entityName);
  await pool.request().input('Prefix', sql.NVarChar(255), `${TAG}%`).query(`
    DECLARE @conv TABLE (ID UNIQUEIDENTIFIER); INSERT INTO @conv SELECT ID FROM ${t('MJ: Conversations')} WHERE Name LIKE @Prefix;
    DECLARE @runs TABLE (ID UNIQUEIDENTIFIER); INSERT INTO @runs SELECT ID FROM ${t('MJ: AI Agent Runs')} WHERE ConversationID IN (SELECT ID FROM @conv);
    INSERT INTO @runs SELECT ID FROM ${t('MJ: AI Agent Runs')} WHERE (ParentRunID IN (SELECT ID FROM @runs) OR LastRunID IN (SELECT ID FROM @runs)) AND ID NOT IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: ML Build Approval Claims')} WHERE ClaimingAgentRunID IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: Agent Decision Logs')} WHERE SessionRunID IN (SELECT ID FROM @runs) OR AgentRunID IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: AI Agent Requests')} WHERE OriginatingAgentRunID IN (SELECT ID FROM @runs) OR ResumingAgentRunID IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: AI Agent Run Steps')} WHERE AgentRunID IN (SELECT ID FROM @runs);
    UPDATE ${t('MJ: AI Agent Runs')} SET LastRunID = NULL, ParentRunID = NULL, ConversationDetailID = NULL WHERE ID IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: AI Agent Runs')} WHERE ID IN (SELECT ID FROM @runs);
    DELETE FROM ${t('MJ: Conversation Details')} WHERE ConversationID IN (SELECT ID FROM @conv);
    DELETE FROM ${t('MJ: Conversations')} WHERE ID IN (SELECT ID FROM @conv);`);
}

beforeAll(async () => {
  const boot = await ConsoleCapture.During('log', () => BootstrapIntegrationServer());
  expect(ConsoleCapture.UnexpectedBootstrapLines(boot.Lines)).toEqual([]);
  server = boot.Result;
  pool = await TruthConnection.OpenPool();
  const found = UserCache.Instance.Users.find((u) => u.Email?.toLowerCase() === PERSON_EMAIL);
  if (!found) throw new Error(`the person ${PERSON_EMAIL} is not a user of this database`);
  person = found;
  const id = await ChatPlanAnswer.OrchestratorAgentID(server.Provider, server.User);
  if (!id) throw new Error('the Model Development Agent is not in this database');
  agentId = id;
}, BOOTSTRAP_TIMEOUT_MS);

afterAll(async () => {
  if (pool && server) await deleteScratch();
  await pool?.close();
  await server?.ClosePool();
});

describe('PR 6: a plan approved on the card in Chat, under bad timing', () => {
  it('Task 2 (1): a second chat turn while the claiming run is live → session-busy, and no new present-plan row', async () => {
    const seeded = await seedPresented('t2-1');
    await personApproves(seeded.ConversationID);
    const claiming = await chatTurnRun(seeded.ConversationID);
    expect((await chatTurn(claiming)).Claimed).toBe(true);
    const request = await server.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', server.User);
    expect(await request.Load(seeded.RequestID)).toBe(true);
    expect(request.Status).toBe('Responded');
    expect(UUIDsEqual(request.ResumingAgentRunID ?? '', claiming.ID)).toBe(true);

    const follow = await chatTurnRun(seeded.ConversationID);
    const session = await BuildApprovalResolver.SessionRuns(follow, server.Provider, person);
    expect(session.map((r) => r.ID.toUpperCase())).toEqual([follow.ID.toUpperCase(), seeded.PresentingRunID.toUpperCase()]);
    const work = async (): Promise<'ran'> => 'ran';
    const turn = await AgentSessionLease.WithSessionLock(seeded.PresentingRunID, work, { Provider: server.Provider, ContextUser: person }, {
      CurrentRunID: follow.ID, SessionRunIDs: session.map((r) => r.ID), ConversationID: seeded.ConversationID, AgentID: agentId,
    });
    expect(turn).toEqual({ kind: 'session-busy', liveRunId: expect.stringMatching(new RegExp(claiming.ID, 'i')) });
    expect(await BuildApprovalResolver.Resolve(follow, HASH, server.Provider, person)).toEqual({ kind: 'consumed', claimId: expect.any(String) });
    expect(await presentPlanRowsOf(seeded.PresentingRunID)).toBe(1);
    expect(await claimsOf(seeded.RequestID)).toBe(1);
  });

  it('Task 2 (2): the same follow-up after the build settled → the turn proceeds, consumed (built), one decision-log session', async () => {
    const seeded = await seedPresented('t2-2');
    await personApproves(seeded.ConversationID);
    const claiming = await chatTurnRun(seeded.ConversationID);
    expect((await chatTurn(claiming)).Claimed).toBe(true);
    const claim = await BuildApprovalClaims.ForRequest(seeded.RequestID, server.Provider, person);
    if (!claim) throw new Error('no claim');
    await BuildApprovalClaims.Settle(claim.ID, 'built', null, server.Provider, person);
    await setRunStatus(claiming.ID, 'Completed');

    const follow = await chatTurnRun(seeded.ConversationID);
    const session = await BuildApprovalResolver.SessionRuns(follow, server.Provider, person);
    const turn = await AgentSessionLease.WithSessionLock(seeded.PresentingRunID, async () => 'ran' as const, { Provider: server.Provider, ContextUser: person }, {
      CurrentRunID: follow.ID, SessionRunIDs: session.map((r) => r.ID), ConversationID: seeded.ConversationID, AgentID: agentId,
    });
    expect(turn).toBe('ran');
    expect(await BuildApprovalResolver.Resolve(follow, HASH, server.Provider, person)).toEqual({ kind: 'consumed', claimId: claim.ID });
    expect((await BuildApprovalClaims.ForRequest(seeded.RequestID, server.Provider, person))?.Outcome).toBe('built');
    const claimingSession = await AgentDecisionLog.SessionOf(claiming, server.Provider, person);
    const followSession = await AgentDecisionLog.SessionOf(follow, server.Provider, person);
    expect(claimingSession.toUpperCase()).toBe(seeded.PresentingRunID.toUpperCase());
    expect(followSession.toUpperCase()).toBe(seeded.PresentingRunID.toUpperCase());
  });

  it('Task 3 (a): chat approve, then a stale inbox save of the same request → one claim, one build', async () => {
    const seeded = await seedPresented('t3-a');
    // The inbox loaded the request before the chat approval.
    const stale = await server.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', person);
    expect(await stale.Load(seeded.RequestID)).toBe(true);
    await personApproves(seeded.ConversationID);
    const claiming = await chatTurnRun(seeded.ConversationID);
    expect((await chatTurn(claiming)).Claimed).toBe(true);

    stale.Status = 'Responded';
    stale.ResponseData = JSON.stringify({ plan: PLAN_TEXT, decision: 'approve' });
    stale.ResponseByUserID = person.ID;
    stale.RespondedAt = new Date();
    stale.ResponseSource = 'Dashboard';
    const staleSaved = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => stale.Save());
    // The chat turn ends (its build settles) so a resumed run, if the framework starts one, is not refused as busy by it.
    const claim = await BuildApprovalClaims.ForRequest(seeded.RequestID, server.Provider, person);
    if (!claim) throw new Error('no claim');
    await BuildApprovalClaims.Settle(claim.ID, 'built', null, server.Provider, person);
    await setRunStatus(claiming.ID, 'Completed');

    const resumed = await settledResumedRuns(seeded.PresentingRunID);
    for (const r of resumed) {
      expect(await BuildApprovalResolver.Resolve((await loadRun(r.ID)), HASH, server.Provider, person)).toEqual({ kind: 'consumed', claimId: claim.ID });
    }
    expect(await claimsOf(seeded.RequestID)).toBe(1);
    expect(await builderRunsUnder(resumed.map((r) => r.ID))).toBe(0);
    // What the stale save does: it writes only the fields it changed, so the request keeps the claiming run as its
    // ResumingAgentRunID and the framework (which resumes only when that is null) starts no second run.
    expect(staleSaved).toBe(true);
    const after = await server.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', server.User);
    expect(await after.Load(seeded.RequestID)).toBe(true);
    expect(UUIDsEqual(after.ResumingAgentRunID ?? '', claiming.ID)).toBe(true);
    expect(resumed).toEqual([]);
  });

  it('Task 3 (b): two concurrent chat turns with the same answer → one claim', async () => {
    const seeded = await seedPresented('t3-b');
    await personApproves(seeded.ConversationID);
    const [one, two] = [await chatTurnRun(seeded.ConversationID), await chatTurnRun(seeded.ConversationID)];
    const results = await Promise.all([chatTurn(one), chatTurn(two)]);
    expect(results.filter((r) => r.Claimed)).toHaveLength(1);
    expect(await claimsOf(seeded.RequestID)).toBe(1);
  });
});

async function loadRun(id: string): Promise<MJAIAgentRunEntity> {
  const run = await server.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', server.User);
  if (!(await run.Load(id))) throw new Error(`run ${id} not found`);
  return run;
}
