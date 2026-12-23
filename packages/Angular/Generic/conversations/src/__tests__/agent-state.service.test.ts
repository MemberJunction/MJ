import { describe, it, expect, afterEach, vi } from 'vitest';
import { RunView, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { AgentStateService, AgentWithStatus } from '../lib/services/agent-state.service';

/**
 * AgentStateService maps each polled AI Agent Run to a display status and a confidence score.
 *
 * BaseAgent writes the run payload to `FinalPayload`; some older rows have only `Result`. It also
 * fills `FinalPayload` while the run executes, so a payload does not show that a run has finished.
 * Only a Status other than `Running` does.
 */

type RunRow = Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'StartedAt' | 'FinalPayload' | 'Result'>;

const RUN_ID = 'A1B2C3D4-0000-4000-8000-000000000001';

/** A run started long enough ago to be past the 'acknowledging' window. */
function runRow(overrides: Partial<RunRow>): RunRow {
  return {
    ID: RUN_ID,
    Status: 'Running',
    StartedAt: new Date(Date.now() - 60_000),
    FinalPayload: null,
    Result: null,
    ...overrides
  };
}

/** Loads `row` through one poll and returns how the service maps it. */
async function mapRun(row: RunRow): Promise<AgentWithStatus | undefined> {
  vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
    Success: true,
    Results: [row],
    RowCount: 1,
    TotalRowCount: 1,
    ExecutionTime: 0,
    ErrorMessage: ''
  });
  const service = new AgentStateService();
  service.StartPolling({} as UserInfo);
  service.StopPolling();
  await service.Refresh();
  return service.GetAgent(RUN_ID);
}

describe('AgentStateService run mapping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('status', () => {
    it('shows a run that is no longer Running as completing, with no Result written', async () => {
      const agent = await mapRun(runRow({ Status: 'Paused', FinalPayload: '{"started":"workflow"}' }));
      expect(agent?.status).toBe('completing');
    });

    it('shows a Running run as working even when FinalPayload already holds a mid-run payload', async () => {
      const agent = await mapRun(runRow({ Status: 'Running', FinalPayload: '{"partial":true}' }));
      expect(agent?.status).toBe('working');
    });
  });

  describe('confidence', () => {
    it('reads confidence from FinalPayload', async () => {
      const agent = await mapRun(runRow({ FinalPayload: '{"confidence":0.8}' }));
      expect(agent?.confidence).toBe(0.8);
    });

    it('falls back to Result on an older row that has no FinalPayload', async () => {
      const agent = await mapRun(runRow({ Status: 'Paused', Result: '{"confidence":0.6}' }));
      expect(agent?.confidence).toBe(0.6);
    });

    it('prefers FinalPayload over Result when a row has both', async () => {
      const agent = await mapRun(runRow({ FinalPayload: '{"confidence":0.8}', Result: '{"confidence":0.6}' }));
      expect(agent?.confidence).toBe(0.8);
    });

    it('is null when the run has no payload', async () => {
      const agent = await mapRun(runRow({}));
      expect(agent?.confidence).toBeNull();
    });
  });
});

describe('AgentStateService poll generation and CancelAgent scoping', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('discards stale Conv A poll results so they cannot overwrite Conv B agents or stop Conv B polling', async () => {
    let resolveConvA!: (value: unknown) => void;
    const convAPromise = new Promise((r) => { resolveConvA = r; });

    const runB = {
      ID: 'run-b',
      ConversationID: 'CONV-B',
      ConversationDetailID: null,
      Status: 'Running',
      StartedAt: new Date(Date.now() - 60_000),
      FinalPayload: null,
      Result: null,
    };

    const runViewMock = vi.fn(async (params: { ExtraFilter?: string }) => {
      if (params.ExtraFilter?.includes('CONV-A')) {
        return convAPromise;
      }
      return {
        Success: true,
        Results: [runB],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 0,
        ErrorMessage: '',
      };
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);

    const service = new AgentStateService();
    const user = { ID: 'USER-1' } as UserInfo;

    service.StartPolling(user, 'CONV-A');
    // Switch to CONV-B while CONV-A's initial poll is still in flight.
    service.StartPolling(user, 'CONV-B');
    // Simulate Conv B having reached minimumPollCycles so an empty stale Conv A result would stop polling.
    (service as unknown as { pollCycleCount: number }).pollCycleCount = 5;

    // Wait for CONV-B's fast poll to populate active agents.
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
    expect(service.GetAgent('run-b')).toBeDefined();

    // Now resolve the stale CONV-A poll with an empty list.
    resolveConvA({
      Success: true,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 0,
      ErrorMessage: '',
    });
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }

    // CONV-B's active agent and polling subscription must remain intact.
    expect(service.GetAgent('run-b')).toBeDefined();
    expect((service as unknown as { pollSubscription?: unknown }).pollSubscription).toBeDefined();
    service.StopPolling();
  });

  it('refreshes with the active pollConversationId and pollScope in CancelAgent', async () => {
    const runViewMock = vi.fn().mockResolvedValue({
      Success: true,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 0,
      ErrorMessage: '',
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);

    const service = new AgentStateService();
    const fakeRun = {
      ID: RUN_ID,
      Status: 'Running',
      CancellationReason: '',
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
    };
    service.Provider = {
      GetEntityObject: vi.fn().mockResolvedValue(fakeRun),
    } as unknown as AgentStateService['Provider'];

    const scope = { ConversationID: 'CONV-B', BranchID: 'BRANCH-1', Branches: [] };
    service.StartPolling({ ID: 'USER-1' } as UserInfo, 'CONV-B', scope);
    service.StopPolling();
    runViewMock.mockClear();

    const cancelled = await service.CancelAgent(RUN_ID);
    expect(cancelled).toBe(true);
    expect(runViewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'MJ: AI Agent Runs',
        ExtraFilter: expect.stringContaining("[ConversationID]='CONV-B'"),
      }),
      expect.anything(),
    );
  });
});
