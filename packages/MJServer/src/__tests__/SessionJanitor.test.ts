import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock CanRun (unused by the janitor path, but SessionManager imports it).
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: { HasPermission: vi.fn(async () => true) },
}));

// Capture the ExtraFilter passed to each sweep page and return controllable rows.
const { runViewMock, logErrorMock, logStatusMock, recoverMock, resolveAccountMock, assembleMock, ledgerMock } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    logErrorMock: vi.fn(),
    logStatusMock: vi.fn(),
    recoverMock: vi.fn(),
    resolveAccountMock: vi.fn(),
    assembleMock: vi.fn(),
    /** The one fake shard ledger every `new SqlRealtimeRecordingLedger(...)` returns. */
    ledgerMock: {
        ClaimAssembly: vi.fn(),
        PurgeClosedBefore: vi.fn(),
        LoadShardMetadata: vi.fn(),
        StampTerminal: vi.fn(),
    },
}));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: logErrorMock,
        LogStatus: logStatusMock,
        RunView: {
            ...actual.RunView,
            FromMetadataProvider: () => ({ RunView: runViewMock }),
        },
    };
});

// Recording recovery lives in ai-agents; the janitor only decides WHEN to call it.
// Partial mock: SessionManager (imported by the janitor) needs the rest of ai-agents' real exports.
vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-agents')>();
    return {
        ...actual,
        RecoverRealtimeRecordingFromSegments: recoverMock,
        ResolveRecordingStorageAccountID: resolveAccountMock,
        AssembleRealtimeRecordingFromLedger: assembleMock,
        SqlRealtimeRecordingLedger: vi.fn(function FakeLedger() { return ledgerMock; }),
    };
});

import { SessionJanitor, type SessionJanitorConfig } from '../agentSessions/SessionJanitor.js';
import {
    GetCurrentHostInstance,
    GetHostInstanceID,
    HostInstanceIdentity,
    SetHostInstancePort,
} from '../agentSessions/HostInstance.js';
import type { UserInfo, IMetadataProvider, DatabaseProviderBase } from '@memberjunction/core';
import type { MJAIAgentSessionEntity } from '@memberjunction/core-entities';

/** The port this test process "serves" on, set the way `Serve` sets it, before anything reads the identity. */
const OUR_PORT = 4000;
/** The port of a second MJAPI on the same host. */
const OTHER_PORT = 4100;
SetHostInstancePort(OUR_PORT);

/**
 * The janitor builds the shard-ledger view name from the provider's core schema and dialect quoting;
 * fakes carry SQL Server's so filter assertions read naturally.
 */
const LEDGER_SCHEMA_PROVIDER_FIELDS = {
    MJCoreSchemaName: '__mj',
    QuoteSchemaAndView: (schema: string, view: string) => `[${schema}].[${view}]`,
};
const LEDGER_VIEW = '[__mj].[vwAIAgentSessionRecordingShards]';

interface FakeSession {
    ID: string;
    Status: 'Active' | 'Idle' | 'Closed';
    Load: (id: string) => Promise<boolean>;
    Save: () => Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
    ClosedAt?: Date | null;
    CloseReason?: string | null;
    Config_?: string | null;
    LastActiveAt?: Date | string | null;
}

function makeUser(): UserInfo {
    return { ID: 'system-user', Email: 'system@example.com' } as unknown as UserInfo;
}

/**
 * Build a provider whose GetEntityObject (used by SessionManager.CloseSession to load a session by
 * ID) returns a fresh entity backed by `store`, recording which IDs get closed. The channel sweep
 * inside CloseSession uses runViewMock, which we default to an empty channel list.
 */
function makeProvider(store: Map<string, 'Active' | 'Idle' | 'Closed'>): {
    provider: DatabaseProviderBase;
    closedIds: string[];
    closedReasons: Map<string, string | null>;
} {
    const closedIds: string[] = [];
    const closedReasons = new Map<string, string | null>();
    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            // Both the session-load and (within close) channel rows come through here in real code,
            // but channels are returned via runViewMock; this factory only serves session loads.
            const entity: FakeSession = {
                ID: '',
                Status: 'Active',
                Load: vi.fn(async (id: string) => {
                    const status = store.get(id);
                    if (status == null) return false;
                    entity.ID = id;
                    entity.Status = status;
                    // CloseSession verifies a TimeLimit against the loaded row's stored deadline, so the
                    // fake row carries the swept row's Config_ like the real table row does.
                    entity.Config_ = sweptRows.get(id)?.Config_ ?? null;
                    entity.LastActiveAt = sweptRows.get(id)?.LastActiveAt ?? null;
                    return true;
                }),
                Save: vi.fn(async () => {
                    if (entity.Status === 'Closed') {
                        store.set(entity.ID, 'Closed');
                        closedIds.push(entity.ID);
                        closedReasons.set(entity.ID, entity.CloseReason ?? null);
                    }
                    return true;
                }),
                LatestResult: { CompleteMessage: '' },
            };
            return entity as unknown as Awaited<ReturnType<IMetadataProvider['GetEntityObject']>>;
        }),
        ...LEDGER_SCHEMA_PROVIDER_FIELDS,
    } as unknown as DatabaseProviderBase;
    return { provider, closedIds, closedReasons };
}

/** Config_/LastActiveAt of rows a test swept, by session ID: sessionPages is consumed by the sweep before CloseSession loads the row. */
const sweptRows = new Map<string, { Config_?: string | null; LastActiveAt?: Date | string | null }>();

/**
 * Queue of result-sets for the *session* sweep pages (entity 'MJ: AI Agent Sessions'). Channel
 * sweeps (entity 'MJ: AI Agent Session Channels', issued by CloseSession) always resolve empty so
 * they never consume a queued session page. This keeps page assertions deterministic.
 */
let sessionPages: Array<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> = [];

/** Only the RunView calls that paged the session sweep (ignores the channel-sweep calls). */
function sessionSweepCalls(): Array<[{ EntityName: string; ExtraFilter: string; AfterKey?: unknown }]> {
    return runViewMock.mock.calls.filter(
        (c) => (c[0] as { EntityName: string }).EntityName === 'MJ: AI Agent Sessions',
    ) as Array<[{ EntityName: string; ExtraFilter: string; AfterKey?: unknown }]>;
}

beforeEach(() => {
    sweptRows.clear();
    runViewMock.mockReset();
    logErrorMock.mockReset();
    logStatusMock.mockReset();
    recoverMock.mockReset();
    resolveAccountMock.mockReset();
    assembleMock.mockReset();
    for (const method of Object.values(ledgerMock)) method.mockReset();
    // Quiet ledger by default: nothing to purge, every claim lost.
    ledgerMock.PurgeClosedBefore.mockResolvedValue(0);
    ledgerMock.ClaimAssembly.mockResolvedValue(null);
    sessionPages = [];
    runViewMock.mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: AI Agent Session Channels') {
            return { Success: true, Results: [] };
        }
        return sessionPages.shift() ?? { Success: true, Results: [] };
    });
    // Reset the singleton's timers/state between tests.
    SessionJanitor.Instance.Stop();
});

type SessionStatus = MJAIAgentSessionEntity['Status'];

/** A session row as the recovery sweep reads it. */
interface SessionRow {
    ID: string;
    Status: SessionStatus;
    HostInstanceID: string;
}

/**
 * Answer the session sweep's reads from `rows` the way the database answers the recovery filter: rows still open in
 * `store` whose `HostInstanceID` starts with the filter's `LIKE` prefix and isn't the id it excludes. Channel reads
 * return nothing.
 */
function serveSessionReadsFrom(rows: SessionRow[], store: Map<string, SessionStatus>): void {
    runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter: string }) => {
        if (params.EntityName !== 'MJ: AI Agent Sessions') {
            return { Success: true, Results: [] };
        }
        const likePrefix = /HostInstanceID LIKE '(.*?)%'/.exec(params.ExtraFilter)?.[1] ?? '';
        const excluded = /HostInstanceID <> '(.*?)'/.exec(params.ExtraFilter)?.[1];
        const results = rows
            .filter((r) => store.get(r.ID) !== 'Closed')
            .filter((r) => r.HostInstanceID.startsWith(likePrefix) && r.HostInstanceID !== excluded)
            .map((r) => ({ ...r, Status: store.get(r.ID) }));
        return { Success: true, Results: results };
    });
}

/** The status map a provider from {@link makeProvider} loads and saves through, built from `rows`. */
function storeOf(rows: SessionRow[]): Map<string, SessionStatus> {
    return new Map(rows.map((r) => [r.ID, r.Status]));
}

describe('SessionJanitor.RunStartupRecovery', () => {
    const ours = GetCurrentHostInstance();

    it('closes the sessions an earlier boot of this instance left, and nothing else (one MJAPI, as before)', async () => {
        const rows: SessionRow[] = [
            { ID: 'before-restart', Status: 'Active', HostInstanceID: `${ours.GetInstancePrefix()}31337:boot-before` },
            // The OS gave the restarted process the same pid; the boot id still differs.
            { ID: 'before-restart-same-pid', Status: 'Idle', HostInstanceID: `${ours.GetInstancePrefix()}${ours.ProcessID}:boot-before` },
            { ID: 'this-boot', Status: 'Active', HostInstanceID: ours.GetHostInstanceID() },
            { ID: 'other-host', Status: 'Active', HostInstanceID: `other-host:${OUR_PORT}:31337:boot-other` },
        ];
        const store = storeOf(rows);
        serveSessionReadsFrom(rows, store);
        const { provider, closedIds, closedReasons } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStartupRecovery(provider, makeUser());

        expect(count).toBe(2);
        expect([...closedIds].sort()).toEqual(['before-restart', 'before-restart-same-pid']);
        expect(closedReasons.get('before-restart')).toBe('Janitor');
        expect(store.get('this-boot')).toBe('Active');
        expect(store.get('other-host')).toBe('Active');

        // The read is narrowed to this instance's other boots: its host and port, never this boot.
        const filter = sessionSweepCalls()[0][0].ExtraFilter as string;
        expect(filter).toContain("Status IN ('Active','Idle')");
        expect(filter).toContain(`HostInstanceID LIKE '${ours.GetInstancePrefix()}%'`);
        expect(filter).toContain(`HostInstanceID <> '${GetHostInstanceID()}'`);
        expect(ours.GetInstancePrefix()).toContain(`:${OUR_PORT}:`);
    });

    it('leaves rows stamped before the port was added (hostname:pid:bootId) to the staleness sweep', async () => {
        // Its pid happens to equal our port, so the LIKE prefix reads it; the row check rejects it (it has no port).
        const rows: SessionRow[] = [
            { ID: 'pre-upgrade', Status: 'Active', HostInstanceID: `${ours.HostName}:${OUR_PORT}:boot-before-upgrade` },
        ];
        const store = storeOf(rows);
        serveSessionReadsFrom(rows, store);
        const { provider, closedIds } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStartupRecovery(provider, makeUser());

        expect(count).toBe(0);
        expect(closedIds).toEqual([]);
    });
});

describe('SessionJanitor.RunStartupRecovery with two MJAPIs on one host (#5309)', () => {
    const ours = GetCurrentHostInstance();
    const theirs = new HostInstanceIdentity(ours.HostName, String(OTHER_PORT), 40404, 'boot-theirs');

    /** Both instances' live sessions, and one each left by an earlier boot. */
    function sharedTable(): SessionRow[] {
        return [
            { ID: 'ours-live', Status: 'Active', HostInstanceID: ours.GetHostInstanceID() },
            { ID: 'ours-stale', Status: 'Idle', HostInstanceID: `${ours.GetInstancePrefix()}31337:boot-ours-before` },
            { ID: 'theirs-live', Status: 'Active', HostInstanceID: theirs.GetHostInstanceID() },
            { ID: 'theirs-stale', Status: 'Active', HostInstanceID: `${theirs.GetInstancePrefix()}27182:boot-theirs-before` },
        ];
    }

    it("closes its own stale sessions and leaves the other MJAPI's live sessions open", async () => {
        const rows = sharedTable();
        const store = storeOf(rows);
        serveSessionReadsFrom(rows, store);
        const { provider, closedIds } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStartupRecovery(provider, makeUser());

        expect(count).toBe(1);
        expect(closedIds).toEqual(['ours-stale']);
        expect(store.get('theirs-live')).toBe('Active');
        expect(store.get('theirs-stale')).toBe('Active');
        expect(store.get('ours-live')).toBe('Active');
    });

    it("the other MJAPI's recovery closes its stale sessions and leaves this one's live sessions open", async () => {
        const rows = sharedTable();
        const store = storeOf(rows);
        serveSessionReadsFrom(rows, store);
        const { provider, closedIds } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStartupRecovery(provider, makeUser(), theirs);

        expect(count).toBe(1);
        expect(closedIds).toEqual(['theirs-stale']);
        expect(store.get('ours-live')).toBe('Active');
        expect(store.get('ours-stale')).toBe('Idle');
        expect(store.get('theirs-live')).toBe('Active');
    });
});

/** An ISO moment `minutes` before now, for a row's `LastActiveAt` / deadline. */
function minutesAgo(minutes: number): string {
    return new Date(Date.now() - minutes * 60_000).toISOString();
}

/** Config_ JSON carrying an authored hard deadline `minutes` from now (negative = already passed). */
function deadlineConfig(minutesFromNow: number): string {
    return JSON.stringify({ maxSessionDeadlineIso: new Date(Date.now() + minutesFromNow * 60_000).toISOString() });
}

describe('SessionJanitor close reasons (#6182): sweeps stamp TimeLimit / Idle via ExpiryCloseReason', () => {
    // Idle threshold is 15 min (the janitor default); each row below is placed relative to it.
    beforeEach(() => {
        SessionJanitor.Instance.Configure({ closeThresholdMinutes: 15 });
    });

    async function runSweep(
        sweep: 'RunStalenessSweep' | 'RunMaxDurationSweep',
        row: Record<string, unknown>,
    ): Promise<{ count: number; reason: string | null | undefined; closed: boolean }> {
        const id = row.ID as string;
        sweptRows.set(id, { Config_: row.Config_ as string | null, LastActiveAt: row.LastActiveAt as Date | string | null });
        sessionPages = [{ Success: true, Results: [row] }];
        const { provider, closedIds, closedReasons } = makeProvider(new Map([[id, 'Active']]));
        const count = await SessionJanitor.Instance[sweep](provider, makeUser());
        return { count, reason: closedReasons.get(id), closed: closedIds.includes(id) };
    }

    it('the staleness sweep stamps Idle for a quiet row without a deadline', async () => {
        const r = await runSweep('RunStalenessSweep', { ID: 'q1', Status: 'Active', LastActiveAt: minutesAgo(60), Config_: null });
        expect(r.reason).toBe('Idle');
    });

    it('the max-duration sweep stamps TimeLimit for an expired row', async () => {
        const r = await runSweep('RunMaxDurationSweep', {
            ID: 'd1', Status: 'Active', LastActiveAt: minutesAgo(1), Config_: deadlineConfig(-5),
        });
        expect(r.reason).toBe('TimeLimit');
    });

    it('the idle sweep stamps TimeLimit when the deadline came first', async () => {
        // Idle moment = 60-15 = 45 min ago; deadline 50 min ago is earlier.
        const r = await runSweep('RunStalenessSweep', {
            ID: 'both1', Status: 'Active', LastActiveAt: minutesAgo(60), Config_: deadlineConfig(-50),
        });
        expect(r.reason).toBe('TimeLimit');
    });

    it('the deadline sweep stamps Idle when the idle moment came first', async () => {
        // Idle moment = 60-15 = 45 min ago; deadline 5 min ago is later.
        const r = await runSweep('RunMaxDurationSweep', {
            ID: 'both2', Status: 'Active', LastActiveAt: minutesAgo(60), Config_: deadlineConfig(-5),
        });
        expect(r.reason).toBe('Idle');
    });

    /*
     * The SQL already judged this row stale (LastActiveAt < cutoff), so an unparseable LastActiveAt
     * must not make it immortal: it closes as Idle, and the fallback is logged with the session ID.
     */
    it('the staleness sweep closes a stale row with an unparseable LastActiveAt as Idle and LogErrors the fallback', async () => {
        logErrorMock.mockClear();
        const r = await runSweep('RunStalenessSweep', { ID: 'garbled1', Status: 'Active', LastActiveAt: 'not-a-date', Config_: null });
        expect(r.closed).toBe(true);
        expect(r.reason).toBe('Idle');
        const messages = logErrorMock.mock.calls.map((c) => String(c[0]));
        expect(messages.some((m) => m.includes('garbled1') && m.includes('LastActiveAt unparseable; closing as Idle'))).toBe(true);
    });

    it('the staleness sweep does not LogError for a row ExpiryCloseReason decides', async () => {
        logErrorMock.mockClear();
        await runSweep('RunStalenessSweep', { ID: 'q2', Status: 'Active', LastActiveAt: minutesAgo(60), Config_: null });
        expect(logErrorMock).not.toHaveBeenCalled();
    });

    it('skips rows the callback returns null for, without loading their channels', async () => {
        const row = { ID: 'future1', Status: 'Active', LastActiveAt: minutesAgo(1), Config_: deadlineConfig(30) };
        sessionPages = [{ Success: true, Results: [row] }];
        const { provider, closedIds } = makeProvider(new Map([['future1', 'Active']]));

        const count = await SessionJanitor.Instance.RunMaxDurationSweep(provider, makeUser());

        expect(count).toBe(0);
        expect(closedIds).toEqual([]);
        const channelReads = runViewMock.mock.calls.filter(
            (c) => (c[0] as { EntityName: string }).EntityName === 'MJ: AI Agent Session Channels',
        );
        expect(channelReads).toHaveLength(0);
    });

    it('startup recovery still stamps Janitor and the shutdown drain Shutdown', async () => {
        const ours = GetCurrentHostInstance();
        const orphan = { ID: 'orphan1', Status: 'Active', HostInstanceID: `${ours.GetInstancePrefix()}31337:boot-before` };
        sessionPages = [{ Success: true, Results: [orphan] }];
        const recovery = makeProvider(new Map([['orphan1', 'Active']]));
        await SessionJanitor.Instance.RunStartupRecovery(recovery.provider, makeUser());
        expect(recovery.closedReasons.get('orphan1')).toBe('Janitor');

        sessionPages = [{ Success: true, Results: [{ ID: 'live1', Status: 'Active' }] }];
        const drain = makeProvider(new Map([['live1', 'Active']]));
        await SessionJanitor.Instance.RunShutdownDrain(drain.provider, makeUser());
        expect(drain.closedReasons.get('live1')).toBe('Shutdown');
    });
});

describe('SessionJanitor.RunStalenessSweep', () => {
    it('closes only past-threshold sessions (filter is staleness-scoped)', async () => {
        const stale = { ID: 'stale-1', Status: 'Idle', LastActiveAt: minutesAgo(60) };
        sessionPages = [{ Success: true, Results: [stale] }];

        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>([['stale-1', 'Idle']]);
        const { provider, closedIds, closedReasons } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStalenessSweep(provider, makeUser());

        expect(count).toBe(1);
        expect(closedIds).toContain('stale-1');
        // A quiet row without a deadline closes as Idle.
        expect(closedReasons.get('stale-1')).toBe('Idle');

        const filter = sessionSweepCalls()[0][0].ExtraFilter as string;
        expect(filter).toContain("Status IN ('Active','Idle')");
        expect(filter).toMatch(/LastActiveAt < '.*'/);
    });

    it('is idempotent — re-closing already-Closed rows is a harmless no-op', async () => {
        const alreadyClosed = { ID: 'done-1', Status: 'Closed', LastActiveAt: minutesAgo(60) };
        sessionPages = [{ Success: true, Results: [alreadyClosed] }];

        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>([['done-1', 'Closed']]);
        const { provider, closedIds } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunStalenessSweep(provider, makeUser());

        // CloseSession returns true (idempotent) but no new close-write happens.
        expect(count).toBe(1);
        expect(closedIds).not.toContain('done-1');
    });

    it('uses keyset pagination — advances AfterKey across full pages and stops on a partial page', async () => {
        // First page is full (200) → expect a second call with AfterKey set; second page partial → stop.
        const fullPage = Array.from({ length: 200 }, (_, i) => ({ ID: `s-${i}`, Status: 'Active' }));
        const tailPage = [{ ID: 's-tail', Status: 'Active' }];
        sessionPages = [
            { Success: true, Results: fullPage },
            { Success: true, Results: tailPage },
        ];

        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>();
        for (const r of [...fullPage, ...tailPage]) store.set(r.ID, 'Active');
        const { provider } = makeProvider(store);

        await SessionJanitor.Instance.RunStalenessSweep(provider, makeUser());

        const calls = sessionSweepCalls();
        expect(calls).toHaveLength(2);
        for (const [params] of calls) {
            expect(params).toMatchObject({ OrderBy: 'ID ASC', SkipTotalRowCount: true, BypassCache: true });
        }
        expect(calls[0][0].AfterKey).toBeUndefined();
        expect(calls[1][0].AfterKey).toBeDefined();
    });

    it('stops cleanly on a load failure without throwing', async () => {
        sessionPages = [{ Success: false, ErrorMessage: 'boom', Results: [] }];
        const { provider, closedIds } = makeProvider(new Map());

        const count = await SessionJanitor.Instance.RunStalenessSweep(provider, makeUser());
        expect(count).toBe(0);
        expect(closedIds.length).toBe(0);
    });
});

describe('SessionJanitor shutdown drain', () => {
    it('RunShutdownDrain closes only this exact host instance, stamping CloseReason = Shutdown', async () => {
        const live = { ID: 'mine-1', Status: 'Active' };
        sessionPages = [{ Success: true, Results: [live] }];

        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>([['mine-1', 'Active']]);
        const { provider, closedIds, closedReasons } = makeProvider(store);

        const count = await SessionJanitor.Instance.RunShutdownDrain(provider, makeUser());

        expect(count).toBe(1);
        expect(closedIds).toContain('mine-1');
        expect(closedReasons.get('mine-1')).toBe('Shutdown');

        // The drain targets the CURRENT boot's exact instance id — not the host-prefix orphan filter.
        const filter = sessionSweepCalls()[0][0].ExtraFilter as string;
        expect(filter).toContain("Status IN ('Active','Idle')");
        expect(filter).toContain(`HostInstanceID = '${GetHostInstanceID()}'`);
    });

    it('Shutdown() drains this host\'s live sessions with the Shutdown reason after Start()', async () => {
        // Start consumes one (empty) page for startup recovery; queue the drain page after it.
        sessionPages = [
            { Success: true, Results: [] },                                   // startup recovery
            { Success: true, Results: [{ ID: 'mine-2', Status: 'Idle' }] },   // shutdown drain
        ];
        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>([['mine-2', 'Idle']]);
        const { provider, closedIds, closedReasons } = makeProvider(store);

        await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
        await SessionJanitor.Instance.Shutdown();

        expect(closedIds).toContain('mine-2');
        expect(closedReasons.get('mine-2')).toBe('Shutdown');
    });
});

describe('SessionJanitor.RunRecordingRecoverySweep', () => {
    const NOW = new Date('2026-10-07T12:00:00.000Z');
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const STARTED_AT = new Date('2026-10-07T09:00:00.000Z');
    const NO_SEGMENTS = { Outcome: 'NoSegments', FileID: null, SegmentCount: 0, MissingIndexes: [], ErrorMessage: null };
    const FAILED = { Outcome: 'Failed', FileID: null, SegmentCount: 0, MissingIndexes: [], ErrorMessage: 'upload exploded' };
    const MAX_ATTEMPTS_FOR_TEST = 8; // mirrors MAX_RECOVERY_ATTEMPTS
    let nextSessionNumber = 0;

    interface RecoveryHarness {
        provider: DatabaseProviderBase;
        /** Session id -> RecordingFileID the reload will report (default null). */
        fileIds: Map<string, string | null>;
        agentLoads: string[];
        /** Agent ids whose Load() reports failure. */
        failingAgents: Set<string>;
    }

    /** Session ids are unique per test: the janitor is a singleton whose backoff map outlives a test. */
    function candidate(agentID = 'agent-1'): { ID: string; AgentID: string; RecordingStartedAt: Date } {
        return { ID: `rec-session-${nextSessionNumber++}`, AgentID: agentID, RecordingStartedAt: STARTED_AT };
    }

    function makeRecoveryProvider(): RecoveryHarness {
        const fileIds = new Map<string, string | null>();
        const agentLoads: string[] = [];
        const failingAgents = new Set<string>();
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                const entity: { ID: string; RecordingFileID: string | null; Load: (id: string) => Promise<boolean> } = {
                    ID: '',
                    RecordingFileID: null,
                    Load: async (id: string) => {
                        entity.ID = id;
                        if (entityName === 'MJ: AI Agents') {
                            agentLoads.push(id);
                            return !failingAgents.has(id);
                        } else {
                            entity.RecordingFileID = fileIds.get(id) ?? null;
                        }
                        return true;
                    },
                };
                return entity;
            }),
            ...LEDGER_SCHEMA_PROVIDER_FIELDS,
        } as unknown as DatabaseProviderBase;
        return { provider, fileIds, agentLoads, failingAgents };
    }

    function recoveryFilter(): string {
        const call = sessionSweepCalls().find((c) => c[0].ExtraFilter.includes('RecordingStartedAt'));
        if (!call) throw new Error('recording recovery sweep never queried sessions');
        return call[0].ExtraFilter;
    }

    /** Runs one sweep whose candidate page holds exactly `rows`. */
    async function sweepWith(provider: DatabaseProviderBase, rows: unknown[]): Promise<number> {
        sessionPages = [{ Success: true, Results: rows }];
        return SessionJanitor.Instance.RunRecordingRecoverySweep(provider, makeUser());
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        SessionJanitor.Instance.Configure({ recordingRecoveryGraceMinutes: 10, recordingRecoveryLookbackHours: 168 });
        resolveAccountMock.mockResolvedValue('account-1');
        recoverMock.mockResolvedValue({ Outcome: 'Recovered', FileID: 'file-1', SegmentCount: 3, MissingIndexes: [], ErrorMessage: null });
    });

    afterEach(() => {
        SessionJanitor.Instance.Stop();
        vi.useRealTimers();
    });

    it('queries closed, recorded, unstored sessions between the lookback and grace cutoffs', async () => {
        const { provider } = makeRecoveryProvider();
        await sweepWith(provider, []);

        const filter = recoveryFilter();
        expect(filter).toContain("Status = 'Closed'");
        expect(filter).toContain('RecordingStartedAt IS NOT NULL');
        expect(filter).toContain('RecordingFileID IS NULL');
        expect(filter).toContain(`ClosedAt < '${new Date(NOW.getTime() - 10 * MINUTE).toISOString()}'`);
        expect(filter).toContain(`ClosedAt >= '${new Date(NOW.getTime() - 168 * HOUR).toISOString()}'`);
    });

    it('leaves sessions on the shard ledger to the ledger sweep', async () => {
        const { provider } = makeRecoveryProvider();
        await sweepWith(provider, []);

        const filter = recoveryFilter();
        expect(filter).toContain(`RecordingStatus IS NULL AND ID NOT IN (SELECT AgentSessionID FROM ${LEDGER_VIEW})`);
    });

    it('honours Configure() overrides for grace and lookback', async () => {
        SessionJanitor.Instance.Configure({ recordingRecoveryGraceMinutes: 30, recordingRecoveryLookbackHours: 24 });
        const { provider } = makeRecoveryProvider();
        await sweepWith(provider, []);

        const filter = recoveryFilter();
        expect(filter).toContain(`ClosedAt < '${new Date(NOW.getTime() - 30 * MINUTE).toISOString()}'`);
        expect(filter).toContain(`ClosedAt >= '${new Date(NOW.getTime() - 24 * HOUR).toISOString()}'`);
    });

    it('loads each agent once per sweep, resolves the account, recovers with StartedAt, and returns the count', async () => {
        const [a, b, c] = [candidate('agent-1'), candidate('agent-1'), candidate('agent-2')];
        const { provider, agentLoads } = makeRecoveryProvider();
        const user = makeUser();
        sessionPages = [{ Success: true, Results: [a, b, c] }];

        const recovered = await SessionJanitor.Instance.RunRecordingRecoverySweep(provider, user);

        expect(recovered).toBe(3);
        expect(agentLoads).toEqual(['agent-1', 'agent-2']);
        // The account is resolved once per agent, not once per session.
        expect(resolveAccountMock).toHaveBeenCalledTimes(2);
        expect(recoverMock).toHaveBeenNthCalledWith(1, {
            SessionID: a.ID,
            StorageAccountID: 'account-1',
            StartedAt: STARTED_AT,
            ContextUser: user,
            Provider: provider,
        });
    });

    it('skips a session whose reload shows a recording was stored meanwhile', async () => {
        const stored = candidate();
        const { provider, fileIds } = makeRecoveryProvider();
        fileIds.set(stored.ID, 'file-from-late-upload');

        expect(await sweepWith(provider, [stored])).toBe(0);
        expect(recoverMock).not.toHaveBeenCalled();
    });

    it('skips and logs a candidate without RecordingStartedAt instead of recovering it with no t0', async () => {
        const noStart = { ...candidate(), RecordingStartedAt: null };
        const { provider } = makeRecoveryProvider();

        expect(await sweepWith(provider, [noStart])).toBe(0);
        expect(recoverMock).not.toHaveBeenCalled();
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${noStart.ID}.*RecordingStartedAt`)));
    });

    it('defers a session whose agent has no storage account: no recover call, backed off', async () => {
        const noAccount = candidate();
        resolveAccountMock.mockResolvedValue(null);
        const { provider } = makeRecoveryProvider();

        await sweepWith(provider, [noAccount]);
        expect(recoverMock).not.toHaveBeenCalled();
        expect(logStatusMock).toHaveBeenCalledWith(expect.stringContaining(noAccount.ID));

        // Backed off: the next sweep must not even resolve the account again.
        resolveAccountMock.mockClear();
        await sweepWith(provider, [noAccount]);
        expect(resolveAccountMock).not.toHaveBeenCalled();
    });

    it('never gives up on a no-storage session: it is not a failed attempt, so no LogError and one status line', async () => {
        const noAccount = candidate();
        resolveAccountMock.mockResolvedValue(null);
        const { provider } = makeRecoveryProvider();

        for (let i = 0; i < 12; i++) {
            vi.setSystemTime(NOW.getTime() + i * 7 * HOUR);
            await sweepWith(provider, [noAccount]);
        }

        expect(recoverMock).not.toHaveBeenCalled();
        expect(logErrorMock.mock.calls.filter((c) => String(c[0]).includes(noAccount.ID))).toHaveLength(0);
        expect(logStatusMock.mock.calls.filter((c) => String(c[0]).includes(noAccount.ID))).toHaveLength(1);
    });

    it('recovers a deferred no-storage session once its agent gains a storage account', async () => {
        const later = candidate();
        resolveAccountMock.mockResolvedValue(null);
        const { provider } = makeRecoveryProvider();
        for (let i = 0; i < 9; i++) {
            vi.setSystemTime(NOW.getTime() + i * 7 * HOUR);
            await sweepWith(provider, [later]);
        }

        resolveAccountMock.mockResolvedValue('account-1');
        vi.setSystemTime(NOW.getTime() + 9 * 7 * HOUR);
        expect(await sweepWith(provider, [later])).toBe(1);
        expect(recoverMock).toHaveBeenCalledTimes(1);
    });

    it('logs a Superseded outcome without treating it as a failure', async () => {
        const raced = candidate();
        recoverMock.mockResolvedValue({ Outcome: 'Superseded', FileID: null, SegmentCount: 2, MissingIndexes: [], ErrorMessage: null });
        const { provider } = makeRecoveryProvider();

        expect(await sweepWith(provider, [raced])).toBe(0);

        // Not backed off: a second sweep that still sees the row tries again.
        await sweepWith(provider, [raced]);
        expect(recoverMock).toHaveBeenCalledTimes(2);
    });

    it('logs NoSegments with session, agent and account ids and backs off', async () => {
        const empty = candidate('agent-9');
        recoverMock.mockResolvedValue(NO_SEGMENTS);
        const { provider } = makeRecoveryProvider();

        await sweepWith(provider, [empty]);

        const message = logStatusMock.mock.calls.map((c) => String(c[0])).find((m) => m.includes(empty.ID));
        expect(message).toContain('agent-9');
        expect(message).toContain('account-1');
        expect(logErrorMock).not.toHaveBeenCalled();
    });

    it('LogErrors a Failed outcome and does not retry before the backoff elapses, then retries after', async () => {
        const flaky = candidate();
        recoverMock.mockResolvedValue({ Outcome: 'Failed', FileID: null, SegmentCount: 0, MissingIndexes: [], ErrorMessage: 'upload exploded' });
        const { provider } = makeRecoveryProvider();

        await sweepWith(provider, [flaky]);
        expect(recoverMock).toHaveBeenCalledTimes(1);
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining('upload exploded'));

        // After the 1st failure the wait is 2^1 x 5 = 10 minutes.
        vi.setSystemTime(NOW.getTime() + 9 * MINUTE);
        await sweepWith(provider, [flaky]);
        expect(recoverMock).toHaveBeenCalledTimes(1);

        vi.setSystemTime(NOW.getTime() + 10 * MINUTE + 1);
        await sweepWith(provider, [flaky]);
        expect(recoverMock).toHaveBeenCalledTimes(2);
    });

    it('caps the backoff at 6 hours', async () => {
        const stubborn = candidate();
        recoverMock.mockResolvedValue(NO_SEGMENTS);
        const { provider } = makeRecoveryProvider();
        const sweepAt = async (atMs: number): Promise<void> => {
            vi.setSystemTime(atMs);
            await sweepWith(provider, [stubborn]);
        };

        // Failures 1-7, each far enough apart to be eligible. The 7th (2^7 x 5 min = 640 min) is capped to 6 h.
        const seventhFailureAt = NOW.getTime() + 6 * 7 * HOUR;
        for (let i = 0; i < 7; i++) {
            await sweepAt(NOW.getTime() + i * 7 * HOUR);
        }
        expect(recoverMock).toHaveBeenCalledTimes(7);

        await sweepAt(seventhFailureAt + 6 * HOUR - MINUTE);
        expect(recoverMock).toHaveBeenCalledTimes(7);
        await sweepAt(seventhFailureAt + 6 * HOUR + 1);
        expect(recoverMock).toHaveBeenCalledTimes(8);
    });

    it('gives up after 8 failures: never retried again, one give-up LogError for the session', async () => {
        const doomed = candidate();
        recoverMock.mockResolvedValue(FAILED);
        const { provider } = makeRecoveryProvider();

        for (let i = 0; i < 12; i++) {
            vi.setSystemTime(NOW.getTime() + i * 7 * HOUR);
            await sweepWith(provider, [doomed]);
        }

        expect(recoverMock).toHaveBeenCalledTimes(8);
        expect(logErrorMock.mock.calls.filter((c) => String(c[0]).includes(doomed.ID) && String(c[0]).includes('Giving up'))).toHaveLength(1);
    });

    it('stops checking a session that never has segments with a status line, not an error', async () => {
        const empty = candidate();
        recoverMock.mockResolvedValue(NO_SEGMENTS);
        const { provider } = makeRecoveryProvider();

        for (let i = 0; i < 12; i++) {
            vi.setSystemTime(NOW.getTime() + i * 7 * HOUR);
            await sweepWith(provider, [empty]);
        }

        expect(recoverMock).toHaveBeenCalledTimes(8);
        expect(logErrorMock.mock.calls.filter((c) => String(c[0]).includes(empty.ID))).toHaveLength(0);
        expect(logStatusMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${empty.ID}.*no recoverable segments in 8 checks`)));
    });

    it('prunes backoff for sessions that left the candidate set', async () => {
        const gone = candidate();
        recoverMock.mockResolvedValue(NO_SEGMENTS);
        const { provider } = makeRecoveryProvider();

        await sweepWith(provider, [gone]);
        expect(recoverMock).toHaveBeenCalledTimes(1);

        await sweepWith(provider, []); // full pass without it: its backoff entry is dropped

        await sweepWith(provider, [gone]); // reappears: tried immediately, not held back
        expect(recoverMock).toHaveBeenCalledTimes(2);
    });

    it('attempts at most 5 recoveries per sweep', async () => {
        const rows = Array.from({ length: 7 }, () => candidate());
        const { provider } = makeRecoveryProvider();

        expect(await sweepWith(provider, rows)).toBe(5);
        expect(recoverMock).toHaveBeenCalledTimes(5);
    });

    it('stops paging once the per-sweep cap is reached', async () => {
        const firstPage = Array.from({ length: 200 }, () => candidate());
        const { provider } = makeRecoveryProvider();
        sessionPages = [{ Success: true, Results: firstPage }, { Success: true, Results: [candidate()] }];

        await SessionJanitor.Instance.RunRecordingRecoverySweep(provider, makeUser());

        expect(recoverMock).toHaveBeenCalledTimes(5);
        expect(sessionSweepCalls()).toHaveLength(1);
    });

    it('keeps backoff for candidates a capped sweep never reached', async () => {
        const unreached = candidate();
        const { provider } = makeRecoveryProvider();
        recoverMock.mockResolvedValueOnce(NO_SEGMENTS);
        await sweepWith(provider, [unreached]); // backs `unreached` off

        // Next sweep hits the cap before reaching `unreached`, so it is never "seen".
        const crowd = Array.from({ length: 6 }, () => candidate());
        await sweepWith(provider, [...crowd, unreached]);
        expect(recoverMock).toHaveBeenCalledTimes(6);

        // Still backed off afterwards: the capped pass did not prune it.
        await sweepWith(provider, [unreached]);
        expect(recoverMock).toHaveBeenCalledTimes(6);
    });

    it('does not prune backoff when a page load fails, and a given-up session stays given up', async () => {
        const doomed = candidate();
        recoverMock.mockResolvedValue(FAILED);
        const { provider } = makeRecoveryProvider();
        for (let i = 0; i < MAX_ATTEMPTS_FOR_TEST; i++) {
            vi.setSystemTime(NOW.getTime() + i * 7 * HOUR);
            await sweepWith(provider, [doomed]);
        }
        expect(recoverMock).toHaveBeenCalledTimes(MAX_ATTEMPTS_FOR_TEST);

        // A DB hiccup: the page fails to load. This must not reset anyone's backoff.
        vi.setSystemTime(NOW.getTime() + 100 * HOUR);
        sessionPages = [{ Success: false, ErrorMessage: 'db down', Results: [] }];
        await SessionJanitor.Instance.RunRecordingRecoverySweep(provider, makeUser());

        await sweepWith(provider, [doomed]);
        expect(recoverMock).toHaveBeenCalledTimes(MAX_ATTEMPTS_FOR_TEST);
        expect(logErrorMock.mock.calls.filter((c) => String(c[0]).includes(doomed.ID) && String(c[0]).includes('Giving up'))).toHaveLength(1);
    });

    it('logs an unloadable agent distinctly from a missing storage account', async () => {
        const orphaned = candidate('agent-gone');
        const { provider, failingAgents } = makeRecoveryProvider();
        failingAgents.add('agent-gone');

        await sweepWith(provider, [orphaned]);

        expect(recoverMock).not.toHaveBeenCalled();
        const message = logStatusMock.mock.calls.map((c) => String(c[0])).find((m) => m.includes(orphaned.ID));
        expect(message).toContain('could not be loaded');
        expect(message).not.toContain('no recording storage account');
    });

    it('survives a candidate that throws, logging its session id and moving on', async () => {
        const bad = candidate();
        const good = candidate();
        recoverMock.mockRejectedValueOnce(new Error('kaboom'));
        const { provider } = makeRecoveryProvider();

        expect(await sweepWith(provider, [bad, good])).toBe(1);
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining(bad.ID));
    });

    describe('attempt timeout', () => {
        /** A recovery call for `sessionID` that never settles until the returned release is called. */
        function hangRecoveryFor(sessionID: string): () => void {
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => { release = resolve; });
            recoverMock.mockImplementation(async (input: { SessionID: string }) => {
                if (input.SessionID === sessionID) {
                    await gate;
                    return NO_SEGMENTS;
                }
                return { Outcome: 'Recovered', FileID: 'file-1', SegmentCount: 3, MissingIndexes: [], ErrorMessage: null };
            });
            return release;
        }

        it('abandons an attempt that outlives the timeout, logs it as a failure, and recovers the next candidate', async () => {
            const hung = candidate();
            const next = candidate();
            const release = hangRecoveryFor(hung.ID);
            const { provider } = makeRecoveryProvider();
            try {
                const sweep = sweepWith(provider, [hung, next]);
                await vi.advanceTimersByTimeAsync(10 * MINUTE);
                expect(await sweep).toBe(1);

                expect(recoverMock.mock.calls.map((c) => (c[0] as { SessionID: string }).SessionID)).toEqual([hung.ID, next.ID]);
                expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${hung.ID}.*did not finish within 10 minutes`)));
            } finally {
                release();
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('starts no second attempt for a session while its abandoned attempt is still running', async () => {
            const hung = candidate();
            const release = hangRecoveryFor(hung.ID);
            const { provider } = makeRecoveryProvider();
            try {
                const first = sweepWith(provider, [hung]);
                await vi.advanceTimersByTimeAsync(10 * MINUTE);
                await first;

                // Past the 10-minute backoff of the first failure, but the abandoned call is still in flight.
                vi.setSystemTime(Date.now() + 11 * MINUTE);
                await sweepWith(provider, [hung]);
                expect(recoverMock).toHaveBeenCalledTimes(1);

                release();
                await vi.advanceTimersByTimeAsync(0);
                vi.setSystemTime(Date.now() + 11 * MINUTE);
                await sweepWith(provider, [hung]);
                expect(recoverMock).toHaveBeenCalledTimes(2);
            } finally {
                release();
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('pauses recovery while 2 abandoned attempts are still running, logs it once, and resumes when one settles', async () => {
            const [a, b, c, d] = [candidate(), candidate(), candidate(), candidate()];
            const gates = new Map<string, () => void>();
            recoverMock.mockImplementation(async (input: { SessionID: string }) => {
                if (input.SessionID === a.ID || input.SessionID === b.ID || input.SessionID === c.ID) {
                    await new Promise<void>((resolve) => gates.set(input.SessionID, resolve));
                    return NO_SEGMENTS;
                }
                return { Outcome: 'Recovered', FileID: 'file-1', SegmentCount: 1, MissingIndexes: [], ErrorMessage: null };
            });
            const attempted = (): string[] => recoverMock.mock.calls.map((call) => (call[0] as { SessionID: string }).SessionID);
            const { provider } = makeRecoveryProvider();
            try {
                const first = sweepWith(provider, [a, b, c, d]);
                await vi.advanceTimersByTimeAsync(20 * MINUTE);
                await first;
                expect(attempted()).toEqual([a.ID, b.ID]); // cap reached after the 2nd abandonment: C and D wait

                await sweepWith(provider, [a, b, c, d]);
                await sweepWith(provider, [a, b, c, d]);
                expect(attempted()).toEqual([a.ID, b.ID]);
                expect(logErrorMock.mock.calls.filter((call) => String(call[0]).includes('paused'))).toHaveLength(1);

                gates.get(a.ID)?.();
                await vi.advanceTimersByTimeAsync(0);
                const resumed = sweepWith(provider, [d, c]);
                await vi.advanceTimersByTimeAsync(10 * MINUTE);
                expect(await resumed).toBe(1);
                expect(attempted()).toEqual([a.ID, b.ID, d.ID, c.ID]);
            } finally {
                for (const release of gates.values()) release();
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('honours a configured attempt timeout', async () => {
            SessionJanitor.Instance.Configure({ recordingRecoveryAttemptTimeoutMinutes: 2 });
            const hung = candidate();
            const release = hangRecoveryFor(hung.ID);
            const { provider } = makeRecoveryProvider();
            try {
                const sweep = sweepWith(provider, [hung]);
                await vi.advanceTimersByTimeAsync(2 * MINUTE);
                expect(await sweep).toBe(0);
                expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(/did not finish within 2 minutes/));
            } finally {
                SessionJanitor.Instance.Configure({ recordingRecoveryAttemptTimeoutMinutes: 10 });
                release();
                await vi.advanceTimersByTimeAsync(0);
            }
        });
    });

    describe('periodic tick', () => {
        it('a recovery call that never settles does not stop later ticks from recovering other sessions', async () => {
            const hung = candidate();
            const later = candidate();
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => { release = resolve; });
            recoverMock.mockImplementation(async (input: { SessionID: string }) => {
                if (input.SessionID === hung.ID) {
                    await gate;
                }
                return { Outcome: 'Recovered', FileID: 'file-1', SegmentCount: 1, MissingIndexes: [], ErrorMessage: null };
            });
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('RecordingStartedAt')) {
                    return { Success: true, Results: recoverMock.mock.calls.length === 0 ? [hung] : [later] };
                }
                return { Success: true, Results: [] };
            });
            try {
                await vi.advanceTimersByTimeAsync(60_000); // tick 1: the hung attempt starts
                await vi.advanceTimersByTimeAsync(12 * MINUTE); // timeout elapses; later ticks run new passes

                expect(recoverMock.mock.calls.map((c) => (c[0] as { SessionID: string }).SessionID)).toContain(later.ID);
            } finally {
                release();
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('runs recovery after the close sweeps: ledger assembly first, then legacy segment recovery', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();

            await vi.advanceTimersByTimeAsync(60_000);

            const filters = sessionSweepCalls().map((c) => c[0].ExtraFilter);
            expect(filters).toHaveLength(4);
            expect(filters[0]).toContain('LastActiveAt <');
            expect(filters[1]).toContain('maxSessionDeadlineIso');
            expect(filters[2]).toContain("RecordingStatus IN ('Pending','Assembling')");
            expect(filters[3]).toContain('RecordingStartedAt');
        });

        it('purges ledger shards past the lookback window once per pass', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            ledgerMock.PurgeClosedBefore.mockResolvedValueOnce(42);

            await vi.advanceTimersByTimeAsync(60_000);

            expect(ledgerMock.PurgeClosedBefore).toHaveBeenCalledTimes(1);
            const [cutoff, maxRows] = ledgerMock.PurgeClosedBefore.mock.calls[0] as [Date, number];
            expect(cutoff.toISOString()).toBe(new Date(Date.now() - 168 * HOUR).toISOString()); // now = the tick
            expect(maxRows).toBe(500);
            expect(logStatusMock).toHaveBeenCalledWith(expect.stringMatching(/purged 42 recording shard/i));
        });

        it('a Stop() during the pass ends it before the next step', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            let releasePurge: () => void = () => undefined;
            ledgerMock.PurgeClosedBefore.mockImplementationOnce(
                () => new Promise<number>((resolve) => { releasePurge = () => resolve(0); }),
            );

            await vi.advanceTimersByTimeAsync(60_000); // the pass parks in the purge
            SessionJanitor.Instance.Stop();
            releasePurge();
            await vi.advanceTimersByTimeAsync(0);

            expect(sessionSweepCalls().filter((c) => c[0].ExtraFilter.includes('RecordingStatus'))).toHaveLength(0);
        });

        it('a failed purge is logged with context and the sweeps still run', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            ledgerMock.PurgeClosedBefore.mockRejectedValueOnce(new Error('purge deadlock'));

            await vi.advanceTimersByTimeAsync(60_000);

            expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(/purge.*purge deadlock/i));
            expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('RecordingStartedAt'))).toBe(true);
        });

        it('a failed ledger sweep is logged and legacy recovery still runs', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes("RecordingStatus IN ('Pending','Assembling')")) throw new Error('ledger query blew up');
                return { Success: true, Results: [] };
            });

            await vi.advanceTimersByTimeAsync(60_000);

            expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(/ledger.*ledger query blew up/i));
            expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('RecordingStartedAt'))).toBe(true);
        });

        it('a slow recovery does not block the close sweeps on later ticks and is not started twice', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            let releaseRecovery: () => void = () => undefined;
            const recoveryGate = new Promise<void>((resolve) => { releaseRecovery = resolve; });
            runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('RecordingStartedAt')) await recoveryGate; // recovery hangs
                return { Success: true, Results: [] };
            });

            await vi.advanceTimersByTimeAsync(60_000); // tick 1: close sweeps + recovery starts, hangs
            await vi.advanceTimersByTimeAsync(60_000); // tick 2: close sweeps still run; no second recovery

            const filters = sessionSweepCalls().map((c) => c[0].ExtraFilter);
            expect(filters.filter((f) => f.includes('LastActiveAt <'))).toHaveLength(2);
            expect(filters.filter((f) => f.includes('maxSessionDeadlineIso'))).toHaveLength(2);
            expect(filters.filter((f) => f.includes('RecordingStartedAt'))).toHaveLength(1);

            releaseRecovery();
            await vi.advanceTimersByTimeAsync(60_000); // tick 3: recovery finished, so it starts again
            expect(sessionSweepCalls().map((c) => c[0].ExtraFilter).filter((f) => f.includes('RecordingStartedAt'))).toHaveLength(2);
        });

        /** Makes the recovery sweep's candidate query hang until the returned release function is called. */
        function hangRecoveryQuery(): () => void {
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => { release = resolve; });
            runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('RecordingStartedAt')) await gate;
                return { Success: true, Results: [] };
            });
            return release;
        }

        function recoveryQueries(): number {
            return sessionSweepCalls().filter((c) => c[0].ExtraFilter.includes('RecordingStartedAt')).length;
        }

        it('starts no recovery pass after Stop(), even from a tick that was already running', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            let releaseClose: () => void = () => undefined;
            const closeGate = new Promise<void>((resolve) => { releaseClose = resolve; });
            runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('LastActiveAt <')) await closeGate; // tick parks in the close sweeps
                return { Success: true, Results: [] };
            });

            await vi.advanceTimersByTimeAsync(60_000);
            SessionJanitor.Instance.Stop();
            releaseClose();
            await vi.advanceTimersByTimeAsync(0);

            expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('LastActiveAt <'))).toBe(true);
            expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('maxSessionDeadlineIso'))).toBe(false);
            expect(recoveryQueries()).toBe(0);
        });

        it('Shutdown() waits for an in-flight recovery pass to finish', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            const releaseRecovery = hangRecoveryQuery();
            try {
                await vi.advanceTimersByTimeAsync(60_000); // recovery pass starts and hangs
                expect(recoveryQueries()).toBe(1);

                let finished = false;
                const shutdown = SessionJanitor.Instance.Shutdown().then(() => { finished = true; });
                await vi.advanceTimersByTimeAsync(1_000);
                expect(finished).toBe(false);

                releaseRecovery();
                await shutdown;
                expect(finished).toBe(true);
                expect(logErrorMock).not.toHaveBeenCalled();
            } finally {
                releaseRecovery(); // never leave a parked pass on the singleton for later tests
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('Shutdown() stops waiting for a stuck recovery pass after 10 s and logs that once', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            const releaseRecovery = hangRecoveryQuery();
            try {
                await vi.advanceTimersByTimeAsync(60_000);

                let finished = false;
                const shutdown = SessionJanitor.Instance.Shutdown().then(() => { finished = true; });
                await vi.advanceTimersByTimeAsync(9_999);
                expect(finished).toBe(false);
                await vi.advanceTimersByTimeAsync(1);
                await shutdown;

                expect(finished).toBe(true);
                expect(logErrorMock).toHaveBeenCalledTimes(1);
                expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(/shutdown.*recording recovery.*10000 ms/i));
            } finally {
                releaseRecovery(); // let the parked pass end so the singleton can start passes in later tests
                await vi.advanceTimersByTimeAsync(0);
            }
        });

        it('a recovery failure is logged with context and does not disturb the close sweeps', async () => {
            const { provider } = makeRecoveryProvider();
            await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
            runViewMock.mockClear();
            runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('RecordingStartedAt')) throw new Error('recovery query blew up');
                return { Success: true, Results: [] };
            });

            await vi.advanceTimersByTimeAsync(60_000);

            const filters = sessionSweepCalls().map((c) => c[0].ExtraFilter);
            expect(filters[0]).toContain('LastActiveAt <');
            expect(filters[1]).toContain('maxSessionDeadlineIso');
            expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(/recording recovery.*recovery query blew up/i));
        });
    });
});

describe('SessionJanitor.RunRecordingLedgerSweep', () => {
    const NOW = new Date('2026-10-12T12:00:00.000Z');
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const STALE_CUTOFF = new Date(NOW.getTime() - 10 * MINUTE); // recordingRecoveryAttemptTimeoutMinutes
    let nextSessionNumber = 0;

    type LedgerCandidate = {
        ID: string;
        AgentID: string;
        RecordingStatus: 'Pending' | 'Assembling' | null;
        RecordingExpectedShards: number | null;
        RecordingCapturedSamples: number | null;
        __mj_UpdatedAt: Date;
    };

    /** Session ids are unique per test: the janitor is a singleton whose backoff outlives a test. */
    function ledgerCandidate(overrides: Partial<LedgerCandidate> = {}): LedgerCandidate {
        return {
            ID: `ledger-session-${nextSessionNumber++}`,
            AgentID: 'agent-1',
            RecordingStatus: 'Pending',
            RecordingExpectedShards: null,
            RecordingCapturedSamples: null,
            __mj_UpdatedAt: new Date(NOW.getTime() - HOUR),
            ...overrides,
        };
    }

    function ledgerProvider(): DatabaseProviderBase {
        return { GetEntityObject: vi.fn(), ...LEDGER_SCHEMA_PROVIDER_FIELDS } as unknown as DatabaseProviderBase;
    }

    /** Runs one ledger sweep whose candidate page holds exactly `rows`. */
    async function ledgerSweepWith(rows: LedgerCandidate[], provider = ledgerProvider()): Promise<number> {
        sessionPages = [{ Success: true, Results: rows }];
        return SessionJanitor.Instance.RunRecordingLedgerSweep(provider, makeUser());
    }

    function ledgerFilter(): string {
        const call = sessionSweepCalls().find((c) => c[0].ExtraFilter.includes('RecordingStatus'));
        if (!call) throw new Error('ledger sweep never queried sessions');
        return call[0].ExtraFilter;
    }

    function claimedIDs(): string[] {
        return ledgerMock.ClaimAssembly.mock.calls.map((c) => c[0] as string);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        SessionJanitor.Instance.Configure({ recordingRecoveryGraceMinutes: 10, recordingRecoveryLookbackHours: 168, recordingRecoveryAttemptTimeoutMinutes: 10 });
        ledgerMock.ClaimAssembly.mockResolvedValue(7);
        assembleMock.mockResolvedValue('Partial');
    });

    afterEach(() => {
        SessionJanitor.Instance.Stop();
        vi.useRealTimers();
    });

    it('queries closed sessions past the grace and inside the lookback that are Pending, Assembling, or lost their status with shards on the ledger', async () => {
        await ledgerSweepWith([]);

        const filter = ledgerFilter();
        expect(filter).toContain("Status = 'Closed'");
        expect(filter).toContain(`ClosedAt < '${new Date(NOW.getTime() - 10 * MINUTE).toISOString()}'`);
        expect(filter).toContain(`ClosedAt >= '${new Date(NOW.getTime() - 168 * HOUR).toISOString()}'`);
        expect(filter).toContain("RecordingStatus IN ('Pending','Assembling')");
        expect(filter).toContain(`RecordingStatus IS NULL AND ID IN (SELECT AgentSessionID FROM ${LEDGER_VIEW})`);
        expect(filter).not.toContain('RecordingStartedAt');
    });

    it('assembles a closed Pending session with no terminal signal as Partial: stale-aware claim, then a forced assembly', async () => {
        const session = ledgerCandidate();

        expect(await ledgerSweepWith([session])).toBe(1);

        expect(ledgerMock.ClaimAssembly).toHaveBeenCalledWith(session.ID, STALE_CUTOFF);
        expect(assembleMock).toHaveBeenCalledTimes(1);
        expect(assembleMock).toHaveBeenCalledWith(expect.objectContaining({
            SessionID: session.ID, Version: 7, Ledger: ledgerMock, ForcePartial: true,
        }));
        expect(logStatusMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${session.ID}.*Partial`)));
    });

    it('re-claims an Assembling session whose assembler went quiet past the attempt timeout, but not a fresh one', async () => {
        const stale = ledgerCandidate({ RecordingStatus: 'Assembling', __mj_UpdatedAt: new Date(STALE_CUTOFF.getTime() - 1) });
        const fresh = ledgerCandidate({ RecordingStatus: 'Assembling', __mj_UpdatedAt: new Date(NOW.getTime() - MINUTE) });

        expect(await ledgerSweepWith([fresh, stale])).toBe(1);

        expect(claimedIDs()).toEqual([stale.ID]);
        expect(ledgerMock.ClaimAssembly).toHaveBeenCalledWith(stale.ID, STALE_CUTOFF);
    });

    it('skips a session whose claim another assembler won, without backing it off', async () => {
        const session = ledgerCandidate();
        ledgerMock.ClaimAssembly.mockResolvedValueOnce(null);

        expect(await ledgerSweepWith([session])).toBe(0);
        expect(assembleMock).not.toHaveBeenCalled();
        expect(logErrorMock).not.toHaveBeenCalled();

        await ledgerSweepWith([session]); // not backed off: the next sweep tries the claim again
        expect(claimedIDs()).toEqual([session.ID, session.ID]);
    });

    it('backs off a session whose assembly hit a transient error (Retry), and retries after the backoff', async () => {
        const session = ledgerCandidate();
        assembleMock.mockResolvedValueOnce('Retry');

        expect(await ledgerSweepWith([session])).toBe(0);
        await ledgerSweepWith([session]);
        expect(claimedIDs()).toEqual([session.ID]);

        vi.setSystemTime(NOW.getTime() + 11 * MINUTE); // first backoff is 2^1 * 5 min
        await ledgerSweepWith([session]);
        expect(claimedIDs()).toEqual([session.ID, session.ID]);
    });

    it('gives up on a session that keeps hitting Retry after 8 attempts, with one LogError', async () => {
        const session = ledgerCandidate();
        assembleMock.mockResolvedValue('Retry');

        for (let i = 0; i < 12; i++) {
            await ledgerSweepWith([session]);
            vi.setSystemTime(Date.now() + 7 * HOUR); // past the longest (6 h) backoff
        }

        expect(assembleMock).toHaveBeenCalledTimes(8);
        expect(logErrorMock.mock.calls.filter((c) => /Giving up/.test(String(c[0])) && String(c[0]).includes(session.ID))).toHaveLength(1);
    });

    it('LogErrors a Failed assembly with the session id and counts it as a failure', async () => {
        const session = ledgerCandidate();
        assembleMock.mockResolvedValueOnce('Failed');

        expect(await ledgerSweepWith([session])).toBe(0);
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${session.ID}.*Failed`)));
        await ledgerSweepWith([session]);
        expect(claimedIDs()).toEqual([session.ID]); // backed off
    });

    it('logs a Superseded assembly without treating it as a failure', async () => {
        const session = ledgerCandidate();
        assembleMock.mockResolvedValueOnce('Superseded');

        expect(await ledgerSweepWith([session])).toBe(0);
        expect(logErrorMock).not.toHaveBeenCalled();
        expect(logStatusMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${session.ID}.*Superseded`)));
        await ledgerSweepWith([session]);
        expect(claimedIDs()).toEqual([session.ID, session.ID]);
    });

    it('LogErrors an unexpected Deferred from a forced assembly and backs off', async () => {
        const session = ledgerCandidate();
        assembleMock.mockResolvedValueOnce('Deferred');

        await ledgerSweepWith([session]);
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${session.ID}.*Deferred`)));
        await ledgerSweepWith([session]);
        expect(claimedIDs()).toEqual([session.ID]);
    });

    it('logs and backs off a claim that throws, then moves on to the next candidate', async () => {
        const [bad, good] = [ledgerCandidate(), ledgerCandidate()];
        ledgerMock.ClaimAssembly.mockRejectedValueOnce(new Error('claim deadlock'));

        expect(await ledgerSweepWith([bad, good])).toBe(1);
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${bad.ID}.*claim deadlock`)));
    });

    it('restores the status a racing session save wiped with a (0, 0) stamp, never counts invented from the ledger, before claiming', async () => {
        // No terminal counts survive: stamping 0/0 sets NULL -> Pending, and the assembly (shard count != 0)
        // is Partial and keeps the shards, instead of a made-up terminal labelling it Complete.
        const session = ledgerCandidate({ RecordingStatus: null });
        ledgerMock.StampTerminal.mockResolvedValueOnce({ Outcome: 'Stamped', RecordingStatus: 'Pending' });

        expect(await ledgerSweepWith([session])).toBe(1);

        expect(ledgerMock.StampTerminal).toHaveBeenCalledWith(session.ID, 0, 0);
        expect(ledgerMock.LoadShardMetadata).not.toHaveBeenCalled();
        expect(ledgerMock.StampTerminal.mock.invocationCallOrder[0]).toBeLessThan(ledgerMock.ClaimAssembly.mock.invocationCallOrder[0]);
        expect(assembleMock).toHaveBeenCalledWith(expect.objectContaining({ SessionID: session.ID, ForcePartial: true }));
    });

    it('restores a lost status with the counts the session still stores', async () => {
        const session = ledgerCandidate({ RecordingStatus: null, RecordingExpectedShards: 9, RecordingCapturedSamples: 2_000_000 });
        ledgerMock.StampTerminal.mockResolvedValueOnce({ Outcome: 'Stamped', RecordingStatus: 'Pending' });

        await ledgerSweepWith([session]);

        expect(ledgerMock.StampTerminal).toHaveBeenCalledWith(session.ID, 9, 2_000_000);
    });

    it('stamps a BIGINT capture count that the candidate page delivers as a string as a number', async () => {
        // A RunView entity page keeps the driver's value for a BIGINT column: the SQL Server driver
        // returns it as a string, and the ledger's integer guard refused it (#5294 gauntlet, row S13 J3).
        const session = ledgerCandidate({ RecordingStatus: null, RecordingExpectedShards: 5, RecordingCapturedSamples: '1137600' as unknown as number });
        ledgerMock.StampTerminal.mockResolvedValueOnce({ Outcome: 'Stamped', RecordingStatus: 'Pending' });

        await ledgerSweepWith([session]);

        expect(ledgerMock.StampTerminal).toHaveBeenCalledWith(session.ID, 5, 1_137_600);
    });

    it('LogErrors and backs off a lost status the stamp could not restore', async () => {
        const session = ledgerCandidate({ RecordingStatus: null });
        ledgerMock.StampTerminal.mockResolvedValueOnce({ Outcome: 'Ignored', RecordingStatus: null });

        expect(await ledgerSweepWith([session])).toBe(0);
        expect(ledgerMock.ClaimAssembly).not.toHaveBeenCalled();
        expect(logErrorMock).toHaveBeenCalledWith(expect.stringContaining(session.ID));
        await ledgerSweepWith([session]);
        expect(ledgerMock.StampTerminal).toHaveBeenCalledTimes(1); // backed off
    });

    it('counts failed status restores toward the per-sweep cap', async () => {
        const sessions = Array.from({ length: 7 }, () => ledgerCandidate({ RecordingStatus: null }));
        ledgerMock.StampTerminal.mockRejectedValue(new Error('stamp deadlock'));

        await ledgerSweepWith(sessions);

        expect(ledgerMock.StampTerminal).toHaveBeenCalledTimes(5);
    });

    it('attempts at most 5 assemblies per sweep', async () => {
        const sessions = Array.from({ length: 7 }, () => ledgerCandidate());

        expect(await ledgerSweepWith(sessions)).toBe(5);
        expect(assembleMock).toHaveBeenCalledTimes(5);
    });

    it('abandons an assembly that outlives the attempt timeout, backs it off, and continues with the next candidate', async () => {
        const [hung, next] = [ledgerCandidate(), ledgerCandidate()];
        let release: () => void = () => undefined;
        assembleMock.mockImplementation(async (input: { SessionID: string }) => {
            if (input.SessionID === hung.ID) {
                await new Promise<void>((resolve) => { release = resolve; });
                return 'Retry';
            }
            return 'Complete';
        });
        try {
            const sweep = ledgerSweepWith([hung, next]);
            await vi.advanceTimersByTimeAsync(10 * MINUTE);
            expect(await sweep).toBe(1);
            expect(logErrorMock).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`${hung.ID}.*did not finish within 10 minutes`)));

            vi.setSystemTime(Date.now() + 11 * MINUTE); // past the backoff, but the abandoned call is still running
            await ledgerSweepWith([hung]);
            expect(assembleMock.mock.calls.map((c) => (c[0] as { SessionID: string }).SessionID)).toEqual([hung.ID, next.ID]);
        } finally {
            release();
            await vi.advanceTimersByTimeAsync(0);
        }
    });
});

describe('SessionJanitor.Configure', () => {
    const DEFAULTS: SessionJanitorConfig = {
        closeThresholdMinutes: 15, sweepIntervalMs: 60_000, recordingRecoveryGraceMinutes: 10, recordingRecoveryLookbackHours: 168,
        recordingRecoveryAttemptTimeoutMinutes: 10,
    };

    afterEach(() => {
        SessionJanitor.Instance.Configure(DEFAULTS);
        vi.useRealTimers();
    });

    it.each([
        ['recordingRecoveryGraceMinutes', Number.NaN],
        ['recordingRecoveryGraceMinutes', 0],
        ['recordingRecoveryLookbackHours', -1],
        ['closeThresholdMinutes', 0],
        ['sweepIntervalMs', Number.POSITIVE_INFINITY],
        ['recordingRecoveryAttemptTimeoutMinutes', 0],
    ] as const)('rejects %s = %s, naming the field and the value', (field, value) => {
        const config: Partial<SessionJanitorConfig> = { [field]: value };
        expect(() => SessionJanitor.Instance.Configure(config)).toThrow(new RegExp(`${field}.*${String(value)}`));
    });

    it('applies nothing from a call that has an invalid value', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
        SessionJanitor.Instance.Configure({ closeThresholdMinutes: 20 });
        expect(() => SessionJanitor.Instance.Configure({ closeThresholdMinutes: 30, sweepIntervalMs: -5 })).toThrow(/sweepIntervalMs/);

        const { provider } = makeProvider(new Map());
        await SessionJanitor.Instance.RunStalenessSweep(provider, makeUser());
        const cutoff = new Date(Date.now() - 20 * 60_000).toISOString();
        expect(sessionSweepCalls()[0][0].ExtraFilter).toContain(`LastActiveAt < '${cutoff}'`);
    });

    it('rejects an invalid sweep interval passed to Start() before doing any work', async () => {
        const { provider } = makeProvider(new Map());
        await expect(SessionJanitor.Instance.Start(provider, makeUser(), 0)).rejects.toThrow(/sweepIntervalMs.*0/);
        expect(sessionSweepCalls()).toHaveLength(0);
    });
});

describe('SessionJanitor.StartWithSettings (agentSessions.janitor)', () => {
    const HOUR = 60 * 60_000;
    const DEFAULTS = { enabled: true, sweepIntervalMs: 60_000, closeThresholdMinutes: 15 };

    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        SessionJanitor.Instance.Stop();
        SessionJanitor.Instance.Configure({ sweepIntervalMs: DEFAULTS.sweepIntervalMs, closeThresholdMinutes: DEFAULTS.closeThresholdMinutes });
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('enabled: runs startup recovery, then ticks on the configured interval with the configured threshold', async () => {
        const { provider } = makeProvider(new Map());
        await SessionJanitor.Instance.StartWithSettings({ ...DEFAULTS, sweepIntervalMs: 120_000, closeThresholdMinutes: 30 }, provider, makeUser());
        expect(sessionSweepCalls()).toHaveLength(1); // startup recovery
        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(true);

        vi.setSystemTime(new Date('2026-10-29T12:00:00.000Z'));
        await vi.advanceTimersByTimeAsync(120_000);

        const staleness = sessionSweepCalls().map(c => c[0].ExtraFilter).find(f => f.includes('LastActiveAt <'));
        expect(staleness).toBeTruthy();
        // 30 minutes before the tick, not the default 15.
        expect(staleness).toContain('2026-10-29T11:32:00.000Z');
    });

    it('disabled: runs startup recovery once and then issues no queries at all', async () => {
        const { provider } = makeProvider(new Map());
        await SessionJanitor.Instance.StartWithSettings({ ...DEFAULTS, enabled: false }, provider, makeUser());
        expect(sessionSweepCalls()).toHaveLength(1);
        runViewMock.mockClear();

        await vi.advanceTimersByTimeAsync(HOUR);

        expect(runViewMock).not.toHaveBeenCalled();
        expect(ledgerMock.PurgeClosedBefore).not.toHaveBeenCalled();
        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(false);
    });

    it('disabled: still drains this host\'s live sessions on graceful shutdown', async () => {
        sessionPages = [
            { Success: true, Results: [] },                                   // startup recovery
            { Success: true, Results: [{ ID: 'mine-3', Status: 'Active' }] }, // shutdown drain
        ];
        const store = new Map<string, 'Active' | 'Idle' | 'Closed'>([['mine-3', 'Active']]);
        const { provider, closedIds, closedReasons } = makeProvider(store);

        await SessionJanitor.Instance.StartWithSettings({ ...DEFAULTS, enabled: false }, provider, makeUser());
        await SessionJanitor.Instance.Shutdown();

        expect(closedIds).toContain('mine-3');
        expect(closedReasons.get('mine-3')).toBe('Shutdown');
    });

    it('disabled after an earlier Start stops the tick that Start scheduled', async () => {
        const { provider } = makeProvider(new Map());
        await SessionJanitor.Instance.Start(provider, makeUser());
        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(true);

        await SessionJanitor.Instance.StartWithSettings({ ...DEFAULTS, enabled: false }, provider, makeUser());

        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(false);
    });

    it('rejects an invalid interval before doing any work', async () => {
        const { provider } = makeProvider(new Map());
        await expect(SessionJanitor.Instance.StartWithSettings({ ...DEFAULTS, sweepIntervalMs: 0 }, provider, makeUser()))
            .rejects.toThrow(/sweepIntervalMs must be a finite number greater than 0/);
        expect(sessionSweepCalls()).toHaveLength(0);
        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(false);
    });
});

describe('SessionJanitor stop/shutdown concurrency guards', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        SessionJanitor.Instance.Stop();
        vi.clearAllTimers();
        vi.useRealTimers();
    });

    it('does not arm the periodic sweep timer if Stop() is called while RunStartupRecovery is in flight', async () => {
        let releaseStartup!: () => void;
        const startupGate = new Promise<void>((resolve) => { releaseStartup = resolve; });
        runViewMock.mockImplementationOnce(async () => {
            await startupGate;
            return { Success: true, Results: [] };
        });

        const { provider } = makeProvider(new Map());
        const startPromise = SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
        await vi.advanceTimersByTimeAsync(0);

        SessionJanitor.Instance.Stop();
        releaseStartup();
        await startPromise;

        expect(SessionJanitor.Instance.IsSweepScheduled).toBe(false);
        runViewMock.mockClear();
        await vi.advanceTimersByTimeAsync(180_000);
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('waits for an in-flight periodic staleness sweep during Shutdown() and never runs RunMaxDurationSweep after Stop()', async () => {
        const { provider } = makeProvider(new Map());
        await SessionJanitor.Instance.Start(provider, makeUser(), 60_000);
        runViewMock.mockClear();

        let releaseStaleness!: () => void;
        const stalenessGate = new Promise<void>((resolve) => { releaseStaleness = resolve; });
        runViewMock.mockImplementation(async (params: { ExtraFilter?: string }) => {
            if (params.ExtraFilter?.includes('LastActiveAt <')) {
                await stalenessGate;
            }
            return { Success: true, Results: [] };
        });

        // Trigger the periodic tick; it pauses inside RunStalenessSweep.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('LastActiveAt <'))).toBe(true);

        let shutdownDone = false;
        const shutdownPromise = SessionJanitor.Instance.Shutdown().then(() => { shutdownDone = true; });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(shutdownDone).toBe(false);

        releaseStaleness();
        await shutdownPromise;
        await vi.advanceTimersByTimeAsync(0);

        expect(shutdownDone).toBe(true);
        expect(sessionSweepCalls().some((c) => c[0].ExtraFilter.includes('maxSessionDeadlineIso'))).toBe(false);
    });
});
