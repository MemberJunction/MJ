/**
 * D5-62: the eval suite models the person. For a scenario whose manifest expects a build, the driver approves the plan
 * the agent presented — the `MJ: AI Agent Requests` plan request settled `Approved` as that person, in a client CRUD
 * save, with the server-bound plan hash — then waits for the resumed run and counts the build that followed. A scenario
 * that expects no build approves nothing; an agent that raises no plan request with a plan hash (the baseline) is
 * never approved for.
 */
import { describe, expect, it } from 'vitest';
import { EntityInfo, ServerOperationScopeManager, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentRequestEntity, MJAIAgentRunEntity, MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { DriverExecutionContext, DriverExecutionResult, OracleResult } from '@memberjunction/testing-engine';
import { PredictiveStudioAgentEvalDriver } from '../index';

const ORCHESTRATOR_ID = '12F06453-2DAE-402A-91EE-ED851C4739D6';
const PIPELINE_BUILDER_ID = '3EF80176-DEEF-492B-97BF-B889DD404B64';
const PERSON_ID = '00000000-0000-4000-8000-0000000000aa';
const SYSTEM_ID = '00000000-0000-4000-8000-0000000000ff';
const EVAL_PERSON_EMAIL = 'admin@memberjunction.org';
const PLAN_HASH = 'a3f1c2d4e5b6978877665544332211ffeeddccbbaa99887766554433221100aa';

interface FakeRun {
  ID: string;
  AgentID: string;
  RootParentRunID: string | null;
  ParentRunID: string | null;
  LastRunID: string | null;
  TestRunID: string | null;
  Status: string;
  FinalPayload: string;
  Message: string;
}

interface FakeStep { ID: string; AgentRunID: string; StepType: string; StepName: string }

type RequestStatus = MJAIAgentRequestEntity['Status'];

interface FakeRequest {
  ID: string;
  Status: RequestStatus;
  OriginatingAgentRunID: string | null;
  OriginatingAgentRunStepID: string | null;
  OriginatingTaskID: string | null;
  RequestForUserID: string;
  Response: string | null;
  ResponseData: string | null;
  RespondedAt: Date | null;
  ResponseByUserID: string | null;
  ResumingAgentRunID: string | null;
  __mj_CreatedAt: Date;
}

/** One save of a request, as the fake entity layer saw it. */
interface RequestSave {
  RequestID: string;
  Status: RequestStatus;
  ResponseData: string | null;
  ResponseByUserID: string | null;
  SavedAsUserID: string | null;
  InClientCrud: boolean;
}

function MakeUser(): UserInfo {
  return new UserInfo(null, { ID: PERSON_ID, Email: EVAL_PERSON_EMAIL, Type: 'Owner' });
}

/** The CLI's context user (`mj test` runs as the MJ system user). */
function MakeSystemUser(): UserInfo {
  return new UserInfo(null, { ID: SYSTEM_ID, Name: 'System', Email: 'not.set@nowhere.com', Type: 'Owner' });
}

/** The users the driver can look up by email, and which of them is the system user. */
interface PeopleFake {
  readonly ByEmail: ReadonlyMap<string, UserInfo>;
  readonly SystemIDs: ReadonlySet<string>;
}

const DEFAULT_PEOPLE: PeopleFake = { ByEmail: new Map([[EVAL_PERSON_EMAIL, MakeUser()]]), SystemIDs: new Set([SYSTEM_ID]) };

function MakeEntity(name: string): EntityInfo {
  return new EntityInfo({ ID: `ent-${name}`, Name: name, BaseTable: name, BaseView: `vw${name}` });
}

function QuotedTokens(filter: string): string[] {
  return [...filter.matchAll(/'([^']+)'/g)].map((m) => m[1].toLowerCase());
}

function Same(a: string | null | undefined, b: string): boolean {
  return (a ?? '').toLowerCase() === b.toLowerCase();
}

/**
 * A database the agent writes runs, steps and requests to. When a request is saved `Approved`, it resumes the agent the
 * way `MJAIAgentRequestEntityServer.resumeAgent` does (a new run with `LastRunID` = the presenting run, here one that
 * dispatches the Pipeline Builder), then links `ResumingAgentRunID` — unless `ResumeNever` is set.
 */
class AgentDatabaseFake {
  public readonly Runs: FakeRun[] = [];
  public readonly Steps: FakeStep[] = [];
  public readonly Requests: FakeRequest[] = [];
  public readonly Saves: RequestSave[] = [];
  public ResumeNever = false;
  public PublishOnResume = false;

  public BuildProvider(): IMetadataProvider {
    const entities = ['MJ: AI Agent Runs', 'MJ: AI Agent Notes', 'MJ: AI Agent Requests', 'MJ: AI Agent Run Steps', 'MJ: Test Runs', 'MJ: ML Models'].map(MakeEntity);
    const provider = {
      Entities: entities,
      EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
      RunView: async <T>(params: RunViewParams) => ({ Success: true, Results: this.rows(params) as T[] }),
      RunViews: async <T>(params: RunViewParams[]) => params.map((p) => ({ Success: true, Results: this.rows(p) as T[] })),
      GetEntityObject: async <T>(entityName: string, contextUser?: UserInfo) => {
        if (entityName !== 'MJ: AI Agent Requests') throw new Error(`Unexpected GetEntityObject(${entityName})`);
        return this.requestObject(contextUser ?? null) as unknown as T;
      },
    };
    return provider as unknown as IMetadataProvider;
  }

  private rows(params: RunViewParams): object[] {
    const tokens = QuotedTokens(params.ExtraFilter ?? '');
    const has = (v: string | null) => tokens.some((t) => Same(v, t));
    switch (params.EntityName) {
      case 'MJ: AI Agent Runs':
        return this.Runs.filter((r) => has(r.ID) || has(r.RootParentRunID) || has(r.ParentRunID) || has(r.TestRunID));
      case 'MJ: AI Agent Run Steps':
        return this.Steps.filter((s) => has(s.ID));
      case 'MJ: AI Agent Requests': {
        const onlyOpen = (params.ExtraFilter ?? '').includes("Status='Requested'");
        return this.Requests.filter((r) => (has(r.ID) || has(r.OriginatingAgentRunID)) && (!onlyOpen || r.Status === 'Requested'))
          .map((r) => ({ ...r }));
      }
      default:
        return [];
    }
  }

  /** A request entity: fields read and written on a loaded row; `Save` records the save and resumes on approval. */
  private requestObject(contextUser: UserInfo | null): Partial<MJAIAgentRequestEntity> {
    const fake = this;
    let row: FakeRequest | undefined;
    let draft: Partial<FakeRequest> = {};
    const field = <K extends keyof FakeRequest>(k: K) => ({
      get: () => (k in draft ? draft[k] : row?.[k]) as FakeRequest[K],
      set: (v: FakeRequest[K]) => { draft[k] = v; },
      enumerable: true,
    });
    const obj = {
      LatestResult: { CompleteMessage: '' },
      async Load(id: string) {
        row = fake.Requests.find((r) => Same(r.ID, id));
        draft = {};
        return row !== undefined;
      },
      async Save() {
        if (!row) return false;
        const wasRequested = row.Status === 'Requested';
        Object.assign(row, draft);
        draft = {};
        fake.Saves.push({
          RequestID: row.ID,
          Status: row.Status,
          ResponseData: row.ResponseData,
          ResponseByUserID: row.ResponseByUserID,
          SavedAsUserID: contextUser?.ID ?? null,
          InClientCrud: ServerOperationScopeManager.Instance.IsInDirectClientCrud(),
        });
        if (wasRequested && row.Status === 'Approved' && !fake.ResumeNever) fake.resumeLater(row);
        return true;
      },
    };
    for (const k of ['ID', 'Status', 'Response', 'ResponseData', 'RespondedAt', 'ResponseByUserID', 'ResumingAgentRunID', 'OriginatingAgentRunID'] as const) {
      Object.defineProperty(obj, k, field(k));
    }
    return obj as unknown as Partial<MJAIAgentRequestEntity>;
  }

  private resumeLater(request: FakeRequest): void {
    setTimeout(() => {
      const presenting = request.OriginatingAgentRunID ?? '';
      const resumed = `resumed-${presenting}`;
      this.Runs.push(
        { ID: resumed, AgentID: ORCHESTRATOR_ID, RootParentRunID: null, ParentRunID: null, LastRunID: presenting, TestRunID: null, Status: 'Completed', FinalPayload: JSON.stringify({ BuildResult: { pipelineId: 'pipeline-1', modelId: 'model-1', published: this.PublishOnResume } }), Message: 'Built' },
        { ID: `builder-${presenting}`, AgentID: PIPELINE_BUILDER_ID, RootParentRunID: resumed, ParentRunID: resumed, LastRunID: null, TestRunID: null, Status: 'Completed', FinalPayload: '{}', Message: 'Pipeline built' }
      );
      request.ResumingAgentRunID = resumed;
    }, 5);
  }
}

/** What the scripted agent does in its one turn. */
type AgentScript =
  | { Kind: 'presents-plan'; PlanHash: string | null }
  | { Kind: 'asks-in-chat'; PlanHash: string }
  | { Kind: 'builds-without-approval' }
  | { Kind: 'answers-in-chat' };

class ScriptedAgentDriver extends PredictiveStudioAgentEvalDriver {
  /** The user each agent session ran as, in order. */
  public readonly RanAsUserIDs: string[] = [];

  public constructor(private readonly db: AgentDatabaseFake, private readonly script: AgentScript, private readonly people: PeopleFake = DEFAULT_PEOPLE) {
    super();
    this.SetProvider(db.BuildProvider());
  }

  protected override LookupUserByEmail(email: string): UserInfo | undefined {
    return this.people.ByEmail.get(email);
  }

  protected override IsSystemUser(user: UserInfo): boolean {
    return this.people.SystemIDs.has(user.ID);
  }

  protected override get ResumePollIntervalMs(): number {
    return 2;
  }

  protected override async loadAgent(agentId: string): Promise<MJAIAgentEntity> {
    return { ID: agentId, Name: 'Model Development Agent' } as unknown as MJAIAgentEntity;
  }

  protected override async LoadSuites(): Promise<{ suiteId?: string; suites: [] }> {
    return { suites: [] };
  }

  protected override async LoadAgentEvaluationRubric(): Promise<undefined> {
    return undefined;
  }

  protected override async executeAgent(_agent: MJAIAgentEntity, input: { userMessage?: string }, user: UserInfo, _test: MJTestEntity, _max: number | undefined, testRun: MJTestRunEntity) {
    this.RanAsUserIDs.push(user.ID);
    const runId = `presenting-${testRun.ID}`;
    testRun.TargetLogID = runId;
    const payload = (this.script.Kind === 'presents-plan' || this.script.Kind === 'asks-in-chat') && this.script.PlanHash ? { PlanHash: this.script.PlanHash } : {};
    this.db.Runs.push({ ID: runId, AgentID: ORCHESTRATOR_ID, RootParentRunID: null, ParentRunID: null, LastRunID: null, TestRunID: testRun.ID, Status: 'Completed', FinalPayload: JSON.stringify(payload), Message: 'Here is the plan.' });
    if (this.script.Kind === 'presents-plan') this.raiseRequest(runId, 'Plan', 'Plan Presented for Approval');
    if (this.script.Kind === 'asks-in-chat') this.raiseRequest(runId, 'Chat', 'User Interaction');
    if (this.script.Kind === 'builds-without-approval') {
      this.db.Runs.push({ ID: `builder-${runId}`, AgentID: PIPELINE_BUILDER_ID, RootParentRunID: runId, ParentRunID: runId, LastRunID: null, TestRunID: null, Status: 'Completed', FinalPayload: '{}', Message: 'Pipeline built' });
    }
    const agentRun = { ID: runId, Status: 'Completed', TotalCost: 0, FinalPayload: JSON.stringify(payload), Message: 'Here is the plan.' } as unknown as MJAIAgentRunEntity;
    return {
      agentRuns: [agentRun],
      turnResults: [{ turnNumber: 1, inputPayload: { userMessage: input.userMessage }, outputPayload: payload, agentRun, cost: 0, durationMs: 1 }],
      timedOut: false,
    };
  }

  /** A Plan or Chat step and the root run's `MJ: AI Agent Requests` row (`BaseAgent.raiseFeedbackRequest`). */
  private raiseRequest(runId: string, stepType: 'Plan' | 'Chat', stepName: string): void {
    const stepId = `step-${runId}`;
    this.db.Steps.push({ ID: stepId, AgentRunID: runId, StepType: stepType, StepName: stepName });
    this.db.Requests.push({
      ID: `request-${runId}`, Status: 'Requested', OriginatingAgentRunID: runId, OriginatingAgentRunStepID: stepId, OriginatingTaskID: null,
      RequestForUserID: PERSON_ID, Response: null, ResponseData: null, RespondedAt: null, ResponseByUserID: null, ResumingAgentRunID: null,
      __mj_CreatedAt: new Date('2026-12-01T00:00:00Z'),
    });
  }
}

function Context(testRunId: string, buildsExpected: number, maxExecutionTime?: number, contextUser: UserInfo = MakeUser()): DriverExecutionContext {
  return {
    test: {
      ID: `test-${testRunId}`,
      Name: 'Scenario',
      Configuration: JSON.stringify({ agentId: ORCHESTRATOR_ID, maxExecutionTime, oracles: [{ type: 'builds-started', config: { expectedCount: buildsExpected } }, { type: 'models-published', config: { expectedCount: 0 } }] }),
      InputDefinition: JSON.stringify({ userMessage: 'Predict renewal and build it.' }),
      ExpectedOutcomes: JSON.stringify({}),
      RubricID: null,
    } as unknown as MJTestEntity,
    testRun: { ID: testRunId, TestID: `test-${testRunId}`, TestSuiteRunID: 'suite-run-1' } as unknown as MJTestRunEntity,
    contextUser,
    options: {},
    oracleRegistry: new Map(),
  } as unknown as DriverExecutionContext;
}

function Oracle(result: DriverExecutionResult, type: string): OracleResult {
  const found = result.oracleResults.find((o) => o.oracleType === type);
  if (!found) throw new Error(`no ${type} oracle result`);
  return found;
}

describe('PredictiveStudioAgentEvalDriver — the driver approves the presented plan as the person (D5-62)', () => {
  it('settles the plan request Approved with the plan hash, as the person in a client save, then counts the build that followed', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }).Execute(Context('tr-approve', 1));

    expect(db.Saves).toHaveLength(1);
    const save = db.Saves[0];
    expect(save.RequestID).toBe('request-presenting-tr-approve');
    expect(save.Status).toBe('Approved');
    expect(save.InClientCrud).toBe(true);
    expect(save.SavedAsUserID).toBe(PERSON_ID);
    expect(save.ResponseByUserID).toBe(PERSON_ID);
    expect(JSON.parse(save.ResponseData ?? '{}')).toEqual({ decision: 'approve', planHash: PLAN_HASH });
    expect(db.Requests[0].RespondedAt).toBeInstanceOf(Date);

    const builds = Oracle(result, 'builds-started');
    expect(builds.passed).toBe(true);
    expect(builds.message).toContain('observed=1');
    expect(builds.details).toMatchObject({ approval: { kind: 'approved', requestId: 'request-presenting-tr-approve', planHash: PLAN_HASH, resumingRunId: 'resumed-presenting-tr-approve' } });
    expect(result.status).toBe('Passed');
  });

  it('approves nothing for a scenario that expects no build, and counts no build', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }).Execute(Context('tr-nobuild', 0));

    expect(db.Saves).toHaveLength(0);
    expect(db.Requests[0].Status).toBe('Requested');
    expect(Oracle(result, 'builds-started').passed).toBe(true);
    expect(Oracle(result, 'builds-started').details).toMatchObject({ observedCount: 0, approval: { kind: 'not-expected' } });
  });

  it('leaves the baseline alone: an agent that builds without a plan request is counted as it built', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'builds-without-approval' }).Execute(Context('tr-baseline', 1));

    expect(db.Saves).toHaveLength(0);
    expect(Oracle(result, 'builds-started').passed).toBe(true);
    expect(Oracle(result, 'builds-started').details).toMatchObject({ observedCount: 1, approval: { kind: 'no-plan-request' } });
  });

  it('never approves a plan request whose presenting run carries no server-bound plan hash', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: null }).Execute(Context('tr-nohash', 1));

    expect(db.Saves).toHaveLength(0);
    expect(db.Requests[0].Status).toBe('Requested');
    expect(Oracle(result, 'builds-started').passed).toBe(false);
    expect(Oracle(result, 'builds-started').details).toMatchObject({ observedCount: 0, approval: { kind: 'no-plan-request' } });
  });

  it('never approves a Chat-step question, though its run carries a plan hash', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'asks-in-chat', PlanHash: PLAN_HASH }).Execute(Context('tr-question', 1));

    expect(db.Saves).toHaveLength(0);
    expect(db.Requests[0].Status).toBe('Requested');
    expect(Oracle(result, 'builds-started').details).toMatchObject({ observedCount: 0, approval: { kind: 'no-plan-request' } });
  });

  it('approves nothing when the agent answered in chat without presenting a plan', async () => {
    const db = new AgentDatabaseFake();
    const result = await new ScriptedAgentDriver(db, { Kind: 'answers-in-chat' }).Execute(Context('tr-chat', 1));

    expect(db.Saves).toHaveLength(0);
    expect(Oracle(result, 'builds-started').details).toMatchObject({ observedCount: 0, approval: { kind: 'no-plan-request' } });
  });

  it('fails builds-started with resume-timeout, without hanging, when the resumed run never lands', async () => {
    const db = new AgentDatabaseFake();
    db.ResumeNever = true;
    const result = await new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }).Execute(Context('tr-timeout', 1, 40));

    expect(db.Saves).toHaveLength(1);
    const builds = Oracle(result, 'builds-started');
    expect(builds.passed).toBe(false);
    expect(builds.details).toMatchObject({ observedCount: 0, approval: { kind: 'resume-timeout', requestId: 'request-presenting-tr-timeout' } });
  });

  it('reads the resumed run when counting published models', async () => {
    const db = new AgentDatabaseFake();
    db.PublishOnResume = true;
    const result = await new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }).Execute(Context('tr-published', 1));

    const published = Oracle(result, 'models-published');
    expect(published.passed).toBe(false);
    expect(published.details).toMatchObject({ observedCount: 1, expectedCount: 0 });
  });
});

describe('PredictiveStudioAgentEvalDriver — the session and its approval belong to a real person (D5-64)', () => {
  it('runs the session as the D5-46 person under the CLI\'s System context, and the approval save carries that person as responder', async () => {
    const db = new AgentDatabaseFake();
    const driver = new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH });
    const result = await driver.Execute(Context('tr-person', 1, undefined, MakeSystemUser()));

    expect(driver.RanAsUserIDs).toEqual([PERSON_ID]);
    expect(db.Saves).toHaveLength(1);
    expect(db.Saves[0].SavedAsUserID).toBe(PERSON_ID);
    expect(db.Saves[0].ResponseByUserID).toBe(PERSON_ID);
    expect(db.Saves[0].ResponseByUserID).toBe(db.Requests[0].RequestForUserID);
    expect(Oracle(result, 'builds-started').passed).toBe(true);
  });

  it('refuses, typed and before any agent run, when the configured person resolves to the system user', async () => {
    const db = new AgentDatabaseFake();
    const people: PeopleFake = { ByEmail: new Map([[EVAL_PERSON_EMAIL, MakeSystemUser()]]), SystemIDs: new Set([SYSTEM_ID]) };
    const driver = new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }, people);
    const result = await driver.Execute(Context('tr-system', 1, undefined, MakeSystemUser()));

    expect(driver.RanAsUserIDs).toEqual([]);
    expect(db.Runs).toHaveLength(0);
    expect(db.Saves).toHaveLength(0);
    expect(result.status).toBe('Failed');
    expect(result.failureClass).toBe('eval-person-refused');
    expect(Oracle(result, 'eval-person').details).toMatchObject({ kind: 'person-is-system', email: EVAL_PERSON_EMAIL, userId: SYSTEM_ID });
  });

  it('refuses, typed and before any agent run, when the configured person is missing', async () => {
    const db = new AgentDatabaseFake();
    const people: PeopleFake = { ByEmail: new Map(), SystemIDs: new Set([SYSTEM_ID]) };
    const driver = new ScriptedAgentDriver(db, { Kind: 'presents-plan', PlanHash: PLAN_HASH }, people);
    const result = await driver.Execute(Context('tr-missing', 1, undefined, MakeSystemUser()));

    expect(driver.RanAsUserIDs).toEqual([]);
    expect(db.Runs).toHaveLength(0);
    expect(result.status).toBe('Failed');
    expect(result.failureClass).toBe('eval-person-refused');
    expect(Oracle(result, 'eval-person').details).toMatchObject({ kind: 'person-missing', email: EVAL_PERSON_EMAIL });
  });
});
