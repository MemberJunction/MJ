/**
 * Unit tests for {@link RealtimeChannelServerHost} — the server-side channel plugin resolution +
 * per-session lifecycle host. Covers, per the channel-plugin contract:
 *
 *  - **Resolution** from the ACTIVE `MJ: AI Agent Channels` registry rows: registered keys
 *    instantiate, unregistered keys and blank `ServerPluginClass` rows skip-with-log (never
 *    fatal), and a registry load failure degrades to "no plugins".
 *  - **Lifecycle hook order**: `Initialize(ctx)` → `OnSessionStarted()` at session start;
 *    `OnChannelStateSave` pre-persistence routing (replacement vs keep-original); `OnSessionClosed`
 *    with the close reason; deferred `Dispose()` after the post-close linger.
 *  - **Hook-failure tolerance**: a throwing plugin never throws out of the host and never
 *    affects sibling plugins or persistence.
 *  - **Per-session instance isolation**: one fresh instance per session per channel.
 *
 * The registry layer is mocked at the engine boundary: `@memberjunction/ai-engine-base` is
 * module-mocked so the host's provider-scoped `AIEngineBase` reads controllable cached
 * `AgentChannels` rows — no DB, no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- Mock the provider-scoped AIEngineBase whose cached AgentChannels the host reads ---
const agentChannelsMock = vi.fn(
    (): Array<{ ID: string; Name: string; ServerPluginClass: string | null; ClientPluginClass?: string | null; IsActive: boolean }> => [],
);
const engineConfigMock = vi.fn(async (): Promise<void> => undefined);
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        GetProviderInstance: vi.fn(() => ({
            Config: engineConfigMock,
            get AgentChannels() {
                return agentChannelsMock();
            },
        })),
    },
}));

import { BaseRealtimeChannelServer, RealtimeChannelServerContext, RealtimeChannelCloseReason, RealtimeToolDefinition, ServerChannelToolResult } from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';
import { RealtimeChannelServerHost } from '../realtime/realtime-channel-server-host';
import { ClientOnlyChannelServer, CLIENT_ONLY_CHANNEL_SERVER_KEY } from '../realtime/client-only-channel-server';

// ---------------------------------------------------------------------------------------------
// Test plugins (module-scope registration — the ClassFactory registry is append-only/global)
// ---------------------------------------------------------------------------------------------

/** Per-class call journals, keyed by instance, so tests can assert order + isolation. */
interface CallJournal {
    events: string[];
    contexts: RealtimeChannelServerContext[];
    closeReasons: Array<RealtimeChannelCloseReason | null>;
}

const journals = new Map<BaseRealtimeChannelServer, CallJournal>();

function journalOf(plugin: BaseRealtimeChannelServer): CallJournal {
    let j = journals.get(plugin);
    if (!j) {
        j = { events: [], contexts: [], closeReasons: [] };
        journals.set(plugin, j);
    }
    return j;
}

/** Behavior switches the tests flip per scenario. */
const behavior = {
    throwOnSessionStarted: false,
    throwOnStateSave: false,
    throwOnSessionClosed: false,
    stateReplacement: null as string | null,
};

@RegisterClass(BaseRealtimeChannelServer, 'HostTestAlphaServer')
class AlphaChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string {
        return 'Alpha';
    }
    protected override OnInitialize(): void {
        journalOf(this).events.push('initialize');
        if (this.Context) {
            journalOf(this).contexts.push(this.Context);
        }
    }
    public override async OnSessionStarted(): Promise<void> {
        journalOf(this).events.push('session-started');
        if (behavior.throwOnSessionStarted) {
            throw new Error('alpha start boom');
        }
    }
    public override async OnChannelStateSave(stateJson: string): Promise<string | null> {
        journalOf(this).events.push(`state-save:${stateJson}`);
        if (behavior.throwOnStateSave) {
            throw new Error('alpha save boom');
        }
        return behavior.stateReplacement;
    }
    public override async OnSessionClosed(closeReason: RealtimeChannelCloseReason | null): Promise<void> {
        journalOf(this).events.push('session-closed');
        journalOf(this).closeReasons.push(closeReason);
        if (behavior.throwOnSessionClosed) {
            throw new Error('alpha close boom');
        }
    }
    public override Dispose(): void {
        journalOf(this).events.push('dispose');
        super.Dispose();
    }
}

@RegisterClass(BaseRealtimeChannelServer, 'HostTestBetaServer')
class BetaChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string {
        return 'Beta';
    }
    public override async OnSessionStarted(): Promise<void> {
        journalOf(this).events.push('session-started');
    }
    public override async OnChannelStateSave(stateJson: string): Promise<string | null> {
        journalOf(this).events.push(`state-save:${stateJson}`);
        return `beta:${stateJson}`;
    }
    public override async OnSessionClosed(closeReason: RealtimeChannelCloseReason | null): Promise<void> {
        journalOf(this).events.push('session-closed');
        journalOf(this).closeReasons.push(closeReason);
    }
    public override Dispose(): void {
        journalOf(this).events.push('dispose');
        super.Dispose();
    }
}

/** A server-tool-contributing channel: prefix `Tools_`, two tools, an echoing executor. */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestToolsServer')
class ToolsChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'Tools'; }
    public override get ToolNamePrefix(): string { return 'Tools_'; }
    public override GetServerToolDefinitions(): RealtimeToolDefinition[] {
        return [
            { Name: 'Tools_Alpha', Description: 'a', ParametersSchema: { type: 'object' } },
            { Name: 'Tools_Beta', Description: 'b', ParametersSchema: { type: 'object' } },
        ];
    }
    public override async ExecuteServerTool(toolName: string, argsJson: string): Promise<ServerChannelToolResult> {
        return { Success: true, Output: `tools:${toolName}:${argsJson}` };
    }
}

/** A second tool channel with a LONGER overlapping prefix to test longest-prefix routing. */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestToolsLongServer')
class ToolsLongChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'ToolsLong'; }
    public override get ToolNamePrefix(): string { return 'Tools_Special_'; }
    public override GetServerToolDefinitions(): RealtimeToolDefinition[] {
        return [{ Name: 'Tools_Special_Do', Description: 's', ParametersSchema: { type: 'object' } }];
    }
    public override async ExecuteServerTool(toolName: string): Promise<ServerChannelToolResult> {
        return { Success: true, Output: `long:${toolName}` };
    }
}

/** A channel whose GetServerToolDefinitions throws, to prove the aggregator tolerates it. */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestThrowingToolsServer')
class ThrowingToolsChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'ThrowTools'; }
    public override get ToolNamePrefix(): string { return 'Throw_'; }
    public override GetServerToolDefinitions(): RealtimeToolDefinition[] {
        throw new Error('tool-defs boom');
    }
}

/** A channel that emits a context note during OnSessionStarted and exposes a mid-session trigger. */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestNoteEmitterServer')
class NoteEmitterChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'NoteEmitter'; }
    public override async OnSessionStarted(): Promise<void> {
        this.Context?.SendContextNote?.('[media-library] 1. "Deck" (pdf) fileId: f-1', {
            StateKey: 'agent-media-kit',
            MemoryText: '[media-library] full manifest',
        });
    }
    public EmitMidSessionNote(text: string): void {
        this.Context?.SendContextNote?.(text);
    }
}

/** A server-only channel that emits an ephemeral startup note (no client plugin). */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestServerOnlyNoteEmitter')
class ServerOnlyNoteEmitterChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'ServerInsights'; }
    public override async OnSessionStarted(): Promise<void> {
        this.Context?.SendContextNote?.('[insights] live telemetry ready', { Ephemeral: true });
    }
}

/** A channel that emits a note during OnSessionStarted and then throws (must not leak notes). */
@RegisterClass(BaseRealtimeChannelServer, 'HostTestThrowingNoteEmitter')
class ThrowingNoteEmitterChannelServer extends BaseRealtimeChannelServer {
    public get ChannelName(): string { return 'BrokenEmitter'; }
    public override async OnSessionStarted(): Promise<void> {
        this.Context?.SendContextNote?.('[broken] should never leak', { StateKey: 'broken-state' });
        throw new Error('startup failed after note');
    }
}

// Keep the classes referenced so the decorators can never be tree-shaken in the test bundle.
void AlphaChannelServer;
void BetaChannelServer;
void ToolsChannelServer;
void ToolsLongChannelServer;
void ThrowingToolsChannelServer;
void NoteEmitterChannelServer;
void ServerOnlyNoteEmitterChannelServer;
void ThrowingNoteEmitterChannelServer;

const TOOLS_ROW: RegistryRow = { ID: 'ch-t', Name: 'Tools', ServerPluginClass: 'HostTestToolsServer' };
const TOOLS_LONG_ROW: RegistryRow = { ID: 'ch-tl', Name: 'ToolsLong', ServerPluginClass: 'HostTestToolsLongServer' };
const THROW_TOOLS_ROW: RegistryRow = { ID: 'ch-tt', Name: 'ThrowTools', ServerPluginClass: 'HostTestThrowingToolsServer' };
const NOTE_EMITTER_ROW: RegistryRow = {
    ID: 'ch-ne',
    Name: 'NoteEmitter',
    ServerPluginClass: 'HostTestNoteEmitterServer',
    ClientPluginClass: 'RealtimeNoteEmitterChannel',
};
const SERVER_ONLY_NOTE_ROW: RegistryRow = {
    ID: 'ch-so',
    Name: 'ServerInsights',
    ServerPluginClass: 'HostTestServerOnlyNoteEmitter',
    ClientPluginClass: null,
};
const THROWING_NOTE_ROW: RegistryRow = {
    ID: 'ch-tn',
    Name: 'BrokenEmitter',
    ServerPluginClass: 'HostTestThrowingNoteEmitter',
    ClientPluginClass: 'RealtimeBrokenChannel',
};

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const USER = { ID: 'user-1', Email: 'tester@example.com' } as unknown as UserInfo;
const PROVIDER = {} as unknown as IMetadataProvider;

function ctx(sessionID = 'session-1'): RealtimeChannelServerContext {
    return { AgentSessionID: sessionID, AgentID: 'agent-1', UserID: 'user-1', ConversationID: 'conv-1' };
}

interface RegistryRow {
    ID: string;
    Name: string;
    ServerPluginClass: string | null;
    ClientPluginClass?: string | null;
    /** Defaults to true — pass false to exercise the active-only filter. */
    IsActive?: boolean;
}

function setRegistryRows(rows: RegistryRow[]): void {
    agentChannelsMock.mockReturnValue(rows.map((r) => ({ IsActive: true, ...r })));
}

const ALPHA_ROW: RegistryRow = { ID: 'ch-a', Name: 'Alpha', ServerPluginClass: 'HostTestAlphaServer' };
const BETA_ROW: RegistryRow = { ID: 'ch-b', Name: 'Beta', ServerPluginClass: 'HostTestBetaServer' };

/** Fresh host per test: evict the singleton from the Global Object Store and re-resolve. */
function freshHost(): RealtimeChannelServerHost {
    const stale = RealtimeChannelServerHost.Instance;
    const store = stale.GetGlobalObjectStore() as Record<string, unknown>;
    delete store[stale.GlobalKey];
    const host = RealtimeChannelServerHost.Instance;
    host.DisposeLingerMs = 0; // immediate disposal unless a test opts into the linger explicitly
    return host;
}

let host: RealtimeChannelServerHost;

beforeEach(() => {
    agentChannelsMock.mockReset();
    agentChannelsMock.mockReturnValue([]);
    engineConfigMock.mockReset();
    engineConfigMock.mockResolvedValue(undefined);
    journals.clear();
    behavior.throwOnSessionStarted = false;
    behavior.throwOnStateSave = false;
    behavior.throwOnSessionClosed = false;
    behavior.stateReplacement = null;
    host = freshHost();
});

afterEach(() => {
    vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — resolution from the channel registry', () => {
    it('instantiates one plugin per ACTIVE row with a registered ServerPluginClass', async () => {
        setRegistryRows([
            ALPHA_ROW,
            BETA_ROW,
            // Inactive rows never become session plugins (parity with the old `IsActive = 1` filter).
            { ID: 'ch-d', Name: 'Dormant', ServerPluginClass: 'HostTestAlphaServer', IsActive: false },
        ]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeInstanceOf(AlphaChannelServer);
        expect(host.GetSessionPlugin('session-1', 'Beta')).toBeInstanceOf(BetaChannelServer);
        expect(host.GetSessionPlugin('session-1', 'Dormant')).toBeNull();
        expect(host.ActiveSessionCount).toBe(1);
        // The registry comes from the provider-scoped engine cache, lazily configured per request.
        expect(engineConfigMock).toHaveBeenCalledWith(false, USER, PROVIDER);
    });

    it('skips (never fatal) rows whose plugin class is unregistered, keeping registered siblings', async () => {
        setRegistryRows([
            { ID: 'ch-x', Name: 'Ghost', ServerPluginClass: 'NoSuchServerPlugin' },
            ALPHA_ROW,
        ]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        expect(host.GetSessionPlugin('session-1', 'Ghost')).toBeNull();
        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeInstanceOf(AlphaChannelServer);
    });

    it('skips rows with a blank/whitespace ServerPluginClass', async () => {
        setRegistryRows([
            { ID: 'ch-x', Name: 'Blank', ServerPluginClass: '   ' },
            { ID: 'ch-y', Name: 'Nullish', ServerPluginClass: null },
            ALPHA_ROW,
        ]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        expect(host.GetSessionPlugin('session-1', 'Blank')).toBeNull();
        expect(host.GetSessionPlugin('session-1', 'Nullish')).toBeNull();
        expect(host.GetSessionPlugin('session-1', 'Alpha')).not.toBeNull();
    });

    it('degrades to no plugins (never throws) when the engine load rejects', async () => {
        engineConfigMock.mockRejectedValue(new Error('registry down'));
        await expect(host.OnSessionStarted(ctx(), USER, PROVIDER)).resolves.toBeUndefined();
        expect(host.ActiveSessionCount).toBe(0);
    });

    it('degrades to no plugins (never throws) when the cached registry read throws', async () => {
        agentChannelsMock.mockImplementation(() => {
            throw new Error('connection refused');
        });
        await expect(host.OnSessionStarted(ctx(), USER, PROVIDER)).resolves.toBeUndefined();
        expect(host.ActiveSessionCount).toBe(0);
    });

    it('ignores a duplicate session-start notification (no double initialization)', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const first = host.GetSessionPlugin('session-1', 'Alpha');

        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBe(first);
        expect(journalOf(first as BaseRealtimeChannelServer).events.filter(e => e === 'initialize')).toHaveLength(1);
    });
});

// ---------------------------------------------------------------------------------------------
// Lifecycle hook order
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — the generic client-only server plugin', () => {
    it('serves any number of channels from one registered class, each bound to its own registry row name', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        setRegistryRows([
            { ID: 'ch-f', Name: 'FormsChannel', ServerPluginClass: CLIENT_ONLY_CHANNEL_SERVER_KEY },
            { ID: 'ch-g', Name: 'GameChannel', ServerPluginClass: CLIENT_ONLY_CHANNEL_SERVER_KEY },
        ]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const forms = host.GetSessionPlugin('session-1', 'FormsChannel');
        const game = host.GetSessionPlugin('session-1', 'GameChannel');
        expect(forms).toBeInstanceOf(ClientOnlyChannelServer);
        expect(game).toBeInstanceOf(ClientOnlyChannelServer);
        expect(forms).not.toBe(game);
        expect(forms?.ChannelName).toBe('FormsChannel');
        expect(game?.ChannelName).toBe('GameChannel');
        // Binding the row name means the host's plugin/registry name check has nothing to report.
        expect(error.mock.calls.some((c) => String(c[0]).includes('reports ChannelName'))).toBe(false);
        error.mockRestore();
    });

    it('keeps a state save exactly as the client sent it', async () => {
        setRegistryRows([{ ID: 'ch-f', Name: 'FormsChannel', ServerPluginClass: CLIENT_ONLY_CHANNEL_SERVER_KEY }]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        expect(await host.OnChannelStateSave('session-1', 'FormsChannel', '{"a":1}')).toBe('{"a":1}');
    });
});

describe('RealtimeChannelServerHost — lifecycle hook invocation order', () => {
    it('brackets session start as Initialize(ctx) → OnSessionStarted, with the session context bound', async () => {
        setRegistryRows([ALPHA_ROW]);
        const context = ctx();
        await host.OnSessionStarted(context, USER, PROVIDER);

        const plugin = host.GetSessionPlugin('session-1', 'Alpha') as BaseRealtimeChannelServer;
        const journal = journalOf(plugin);
        expect(journal.events).toEqual(['initialize', 'session-started']);
        expect(journal.contexts[0]).toEqual(context);
    });

    it('runs the full lifecycle in order: initialize → session-started → state-save → session-closed → dispose', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const plugin = host.GetSessionPlugin('session-1', 'Alpha') as BaseRealtimeChannelServer;

        await host.OnChannelStateSave('session-1', 'Alpha', '{"v":1}');
        await host.OnSessionClosed('session-1', 'Explicit');

        const journal = journalOf(plugin);
        expect(journal.events).toEqual([
            'initialize',
            'session-started',
            'state-save:{"v":1}',
            'session-closed',
            'dispose',
        ]);
        expect(journal.closeReasons).toEqual(['Explicit']);
        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeNull();
    });

    it('OnChannelStateSave returns the plugin replacement when one is produced', async () => {
        setRegistryRows([BETA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const result = await host.OnChannelStateSave('session-1', 'Beta', '{"x":2}');
        expect(result).toBe('beta:{"x":2}');
    });

    it('OnChannelStateSave keeps the original when the plugin returns null', async () => {
        setRegistryRows([ALPHA_ROW]);
        behavior.stateReplacement = null;
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const result = await host.OnChannelStateSave('session-1', 'Alpha', '{"keep":true}');
        expect(result).toBe('{"keep":true}');
    });

    it('OnChannelStateSave keeps the original for an unknown session or channel (no plugin)', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        expect(await host.OnChannelStateSave('other-session', 'Alpha', '{"a":1}')).toBe('{"a":1}');
        expect(await host.OnChannelStateSave('session-1', 'Whiteboard', '{"b":2}')).toBe('{"b":2}');
    });

    it('routes channel names case/whitespace-insensitively (UUID + name canonicalization)', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        expect(host.GetSessionPlugin('SESSION-1', ' alpha ')).toBeInstanceOf(AlphaChannelServer);
        const result = await host.OnChannelStateSave('SESSION-1', 'ALPHA', '{"v":9}');
        expect(result).toBe('{"v":9}'); // alpha replacement = null → original kept; the hook fired
        const plugin = host.GetSessionPlugin('session-1', 'Alpha') as BaseRealtimeChannelServer;
        expect(journalOf(plugin).events).toContain('state-save:{"v":9}');
    });

    it('passes every close provenance through to the plugin', async () => {
        const reasons: Array<RealtimeChannelCloseReason | null> = ['Janitor', 'Shutdown', 'Error', null];
        for (const [i, reason] of reasons.entries()) {
            setRegistryRows([ALPHA_ROW]);
            const sessionID = `session-r${i}`;
            await host.OnSessionStarted(ctx(sessionID), USER, PROVIDER);
            const plugin = host.GetSessionPlugin(sessionID, 'Alpha') as BaseRealtimeChannelServer;
            await host.OnSessionClosed(sessionID, reason);
            expect(journalOf(plugin).closeReasons).toEqual([reason]);
        }
    });

    it('close is idempotent: a second close fires no second OnSessionClosed and unknown sessions no-op', async () => {
        setRegistryRows([ALPHA_ROW]);
        host.DisposeLingerMs = 60_000; // keep the entry alive so the second close hits the pending-disposal guard
        vi.useFakeTimers();
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const plugin = host.GetSessionPlugin('session-1', 'Alpha') as BaseRealtimeChannelServer;

        await host.OnSessionClosed('session-1', 'Explicit');
        await host.OnSessionClosed('session-1', 'Janitor');
        await expect(host.OnSessionClosed('never-started', 'Explicit')).resolves.toBeUndefined();

        expect(journalOf(plugin).events.filter(e => e === 'session-closed')).toHaveLength(1);
        vi.runAllTimers();
    });

    it('lingers after close: state saves still route to the plugin until disposal fires', async () => {
        setRegistryRows([BETA_ROW]);
        host.DisposeLingerMs = 15_000;
        vi.useFakeTimers();
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const plugin = host.GetSessionPlugin('session-1', 'Beta') as BaseRealtimeChannelServer;

        await host.OnSessionClosed('session-1', 'Explicit');

        // Within the linger window the client's final flush still routes through the plugin.
        expect(await host.OnChannelStateSave('session-1', 'Beta', '{"final":true}')).toBe('beta:{"final":true}');
        expect(journalOf(plugin).events).not.toContain('dispose');

        vi.advanceTimersByTime(15_000);

        expect(journalOf(plugin).events).toContain('dispose');
        expect(host.GetSessionPlugin('session-1', 'Beta')).toBeNull();
        expect(await host.OnChannelStateSave('session-1', 'Beta', '{"late":true}')).toBe('{"late":true}');
    });
});

// ---------------------------------------------------------------------------------------------
// Hook-failure tolerance
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — hook-failure tolerance', () => {
    it('drops a plugin whose start bracket throws, keeping its siblings, never throwing out', async () => {
        setRegistryRows([ALPHA_ROW, BETA_ROW]);
        behavior.throwOnSessionStarted = true;

        await expect(host.OnSessionStarted(ctx(), USER, PROVIDER)).resolves.toBeUndefined();

        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeNull(); // dropped + disposed
        expect(host.GetSessionPlugin('session-1', 'Beta')).toBeInstanceOf(BetaChannelServer);
    });

    it('falls back to the original payload when OnChannelStateSave throws', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        behavior.throwOnStateSave = true;

        const result = await host.OnChannelStateSave('session-1', 'Alpha', '{"orig":1}');
        expect(result).toBe('{"orig":1}');
    });

    it('a throwing OnSessionClosed does not skip sibling close hooks or disposal', async () => {
        setRegistryRows([ALPHA_ROW, BETA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const beta = host.GetSessionPlugin('session-1', 'Beta') as BaseRealtimeChannelServer;
        behavior.throwOnSessionClosed = true; // Alpha throws on close

        await expect(host.OnSessionClosed('session-1', 'Explicit')).resolves.toBeUndefined();

        expect(journalOf(beta).events).toContain('session-closed');
        expect(host.ActiveSessionCount).toBe(0); // disposal proceeded for the whole session
    });
});

// ---------------------------------------------------------------------------------------------
// Per-session instance isolation
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — per-session instance isolation', () => {
    it('creates a FRESH plugin instance per session and routes saves to the right one', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx('session-1'), USER, PROVIDER);
        await host.OnSessionStarted(ctx('session-2'), USER, PROVIDER);

        const p1 = host.GetSessionPlugin('session-1', 'Alpha') as BaseRealtimeChannelServer;
        const p2 = host.GetSessionPlugin('session-2', 'Alpha') as BaseRealtimeChannelServer;
        expect(p1).not.toBe(p2);
        expect(host.ActiveSessionCount).toBe(2);

        await host.OnChannelStateSave('session-2', 'Alpha', '{"only":2}');
        expect(journalOf(p2).events).toContain('state-save:{"only":2}');
        expect(journalOf(p1).events.some(e => e.startsWith('state-save'))).toBe(false);
    });

    it('closing one session leaves the other session untouched', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx('session-1'), USER, PROVIDER);
        await host.OnSessionStarted(ctx('session-2'), USER, PROVIDER);
        const p2 = host.GetSessionPlugin('session-2', 'Alpha') as BaseRealtimeChannelServer;

        await host.OnSessionClosed('session-1', 'Explicit');

        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeNull();
        expect(host.GetSessionPlugin('session-2', 'Alpha')).toBe(p2);
        expect(journalOf(p2).events).not.toContain('session-closed');
    });
});

// ---------------------------------------------------------------------------------------------
// Server-executed channel tool contribution + routing (Phase 2)
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — server-channel tool aggregation', () => {
    it('aggregates GetServerToolDefinitions across all live plugins of a session', async () => {
        setRegistryRows([TOOLS_ROW, ALPHA_ROW]); // Alpha contributes no server tools (default [])
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const names = host.GetSessionServerTools('session-1').map((t) => t.Name).sort();
        expect(names).toEqual(['Tools_Alpha', 'Tools_Beta']);
    });

    it('returns [] for an unknown session', () => {
        expect(host.GetSessionServerTools('nope')).toEqual([]);
    });

    it('tolerates a plugin whose GetServerToolDefinitions throws, keeping siblings tools', async () => {
        setRegistryRows([TOOLS_ROW, THROW_TOOLS_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const names = host.GetSessionServerTools('session-1').map((t) => t.Name).sort();
        expect(names).toEqual(['Tools_Alpha', 'Tools_Beta']); // throwing channel's tools skipped
    });

    it('routes a prefixed tool call to the owning plugin and returns its result', async () => {
        setRegistryRows([TOOLS_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const result = await host.ExecuteSessionServerTool('session-1', 'Tools_Alpha', '{"x":1}');
        expect(result).toEqual({ Success: true, Output: 'tools:Tools_Alpha:{"x":1}' });
        expect(host.OwnsServerTool('session-1', 'Tools_Alpha')).toBe(true);
    });

    it('routes by the LONGEST matching prefix when prefixes overlap', async () => {
        setRegistryRows([TOOLS_ROW, TOOLS_LONG_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        // 'Tools_Special_Do' starts with both 'Tools_' and 'Tools_Special_' — the longer wins.
        const result = await host.ExecuteSessionServerTool('session-1', 'Tools_Special_Do', '{}');
        expect(result.Output).toBe('long:Tools_Special_Do');
    });

    it('returns a structured failure for an unowned tool / unknown session (never throws)', async () => {
        setRegistryRows([TOOLS_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);

        const unowned = await host.ExecuteSessionServerTool('session-1', 'Nobody_Owns_This', '{}');
        expect(unowned.Success).toBe(false);
        expect(host.OwnsServerTool('session-1', 'Nobody_Owns_This')).toBe(false);

        const unknownSession = await host.ExecuteSessionServerTool('no-session', 'Tools_Alpha', '{}');
        expect(unknownSession.Success).toBe(false);
    });
});

// ---------------------------------------------------------------------------------------------
// Pruning by resolved channel scope
// ---------------------------------------------------------------------------------------------

describe('RealtimeChannelServerHost — PruneSessionChannels (scope resolved after the session row exists)', () => {
    it('disposes and forgets only the named channels, leaving siblings live', async () => {
        setRegistryRows([ALPHA_ROW, BETA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        const alpha = host.GetSessionPlugin('session-1', 'Alpha')!;

        const dropped = host.PruneSessionChannels('session-1', ['alpha']);

        expect(dropped).toEqual(['alpha']);
        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeNull();
        expect(host.GetSessionPlugin('session-1', 'Beta')).toBeInstanceOf(BetaChannelServer);
        expect(journalOf(alpha).events).toContain('dispose');
    });

    it('ignores names with no plugin (a server-only channel the browser never reported keeps running) and unknown sessions', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        expect(host.PruneSessionChannels('session-1', ['NotAServerChannel'])).toEqual([]);
        expect(host.GetSessionPlugin('session-1', 'Alpha')).toBeInstanceOf(AlphaChannelServer);
        expect(host.PruneSessionChannels('no-such-session', ['Alpha'])).toEqual([]);
    });

    it('a pruned channel no longer routes state saves through its plugin', async () => {
        setRegistryRows([ALPHA_ROW]);
        await host.OnSessionStarted(ctx(), USER, PROVIDER);
        host.PruneSessionChannels('session-1', ['Alpha']);
        behavior.stateReplacement = 'REPLACED';
        expect(await host.OnChannelStateSave('session-1', 'Alpha', '{"v":1}')).toBe('{"v":1}');
    });

    it('collects initial context notes per channel with IsServerOnly + options, drops pruned/throwing notes, and ignores mid-session notes', async () => {
        const received: string[] = [];
        setRegistryRows([NOTE_EMITTER_ROW, SERVER_ONLY_NOTE_ROW, THROWING_NOTE_ROW, ALPHA_ROW]);
        await host.OnSessionStarted(
            { ...ctx('session-notes'), SendContextNote: (text) => received.push(text) },
            USER,
            PROVIDER,
        );

        // Mid-session notes emitted AFTER OnSessionStarted forward to the sink but do NOT accumulate in the initial buffer.
        const emitter = host.GetSessionPlugin('session-notes', 'NoteEmitter') as NoteEmitterChannelServer;
        emitter.EmitMidSessionNote('[mid-session] update');
        expect(received).toContain('[mid-session] update');

        const consumed = host.ConsumeInitialContextNotes('session-notes');
        // Throwing plugin's note MUST NOT leak into ConsumeInitialContextNotes; client-surface vs server-only is tagged.
        expect(consumed).toEqual([
            {
                ChannelName: 'NoteEmitter',
                Text: '[media-library] 1. "Deck" (pdf) fileId: f-1',
                IsServerOnly: false,
                Options: { StateKey: 'agent-media-kit', MemoryText: '[media-library] full manifest' },
            },
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] live telemetry ready',
                IsServerOnly: true,
                Options: { Ephemeral: true },
            },
        ]);
        // Consumed once — second consume returns empty array for the live session.
        expect(host.ConsumeInitialContextNotes('session-notes')).toEqual([]);

        // When a channel is pruned before consumption, only that channel's initial notes are dropped.
        await host.OnSessionStarted(
            { ...ctx('session-pruned'), SendContextNote: () => undefined },
            USER,
            PROVIDER,
        );
        host.PruneSessionChannels('session-pruned', ['NoteEmitter']);
        expect(host.ConsumeInitialContextNotes('session-pruned')).toEqual([
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] live telemetry ready',
                IsServerOnly: true,
                Options: { Ephemeral: true },
            },
        ]);
        expect(host.ConsumeInitialContextNotes('unknown-session')).toBeNull();

        // Closing a session clears unconsumed startup notes immediately even while disposal lingers.
        host.DisposeLingerMs = 60_000;
        vi.useFakeTimers();
        await host.OnSessionStarted(
            { ...ctx('session-closed-early'), SendContextNote: () => undefined },
            USER,
            PROVIDER,
        );
        await host.OnSessionClosed('session-closed-early', 'Error');
        expect(host.ConsumeInitialContextNotes('session-closed-early')).toEqual([]);
        vi.runAllTimers();
    });
});
