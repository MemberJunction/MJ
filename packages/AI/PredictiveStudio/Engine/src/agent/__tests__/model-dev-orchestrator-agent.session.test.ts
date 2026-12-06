/**
 * PR 6 Task 2 — a chat turn joins its plan's session. Explorer's chat sends no `lastRunId`, so a chat turn's run has no
 * `LastRunID`; the orchestrator takes the turn lock on the conversation's presenting session (with the conversation's
 * running runs as siblings), rebuilds the presented payload from that session's log, resolves its approval through
 * the conversation, and after a claim reads the claim's facts.
 *
 * Test doubles: the run row (`AgentRun`), the provider (`GetEntityObject` for the claim) and the statics the
 * orchestrator calls at its data seams (`BuildApprovalResolver.SessionRuns`/`Resolve`, `AgentSessionLease.WithSessionLock`,
 * `AgentDecisionLog.SessionOf`/`Rows`, `AgentSessionReplay.Rebuild`, `RunView`), spied. Casts where handed over.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { ExecuteAgentParams, MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import type { ModelingPlanSpec } from '@memberjunction/predictive-studio-core';
import { PredictiveStudioModelDevAgent } from '../model-dev-orchestrator-agent';
import { BuildApprovalResolver, type SessionRun } from '../build-approval-resolver';
import { BuildApprovalClaims } from '../build-approval-claims';
import { AgentSessionLease, type SessionLockOptions } from '../agent-session-lease';
import { AgentDecisionLog, type LoggedDecision } from '../decision-log';
import { AgentSessionReplay } from '../session-replay';
import { AgentControlPath, type AgentControlFacts } from '../control-path';
import type { PredictiveStudioBuilderPayload } from '../pipeline-builder-agent';
import type { RegistryContext } from '../../registry/registry-context';

const MDA = 'A0000000-0000-4000-8000-000000000001';
const CONV = 'C0000000-0000-4000-8000-000000000001';
const PRESENTING = 'B1000000-0000-4000-8000-000000000001';
const CHAT = 'B3000000-0000-4000-8000-000000000003';
const DB_NOW = new Date('2026-12-04T10:00:00.000Z');
const PLAN: ModelingPlanSpec = {
  Goal: 'Predict renewal',
  TargetDefinition: { EntityName: 'PS Truth C1 People', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
  CandidateSources: [], CandidateFeatures: [{ Name: 'Tenure', SourceRef: 'x', Kind: 'numeric', Why: 'y' }], LeakageNotes: [],
  ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: ['Tenure'], Rationale: 'r', Priority: 1 }],
  ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 }, ProposedBudget: {},
};
const HASH = AgentControlPath.PlanHash(PLAN);
const PRESENTED: PredictiveStudioBuilderPayload = { ...PLAN, PlanHash: HASH, PlanId: PRESENTING };

const user = { ID: 'U1' } as UserInfo;
let claimRow: { ID: string; ClaimingAgentRunID: string; Outcome: string } | null;
const provider = {
  GetEntityObject: vi.fn(async () => ({
    Load: async () => claimRow !== null,
    get ClaimingAgentRunID() { return claimRow?.ClaimingAgentRunID ?? ''; },
    get Outcome() { return claimRow?.Outcome ?? ''; },
  })),
} as unknown as IMetadataProvider;

/** Exposes the orchestrator's session seams for one run row. */
class SessionOrchestrator extends PredictiveStudioModelDevAgent {
  constructor(private readonly row: { ID: string; LastRunID: string | null; ConversationID: string | null }) {
    super();
  }
  public override get AgentRun(): MJAIAgentRunEntityExtended | null {
    return { ...this.row, AgentID: MDA, UserID: 'U1', ConversationDetailID: null, Status: 'Running', StartedAt: DB_NOW } as unknown as MJAIAgentRunEntityExtended;
  }
  protected override get CurrentRunID(): string {
    return this.row.ID;
  }
  protected override get ProviderToUse(): IMetadataProvider {
    return provider;
  }
  /** No entity row counts here (D6-T14b-20 is tested in model-dev-orchestrator-agent.test.ts). */
  protected override async CountEntityRows(): Promise<number | null> {
    return null;
  }
  public Turn(params: ExecuteAgentParams): ReturnType<PredictiveStudioModelDevAgent['TakeSessionTurn']> {
    return this.TakeSessionTurn(params);
  }
  public Facts(params: ExecuteAgentParams, payload: PredictiveStudioBuilderPayload): Promise<AgentControlFacts> {
    return this.LoadControlFacts(params, payload);
  }
}

const params = (payload: PredictiveStudioBuilderPayload = {}): ExecuteAgentParams =>
  ({ payload, conversationMessages: [], contextUser: user, agent: { ID: MDA, Name: 'Model Development Agent' } }) as unknown as ExecuteAgentParams;
const sessionRun = (id: string): SessionRun => ({ ID: id }) as SessionRun;
const presentRow: LoggedDecision = {
  ID: 'L1', SessionRunID: PRESENTING, AgentRunID: PRESENTING, AgentRunStepID: null, Step: 1, Decision: 'present-plan', PromptRunID: null,
  ToolCalls: [], PayloadHash: HASH, ResultingPayloadHash: HASH, Rationale: 'presented', BuildApprovalRequestID: null,
};

let lockOptions: SessionLockOptions[];
let lockedSession: string[];
let busyHolder: string | null;
let rebuild: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  lockOptions = [];
  lockedSession = [];
  busyHolder = null;
  claimRow = null;
  vi.spyOn(BuildApprovalResolver, 'SessionRuns').mockImplementation(async (r: MJAIAgentRunEntity) => (r.ConversationID ? [sessionRun(r.ID), sessionRun(PRESENTING)] : [sessionRun(r.ID)]));
  vi.spyOn(AgentSessionLease, 'WithSessionLock').mockImplementation(async <T,>(sessionRunId: string, work: (dbNow: Date) => Promise<T>, _ctx: RegistryContext, options: SessionLockOptions) => {
    lockedSession.push(sessionRunId);
    lockOptions.push(options);
    if (busyHolder !== null) return { kind: 'session-busy', liveRunId: busyHolder } as const;
    return work(DB_NOW);
  });
  vi.spyOn(AgentDecisionLog, 'SessionOf').mockImplementation(async (r: MJAIAgentRunEntity) => (r.ConversationID ? PRESENTING : r.ID));
  vi.spyOn(AgentDecisionLog, 'Rows').mockResolvedValue([presentRow]);
  rebuild = vi.spyOn(AgentSessionReplay, 'Rebuild').mockResolvedValue({ Payload: PRESENTED, Rows: [presentRow] } as never);
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: vi.fn(async () => ({ Success: true, Results: [{ ID: CHAT, ParentRunID: null, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: null, FinalPayload: null }] })),
  } as unknown as RunView);
});
afterEach(() => vi.restoreAllMocks());

describe('a chat turn (no LastRunID) joins its plan session', () => {
  it("takes the turn lock on the presenting session, with the conversation's running runs as siblings", async () => {
    const o = new SessionOrchestrator({ ID: CHAT, LastRunID: null, ConversationID: CONV });
    expect(await o.Turn(params())).toBeNull();
    expect(lockedSession).toEqual([PRESENTING]);
    expect(lockOptions[0]).toMatchObject({ CurrentRunID: CHAT, SessionRunIDs: [CHAT, PRESENTING], ConversationID: CONV, AgentID: MDA });
  });

  it("rebuilds the presented payload from the presenting session's log (a chat turn's payload holds no plan)", async () => {
    const o = new SessionOrchestrator({ ID: CHAT, LastRunID: null, ConversationID: CONV });
    await o.Turn(params({}));
    expect(rebuild).toHaveBeenCalledWith(PRESENTING, provider, user);
  });

  it('a live sibling (the claiming chat turn, or a concurrent one) holds the session → session-busy', async () => {
    busyHolder = 'B9000000-0000-4000-8000-000000000009';
    const o = new SessionOrchestrator({ ID: CHAT, LastRunID: null, ConversationID: CONV });
    expect(await o.Turn(params())).toEqual({ kind: 'session-busy', liveRunId: busyHolder });
  });

  it('a run with neither a LastRunID nor a conversation continues nothing and takes no lock (unchanged)', async () => {
    const o = new SessionOrchestrator({ ID: CHAT, LastRunID: null, ConversationID: null });
    expect(await o.Turn(params())).toBeNull();
    expect(lockedSession).toEqual([]);
  });

  it('resolves its approval through the conversation (not no-request) and passes rule 5 on the presented payload', async () => {
    const approval = { planId: PRESENTING, planHash: HASH, approvedBy: { kind: 'human' as const, userId: 'U1' }, conversationDetailId: 'D1', approvedAt: DB_NOW.toISOString(), requestId: 'Q1' };
    const resolve = vi.spyOn(BuildApprovalResolver, 'Resolve').mockResolvedValue(approval);
    const o = new SessionOrchestrator({ ID: CHAT, LastRunID: null, ConversationID: CONV });
    const facts = await o.Facts(params(PRESENTED), PRESENTED);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ ID: CHAT, LastRunID: null }), HASH, provider, user);
    expect(facts.Approval).toEqual(approval);
  });

  it('after a chat approval was claimed, a second turn sees consumed with the claim facts loaded', async () => {
    vi.spyOn(BuildApprovalResolver, 'Resolve').mockResolvedValue({ kind: 'consumed', claimId: 'K1' });
    claimRow = { ID: 'K1', ClaimingAgentRunID: CHAT, Outcome: 'claimed' };
    const o = new SessionOrchestrator({ ID: 'B4000000-0000-4000-8000-000000000004', LastRunID: null, ConversationID: CONV });
    await o.Turn(params());
    const facts = await o.Facts(params(PRESENTED), PRESENTED);
    expect(facts.Approval).toEqual({ kind: 'consumed', claimId: 'K1' });
    expect(facts.Claim).toMatchObject({ Outcome: 'claimed', ClaimingRunLive: true });
  });

  it('PR 6 Task 3 (F-004): a turn that finds a claim repairs its still-Requested request once, then reads the claim facts', async () => {
    vi.spyOn(BuildApprovalResolver, 'Resolve').mockResolvedValue({ kind: 'consumed', claimId: 'K1' });
    const repair = vi.spyOn(BuildApprovalClaims, 'RepairChatAnswer').mockResolvedValue(true);
    claimRow = { ID: 'K1', ClaimingAgentRunID: CHAT, Outcome: 'built' };
    const o = new SessionOrchestrator({ ID: 'B4000000-0000-4000-8000-000000000004', LastRunID: null, ConversationID: CONV });
    await o.Facts(params(PRESENTED), PRESENTED);
    await o.Facts(params(PRESENTED), PRESENTED);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledWith('K1', provider, user);
  });
});
