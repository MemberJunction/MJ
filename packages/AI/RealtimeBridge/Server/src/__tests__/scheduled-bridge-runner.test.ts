import { describe, it, expect, vi, beforeEach } from 'vitest';

const runViewMock = vi.fn();
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: {
            FromMetadataProvider: () => ({ RunView: runViewMock }),
        },
    };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJAIBridgeProviderEntity,
    MJAIAgentSessionBridgeEntity,
} from '@memberjunction/core-entities';
import {
    ScheduledBridgeRunner,
    DueBridgeContext,
    ScheduledBridgeSessionFactory,
} from '../scheduled-bridge-runner';
import type {
    AIBridgeEngine,
    StartBridgeSessionParams,
    ActiveBridgeSession,
} from '../ai-bridge-engine';

function makeUser(): UserInfo {
    return { ID: 'user-1', Email: 'svc@example.com' } as unknown as UserInfo;
}

function makeProvider(): IMetadataProvider {
    return { GetEntityObject: vi.fn() } as unknown as IMetadataProvider;
}

function makeZoom(): MJAIBridgeProviderEntity {
    return { ID: 'provider-zoom', Name: 'Zoom', Status: 'Active' } as unknown as MJAIBridgeProviderEntity;
}

let dueSeq = 0;
function makeDueRow(
    overrides: Partial<MJAIAgentSessionBridgeEntity> = {},
): MJAIAgentSessionBridgeEntity {
    return {
        ID: `due-${++dueSeq}`,
        ProviderID: 'provider-zoom',
        Status: 'Scheduled',
        Address: 'https://us02web.zoom.us/j/1',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        ...overrides,
    } as unknown as MJAIAgentSessionBridgeEntity;
}

/** A fake engine exposing only Providers + StartBridgeSession. */
function makeEngine(
    providers: MJAIBridgeProviderEntity[],
    start: (p: StartBridgeSessionParams) => Promise<ActiveBridgeSession>,
): { engine: AIBridgeEngine; startMock: ReturnType<typeof vi.fn> } {
    const startMock = vi.fn(start);
    const engine = {
        Providers: providers,
        StartBridgeSession: startMock,
    } as unknown as AIBridgeEngine;
    return { engine, startMock };
}

const FIXED_NOW = Date.UTC(2026, 5, 13, 12, 0, 0);

/** A session factory that returns minimal valid params (the host's job in production). */
const okFactory: ScheduledBridgeSessionFactory = (ctx: DueBridgeContext) =>
    ({
        AgentSessionID: ctx.BridgeRow.AgentSessionID ?? 'session-x',
        Provider: ctx.Provider,
        RealtimeSession: {} as never,
        Address: ctx.BridgeRow.Address ?? '',
        MetadataProvider: ctx.MetadataProvider,
        ContextUser: ctx.ContextUser,
    }) as StartBridgeSessionParams;

function makeRunner(
    engineParts: ReturnType<typeof makeEngine>,
    factory: ScheduledBridgeSessionFactory,
    provider: IMetadataProvider,
): ScheduledBridgeRunner {
    return new ScheduledBridgeRunner({
        Engine: engineParts.engine,
        SessionFactory: factory,
        ContextUser: makeUser(),
        MetadataProvider: provider,
        Now: () => FIXED_NOW,
    });
}

beforeEach(() => {
    runViewMock.mockReset();
});

describe('ScheduledBridgeRunner — due bridges are started', () => {
    it('starts each due bridge via the engine', async () => {
        const due = [makeDueRow({ ID: 'due-A' }), makeDueRow({ ID: 'due-B' })];
        runViewMock.mockResolvedValue({ Success: true, Results: due });
        const parts = makeEngine([makeZoom()], async () => ({
            SessionBridgeID: 'live-1',
        }) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.DueFound).toBe(2);
        expect(result.Started).toBe(2);
        expect(result.Failed).toBe(0);
        expect(parts.startMock).toHaveBeenCalledTimes(2);
    });

    it('filters on Status=Scheduled AND ScheduledStartTime <= now', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        await runner.RunDueBridges();

        const filter = (runViewMock.mock.calls[0][0] as { ExtraFilter: string }).ExtraFilter;
        expect(filter).toContain("Status='Scheduled'");
        expect(filter).toContain('ScheduledStartTime <=');
        expect(filter).toContain(new Date(FIXED_NOW).toISOString());
    });
});

describe('ScheduledBridgeRunner — not-yet-due bridges are not loaded', () => {
    it('starts nothing when the query returns no due rows', async () => {
        // A not-yet-due bridge would be excluded by the SQL filter, so the query returns empty.
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.DueFound).toBe(0);
        expect(result.Started).toBe(0);
        expect(parts.startMock).not.toHaveBeenCalled();
    });
});

describe('ScheduledBridgeRunner — skip / fail / unresolved handling', () => {
    it('leaves a bridge Scheduled (skipped) when the factory declines', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [makeDueRow()] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(parts, () => null, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.Skipped).toBe(1);
        expect(result.Started).toBe(0);
        expect(parts.startMock).not.toHaveBeenCalled();
    });

    it('counts a bridge unresolved when its provider is missing from the cache', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [makeDueRow({ ProviderID: 'provider-unknown' })],
        });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.Unresolved).toBe(1);
        expect(result.Started).toBe(0);
        expect(parts.startMock).not.toHaveBeenCalled();
    });

    it('counts a failure when StartBridgeSession throws and continues the pass', async () => {
        runViewMock.mockResolvedValue({
            Success: true,
            Results: [makeDueRow({ ID: 'bad' }), makeDueRow({ ID: 'good' })],
        });
        const parts = makeEngine([makeZoom()], async (p) => {
            if (p.AgentSessionID === 'bad-session') {
                throw new Error('connect rejected');
            }
            return { SessionBridgeID: 'live' } as ActiveBridgeSession;
        });
        const factory: ScheduledBridgeSessionFactory = (ctx) =>
            ({
                AgentSessionID: ctx.BridgeRow.ID === 'bad' ? 'bad-session' : 'good-session',
                Provider: ctx.Provider,
                RealtimeSession: {} as never,
                Address: '',
                MetadataProvider: ctx.MetadataProvider,
                ContextUser: ctx.ContextUser,
            }) as StartBridgeSessionParams;
        const runner = makeRunner(parts, factory, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.Failed).toBe(1);
        expect(result.Started).toBe(1);
    });

    it('counts a failure when the factory itself throws', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [makeDueRow()] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(
            parts,
            () => {
                throw new Error('factory boom');
            },
            makeProvider(),
        );

        const result = await runner.RunDueBridges();
        expect(result.Failed).toBe(1);
        expect(result.Started).toBe(0);
    });

    it('returns empty result and starts nothing when the load query fails', async () => {
        runViewMock.mockResolvedValue({ Success: false, ErrorMessage: 'db down', Results: [] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        const result = await runner.RunDueBridges();
        expect(result.DueFound).toBe(0);
        expect(parts.startMock).not.toHaveBeenCalled();
    });
});

describe('ScheduledBridgeRunner — transitions Scheduled rows so passes never double-start', () => {
    it('passes ExistingBridgeRow and ExistingBridgeRowID into StartBridgeSession', async () => {
        const dueRow = makeDueRow({ ID: 'due-existing-1' });
        runViewMock.mockResolvedValue({ Success: true, Results: [dueRow] });
        const parts = makeEngine([makeZoom()], async (p) => ({
            SessionBridgeID: p.ExistingBridgeRowID ?? 'unexpected-new',
        }) as ActiveBridgeSession);
        const runner = makeRunner(parts, okFactory, makeProvider());

        const result = await runner.RunDueBridges();

        expect(result.Started).toBe(1);
        expect(parts.startMock).toHaveBeenCalledTimes(1);
        const passedParams = parts.startMock.mock.calls[0][0] as StartBridgeSessionParams;
        expect(passedParams.ExistingBridgeRow).toBe(dueRow);
        expect(passedParams.ExistingBridgeRowID).toBe('due-existing-1');
    });

    it('transitions the existing Scheduled row to Connected via AIBridgeEngine without calling NewRecord so a second pass starts zero duplicates', async () => {
        const { AIBridgeEngine } = await import('../ai-bridge-engine');
        const { LOOPBACK_BRIDGE_DRIVER_CLASS } = await import('../loopback-bridge');

        const existingRow = {
            ID: 'sched-bridge-1',
            AgentSessionID: 'agent-session-1',
            ProviderID: 'provider-loopback',
            Direction: 'Inbound',
            JoinMethod: 'Invite',
            TurnMode: 'Passive',
            TurnAddressing: 'Regex',
            Status: 'Scheduled',
            Address: 'loopback://sched-room',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Load: vi.fn(async () => true),
            LatestResult: { CompleteMessage: '' },
        } as unknown as MJAIAgentSessionBridgeEntity;

        const rows = [existingRow];
        runViewMock.mockImplementation(async () => ({
            Success: true,
            Results: rows.filter((r) => r.Status === 'Scheduled'),
        }));

        const createdRows: unknown[] = [];
        const provider = {
            GetEntityObject: vi.fn(async () => {
                const fresh = {
                    ID: `unexpected-${createdRows.length + 1}`,
                    Status: 'Pending',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                    Load: vi.fn(async (id: string) => id === existingRow.ID),
                    LatestResult: { CompleteMessage: '' },
                };
                createdRows.push(fresh);
                return fresh;
            }),
        } as unknown as IMetadataProvider;

        const loopbackProvider = {
            ID: 'provider-loopback',
            Name: 'Loopback',
            Status: 'Active',
            DriverClass: LOOPBACK_BRIDGE_DRIVER_CLASS,
            SupportedFeaturesObject: { AudioIn: true, AudioOut: true },
        } as unknown as MJAIBridgeProviderEntity;

        const engine = AIBridgeEngine.Instance;
        const providersSpy = vi.spyOn(engine, 'Providers', 'get').mockReturnValue([loopbackProvider]);

        const mockSession = {
            SendInput: vi.fn(),
            RegisterTools: vi.fn(async () => {}),
            OnOutput: vi.fn(),
            OnTranscript: vi.fn(),
            OnToolCall: vi.fn(),
            SendToolResult: vi.fn(async () => {}),
            OnInterruption: vi.fn(),
            OnError: vi.fn(),
            OnUsage: vi.fn(),
            Close: vi.fn(async () => {}),
        };

        const runner = new ScheduledBridgeRunner({
            Engine: engine,
            SessionFactory: (ctx) => ({
                AgentSessionID: ctx.BridgeRow.AgentSessionID ?? 'agent-session-1',
                Provider: ctx.Provider,
                RealtimeSession: mockSession as never,
                Address: ctx.BridgeRow.Address ?? 'loopback://sched-room',
                ContextUser: ctx.ContextUser,
                MetadataProvider: ctx.MetadataProvider,
            }),
            ContextUser: makeUser(),
            MetadataProvider: provider,
            Now: () => FIXED_NOW,
        });

        try {
            const firstPass = await runner.RunDueBridges();
            expect(firstPass.DueFound).toBe(1);
            expect(firstPass.Started).toBe(1);
            expect(existingRow.Status).toBe('Connected');
            expect(existingRow.NewRecord).not.toHaveBeenCalled();
            expect(createdRows).toHaveLength(0);

            const secondPass = await runner.RunDueBridges();
            expect(secondPass.DueFound).toBe(0);
            expect(secondPass.Started).toBe(0);
        } finally {
            await engine.StopBridgeSession(existingRow.ID, 'Explicit', makeUser(), provider);
            providersSpy.mockRestore();
        }
    });

    it('stamps the Scheduled row Failed when StartBridgeSession throws so subsequent passes do not loop', async () => {
        const saveMock = vi.fn(async () => true);
        const failingRow = makeDueRow({ ID: 'due-fail-1', Save: saveMock } as Partial<MJAIAgentSessionBridgeEntity>);
        const rows = [failingRow];
        runViewMock.mockImplementation(async () => ({
            Success: true,
            Results: rows.filter((r) => r.Status === 'Scheduled'),
        }));

        const parts = makeEngine([makeZoom()], async () => {
            throw new Error('dial failed');
        });
        const runner = makeRunner(parts, okFactory, makeProvider());

        const first = await runner.RunDueBridges();
        expect(first.Failed).toBe(1);
        expect(failingRow.Status).toBe('Failed');
        expect(saveMock).toHaveBeenCalled();

        const second = await runner.RunDueBridges();
        expect(second.DueFound).toBe(0);
        expect(parts.startMock).toHaveBeenCalledTimes(1);
    });
});

describe('ScheduledBridgeRunner — a row is claimed before it is started', () => {
    /** A copy of a stored row: `Load` reads the store, as a second query result does. */
    function makeStoredRow(store: Map<string, string>, id: string): MJAIAgentSessionBridgeEntity {
        const row = makeDueRow({ ID: id, AgentSessionID: `s-${id}` });
        row.Load = vi.fn(async () => {
            const status = store.get(id);
            if (!status) {
                return false;
            }
            row.Status = status as MJAIAgentSessionBridgeEntity['Status'];
            return true;
        });
        return row;
    }

    it('starts each row once when a second pass overlaps a slow first pass', async () => {
        const store = new Map([['r1', 'Scheduled'], ['r2', 'Scheduled']]);
        runViewMock.mockImplementation(async () => ({ Success: true, Results: [makeStoredRow(store, 'r1'), makeStoredRow(store, 'r2')] }));
        const starts: string[] = [];
        let releaseFirst!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const parts = makeEngine([makeZoom()], async (p) => {
            const id = p.ExistingBridgeRowID!;
            starts.push(id);
            if (id === 'r1') {
                await gate;
            }
            store.set(id, 'Connected');
            return { SessionBridgeID: id } as ActiveBridgeSession;
        });
        const runner = makeRunner(parts, okFactory, makeProvider());

        const firstPass = runner.RunDueBridges();
        await vi.waitFor(() => expect(starts).toEqual(['r1']));
        await runner.RunDueBridges();
        releaseFirst();
        const first = await firstPass;

        expect(starts).toEqual(['r1', 'r2']);
        expect(first.Skipped).toBe(1);
    });

    it('opens no model session for a row that is no longer Scheduled', async () => {
        const store = new Map([['r1', 'Disconnected']]);
        runViewMock.mockResolvedValue({ Success: true, Results: [makeStoredRow(store, 'r1')] });
        const parts = makeEngine([makeZoom()], async () => ({}) as ActiveBridgeSession);
        const factory = vi.fn(okFactory);

        const result = await makeRunner(parts, factory, makeProvider()).RunDueBridges();

        expect(factory).not.toHaveBeenCalled();
        expect(result.Skipped).toBe(1);
    });

    it('leaves the row alone and closes its own model session when another process claimed the row', async () => {
        const row = makeDueRow({ ID: 'r1' });
        runViewMock.mockResolvedValue({ Success: true, Results: [row] });
        const parts = makeEngine([makeZoom()], async () => {
            row.Status = 'Connecting';
            Object.assign(row, { LatestResult: { ConcurrencyConflict: { ConflictingFields: ['HostInstanceID'] } } });
            throw new Error('claimed elsewhere');
        });
        const close = vi.fn(async () => {});
        const factory: ScheduledBridgeSessionFactory = async (ctx) =>
            ({ ...(await okFactory(ctx)), RealtimeSession: { Close: close } }) as unknown as StartBridgeSessionParams;

        const result = await makeRunner(parts, factory, makeProvider()).RunDueBridges();

        expect(result.Skipped).toBe(1);
        expect(result.Failed).toBe(0);
        expect(row.Save).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledTimes(1);
    });
});

describe('ScheduledBridgeRunner — failures', () => {
    it('starts the row on the next pass after its session factory fails once', async () => {
        const row = makeDueRow({ ID: 'r1' });
        runViewMock.mockImplementation(async () => ({ Success: true, Results: row.Status === 'Scheduled' ? [row] : [] }));
        const parts = makeEngine([makeZoom()], async () => ({ SessionBridgeID: 'live' }) as ActiveBridgeSession);
        let calls = 0;
        const runner = makeRunner(
            parts,
            (ctx) => {
                if (++calls === 1) {
                    throw new Error('model provider unavailable');
                }
                return okFactory(ctx);
            },
            makeProvider(),
        );

        expect((await runner.RunDueBridges()).Failed).toBe(1);
        expect((await runner.RunDueBridges()).Started).toBe(1);
    });

    it('logs the reason when the Failed status cannot be saved', async () => {
        const row = makeDueRow({ ID: 'r1', Save: vi.fn(async () => false) });
        Object.assign(row, { LatestResult: { CompleteMessage: 'row is locked' } });
        runViewMock.mockResolvedValue({ Success: true, Results: [row] });
        const parts = makeEngine([makeZoom()], async () => {
            throw new Error('dial failed');
        });
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            await makeRunner(parts, okFactory, makeProvider()).RunDueBridges();
            expect(errors.mock.calls.flat().map(String).join('\n')).toContain('row is locked');
        } finally {
            errors.mockRestore();
        }
    });
});
