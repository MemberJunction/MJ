import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseAgent } from '@memberjunction/ai-agents';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { AgentConfiguration, BaseAgentNextStep, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import type { ModelingPlanSpec } from '@memberjunction/predictive-studio-core';
import { MLSidecar } from '@memberjunction/predictive-studio-sidecar';

import { FakeFilesTable, MemoryStorageAccount, ProviderRow, RegisterMemoryStorage, ServeStorageProviders, TestUser } from '../../__tests__/fakes/storage-fakes';
import { MLSidecarProvider } from '../../sidecar-provider';
import { PredictiveStudioStorage } from '../../storage/ps-storage-provider';
import { AgentControlPath } from '../control-path';
import { PredictiveStudioModelDevAgent } from '../model-dev-orchestrator-agent';
import { PredictiveStudioReadiness } from '../readiness';
import type { PredictiveStudioBuilderPayload } from '../pipeline-builder-agent';

const log: string[] = [];
const local = new MemoryStorageAccount('readiness-local', log);
RegisterMemoryStorage('PS Readiness Test Local', local);
const localRow = ProviderRow('7C3B2E4D-5F60-4172-8C9D-0E1F2A3B4C5D', 'Local File System', 'PS Readiness Test Local', true);

const PLAN: ModelingPlanSpec = {
  Goal: 'Predict renewal',
  TargetDefinition: { EntityName: 'PS Truth C1 People', TargetVariable: 'Renewed', ProblemType: 'classification', SuccessMetric: 'AUC' },
  CandidateSources: [], CandidateFeatures: [{ Name: 'Tenure', SourceRef: 'x', Kind: 'numeric', Why: 'y' }], LeakageNotes: [],
  ProposedExperiments: [{ Label: 'lr', AlgorithmName: 'logistic_regression', FeatureSet: ['Tenure'], Rationale: 'r', Priority: 1 }],
  ValidationStrategy: { Strategy: 'holdout', LockedHoldoutFraction: 0.2 }, ProposedBudget: {},
};

class RealReadinessOrchestrator extends PredictiveStudioModelDevAgent {
  private readonly testProvider: IMetadataProvider;
  public readonly Rows: Array<{ Decision: string }> = [];

  constructor(provider: IMetadataProvider) {
    super();
    this.testProvider = provider;
  }

  protected override get ProviderToUse(): IMetadataProvider {
    return this.testProvider;
  }
  /** No entity row counts here (D6-T14b-20 is tested in model-dev-orchestrator-agent.test.ts). */
  protected override async CountEntityRows(): Promise<number | null> {
    return null;
  }

  protected override async TakeSessionTurn(): Promise<null> {
    return null;
  }

  protected override async AppendDecision<P>(_params: ExecuteAgentParams, t: { Decision: string }): Promise<BaseAgentNextStep<P> | null> {
    this.Rows.push({ Decision: t.Decision });
    return null;
  }

  public Next(params: ExecuteAgentParams, previous: BaseAgentNextStep | null): Promise<BaseAgentNextStep> {
    return this.executeNextStep(params, {} as AgentConfiguration, previous, 1);
  }
}

function makeParams(payload: PredictiveStudioBuilderPayload = { ...PLAN }): ExecuteAgentParams {
  return {
    payload,
    conversationMessages: [{ role: 'user', content: 'Predict member renewal' }],
    contextUser: TestUser as UserInfo,
    agent: { ID: 'MDA', Name: 'Model Development Agent' },
  } as unknown as ExecuteAgentParams;
}

describe('PredictiveStudioReadiness', () => {
  let fakeFiles: FakeFilesTable;

  beforeEach(async () => {
    log.length = 0;
    local.Reset();
    ServeStorageProviders([localRow]);
    fakeFiles = new FakeFilesTable(log);
    vi.stubEnv(PredictiveStudioStorage.ENV_VAR, '');
    vi.stubEnv('STORAGE_LOCAL_ROOT', '');
    vi.stubEnv('PREDICTIVE_STUDIO_SIDECAR_URL', '');
    vi.stubEnv(MLSidecar.PythonEnvVar, '');
    // The shared sidecar lives in the global object store, so another test file's instance (built with its own env)
    // would otherwise answer here; and readiness of a real interpreter would depend on this machine's .venv.
    await MLSidecarProvider.Instance.Shutdown();
    vi.spyOn(MLSidecar.prototype, 'Readiness').mockResolvedValue({ Ready: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('no storage root produces a gap naming STORAGE_LOCAL_ROOT', async () => {
    local.Configured = false;
    vi.stubEnv(MLSidecar.PythonEnvVar, '/opt/py/bin/python');
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result.Ready).toBe(false);
    if (!result.Ready) {
      expect(result.Missing).toHaveLength(1);
      expect(result.Missing[0].Setting).toBe('STORAGE_LOCAL_ROOT');
      expect(result.Missing[0].Message).toContain('STORAGE_LOCAL_ROOT');
    }
  });

  it('missing custom PS_STORAGE_PROVIDER produces a gap naming PS_STORAGE_PROVIDER', async () => {
    vi.stubEnv(PredictiveStudioStorage.ENV_VAR, 'Missing Bucket');
    vi.stubEnv(MLSidecar.PythonEnvVar, '/opt/py/bin/python');
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result.Ready).toBe(false);
    if (!result.Ready) {
      expect(result.Missing).toHaveLength(1);
      expect(result.Missing[0].Setting).toBe('PS_STORAGE_PROVIDER');
      expect(result.Missing[0].Message).toContain('PS_STORAGE_PROVIDER');
    }
  });

  it('no python and no URL produces a gap naming npm run setup:python and PREDICTIVE_STUDIO_PYTHON', async () => {
    vi.spyOn(MLSidecar.prototype, 'Readiness').mockResolvedValue({
      Ready: false,
      Detail: 'Python ML sidecar is not set up: run `npm run setup:python`, set PREDICTIVE_STUDIO_PYTHON, or set PREDICTIVE_STUDIO_SIDECAR_URL.',
    });
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result.Ready).toBe(false);
    if (!result.Ready) {
      expect(result.Missing).toHaveLength(1);
      expect(result.Missing[0].Setting).toBe('PREDICTIVE_STUDIO_SIDECAR');
      expect(result.Missing[0].Message).toContain('npm run setup:python');
      expect(result.Missing[0].Message).toContain('PREDICTIVE_STUDIO_PYTHON');
    }
  });

  it('reports both gaps when both storage and sidecar are unready', async () => {
    local.Configured = false;
    vi.spyOn(MLSidecar.prototype, 'Readiness').mockResolvedValue({
      Ready: false,
      Detail: 'Run `npm run setup:python` or set PREDICTIVE_STUDIO_PYTHON.',
    });
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result.Ready).toBe(false);
    if (!result.Ready) {
      expect(result.Missing.map((g) => g.Setting)).toEqual(['STORAGE_LOCAL_ROOT', 'PREDICTIVE_STUDIO_SIDECAR']);
    }
  });

  it('returns Ready: true when storage is writable and sidecar is ready', async () => {
    vi.spyOn(MLSidecar.prototype, 'Readiness').mockResolvedValue({ Ready: true });
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result).toEqual({ Ready: true });
  });

  it("asks the process's shared sidecar, so a managed sidecar already running is probed on /health (F-022)", async () => {
    const shared = new MLSidecar();
    vi.spyOn(MLSidecarProvider.Instance, 'GetSidecar').mockReturnValue(shared);
    vi.spyOn(shared, 'Readiness').mockResolvedValue({ Ready: false, Detail: 'Managed ML sidecar is running but not responding on /health.' });
    const result = await PredictiveStudioReadiness.Check(fakeFiles.Provider(), TestUser);
    expect(result).toEqual({ Ready: false, Missing: [{ Setting: 'PREDICTIVE_STUDIO_SIDECAR', Message: 'Managed ML sidecar is running but not responding on /health.' }] });
  });

  describe('orchestrator preflight', () => {
    let superNext: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      superNext = vi.spyOn(BaseAgent.prototype as unknown as { executeNextStep: (...a: unknown[]) => Promise<BaseAgentNextStep> }, 'executeNextStep')
        .mockResolvedValue({ step: 'Chat', terminate: true, message: 'from the framework' } as BaseAgentNextStep);
      vi.spyOn(BaseAgent.prototype as unknown as { checkTreeBudgetLimit: () => { exceeded: boolean } }, 'checkTreeBudgetLimit')
        .mockReturnValue({ exceeded: false });
    });

    it('not ready on the first turn → Chat reply listing the gaps and setup heading; no sub-agent, no profile, no request', async () => {
      local.Configured = false;
      vi.spyOn(MLSidecar.prototype, 'Readiness').mockResolvedValue({
        Ready: false,
        Detail: 'Run `npm run setup:python` or set PREDICTIVE_STUDIO_PYTHON or PREDICTIVE_STUDIO_SIDECAR_URL.',
      });

      const orchestrator = new RealReadinessOrchestrator(fakeFiles.Provider());
      const step = await orchestrator.Next(makeParams(), null);

      expect(superNext).not.toHaveBeenCalled();
      expect(step.step).toBe('Chat');
      expect(step.terminate).toBe(true);
      expect(step.message).toContain('STORAGE_LOCAL_ROOT');
      expect(step.message).toContain('npm run setup:python');
      expect(step.message).toContain('PREDICTIVE_STUDIO_PYTHON');
      expect(step.message).toContain(PredictiveStudioReadiness.SETUP_GUIDE_HEADING);
      expect(orchestrator.Rows).toEqual([]);
    });

    it('not ready before presentPlanStep → Chat reply listing the gaps and setup heading, no Plan step or present-plan row', async () => {
      vi.stubEnv(MLSidecar.PythonEnvVar, '/opt/py/bin/python');
      superNext.mockResolvedValueOnce({ step: 'Retry', terminate: false } as BaseAgentNextStep);
      const orchestrator = new RealReadinessOrchestrator(fakeFiles.Provider());
      // Turn 1 passes readiness:
      const first = await orchestrator.Next(makeParams({}), null);
      expect(superNext).toHaveBeenCalledTimes(1);
      expect(first.step).toBe('Retry');

      // Storage becomes unready before presenting the plan:
      superNext.mockClear();
      local.Configured = false;
      const hash = AgentControlPath.PlanHash(PLAN);
      const retryStep = { step: 'Retry', terminate: false, previousPayload: { ...PLAN }, newPayload: { ...PLAN } } as BaseAgentNextStep;
      vi.spyOn(orchestrator as unknown as { LoadControlFacts: () => Promise<unknown> }, 'LoadControlFacts').mockResolvedValue({
        PayloadHash: hash,
        PlanComplete: true,
        PresentedPlanHash: null,
        Approval: { kind: 'no-request' },
        Claim: null,
        BuildDispatchedThisRun: false,
      });

      const next = await orchestrator.Next(makeParams(), retryStep);
      expect(superNext).not.toHaveBeenCalled();
      expect(next.step).toBe('Chat');
      expect(next.terminate).toBe(true);
      expect(next.message).toContain('STORAGE_LOCAL_ROOT');
      expect(next.message).toContain(PredictiveStudioReadiness.SETUP_GUIDE_HEADING);
      expect(orchestrator.Rows).toEqual([]);
    });

    it('ready on the first turn → proceeds to framework execution', async () => {
      vi.stubEnv(MLSidecar.PythonEnvVar, '/opt/py/bin/python');
      const orchestrator = new RealReadinessOrchestrator(fakeFiles.Provider());
      await orchestrator.Next(makeParams(), null);
      expect(superNext).toHaveBeenCalledTimes(1);
    });
  });
});
