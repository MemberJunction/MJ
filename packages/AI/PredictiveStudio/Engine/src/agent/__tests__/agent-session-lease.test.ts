/**
 * A2 attack list — session liveness and the session lock (`AgentSessionLease`, D5-38, D5-43): attack 22.
 *
 * The provider double opens a transaction (`BeginEntityTransaction`) and answers the `Lock Agent Session` stored Query
 * with the database clock (`DbNow`); the session's runs come from a spied `RunView`. The clock of this process is never
 * read for liveness, so skewing it (`vi.setSystemTime`) changes nothing. Casts: the provider and `RunView` doubles, where
 * they are handed over.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AppendProgressDiagnosticToRunData, type ProgressEvaluationResult } from '@memberjunction/ai-core-plus';
import { RunView, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { AgentSessionLease } from '../agent-session-lease';
import type { RegistryContext } from '../../registry/registry-context';

const DB_NOW = new Date('2026-11-26T10:00:00.000Z');
const SESSION = 'S0000000-0000-4000-8000-000000000001';
const DASHBOARD_RUN = 'R1000000-0000-4000-8000-000000000001';
const CHAT_RUN = 'R2000000-0000-4000-8000-000000000002';

interface RunRow { ID: string; Status: 'Running' | 'Completed' | 'Failed' | 'AwaitingFeedback'; StartedAt: Date; LastHeartbeatAt: Date | null; LastRunID: string | null }
let runs: RunRow[];
let queries: { QueryName: string; Parameters: Record<string, string> }[];
let lockHeld: boolean;

const provider = {
  SupportsEntityTransactions: true,
  BeginEntityTransaction: vi.fn(async () => ({ Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) })),
  RunQuery: vi.fn(async (p: { QueryName: string; Parameters: Record<string, string> }) => {
    queries.push(p);
    if (lockHeld) return { Success: false, ErrorMessage: 'Lock request time out period exceeded.', Results: [] };
    return { Success: true, Results: [{ ID: SESSION, DbNow: DB_NOW.toISOString() }] };
  }),
} as unknown as IMetadataProvider;
const ctx: RegistryContext = { ContextUser: { ID: 'U1' } as unknown as UserInfo, Provider: provider };

beforeEach(() => {
  queries = [];
  lockHeld = false;
  runs = [];
  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: vi.fn(async () => ({ Success: true, Results: runs.filter((r) => r.Status === 'Running') })),
  } as unknown as RunView);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const minutesBefore = (m: number, from = DB_NOW): Date => new Date(from.getTime() - m * 60_000);

describe('AgentSessionLease.IsLive', () => {
  it('a Running run with a heartbeat younger than 10 minutes is live; older is not; not Running is not', () => {
    expect(AgentSessionLease.STALE_AFTER_MINUTES).toBe(10);
    expect(AgentSessionLease.IsLive({ Status: 'Running', LastHeartbeatAt: minutesBefore(9), StartedAt: minutesBefore(60) }, DB_NOW)).toBe(true);
    expect(AgentSessionLease.IsLive({ Status: 'Running', LastHeartbeatAt: minutesBefore(11), StartedAt: minutesBefore(60) }, DB_NOW)).toBe(false);
    expect(AgentSessionLease.IsLive({ Status: 'Completed', LastHeartbeatAt: minutesBefore(1), StartedAt: minutesBefore(2) }, DB_NOW)).toBe(false);
  });

  it('before its first heartbeat (LastHeartbeatAt NULL) a run is measured from StartedAt (D5-43)', () => {
    expect(AgentSessionLease.IsLive({ Status: 'Running', LastHeartbeatAt: null, StartedAt: new Date(DB_NOW.getTime() - 5_000) }, DB_NOW)).toBe(true);
    expect(AgentSessionLease.IsLive({ Status: 'Running', LastHeartbeatAt: null, StartedAt: minutesBefore(11) }, DB_NOW)).toBe(false);
  });

  it('is measured on the database clock: a process clock skewed +15 min changes nothing', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(DB_NOW.getTime() + 15 * 60_000));
    expect(AgentSessionLease.IsLive({ Status: 'Running', LastHeartbeatAt: null, StartedAt: new Date(DB_NOW.getTime() - 5_000) }, DB_NOW)).toBe(true);
  });
});

describe('attack 22: two live runs of one session', () => {
  const options = (current: string) => ({ CurrentRunID: current, SessionRunIDs: [SESSION] });

  it('a dashboard resume and a chat turn at once: the earlier-started proceeds, the other is session-busy and runs nothing', async () => {
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 4_000), LastHeartbeatAt: null, LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 3_000), LastHeartbeatAt: null, LastRunID: SESSION },
    ];
    const work = vi.fn(async () => 'proceeded');
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, options(DASHBOARD_RUN))).toBe('proceeded');
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, options(CHAT_RUN))).toEqual({ kind: 'session-busy', liveRunId: DASHBOARD_RUN });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('both before their first heartbeat with the process clock skewed +15 min: still one proceeds, one is busy (D5-43)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(DB_NOW.getTime() + 15 * 60_000));
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 2_000), LastHeartbeatAt: null, LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 1_000), LastHeartbeatAt: null, LastRunID: SESSION },
    ];
    const results = await Promise.all([
      AgentSessionLease.WithSessionLock(SESSION, async () => 'a', ctx, options(DASHBOARD_RUN)),
      AgentSessionLease.WithSessionLock(SESSION, async () => 'b', ctx, options(CHAT_RUN)),
    ]);
    expect(results.filter((r) => typeof r === 'string')).toHaveLength(1);
    expect(results.filter((r) => typeof r !== 'string')).toHaveLength(1);
  });

  it('a sibling whose heartbeat went stale is not live: the run proceeds', async () => {
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: minutesBefore(40), LastHeartbeatAt: minutesBefore(12), LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: minutesBefore(0), LastHeartbeatAt: null, LastRunID: SESSION },
    ];
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'proceeded', ctx, options(CHAT_RUN))).toBe('proceeded');
  });

  it('takes the Lock Agent Session stored Query with the session run, and returns its database clock to the work', async () => {
    runs = [{ ID: CHAT_RUN, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: null, LastRunID: SESSION }];
    let seen: Date | null = null;
    await AgentSessionLease.WithSessionLock(SESSION, async (dbNow) => { seen = dbNow; return 1; }, ctx, options(CHAT_RUN));
    expect(queries[0]).toMatchObject({ QueryName: AgentSessionLease.LOCK_QUERY, Parameters: { SessionRunID: SESSION } });
    expect(seen).toEqual(DB_NOW);
  });

  it('rejects a stale zombie run that started earlier when a newer live sibling holds the session', async () => {
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: minutesBefore(40), LastHeartbeatAt: minutesBefore(12), LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: minutesBefore(1), LastHeartbeatAt: minutesBefore(0), LastRunID: SESSION },
    ];
    const work = vi.fn(async () => 'zombie-mutated');
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, options(DASHBOARD_RUN))).toEqual({
      kind: 'session-busy',
      liveRunId: CHAT_RUN,
    });
    expect(work).not.toHaveBeenCalled();
  });

  it('fences a superseded run on takeover so a resumed heartbeat cannot reclaim the session or evict the successor, also after a framework write of the run Data', async () => {
    let currentDbNow = DB_NOW;
    let sessionRunData: string | null = JSON.stringify({ existingKey: 'preserve-me' });
    const THIRD_RUN = 'R3000000-0000-4000-8000-000000000003';

    let leaseStep: Record<string, unknown> | null = null;
    /** An entity double whose Save writes its columns to the store; the session run's store holds only `Data`. */
    const entityOver = (columns: Record<string, unknown>, store: (c: Record<string, unknown>) => void, load: () => Record<string, unknown>) => {
      const entity: Record<string, unknown> = {
        ...columns,
        NewRecord: () => true,
        Load: async (id: string) => { Object.assign(entity, load()); return id === SESSION; },
        Save: async () => { store({ ...entity }); return true; },
        LatestResult: { CompleteMessage: '' },
      };
      return entity;
    };
    const stepEntity = () => entityOver(leaseStep ?? {}, (c) => { leaseStep = c; }, () => leaseStep ?? {});
    const persistentProvider = {
      SupportsEntityTransactions: true,
      BeginEntityTransaction: vi.fn(async () => ({ Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) })),
      RunQuery: vi.fn(async () => ({ Success: true, Results: [{ ID: SESSION, DbNow: currentDbNow.toISOString() }] })),
      GetEntityObject: vi.fn(async (name: string) => name === 'MJ: AI Agent Run Steps'
        ? stepEntity()
        : entityOver({ Data: sessionRunData }, (c) => { sessionRunData = c.Data as string | null; }, () => ({ Data: sessionRunData }))),
    } as unknown as IMetadataProvider;
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (p: { EntityName: string }) => ({
        Success: true,
        Results: p.EntityName === 'MJ: AI Agent Run Steps' ? (leaseStep ? [stepEntity()] : []) : runs.filter((r) => r.Status === 'Running'),
      })),
    } as unknown as RunView);
    const persistentCtx: RegistryContext = { ContextUser: { ID: 'U1' } as unknown as UserInfo, Provider: persistentProvider };

    // t=0: Run A starts and acquires the session.
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: DB_NOW, LastRunID: SESSION },
    ];
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'a-acquired', persistentCtx, options(DASHBOARD_RUN))).toBe('a-acquired');

    // t=+12m: Run A goes stale; Run B starts and takes over the session.
    currentDbNow = new Date(DB_NOW.getTime() + 12 * 60_000);
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: DB_NOW, LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: currentDbNow, LastHeartbeatAt: currentDbNow, LastRunID: SESSION },
    ];
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'b-took-over', persistentCtx, options(CHAT_RUN))).toBe('b-took-over');
    expect(JSON.parse(sessionRunData ?? '{}')).toMatchObject({ existingKey: 'preserve-me' });

    // The agent framework saves the session run's Data from the copy that run A holds in memory.
    const evaluation: ProgressEvaluationResult = {
      Checked: true, WindowSize: 3, SampleCount: 3, Classification: 'Converging', ProgressScore: 1, Reason: 'progress', FastJudgeInvoked: false,
      Signals: {} as ProgressEvaluationResult['Signals'], // the run data does not carry the signals
    };
    sessionRunData = AppendProgressDiagnosticToRunData(JSON.stringify({ existingKey: 'preserve-me' }), evaluation, 3);

    // t=+13m: Run A's heartbeat resumes (now IsLive(A) === true with earlier StartedAt).
    currentDbNow = new Date(DB_NOW.getTime() + 13 * 60_000);
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: currentDbNow, LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() + 12 * 60_000), LastHeartbeatAt: currentDbNow, LastRunID: SESSION },
    ];
    // Run A must NOT reclaim the session, and Run B must NOT be evicted.
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'a-stole', persistentCtx, options(DASHBOARD_RUN))).toEqual({
      kind: 'session-busy',
      liveRunId: CHAT_RUN,
    });
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'b-continues', persistentCtx, options(CHAT_RUN))).toBe('b-continues');

    // t=+14m: Run B completes; Run A still cannot re-enter, while a fresh Run C can acquire.
    currentDbNow = new Date(DB_NOW.getTime() + 14 * 60_000);
    runs = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: DB_NOW, LastHeartbeatAt: currentDbNow, LastRunID: SESSION },
      { ID: CHAT_RUN, Status: 'Completed', StartedAt: new Date(DB_NOW.getTime() + 12 * 60_000), LastHeartbeatAt: new Date(DB_NOW.getTime() + 13 * 60_000), LastRunID: SESSION },
      { ID: THIRD_RUN, Status: 'Running', StartedAt: currentDbNow, LastHeartbeatAt: currentDbNow, LastRunID: SESSION },
    ];
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'a-reentered', persistentCtx, options(DASHBOARD_RUN))).toEqual({
      kind: 'session-busy',
      liveRunId: CHAT_RUN,
    });
    expect(await AgentSessionLease.WithSessionLock(SESSION, async () => 'c-acquired', persistentCtx, options(THIRD_RUN))).toBe('c-acquired');
  });
});

describe('PR 6: a chat turn has no LastRunID — the agent\'s running runs in the conversation are siblings (F-002)', () => {
  const CONV = 'C0000000-0000-4000-8000-000000000001';
  const MDA = 'A0000000-0000-4000-8000-000000000001';
  const OTHER_AGENT = 'A9999999-0000-4000-8000-000000000009';
  interface ConvRow { ID: string; Status: 'Running'; StartedAt: Date; LastHeartbeatAt: Date | null; LastRunID: string | null; ConversationID: string | null; AgentID: string }
  let convRuns: ConvRow[];
  let filters: string[];

  /** Evaluates the sibling filter the way SQL would: Running and (ID IN | LastRunID IN | ConversationID AND AgentID). */
  function matches(row: ConvRow, filter: string): boolean {
    const ids = (/ID IN \(([^)]*)\)/.exec(filter)?.[1] ?? '').split(',').map((x) => x.trim().replace(/'/g, '').toUpperCase());
    const conv = /ConversationID='([^']+)' AND AgentID='([^']+)'/.exec(filter);
    const byConversation = conv !== null && row.ConversationID?.toUpperCase() === conv[1].toUpperCase() && row.AgentID.toUpperCase() === conv[2].toUpperCase();
    return row.Status === 'Running' && (ids.includes(row.ID.toUpperCase()) || (row.LastRunID !== null && ids.includes(row.LastRunID.toUpperCase())) || byConversation);
  }

  beforeEach(() => {
    filters = [];
    convRuns = [];
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (p: { ExtraFilter: string }) => {
        filters.push(p.ExtraFilter);
        return { Success: true, Results: convRuns.filter((r) => matches(r, p.ExtraFilter)) };
      }),
    } as unknown as RunView);
  });

  it('two concurrent no-LastRunID chat turns on one conversation: the earlier proceeds, the later is session-busy', async () => {
    convRuns = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 4_000), LastHeartbeatAt: null, LastRunID: null, ConversationID: CONV, AgentID: MDA },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 3_000), LastHeartbeatAt: null, LastRunID: null, ConversationID: CONV, AgentID: MDA },
    ];
    const work = vi.fn(async () => 'proceeded');
    const opts = (current: string) => ({ CurrentRunID: current, SessionRunIDs: [SESSION, current], ConversationID: CONV, AgentID: MDA });
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, opts(DASHBOARD_RUN))).toBe('proceeded');
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, opts(CHAT_RUN))).toEqual({ kind: 'session-busy', liveRunId: DASHBOARD_RUN });
    expect(filters.every((f) => f.includes(`ConversationID='${CONV}' AND AgentID='${MDA}'`))).toBe(true);
  });

  it("another agent's live run in the conversation is not a sibling", async () => {
    convRuns = [
      { ID: DASHBOARD_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 4_000), LastHeartbeatAt: null, LastRunID: null, ConversationID: CONV, AgentID: OTHER_AGENT },
      { ID: CHAT_RUN, Status: 'Running', StartedAt: new Date(DB_NOW.getTime() - 3_000), LastHeartbeatAt: null, LastRunID: null, ConversationID: CONV, AgentID: MDA },
    ];
    const work = vi.fn(async () => 'proceeded');
    expect(await AgentSessionLease.WithSessionLock(SESSION, work, ctx, { CurrentRunID: CHAT_RUN, SessionRunIDs: [SESSION], ConversationID: CONV, AgentID: MDA })).toBe('proceeded');
  });

  it('without a conversation the filter is the LastRunID chain only, as before', async () => {
    const work = vi.fn(async () => 'proceeded');
    await AgentSessionLease.WithSessionLock(SESSION, work, ctx, { CurrentRunID: CHAT_RUN, SessionRunIDs: [SESSION] });
    expect(filters[0]).not.toContain('ConversationID');
  });
});
