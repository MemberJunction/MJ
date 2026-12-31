import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock dependencies before importing the module under test
// ---------------------------------------------------------------------------

/**
 * Queue of results that the RunView mock will return in order.
 * Each call to RunView.RunView() pops the first item. If the queue is empty,
 * returns a default success-with-empty-results.
 */
let runViewResultQueue: Array<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> = [];

/**
 * How many times the dispatcher asked for the row.
 *
 * On a remote event whose entity is not on the server's broadcast allowlist, that ask is a READ
 * through the provider — and this dispatcher runs in every connected browser for every save of
 * these entities anywhere in the system. "Did it skip the read" is therefore a behaviour worth
 * asserting directly; a test that only checks the handler's outcome passes either way, because
 * skipping and reading-then-discarding look identical from outside.
 *
 * `vi.hoisted` because `vi.mock` factories are lifted above ordinary declarations.
 */
const rowResolverCalls = vi.hoisted(() => ({ count: 0 }));

/**
 * What the keyed RE-READ returns when a remote event carries no `recordData` — the withheld-row
 * case, which is the seam this whole change turns on. `null` (the default) stands in for a read
 * that was refused, found the record gone, or failed; a row stands in for a read this session was
 * allowed to make. Without this the mock could only express the allowlisted path, and a test named
 * for the withheld one silently exercised `JSON.parse(recordData)` instead.
 */
const reReadFixture = vi.hoisted(() => ({ row: null as Record<string, unknown> | null }));

/**
 * A seam for holding one RunView open, so a test can interleave two in-flight loads.
 * `vi.hoisted` because `vi.mock` factories are lifted above ordinary declarations.
 */
const runViewHook = vi.hoisted(() => ({
    firstSeen: false,
    before: undefined as ((params: Record<string, unknown>) => Promise<void>) | undefined,
}));

const runQueryHook = vi.hoisted(() => ({
    before: undefined as (() => Promise<void>) | undefined,
}));

/**
 * Queue of results that the RunQuery mock will return in order.
 */
let runQueryResultQueue: Array<{ Success: boolean; Results: unknown[] | null; ErrorMessage?: string }> = [];

/**
 * Every RunView / RunViews param object, in call order. Lets a test assert on the SQL
 * shape the engine asked for (ExtraFilter, OrderBy, MaxRows) rather than only its result.
 */
let runViewParamsLog: Array<Record<string, unknown>> = [];

/**
 * One entry per RunViews (plural) call, holding that call's param array. A batched
 * peripheral load must appear here ONCE — a per-detail loop would push many entries.
 */
let runViewsBatchLog: Array<Array<Record<string, unknown>>> = [];

/**
 * The provider each RunView call was bound to, keyed by that call's param object: `null` for a
 * bare `new RunView()` (the process-global default), the provider object for one built by
 * `RunView.FromMetadataProvider`. Keyed by params rather than kept as a parallel array because
 * some tests reset `runViewParamsLog` mid-test, which would silently misalign an index.
 */
const runViewProviderByParams = new WeakMap<object, unknown>();

// Sidebar reads resolve folders first. Tests without folders queue this before their conversation rows.
const DEFAULT_RV_RESULT = { Success: true, Results: [] };
const DEFAULT_RQ_RESULT = { Success: true, Results: [] };

function nextRunQueryResult() {
    return runQueryResultQueue.length > 0 ? runQueryResultQueue.shift()! : DEFAULT_RQ_RESULT;
}

function nextRunViewResult() {
    return runViewResultQueue.length > 0 ? runViewResultQueue.shift()! : DEFAULT_RV_RESULT;
}

const mockConversationEntity = {
    ID: '',
    Name: '',
    EnvironmentID: '',
    UserID: '',
    Description: '',
    ProjectID: '',
    IsArchived: false,
    IsPinned: false,
    LatestResult: null as { Message: string } | null,
    Save: vi.fn().mockResolvedValue(true),
    Delete: vi.fn().mockResolvedValue(true),
    Load: vi.fn().mockResolvedValue(true),
    LoadFromData: vi.fn(),
};

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
        MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    };
});

vi.mock('@memberjunction/core', () => {
    class MockMetadata {
        static Provider = {};
        GetEntityObject() {
            return Promise.resolve(mockConversationEntity);
        }
        async CreateTransactionGroup() {
            return {
                Submit: vi.fn().mockResolvedValue(true),
            };
        }
    }
    return {
        // The engine now resolves identity from the event's primary key and the row from
        // `ResolveEntityEventRow` (which re-reads when the server withheld it). Mocked here so the
        // remote-event tests below exercise the engine's own logic rather than the resolver's;
        // the resolver has its own suite in @memberjunction/core.
        ResolveEntityEventKey: (event: { payload?: { primaryKeyValues?: string } }) => {
            const raw = event?.payload?.primaryKeyValues;
            if (!raw) return null;
            try {
                return { KeyValuePairs: JSON.parse(raw) };
            } catch {
                return null;
            }
        },
        // Mirrors the real predicate: a row is free when the event carries the live entity, or
        // when the server put `recordData` on the payload because the entity is allowlisted.
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        EntityEventRowIsFree: (event: { baseEntity?: unknown; payload?: { recordData?: string } }) =>
            !!event?.baseEntity || !!event?.payload?.recordData,
        ResolveEntityEventRow: async (event: { baseEntity?: { GetAll(): unknown }; payload?: { recordData?: string } }) => {
            rowResolverCalls.count++;
            if (event?.baseEntity) return event.baseEntity.GetAll();
            const raw = event?.payload?.recordData;
            if (!raw) return reReadFixture.row;
            try {
                return JSON.parse(raw);
            } catch {
                return reReadFixture.row;
            }
        },
        BaseEngine: class MockBaseEngine {
            static getInstance<T>(): T {
                const ctor = this as unknown as { _testInstance?: T; new (): T };
                if (!ctor._testInstance) {
                    ctor._testInstance = new ctor();
                }
                return ctor._testInstance;
            }
            async Load(
                _configs: unknown[],
                _provider?: unknown,
                _forceRefresh?: boolean,
                _contextUser?: unknown
            ): Promise<void> {
                // no-op
            }
            // Multi-provider migration: engines now use this.ProviderToUse instead of new Metadata().
            // Mock returns the same mock metadata shape that the tests previously got via new Metadata().
            private readonly testProvider = {
                GetEntityObject: () => Promise.resolve(mockConversationEntity),
                CreateTransactionGroup: async () => ({ Submit: vi.fn().mockResolvedValue(true) }),
                CurrentUser: { ID: 'user-1' },
            };
            get ProviderToUse() { return this.testProvider; }
            get Loaded() { return true; }
        },
        Metadata: MockMetadata,
        RunView: class MockRunView {
            constructor(private readonly boundProvider: unknown = null) {}
            // ConversationEngine's windowed reads go through the provider-bound factory
            // rather than `new RunView()`, so the mock must expose it.
            static FromMetadataProvider(provider: unknown) {
                return new MockRunView(provider);
            }
            async RunView(params: Record<string, unknown>) {
                runViewParamsLog.push(params);
                runViewProviderByParams.set(params, this.boundProvider);
                // Claim this call's result BEFORE any awaiting, so a held-open call keeps the
                // result queued for it rather than handing it to whoever resolves first.
                const result = nextRunViewResult();
                if (runViewHook.before) {
                    await runViewHook.before(params);
                }
                return result;
            }
            // Drains one queued result per param, so a batch's results stay positional.
            RunViews(params: Array<Record<string, unknown>>) {
                runViewsBatchLog.push(params);
                for (const p of params) {
                    runViewParamsLog.push(p);
                    runViewProviderByParams.set(p, this.boundProvider);
                }
                return Promise.resolve(params.map(() => nextRunViewResult()));
            }
        },
        RunQuery: class MockRunQuery {
            async RunQuery() {
                const result = nextRunQueryResult();
                if (runQueryHook.before) {
                    await runQueryHook.before();
                }
                return result;
            }
        },
        TransformSimpleObjectToEntityObject: vi.fn().mockImplementation(
            async (_provider: unknown, _entityName: string, rows: unknown[]) => {
                // Return the rows as-is (they're already mock detail objects)
                return rows;
            }
        ),
        UserInfo: class MockUserInfo {
            ID = 'user-1';
        },
        BaseEnginePropertyConfig: class MockConfig {},
        RegisterForStartup: () => () => {},
    };
});

// ConversationEngine imports ResourcePermissionEngine to pull in shared conversation IDs.
// Mock it so the engine can be constructed without touching the real cache.
vi.mock('../custom/ResourcePermissions/ResourcePermissionEngine', () => ({
    ResourcePermissionEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Permissions$() { return undefined; },
            GetUserAvailableResources: vi.fn().mockReturnValue([]),
            Permissions: [] as Array<Record<string, unknown>>,
        },
    },
}));

vi.mock('../generated/entity_subclasses', () => ({
    MJConversationEntity: class MockConversation {},
    MJConversationDetailEntity: class MockConversationDetail {},
    MJAIAgentRunEntity: class MockAgentRun {},
}));

vi.mock('../engines/artifacts', () => ({
    ArtifactMetadataEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
        },
    },
}));

// ---------------------------------------------------------------------------
// Import the module under test AFTER mocks
// ---------------------------------------------------------------------------
import {
    BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS,
    ConversationEngine,
    ConversationWindowFields,
    GetBuiltInConversationDetailSourceTypeMeta,
    IsProactiveConversationDetailSource,
    BuildProjectVisibilityFilter,
    ExplainProjectDeleteFailure,
    ShouldReplaceDetailAgentRun,
    PROJECTS_RESOURCE_TYPE_ID,
    INHERIT_FOLDER_ACCESS_SQL_CLAUSE,
    IsInheritingFolderAccess,
    BuildUpdatedAdditionalDataForFolderInheritance,
} from '../engines/conversations';
import { ResourcePermissionEngine } from '../custom/ResourcePermissions/ResourcePermissionEngine';
import type { MJProjectEntity } from '../generated/entity_subclasses';
import { BehaviorSubject } from 'rxjs';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function createMockConversation(overrides: Record<string, unknown> = {}) {
    return {
        ID: overrides['ID'] ?? 'conv-1',
        Name: overrides['Name'] ?? 'Test Conversation',
        EnvironmentID: overrides['EnvironmentID'] ?? 'env-1',
        UserID: overrides['UserID'] ?? 'user-1',
        IsArchived: overrides['IsArchived'] ?? false,
        IsPinned: overrides['IsPinned'] ?? false,
        __mj_UpdatedAt: overrides['__mj_UpdatedAt'] ?? new Date('2025-06-01'),
        // BaseEntity methods needed when the engine uses cached objects directly
        Save: vi.fn().mockResolvedValue(true),
        Delete: vi.fn().mockResolvedValue(true),
        GetAll: vi.fn().mockReturnValue({}),
        // Faithful to BaseEntity.SetMany, which throws on a null object. The engine's
        // `mergeDataOntoRecord` prefers SetMany when present, so a mock without it took the
        // `Object.assign(target, null)` branch — a silent no-op that hid a real crash.
        SetMany(this: Record<string, unknown>, object: Record<string, unknown> | null) {
            if (!object) throw new Error('calling BaseEntity.SetMany(), object cannot be null or undefined');
            Object.assign(this, object);
        },
        LatestResult: { Success: true, Message: '' },
        TransactionGroup: null,
        ...overrides,
    };
}

/**
 * Makes the next `GetUserAvailableResources` call report these conversations as shared
 * with the user.
 */
function shareConversations(...conversationIds: string[]) {
    const grants = conversationIds.map((id) => ({
        ResourceRecordID: id,
        SharedByUserID: null,
        SharedByUser: null,
        PermissionLevel: 'View',
    }));
    vi.mocked(ResourcePermissionEngine.Instance.GetUserAvailableResources).mockReturnValueOnce(
        grants as unknown as ReturnType<typeof ResourcePermissionEngine.Instance.GetUserAvailableResources>
    );
}

function createMockDetail(overrides: Record<string, unknown> = {}) {
    return {
        ID: overrides['ID'] ?? 'detail-1',
        ConversationID: overrides['ConversationID'] ?? 'conv-1',
        ...overrides,
    };
}

function createMockAgentRun(overrides: Record<string, unknown> = {}) {
    return {
        ID: overrides['ID'] ?? 'run-1',
        ConversationDetailID: overrides['ConversationDetailID'] ?? 'detail-1',
        ...overrides,
    };
}

/** Stands in for a loaded run entity: only Hydrate can change its ID and creation date. */
class RunEntityStub {
    [field: string]: unknown;

    constructor(data: Record<string, unknown>) {
        Object.assign(this, data);
    }
    public SetMany(data: Record<string, unknown>): void {
        Object.assign(this, data, { ID: this['ID'], __mj_CreatedAt: this['__mj_CreatedAt'] });
    }
    public async LoadFromData(data: Record<string, unknown>): Promise<boolean> {
        this.SetMany(data);
        return true;
    }
    public Hydrate(data: Record<string, unknown>): void {
        for (const field of Object.keys(this)) {
            delete this[field];
        }
        Object.assign(this, data);
    }
}

/**
 * Helper: enqueue results for LoadConversationDetails, which uses RunQuery
 * to load conversation details via GetConversationComplete stored query.
 * The query returns ConversationDetailComplete rows (detail fields + JSON columns).
 * Agent runs are embedded as JSON in AgentRunsJSON column.
 */
function enqueueDetailsResults(
    details: unknown[],
    agentRuns: unknown[] = []
) {
    // Build ConversationDetailComplete-shaped rows: detail fields + AgentRunsJSON
    const rows = details.map((detail) => {
        const d = detail as unknown as Record<string, unknown>;
        const detailId = d['ID'] as string;
        // Find agent runs matching this detail
        const matchingRuns = agentRuns.filter(
            (r) => (r as unknown as Record<string, unknown>)['ConversationDetailID'] === detailId
        );
        return {
            ...d,
            AgentRunsJSON: matchingRuns.length > 0 ? JSON.stringify(matchingRuns) : null,
            ArtifactsJSON: null,
            RatingsJSON: null,
            Role: 'AI',
        };
    });
    runQueryResultQueue.push({ Success: true, Results: rows });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('ConversationEngine', () => {
    let engine: ConversationEngine;
    let contextUser: UserInfo;
    const grants = new BehaviorSubject<never[]>([]);

    beforeEach(() => {
        vi.restoreAllMocks();
        reReadFixture.row = null;

        engine = ConversationEngine.Instance;
        engine.ClearCache();

        vi.spyOn(ResourcePermissionEngine.Instance, 'Permissions$', 'get').mockReturnValue(grants);
        contextUser = new UserInfo();
        contextUser.ID = 'user-1';

        // Reset mock entity defaults
        mockConversationEntity.ID = '';
        mockConversationEntity.Name = '';
        mockConversationEntity.IsArchived = false;
        mockConversationEntity.IsPinned = false;
        mockConversationEntity.Save.mockResolvedValue(true);
        mockConversationEntity.Delete.mockResolvedValue(true);
        mockConversationEntity.Load.mockResolvedValue(true);
        mockConversationEntity.LatestResult = null;

        // Clear both queues
        runViewResultQueue = [];
        runQueryResultQueue = [];

        // Clear the call logs the windowed-read tests assert against
        runViewParamsLog = [];
        runViewsBatchLog = [];
        (ResourcePermissionEngine.Instance as unknown as { Permissions: unknown[] }).Permissions = [];
    });

    // ========================================================================
    // SINGLETON
    // ========================================================================
    describe('Instance (singleton)', () => {
        it('should return the same instance on repeated calls', () => {
            const a = ConversationEngine.Instance;
            const b = ConversationEngine.Instance;
            expect(a).toBe(b);
        });
    });

    // ========================================================================
    // CONFIG
    // ========================================================================
    describe('Config', () => {
        it('should initialize without errors and call ArtifactMetadataEngine.Config', async () => {
            const { ArtifactMetadataEngine } = await import('../engines/artifacts');
            await engine.Config(false, contextUser);
            expect(ArtifactMetadataEngine.Instance.Config).toHaveBeenCalledWith(
                false,
                contextUser,
                undefined
            );
        });
    });

    // ========================================================================
    // LOAD CONVERSATIONS
    // ========================================================================
    describe('Chat sidebar prewarming', () => {
        const reads = (entity: string) => runViewParamsLog.filter(p => p['EntityName'] === entity);
        const warm = () => engine.PrewarmConversations('env-1', contextUser, engine.ProviderToUse);

        afterEach(() => {
            runViewHook.before = undefined;
            engine.ClearCache();
        });

        it('joins idle, wrapper, folder and sidebar requests and remembers a successful empty list', async () => {
            const provider = engine.ProviderToUse;
            vi.mocked(ResourcePermissionEngine.Instance.Config).mockClear();
            await Promise.all([
                warm(),
                engine.LoadProjects('env-1', contextUser),
                engine.LoadConversations('env-1', contextUser)
            ]);
            await engine.LoadConversations('env-1', contextUser, false, { includeAnchored: false });
            expect(reads('MJ: Projects')).toHaveLength(1);
            expect(reads('MJ: Conversations')).toHaveLength(1);
            expect(runViewParamsLog.every(p => runViewProviderByParams.get(p) === provider)).toBe(true);
            expect(ResourcePermissionEngine.Instance.Config).toHaveBeenCalledExactlyOnceWith(false, contextUser, provider);
        });

        it('declines an idle request from another provider, viewer, or after foreground navigation', async () => {
            const provider = engine.ProviderToUse;
            const other = new UserInfo();
            other.ID = 'user-2';
            await engine.PrewarmConversations('env-1', other, provider);
            await engine.PrewarmConversations('env-1', contextUser, new Proxy(provider, {}));
            expect(runViewParamsLog).toHaveLength(0);
            await engine.LoadConversations('env-2', contextUser);
            await warm();
            expect(reads('MJ: Conversations')).toHaveLength(1);
            expect(reads('MJ: Conversations')[0]['ExtraFilter']).toContain("EnvironmentID='env-2'");
        });

        it('retries failed reads and invalidates both queries when grants change', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: false, Results: [], ErrorMessage: 'offline' });
            await warm();
            await engine.LoadConversations('env-1', contextUser);
            expect(reads('MJ: Conversations')).toHaveLength(2);
            grants.next([]);
            await engine.LoadConversations('env-1', contextUser);
            expect(reads('MJ: Conversations')).toHaveLength(3);
            expect(reads('MJ: Projects')).toHaveLength(2);
            expect(runViewParamsLog.slice(-2).every(p => p['BypassCache'])).toBe(true);
        });

        it('clears prior viewer rows synchronously, and separates options and provider identities', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'mine' })] });
            await warm();
            expect(engine.Conversations).toHaveLength(1);
            const other = new UserInfo();
            other.ID = 'user-2';
            const pending = engine.LoadConversations('env-1', other);
            expect(engine.Conversations).toHaveLength(0);
            await pending;
            await engine.LoadConversations('env-1', other, false, { includeAnchored: true });
            expect(reads('MJ: Conversations')).toHaveLength(3);
            expect(reads('MJ: Projects')).toHaveLength(2);
            const replacement: IMetadataProvider = new Proxy(engine.ProviderToUse, {});
            vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(replacement);
            await engine.LoadConversations('env-1', other, false, { includeAnchored: true });
            expect(reads('MJ: Conversations')).toHaveLength(4);
            expect(reads('MJ: Projects')).toHaveLength(3);
        });

        it('lets foreground navigation win while idle setup is installing subscriptions', async () => {
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            vi.spyOn(engine, 'Loaded', 'get').mockReturnValueOnce(false).mockReturnValue(true);
            const setup = vi.spyOn(engine, 'Config').mockReturnValue(gate);
            const pending = warm();
            await engine.LoadConversations('env-2', contextUser);
            expect(setup).toHaveBeenCalledExactlyOnceWith(false, contextUser, engine.ProviderToUse);
            expect(reads('MJ: Conversations')).toHaveLength(1);
            release();
            await pending;
            expect(reads('MJ: Conversations')).toHaveLength(1);
            expect(reads('MJ: Conversations')[0]['ExtraFilter']).toContain("EnvironmentID='env-2'");
        });

        it('never publishes a list whose permissions changed while its query was in flight', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'revoked' })] });
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            runViewHook.before = async params => {
                if (params['EntityName'] === 'MJ: Conversations') await gate;
            };
            const pending = warm();
            await vi.waitFor(() => expect(reads('MJ: Conversations')).toHaveLength(1));
            grants.next([]);
            release();
            await pending;
            expect(engine.Conversations).toHaveLength(0);
            await engine.LoadConversations('env-1', contextUser);
            expect(reads('MJ: Conversations')).toHaveLength(2);
        });

        it('discards a late folder response after logout and releases its permission subscription', async () => {
            runViewResultQueue.push({ Success: true, Results: [{ ID: 'old' }] });
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            runViewHook.before = () => gate;
            const pending = warm();
            await vi.waitFor(() => expect(reads('MJ: Projects')).toHaveLength(1));
            expect(grants.observed).toBe(true);
            engine.ClearCache();
            release();
            await pending;
            expect(grants.observed).toBe(false);
            expect(engine.Projects).toHaveLength(0);
            expect(reads('MJ: Conversations')).toHaveLength(0);
        });
    });

    describe('LoadConversations', () => {
        it('should load conversations and emit them via Conversations$', async () => {
            const mockConvos = [
                createMockConversation({ ID: 'c1', Name: 'First' }),
                createMockConversation({ ID: 'c2', Name: 'Second' }),
            ];
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: mockConvos });

            const emitted: unknown[][] = [];
            const sub = engine.Conversations$.subscribe(v => emitted.push(v));

            await engine.LoadConversations('env-1', contextUser);

            expect(engine.Conversations).toHaveLength(2);
            expect(emitted.length).toBeGreaterThanOrEqual(1);
            expect(emitted[emitted.length - 1]).toHaveLength(2);

            sub.unsubscribe();
        });

        it('should emit empty array on failed RunView', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: false,
                Results: [],
                ErrorMessage: 'DB error',
            });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(0);
        });

        it('should skip reload when already loaded for the same environment', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1' })],
            });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            // Enqueue different data, but it should not be consumed
            runViewResultQueue.push({ Success: true, Results: [] });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1); // Still 1
        });

        it('should reload when forceRefresh is true', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1' })],
            });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser, true);
            expect(engine.Conversations).toHaveLength(0);
        });

        // The forced path must REACH THE SERVER, which the assertion above cannot see: an identical
        // RunView inside the provider's 5s dedup-linger window returns the previous result and
        // issues no request, so a caller forcing a reload because the server-side answer changed —
        // a request header or session scope the query text does not carry — gets the stale list back
        // and nothing surfaces it. The failure is silent: the load resolves successfully.
        it('should send BypassCache on a forced reload, so it is not served from the dedup cache', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser, true);

            // Select by entity because LoadConversations issues multiple RunViews.
            const params = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Conversations').at(-1)!;
            expect(params).toBeDefined();
            expect(params['BypassCache']).toBe(true);
        });

        it('should NOT send BypassCache on an ordinary load, so dedup still does its job', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser);

            const params = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Conversations').at(-1)!;
            expect(params).toBeDefined();
            expect(params['BypassCache']).toBe(false);
        });

        // LoadConversations reads the folders and the conversation list with
        // the same forceRefresh, and that read sits in the same 5s linger window — so without
        // this the toggle returned fresh conversations grouped under STALE folders.
        it('forces the folder read too, not just the conversation read', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser, true);

            const projects = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
            expect(projects).toBeDefined();
            expect(projects['BypassCache']).toBe(true);
        });

        it('leaves the folder read on the cache for an ordinary load', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser);

            const projects = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
            expect(projects?.['BypassCache']).toBe(false);
        });

        // Bypassing dedup means two forced loads no longer collapse into one request, so the
        // newest ANSWER has to win rather than the newest response to arrive. Otherwise the
        // toggle this bypass exists for is exactly the caller that can leave the sidebar on
        // the previous scope — a stale-cache failure traded for an ordering one.
        it('an overtaken load does not publish its result', async () => {
            // First load's RunView resolves only after the second has been issued and settled.
            let releaseFirst: (() => void) | undefined;
            const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
            const originalRunView = runViewHook.before;
            runViewHook.before = async (params) => {
                if (params['EntityName'] === 'MJ: Conversations' && !runViewHook.firstSeen) {
                    runViewHook.firstSeen = true;
                    await firstGate;
                }
            };

            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'stale' })] });
            const first = engine.LoadConversations('env-1', contextUser, true);

            await vi.waitFor(() => expect(runViewHook.firstSeen).toBe(true));
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'fresh' })] });
            await engine.LoadConversations('env-1', contextUser, true);
            expect(engine.Conversations.map(c => (c as unknown as { ID: string }).ID)).toEqual(['fresh']);

            releaseFirst!();
            await first;

            // The overtaken load resolved LAST and must not have republished its rows.
            expect(engine.Conversations.map(c => (c as unknown as { ID: string }).ID)).toEqual(['fresh']);
            runViewHook.before = originalRunView;
            runViewHook.firstSeen = false;
        });

        it('filters to owned and shared, unarchived, unanchored, unlinked, Global/Both conversations in the environment', async () => {
            shareConversations('conv-s1');
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser, true);

            const params = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Conversations').at(-1)!;
            expect(params['ExtraFilter']).toBe(
                "EnvironmentID='env-1' AND (UserID='user-1' OR ID IN ('conv-s1')) AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')"
            );
        });
    });

    // ========================================================================
    // VISIBLE CONVERSATIONS FILTER
    // ========================================================================
    describe('GetVisibleConversationsFilter', () => {
        it('limits rows to conversations the user owns or was granted, like the list', async () => {
            shareConversations('conv-s1', 'conv-s2');

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser);

            expect(filter).toBe(
                "EnvironmentID='env-1' AND (UserID='user-1' OR ID IN ('conv-s1','conv-s2')) AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')"
            );
        });

        it('keeps only the ownership clause when nothing is shared with the user', async () => {
            shareConversations();

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser);

            expect(filter).toBe(
                "EnvironmentID='env-1' AND (UserID='user-1') AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')"
            );
        });

        it('includes app-scoped conversations only when asked to', async () => {
            shareConversations();

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser, { includeApplicationScoped: true });

            expect(filter).toBe("EnvironmentID='env-1' AND (UserID='user-1') AND (IsArchived IS NULL OR IsArchived=0) AND AnchorType IS NULL AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')");
        });

        it('includes anchored conversations only when asked to', async () => {
            shareConversations();

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser, { includeAnchored: true });

            expect(filter).toBe("EnvironmentID='env-1' AND (UserID='user-1') AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')");
        });

        it('includes record-linked conversations only when asked to', async () => {
            shareConversations();

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser, { includeRecordLinked: true });

            expect(filter).toBe("EnvironmentID='env-1' AND (UserID='user-1') AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')");
        });

        it('excludes AGENT_CHANNEL conversations by default and includes them only when includeAgentChannels is true', async () => {
            shareConversations();

            const defaultFilter = await engine.GetVisibleConversationsFilter('env-1', contextUser);
            expect(defaultFilter).toContain("(TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')");

            const withChannelsFilter = await engine.GetVisibleConversationsFilter('env-1', contextUser, {
                includeAgentChannels: true,
            });
            expect(withChannelsFilter).toBe(
                "EnvironmentID='env-1' AND (UserID='user-1') AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND LinkedEntityID IS NULL"
            );
        });

        it('asks the permission engine for the calling user, not a cached one', async () => {
            shareConversations();
            const other = new UserInfo();
            other.ID = 'user-2';

            const filter = await engine.GetVisibleConversationsFilter('env-1', other);

            expect(ResourcePermissionEngine.Instance.GetUserAvailableResources).toHaveBeenLastCalledWith(
                other,
                '81D4BC3D-9FEB-EF11-B01A-286B35C04427'
            );
            expect(filter).toContain("UserID='user-2'");
        });
    });

    // ========================================================================
    // CREATE CONVERSATION
    // ========================================================================
    describe('CreateConversation', () => {
        it('should create a conversation and prepend it to the list', async () => {
            mockConversationEntity.Save.mockResolvedValue(true);

            const result = await engine.CreateConversation('New Chat', 'env-1', contextUser);

            expect(result).toBeDefined();
            expect(mockConversationEntity.Save).toHaveBeenCalled();
            expect(engine.Conversations).toHaveLength(1);
        });

        it('does not prepend record-linked conversations to the main chat list and loads them via LoadRecordConversations', async () => {
            mockConversationEntity.Save.mockResolvedValue(true);

            const result = await engine.CreateConversation(
                'Record AI Chat',
                'env-1',
                contextUser,
                undefined,
                undefined,
                {
                    linkedEntityId: 'E0000001-0000-0000-0000-000000000001',
                    linkedRecordId: 'R0000001-0000-0000-0000-000000000001'
                }
            );

            expect(result.LinkedEntityID).toBe('E0000001-0000-0000-0000-000000000001');
            expect(result.LinkedRecordID).toBe('R0000001-0000-0000-0000-000000000001');
            expect(engine.Conversations).toHaveLength(0);
            (mockConversationEntity as Record<string, unknown>).LinkedEntityID = null;
            (mockConversationEntity as Record<string, unknown>).LinkedRecordID = null;

            runViewResultQueue.push({
                Success: true,
                Results: [createMockConversation({ ID: 'rec-conv-1' })]
            });
            const recordConvos = await engine.LoadRecordConversations(
                'E0000001-0000-0000-0000-000000000001',
                'R0000001-0000-0000-0000-000000000001',
                contextUser,
                'env-1'
            );
            expect(recordConvos).toHaveLength(1);
            const lastParams = runViewParamsLog.at(-1)!;
            expect(lastParams['ExtraFilter']).toContain("LinkedEntityID='E0000001-0000-0000-0000-000000000001'");
            expect(lastParams['ExtraFilter']).toContain("AnchorType IS NULL");
        });

        it('should throw when save fails', async () => {
            mockConversationEntity.Save.mockResolvedValue(false);
            mockConversationEntity.LatestResult = { Message: 'Save failed' };

            await expect(
                engine.CreateConversation('Bad Chat', 'env-1', contextUser)
            ).rejects.toThrow('Save failed');
        });
    });

    // ========================================================================
    // ENSURE CONVERSATION LOADED (server-created conversation reactivity)
    // ========================================================================
    describe('EnsureConversationLoaded', () => {
        it('returns the cached entity without a load when the conversation is already present', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1' })] });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            mockConversationEntity.Load.mockClear();
            const result = await engine.EnsureConversationLoaded('c1', contextUser);

            expect(result).toBeDefined();
            // Already cached → no single-row Load round-trip
            expect(mockConversationEntity.Load).not.toHaveBeenCalled();
            expect(engine.Conversations).toHaveLength(1);
        });

        it('loads the single row and prepends it, emitting via Conversations$ (the server-created case)', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(0);

            // The single-row Load hydrates the shared mock entity as the new conversation
            mockConversationEntity.ID = 'cNew';
            mockConversationEntity.IsArchived = false;
            mockConversationEntity.Load.mockResolvedValue(true);

            const emitted: unknown[][] = [];
            const sub = engine.Conversations$.subscribe(v => emitted.push(v));

            const result = await engine.EnsureConversationLoaded('cNew', contextUser);

            expect(result).toBeDefined();
            expect(mockConversationEntity.Load).toHaveBeenCalledWith('cNew');
            expect(engine.Conversations).toHaveLength(1);
            // A reactive emission landed (the sidebar list subscribes to exactly this)
            expect(emitted[emitted.length - 1]).toHaveLength(1);
            sub.unsubscribe();
        });

        it('returns null and does not touch the list when the row cannot be loaded', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser);

            mockConversationEntity.Load.mockResolvedValue(false);

            const result = await engine.EnsureConversationLoaded('missing', contextUser);
            expect(result).toBeNull();
            expect(engine.Conversations).toHaveLength(0);
        });
    });

    // ========================================================================
    // DELETE CONVERSATION
    // ========================================================================
    describe('DeleteConversation', () => {
        it('should delete a conversation and remove it from the list', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [
                    createMockConversation({ ID: 'c1' }),
                    createMockConversation({ ID: 'c2' }),
                ],
            });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(2);

            mockConversationEntity.Load.mockResolvedValue(true);
            mockConversationEntity.Delete.mockResolvedValue(true);

            const result = await engine.DeleteConversation('c1', contextUser);
            expect(result).toBe(true);
            expect(engine.Conversations).toHaveLength(1);
        });

        it('should throw when conversation not found', async () => {
            mockConversationEntity.Load.mockResolvedValue(false);

            await expect(
                engine.DeleteConversation('nonexistent', contextUser)
            ).rejects.toThrow('Conversation not found');
        });

        it('should throw when delete fails', async () => {
            mockConversationEntity.UserID = 'user-1';
            mockConversationEntity.Load.mockResolvedValue(true);
            mockConversationEntity.Delete.mockResolvedValue(false);
            mockConversationEntity.LatestResult = { Message: 'Delete failed' };

            await expect(
                engine.DeleteConversation('c1', contextUser)
            ).rejects.toThrow('Delete failed');
        });
    });

    // ========================================================================
    // ARCHIVE CONVERSATION
    // ========================================================================
    describe('ArchiveConversation', () => {
        it('should archive a conversation and remove it from the active list', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1' })],
            });
            await engine.LoadConversations('env-1', contextUser);

            mockConversationEntity.Load.mockResolvedValue(true);
            mockConversationEntity.Save.mockResolvedValue(true);

            const result = await engine.ArchiveConversation('c1', contextUser);
            expect(result).toBe(true);
            expect(engine.Conversations).toHaveLength(0);
        });
    });

    // ========================================================================
    // PIN CONVERSATION
    // ========================================================================
    describe('PinConversation', () => {
        it('should toggle IsPinned and re-emit sorted list', async () => {
            const conv = createMockConversation({ ID: 'c1', IsPinned: false });
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [conv] });
            await engine.LoadConversations('env-1', contextUser);

            mockConversationEntity.Load.mockResolvedValue(true);
            mockConversationEntity.Save.mockResolvedValue(true);

            const result = await engine.PinConversation('c1', true, contextUser);
            expect(result).toBe(true);

            const found = engine.GetConversation('c1');
            expect(found).toBeDefined();
            expect((found as unknown as Record<string, unknown>)['IsPinned']).toBe(true);
        });
    });

    // ========================================================================
    // BULK MOVE / PIN
    // ========================================================================
    describe('MoveMultipleConversationsToProject', () => {
        async function loadTwo() {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [
                    createMockConversation({ ID: 'c1', Name: 'First' }),
                    createMockConversation({ ID: 'c2', Name: 'Second' }),
                ],
            });
            await engine.LoadConversations('env-1', contextUser);
        }

        it('sets ProjectID on every conversation and reports them all successful', async () => {
            await loadTwo();

            const result = await engine.MoveMultipleConversationsToProject(['c1', 'c2'], 'proj-1', contextUser);

            expect(result.Successful).toEqual(['c1', 'c2']);
            expect(result.Failed).toEqual([]);
            for (const id of ['c1', 'c2']) {
                const found = engine.GetConversation(id) as unknown as Record<string, unknown>;
                expect(found['ProjectID']).toBe('proj-1');
            }
        });

        it('moves conversations out of every folder when projectId is null', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1', ProjectID: 'proj-1' })],
            });
            await engine.LoadConversations('env-1', contextUser);

            await engine.MoveMultipleConversationsToProject(['c1'], null, contextUser);

            const found = engine.GetConversation('c1') as unknown as Record<string, unknown>;
            expect(found['ProjectID']).toBeNull();
        });

        it('emits the updated list once, not once per conversation', async () => {
            await loadTwo();

            const emitted: unknown[][] = [];
            const sub = engine.Conversations$.subscribe(v => emitted.push(v));
            emitted.length = 0; // drop the replayed current value

            await engine.MoveMultipleConversationsToProject(['c1', 'c2'], 'proj-1', contextUser);
            sub.unsubscribe();

            expect(emitted).toHaveLength(1);
        });

        it('reports a failed save without abandoning the rest of the batch', async () => {
            await loadTwo();
            const failing = engine.GetConversation('c1') as unknown as { Save: ReturnType<typeof vi.fn>; LatestResult: unknown };
            failing.Save.mockResolvedValue(false);
            failing.LatestResult = { Success: false, Message: 'Permission denied' };

            const result = await engine.MoveMultipleConversationsToProject(['c1', 'c2'], 'proj-1', contextUser);

            expect(result.Successful).toEqual(['c2']);
            expect(result.Failed).toHaveLength(1);
            expect(result.Failed[0].ID).toBe('c1');
            expect(result.Failed[0].Name).toBe('First');
            expect(result.Failed[0].Error).toContain('Permission denied');
        });

        it('does nothing and emits nothing for an empty id list', async () => {
            await loadTwo();

            const emitted: unknown[][] = [];
            const sub = engine.Conversations$.subscribe(v => emitted.push(v));
            emitted.length = 0;

            const result = await engine.MoveMultipleConversationsToProject([], 'proj-1', contextUser);
            sub.unsubscribe();

            expect(result).toEqual({ Successful: [], Failed: [] });
            expect(emitted).toHaveLength(0);
        });
    });

    describe('PinMultipleConversations', () => {
        it('pins every conversation and re-sorts pinned ones to the top', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [
                    createMockConversation({ ID: 'c1', IsPinned: false, __mj_UpdatedAt: new Date('2025-01-01') }),
                    createMockConversation({ ID: 'c2', IsPinned: false, __mj_UpdatedAt: new Date('2025-06-01') }),
                ],
            });
            await engine.LoadConversations('env-1', contextUser);

            const result = await engine.PinMultipleConversations(['c1'], true, contextUser);

            expect(result.Successful).toEqual(['c1']);
            const pinned = engine.GetConversation('c1') as unknown as Record<string, unknown>;
            expect(pinned['IsPinned']).toBe(true);
            expect(engine.Conversations[0].ID).toBe('c1');
        });

        it('unpins every conversation when isPinned is false', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1', IsPinned: true })],
            });
            await engine.LoadConversations('env-1', contextUser);

            await engine.PinMultipleConversations(['c1'], false, contextUser);

            const found = engine.GetConversation('c1') as unknown as Record<string, unknown>;
            expect(found['IsPinned']).toBe(false);
        });

        it('emits the updated list once for the whole batch', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [
                    createMockConversation({ ID: 'c1' }),
                    createMockConversation({ ID: 'c2' }),
                ],
            });
            await engine.LoadConversations('env-1', contextUser);

            const emitted: unknown[][] = [];
            const sub = engine.Conversations$.subscribe(v => emitted.push(v));
            emitted.length = 0;

            await engine.PinMultipleConversations(['c1', 'c2'], true, contextUser);
            sub.unsubscribe();

            expect(emitted).toHaveLength(1);
        });
    });

    // ========================================================================
    // CAN SHARE CONVERSATION
    // ========================================================================
    /** Loads c-mine (owned), c-owner (Owner grant), c-edit (Edit grant) and c-view (View grant). */
    const loadWithGrants = async () => {
        vi.mocked(ResourcePermissionEngine.Instance.GetUserAvailableResources).mockReturnValueOnce([
            { ResourceRecordID: 'c-owner', SharedByUserID: null, SharedByUser: null, PermissionLevel: 'Owner' },
            { ResourceRecordID: 'c-edit', SharedByUserID: null, SharedByUser: null, PermissionLevel: 'Edit' },
            { ResourceRecordID: 'c-view', SharedByUserID: null, SharedByUser: null, PermissionLevel: 'View' },
        ] as unknown as ReturnType<typeof ResourcePermissionEngine.Instance.GetUserAvailableResources>);
        runViewResultQueue.push(DEFAULT_RV_RESULT, {
            Success: true,
            Results: [
                createMockConversation({ ID: 'c-mine', UserID: 'user-1' }),
                createMockConversation({ ID: 'c-owner', UserID: 'user-2' }),
                createMockConversation({ ID: 'c-edit', UserID: 'user-2' }),
                createMockConversation({ ID: 'c-view', UserID: 'user-2' }),
            ],
        });
        await engine.LoadConversations('env-1', contextUser);
    };
    const conversation = (id: string) =>
        engine.GetConversation(id) as unknown as Parameters<typeof engine.CanShareConversation>[0];
    const saveSpy = (id: string) =>
        (engine.GetConversation(id) as unknown as { Save: ReturnType<typeof vi.fn> }).Save;

    describe('CanShareConversation', () => {
        it('lets the owner share, matching the user ID regardless of case', async () => {
            await loadWithGrants();
            expect(engine.CanShareConversation(conversation('c-mine'), 'USER-1')).toBe(true);
        });

        it('refuses a non-owner even with an Owner-level grant (owner-only conversation sharing)', async () => {
            await loadWithGrants();
            expect(engine.CanShareConversation(conversation('c-owner'), 'user-1')).toBe(false);
        });

        it('refuses a person with an Edit or View grant', async () => {
            await loadWithGrants();
            expect(engine.CanShareConversation(conversation('c-edit'), 'user-1')).toBe(false);
            expect(engine.CanShareConversation(conversation('c-view'), 'user-1')).toBe(false);
        });
    });

    // ========================================================================
    // CAN EDIT CONVERSATION — who may move and pin
    // ========================================================================
    describe('CanEditConversation', () => {
        it('lets the owner change the conversation', async () => {
            await loadWithGrants();
            expect(engine.CanEditConversation(conversation('c-mine'), 'USER-1')).toBe(true);
        });

        it('lets a person with an Edit or Owner grant change it', async () => {
            await loadWithGrants();
            expect(engine.CanEditConversation(conversation('c-edit'), 'user-1')).toBe(true);
            expect(engine.CanEditConversation(conversation('c-owner'), 'user-1')).toBe(true);
        });

        it('refuses a person with a View grant', async () => {
            await loadWithGrants();
            expect(engine.CanEditConversation(conversation('c-view'), 'user-1')).toBe(false);
        });
    });

    describe('CanWriteAnyProject / CanManageProject', () => {
        /** Answers UserExemptFromRowLevelSecurity for MJ: Projects as given, per permission type. */
        function folderPermissions(exempt: Partial<Record<'Create' | 'Update' | 'Delete', boolean>>) {
            const projects = { UserExemptFromRowLevelSecurity: (_u: unknown, type: 'Create' | 'Update' | 'Delete') => !!exempt[type] };
            vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue({
                EntityByName: (name: string) => (name === 'MJ: Projects' ? projects : undefined),
            } as unknown as IMetadataProvider);
        }
        const me = { ID: 'user-1' } as unknown as UserInfo;
        const folder = (owner: string | null) => ({ ID: 'p1', OwnerUserID: owner }) as unknown as MJProjectEntity;

        afterEach(() => vi.restoreAllMocks());

        it('answers from the unfiltered grant for the asked write', () => {
            folderPermissions({ Create: true });
            expect(engine.CanWriteAnyProject(me, 'Create')).toBe(true);
            expect(engine.CanWriteAnyProject(me, 'Update')).toBe(false);
            expect(engine.CanWriteAnyProject(null, 'Create')).toBe(false);
        });

        it('lets a row-filtered user manage only folders they own', () => {
            folderPermissions({});
            expect(engine.CanManageProject(folder('USER-1'), me)).toBe(true);
            expect(engine.CanManageProject(folder(null), me)).toBe(false);
            expect(engine.CanManageProject(folder('user-2'), me)).toBe(false);
        });

        it('lets a user with unfiltered folder updates manage any folder', () => {
            folderPermissions({ Update: true });
            expect(engine.CanManageProject(folder(null), me)).toBe(true);
            expect(engine.CanManageProject(folder('user-2'), me)).toBe(true);
        });
    });

    describe('Move and pin need Edit access', () => {
        it('does not pin a conversation shared at View level, and says why', async () => {
            await loadWithGrants();

            const result = await engine.PinMultipleConversations(['c-view', 'c-edit'], true, contextUser);

            expect(result.Successful).toEqual(['c-edit']);
            expect(result.Failed.map(f => f.ID)).toEqual(['c-view']);
            expect(result.Failed[0].Error).toContain('View access');
            expect(saveSpy('c-view')).not.toHaveBeenCalled();
            expect((engine.GetConversation('c-view') as unknown as Record<string, unknown>)['IsPinned']).toBe(false);
        });

        it('does not move a conversation shared at View level', async () => {
            await loadWithGrants();

            const result = await engine.MoveMultipleConversationsToProject(['c-view', 'c-mine'], 'proj-1', contextUser);

            expect(result.Successful).toEqual(['c-mine']);
            expect(result.Failed.map(f => f.ID)).toEqual(['c-view']);
            expect(saveSpy('c-view')).not.toHaveBeenCalled();
        });
    });

    // ========================================================================
    // DELETE needs ownership, an Owner grant, or the Developer/Integration role
    // ========================================================================
    const deleteSpy = (id: string) =>
        (engine.GetConversation(id) as unknown as { Delete: ReturnType<typeof vi.fn> }).Delete;
    const developer = () => ({ ID: 'user-1', UserRoles: [{ Role: 'Developer' }] }) as unknown as UserInfo;

    describe('CanDeleteConversation', () => {
        it('lets the owner and a person with an Owner-level grant delete', async () => {
            await loadWithGrants();
            expect(engine.CanDeleteConversation(conversation('c-mine'), contextUser)).toBe(true);
            expect(engine.CanDeleteConversation(conversation('c-owner'), contextUser)).toBe(true);
        });

        it('refuses a person with an Edit or View grant', async () => {
            await loadWithGrants();
            expect(engine.CanDeleteConversation(conversation('c-edit'), contextUser)).toBe(false);
            expect(engine.CanDeleteConversation(conversation('c-view'), contextUser)).toBe(false);
        });

        it('lets a Developer delete any conversation', async () => {
            await loadWithGrants();
            expect(engine.CanDeleteConversation(conversation('c-view'), developer())).toBe(true);
        });
    });

    describe('Delete refuses Edit and View grantees', () => {
        it('DeleteConversation throws for a View grantee and keeps the conversation in the list', async () => {
            await loadWithGrants();

            await expect(engine.DeleteConversation('c-view', contextUser)).rejects.toThrow(/Owner access/);

            expect(deleteSpy('c-view')).not.toHaveBeenCalled();
            expect(engine.GetConversation('c-view')).toBeDefined();
        });

        it('DeleteMultipleConversations reports refused conversations by name and deletes the rest', async () => {
            await loadWithGrants();
            const viewDelete = deleteSpy('c-view');
            const editDelete = deleteSpy('c-edit');

            const result = await engine.DeleteMultipleConversations(['c-view', 'c-edit', 'c-mine', 'c-owner'], contextUser);

            expect(result.Successful).toEqual(['c-mine', 'c-owner']);
            expect(result.Failed.map(f => f.ID)).toEqual(['c-view', 'c-edit']);
            expect(result.Failed[0].Name).toBe('Test Conversation');
            expect(result.Failed[0].Error).toContain('Owner access');
            expect(viewDelete).not.toHaveBeenCalled();
            expect(editDelete).not.toHaveBeenCalled();
            expect(engine.GetConversation('c-view')).toBeDefined();
            expect(engine.GetConversation('c-edit')).toBeDefined();
            expect(engine.GetConversation('c-mine')).toBeUndefined();
        });

        it('lets a Developer delete a conversation shared at View level', async () => {
            await loadWithGrants();

            const result = await engine.DeleteMultipleConversations(['c-view'], developer());

            expect(result.Successful).toEqual(['c-view']);
            expect(result.Failed).toEqual([]);
        });
    });

    // ========================================================================
    // GET CONVERSATION
    // ========================================================================
    describe('GetConversation', () => {
        it('should find a conversation by ID using UUIDsEqual', async () => {
            const conv = createMockConversation({ ID: 'AAAA-BBBB' });
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [conv] });
            await engine.LoadConversations('env-1', contextUser);

            // UUIDsEqual handles case-insensitive comparison
            const found = engine.GetConversation('aaaa-bbbb');
            expect(found).toBeDefined();
        });

        it('should return undefined for a non-existent conversation', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
            await engine.LoadConversations('env-1', contextUser);

            const found = engine.GetConversation('nonexistent');
            expect(found).toBeUndefined();
        });
    });

    // ========================================================================
    // LOAD CONVERSATION DETAILS (with caching)
    // ========================================================================
    describe('LoadConversationDetails', () => {
        it('should load details and cache them', async () => {
            const mockDetails = [
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
                createMockDetail({ ID: 'd2', ConversationID: 'conv-1' }),
            ];
            enqueueDetailsResults(mockDetails);

            const result = await engine.LoadConversationDetails('conv-1', contextUser);
            // LoadConversationDetails now returns a ConversationDetailCache object
            expect(result.Details).toHaveLength(2);

            const cached = engine.GetCachedDetails('conv-1');
            expect(cached).toBeDefined();
            expect(cached).toHaveLength(2);
        });

        it('should return cached details without re-fetching', async () => {
            enqueueDetailsResults([createMockDetail({ ID: 'd1' })]);

            await engine.LoadConversationDetails('conv-1', contextUser);

            // Queue should be empty now; a second call should use cache and NOT
            // hit RunQuery (which would return DEFAULT_RQ_RESULT with empty results)
            const result = await engine.LoadConversationDetails('conv-1', contextUser);
            expect(result.Details).toHaveLength(1);
        });
    });

    // ========================================================================
    // GET CACHED DETAILS
    // ========================================================================
    describe('GetCachedDetails', () => {
        it('should return cached details for a known conversation', async () => {
            enqueueDetailsResults([createMockDetail({ ID: 'd1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const cached = engine.GetCachedDetails('conv-1');
            expect(cached).toHaveLength(1);
        });

        it('should return undefined for an unknown conversation', () => {
            const cached = engine.GetCachedDetails('unknown-conv');
            expect(cached).toBeUndefined();
        });
    });

    // ========================================================================
    // INVALIDATE CONVERSATION
    // ========================================================================
    describe('InvalidateConversation', () => {
        it('should remove cached details for a conversation', async () => {
            enqueueDetailsResults([createMockDetail({ ID: 'd1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            expect(engine.GetCachedDetails('conv-1')).toBeDefined();

            engine.InvalidateConversation('conv-1');
            expect(engine.GetCachedDetails('conv-1')).toBeUndefined();
        });
    });

    // ========================================================================
    // CLEAR CACHE
    // ========================================================================
    describe('ClearCache', () => {
        it('should clear conversations and all detail caches', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [createMockConversation({ ID: 'c1' })],
            });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            engine.ClearCache();

            expect(engine.Conversations).toHaveLength(0);
            expect(engine.GetCachedDetails('c1')).toBeUndefined();
        });
    });

    // ========================================================================
    // AGENT RUNS: SetAgentRunForDetail / GetAgentRunForDetail
    // ========================================================================
    describe('SetAgentRunForDetail / GetAgentRunForDetail', () => {
        it('should store and retrieve an agent run for a detail', async () => {
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const agentRun = createMockAgentRun({ ID: 'run-1', ConversationDetailID: 'd1' });
            engine.SetAgentRunForDetail('conv-1', 'd1', agentRun as never);

            const retrieved = engine.GetAgentRunForDetail('conv-1', 'd1');
            expect(retrieved).toBeDefined();
            expect((retrieved as unknown as Record<string, unknown>)['ID']).toBe('run-1');
        });

        it('should return undefined when no cache entry exists', () => {
            const result = engine.GetAgentRunForDetail('no-conv', 'no-detail');
            expect(result).toBeUndefined();
        });

        it('should honor ShouldReplaceDetailAgentRun and not overwrite a root primary run with a continuation or sub-agent run', async () => {
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const primaryRun = createMockAgentRun({
                ID: 'run-primary',
                ConversationDetailID: 'd1',
                ParentRunID: null,
                ContinuationDepth: 0,
            });
            const continuationRun = createMockAgentRun({
                ID: 'run-continuation',
                ConversationDetailID: 'd1',
                ParentRunID: null,
                ContinuationDepth: 1,
            });
            const subAgentRun = createMockAgentRun({
                ID: 'run-child',
                ConversationDetailID: 'd1',
                ParentRunID: 'run-primary',
                ContinuationDepth: 0,
            });

            engine.SetAgentRunForDetail('conv-1', 'd1', primaryRun as never);
            expect((engine.GetAgentRunForDetail('conv-1', 'd1') as unknown as Record<string, unknown>)['ID']).toBe('run-primary');

            // Continuation synthesis run must not replace the root primary orchestrating run
            engine.SetAgentRunForDetail('conv-1', 'd1', continuationRun as never);
            expect((engine.GetAgentRunForDetail('conv-1', 'd1') as unknown as Record<string, unknown>)['ID']).toBe('run-primary');

            // Child sub-agent run must not replace the root primary orchestrating run
            engine.SetAgentRunForDetail('conv-1', 'd1', subAgentRun as never);
            expect((engine.GetAgentRunForDetail('conv-1', 'd1') as unknown as Record<string, unknown>)['ID']).toBe('run-primary');

            // Same primary run ID (in-place update) IS allowed to replace
            const updatedPrimaryRun = createMockAgentRun({
                ID: 'run-primary',
                ConversationDetailID: 'd1',
                ParentRunID: null,
                ContinuationDepth: 0,
                Status: 'Completed',
            });
            engine.SetAgentRunForDetail('conv-1', 'd1', updatedPrimaryRun as never);
            expect((engine.GetAgentRunForDetail('conv-1', 'd1') as unknown as Record<string, unknown>)['Status']).toBe('Completed');
        });
    });

    // ========================================================================
    // GET AGENT RUNS MAP
    // ========================================================================
    describe('GetAgentRunsMap', () => {
        it('should return the agent runs map for a cached conversation', async () => {
            const mockAgentRuns = [
                createMockAgentRun({ ID: 'run-1', ConversationDetailID: 'd1' }),
            ];
            enqueueDetailsResults(
                [createMockDetail({ ID: 'd1', ConversationID: 'conv-1' })],
                mockAgentRuns
            );

            await engine.LoadConversationDetails('conv-1', contextUser);

            const map = engine.GetAgentRunsMap('conv-1');
            expect(map).toBeInstanceOf(Map);
            expect(map.size).toBe(1);
            expect(map.has('d1')).toBe(true);
        });

        it('should return an empty map for an unknown conversation', () => {
            const map = engine.GetAgentRunsMap('unknown');
            expect(map).toBeInstanceOf(Map);
            expect(map.size).toBe(0);
        });
    });

    // ========================================================================
    // ADD / UPDATE DETAIL IN CACHE
    // ========================================================================
    describe('AddDetailToCache', () => {
        it('should append a detail to the cached list', async () => {
            enqueueDetailsResults([createMockDetail({ ID: 'd1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const newDetail = createMockDetail({ ID: 'd2' });
            engine.AddDetailToCache('conv-1', newDetail as never);

            const cached = engine.GetCachedDetails('conv-1');
            expect(cached).toHaveLength(2);
        });

        it('should be a no-op when no cache entry exists', () => {
            const newDetail = createMockDetail({ ID: 'd2' });
            engine.AddDetailToCache('no-conv', newDetail as never);
            expect(engine.GetCachedDetails('no-conv')).toBeUndefined();
        });
    });

    describe('UpdateDetailInCache', () => {
        it('should replace a detail by ID in the cached list', async () => {
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const updated = createMockDetail({
                ID: 'd1',
                ConversationID: 'conv-1',
                extraField: 'updated',
            });
            engine.UpdateDetailInCache('conv-1', updated as never);

            const cached = engine.GetCachedDetails('conv-1');
            expect(cached).toHaveLength(1);
            expect((cached![0] as unknown as Record<string, unknown>)['extraField']).toBe('updated');
        });
    });

    // ========================================================================
    // GET CACHED DETAIL ENTRY
    // ========================================================================
    describe('GetCachedDetailEntry', () => {
        it('should return the full cache entry including AgentRunsByDetailId and LoadedAt', async () => {
            enqueueDetailsResults([createMockDetail({ ID: 'd1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const entry = engine.GetCachedDetailEntry('conv-1');
            expect(entry).toBeDefined();
            expect(entry!.Details).toHaveLength(1);
            expect(entry!.AgentRunsByDetailId).toBeInstanceOf(Map);
            expect(entry!.LoadedAt).toBeInstanceOf(Date);
        });

        it('should return undefined for an uncached conversation', () => {
            expect(engine.GetCachedDetailEntry('nope')).toBeUndefined();
        });
    });

    // ========================================================================
    // SAVE CONVERSATION
    // ========================================================================
    describe('GetAgentContextWindow', () => {
        /**
         * Enqueue GetConversationComplete rows preserving each row's Role/Sequence/
         * SummaryOfEarlierConversation (enqueueDetailsResults force-overrides Role).
         */
        function enqueueWindowRows(rows: Array<Record<string, unknown>>) {
            runQueryResultQueue.push({
                Success: true,
                Results: rows.map((r) => ({
                    AgentRunsJSON: null,
                    ArtifactsJSON: null,
                    RatingsJSON: null,
                    SummaryOfEarlierConversation: null,
                    ...r,
                })),
            });
        }

        function makeRow(id: string, seq: number, role: string, message: string, summary: string | null = null) {
            return {
                ID: id,
                ConversationID: 'conv-1',
                Sequence: seq,
                Role: role,
                Message: message,
                SummaryOfEarlierConversation: summary,
            };
        }

        it('returns all messages chronologically with metadata when no summary exists', async () => {
            enqueueWindowRows([
                makeRow('d-2', 2, 'AI', 'answer one'),
                makeRow('d-1', 1, 'User', 'question one'),
                makeRow('d-3', 3, 'User', 'question two'),
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser);
            expect(window).toHaveLength(3);
            expect(window.map((m) => m.metadata?.sequence)).toEqual([1, 2, 3]);
            expect(window.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
            expect(window[0].content).toBe('question one');
            expect(window[0].metadata?.conversationDetailId).toBe('d-1');
            expect(window.every((m) => !m.metadata?.isConversationSummary)).toBe(true);
        });

        it('caps to the most recent maxTailMessages when no summary exists', async () => {
            enqueueWindowRows([1, 2, 3, 4, 5].map((n) => makeRow(`d-${n}`, n, 'User', `msg ${n}`)));
            const window = await engine.GetAgentContextWindow('conv-1', contextUser, { maxTailMessages: 2 });
            expect(window.map((m) => m.metadata?.sequence)).toEqual([4, 5]);
        });

        it('windows at the HIGHEST-sequence summary: summary message + boundary row raw + tail', async () => {
            enqueueWindowRows([
                makeRow('d-1', 1, 'User', 'old question'),
                makeRow('d-2', 2, 'AI', 'old answer', 'stale older summary'),
                makeRow('d-3', 3, 'User', 'mid question'),
                makeRow('d-4', 4, 'AI', 'mid answer', 'covers sequences 1-3'),
                makeRow('d-5', 5, 'User', 'new question'),
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser);
            expect(window).toHaveLength(3);
            // Synthetic summary first — carries the boundary's summary text + metadata
            expect(window[0].role).toBe('user');
            expect(window[0].content).toBe('covers sequences 1-3');
            expect(window[0].metadata?.isConversationSummary).toBe(true);
            expect(window[0].metadata?.summaryBoundarySequence).toBe(4);
            // Boundary row itself is included RAW (no gap, no overlap), then the tail
            expect(window[1].metadata?.sequence).toBe(4);
            expect(window[1].content).toBe('mid answer');
            expect(window[2].metadata?.sequence).toBe(5);
        });

        it('ignores maxTailMessages when a summary boundary exists (no coverage gap)', async () => {
            enqueueWindowRows([
                makeRow('d-1', 1, 'User', 'old', null),
                makeRow('d-2', 2, 'AI', 'boundary answer', 'the summary'),
                makeRow('d-3', 3, 'User', 'tail 1'),
                makeRow('d-4', 4, 'AI', 'tail 2'),
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser, { maxTailMessages: 1 });
            // summary + boundary + 2 tail rows — the cap must NOT cut into the tail
            expect(window).toHaveLength(4);
        });

        it('excludes rows listed in excludeDetailIds (in-flight placeholder)', async () => {
            enqueueWindowRows([
                makeRow('d-1', 1, 'User', 'question'),
                makeRow('d-2', 2, 'AI', '⏳ Starting...'),
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser, {
                excludeDetailIds: ['d-2'],
            });
            expect(window).toHaveLength(1);
            expect(window[0].metadata?.conversationDetailId).toBe('d-1');
        });

        it('treats blank summaries as no boundary', async () => {
            enqueueWindowRows([
                makeRow('d-1', 1, 'User', 'q', '   '),
                makeRow('d-2', 2, 'AI', 'a'),
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser);
            expect(window).toHaveLength(2);
            expect(window[0].metadata?.isConversationSummary).toBeUndefined();
        });

        it('honours a history floor: rows before it and the summary are left out', async () => {
            enqueueWindowRows([
                { ...makeRow('d-1', 1, 'User', 'before'), __mj_CreatedAt: '2026-09-01T11:00:00.000Z' },
                { ...makeRow('d-2', 2, 'AI', 'boundary', 'summary of before'), __mj_CreatedAt: '2026-09-01T12:30:00.000Z' },
                { ...makeRow('d-3', 3, 'User', 'after'), __mj_CreatedAt: '2026-09-01T13:00:00.000Z' },
            ]);
            const window = await engine.GetAgentContextWindow('conv-1', contextUser, {
                historyFrom: new Date('2026-09-01T12:00:00.000Z'),
            });
            expect(window.map((m) => m.content)).toEqual(['boundary', 'after']);
            expect(window.every((m) => !m.metadata?.isConversationSummary)).toBe(true);
        });
    });

    describe('SaveConversation', () => {
        it('should save updates and update the in-memory list', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', Name: 'Original' })] });
            await engine.LoadConversations('env-1', contextUser);

            const result = await engine.SaveConversation('c1', { Name: 'Updated' } as Partial<never>, contextUser);
            expect(result).toBe(true);

            const updated = engine.GetConversation('c1');
            expect(updated).toBeDefined();
        });

        it('should update in-memory entity when conversation exists in cache', async () => {
            const conv = createMockConversation({ ID: 'c1', Name: 'Original' });
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [conv] });
            await engine.LoadConversations('env-1', contextUser);

            const result = await engine.SaveConversation('c1', { Name: 'Updated' } as Partial<never>, contextUser);
            expect(result).toBe(true);
        });
    });

    // ========================================================================
    // DELETE MULTIPLE CONVERSATIONS
    // ========================================================================
    describe('DeleteMultipleConversations', () => {
        it('should return empty arrays when given no IDs', async () => {
            const result = await engine.DeleteMultipleConversations([], contextUser);
            expect(result.Successful).toEqual([]);
            expect(result.Failed).toEqual([]);
        });

        it('should process each ID and return results', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [
                createMockConversation({ ID: 'c1', Name: 'First' }),
                createMockConversation({ ID: 'c2', Name: 'Second' }),
            ] });
            await engine.LoadConversations('env-1', contextUser);

            const result = await engine.DeleteMultipleConversations(['c1', 'c2'], contextUser);
            // Mock entity always succeeds Delete, so both should be successful
            expect(result.Successful).toHaveLength(2);
            expect(result.Failed).toHaveLength(0);
        });
    });

    // ========================================================================
    // PROJECTS / FOLDERS
    // ========================================================================
    describe('Projects (folders)', () => {
        function createMockProject(overrides: Record<string, unknown> = {}) {
            const project: Record<string, unknown> = {
                ID: overrides['ID'] ?? 'p1',
                Name: overrides['Name'] ?? 'Folder',
                EnvironmentID: overrides['EnvironmentID'] ?? 'env-1',
                ParentID: overrides['ParentID'] ?? null,
                IsArchived: overrides['IsArchived'] ?? false,
                Save: vi.fn().mockResolvedValue(true),
                GetAll: vi.fn().mockReturnValue({}),
                LatestResult: { Success: true, CompleteMessage: '' },
                ...overrides,
            };
            // Faithfully simulate BaseEntity.Delete(): on success NewRecord() wipes the
            // entity's fields, including ID. Code that filters the cache by ID must do so
            // BEFORE calling Delete(), so this guards against that regression.
            project['Delete'] = vi.fn().mockImplementation(async () => {
                project['ID'] = '';
                return true;
            });
            return project;
        }

        describe('LoadProjects', () => {
            it('should load projects and emit them via Projects$', async () => {
                runViewResultQueue.push({ Success: true, Results: [
                    createMockProject({ ID: 'p1', Name: 'Work' }),
                    createMockProject({ ID: 'p2', Name: 'Personal' }),
                ] });

                const emitted: unknown[][] = [];
                const sub = engine.Projects$.subscribe(v => emitted.push(v));

                await engine.LoadProjects('env-1', contextUser);

                expect(engine.Projects).toHaveLength(2);
                expect(emitted[emitted.length - 1]).toHaveLength(2);
                sub.unsubscribe();
            });

            it('should skip reload when already loaded for the same environment', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);

                // No new result queued — a second non-forced load must NOT consume the default queue
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(1);
            });

            it('should emit empty array on failed RunView', async () => {
                runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'boom' });
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(0);
            });
        });

        // ====================================================================
        // OWNERSHIP — who may SEE a folder
        // ====================================================================
        // Personal folders are the point of OwnerUserID, and everything here is the
        // difference between a private folder and a folder whose NAME leaks. The server
        // enforces the same rule through a row-level-security filter on the UI role's read
        // permission; these pin the client half, which still has to agree with it.
        describe('folder visibility', () => {
            it('the read asks for shared folders OR the user\'s own — never all of them', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);

                const params = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
                const filter = String(params['ExtraFilter']);
                expect(filter).toContain("OwnerUserID IS NULL OR OwnerUserID='user-1'");
                // The environment clause is still there — ownership NARROWS, it does not replace.
                expect(filter).toContain("EnvironmentID='env-1'");
            });

            it('escapes the user id rather than pasting it into SQL', () => {
                // A UserInfo.ID is a uuid today; the filter is a SQL string either way, and the
                // one place the rule lives is the one place it has to hold.
                expect(BuildProjectVisibilityFilter("o'brien")).toBe("(OwnerUserID IS NULL OR OwnerUserID='o''brien')");
            });

            it('a missing user gets SHARED ONLY, never every personal folder in the environment', () => {
                // Widening on absent input is how a personal folder reaches a stranger's list.
                expect(BuildProjectVisibilityFilter(undefined)).toBe('OwnerUserID IS NULL');
                expect(BuildProjectVisibilityFilter(null)).toBe('OwnerUserID IS NULL');
                expect(BuildProjectVisibilityFilter('   ')).toBe('OwnerUserID IS NULL');
            });

            // The cache key is load-bearing SECURITY, not a performance detail: the engine is a
            // process-wide singleton, so without the user in the key the second user served by a
            // process is handed the first user's personal folders from cache, with no read.
            it('re-reads for a DIFFERENT user in the same environment', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'mine', OwnerUserID: 'user-1' })] });
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(1);

                const otherUser = new UserInfo();
                otherUser.ID = 'user-2';
                runViewResultQueue.push({ Success: true, Results: [] });
                await engine.LoadProjects('env-1', otherUser);

                // Not user-1's folder, and a real read happened for user-2.
                expect(engine.Projects).toHaveLength(0);
                const reads = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects');
                expect(reads).toHaveLength(2);
                expect(String(reads[1]['ExtraFilter'])).toContain("OwnerUserID='user-2'");
            });

            it('still skips the read for the SAME user and environment', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                await engine.LoadProjects('env-1', contextUser);
                expect(runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects')).toHaveLength(1);
            });
        });

        // ====================================================================
        // OWNERSHIP — remote events
        // ====================================================================
        describe('folder visibility on remote save', () => {
            // The row is passed as the handler's third argument: the caller resolves it
            // (ResolveEntityEventRow) before dispatch, and the handler no longer parses it
            // from the payload itself.
            const dispatch = (data: Record<string, unknown>) =>
                (engine as unknown as {
                    handleProjectEntityEvent(e: Record<string, unknown>, action: string, d: Record<string, unknown> | null): boolean;
                }).handleProjectEntityEvent({
                    baseEntity: null,
                    payload: { recordData: JSON.stringify(data) },
                }, 'save', data);

            async function loadSharedFolder() {
                runViewResultQueue.push({ Success: true, Results: [
                    createMockProject({ ID: 'p1', Name: 'Team', EnvironmentID: 'env-1', OwnerUserID: null }),
                ] });
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(1);
            }

            it('drops a folder that someone else just made private', async () => {
                // This is what the dialog's confirm promises. Merging and KEEPING would leave the
                // folder in this user's sidebar until reload — the opposite of what they were told.
                await loadSharedFolder();
                dispatch({ ID: 'p1', Name: 'Team', EnvironmentID: 'env-1', OwnerUserID: 'user-2' });
                expect(engine.Projects).toHaveLength(0);
            });

            it('keeps a folder that the CURRENT user just made private', async () => {
                await loadSharedFolder();
                dispatch({ ID: 'p1', Name: 'Team', EnvironmentID: 'env-1', OwnerUserID: 'user-1' });
                expect(engine.Projects).toHaveLength(1);
            });

            it('keeps a shared folder and applies the rename', async () => {
                await loadSharedFolder();
                dispatch({ ID: 'p1', Name: 'Team (renamed)', EnvironmentID: 'env-1', OwnerUserID: null });
                expect(engine.Projects).toHaveLength(1);
                expect((engine.Projects[0] as unknown as { Name: string }).Name).toBe('Team (renamed)');
            });

            it('still drops an archived folder', async () => {
                await loadSharedFolder();
                dispatch({ ID: 'p1', Name: 'Team', EnvironmentID: 'env-1', OwnerUserID: null, IsArchived: true });
                expect(engine.Projects).toHaveLength(0);
            });
        });

        // ====================================================================
        // THE DELETE MUST NOT BE DRIVEN BY THE NARROWED CACHE
        // ====================================================================
        describe('DeleteProject and folders it cannot see', () => {
            it('reads children by ParentID with NO ownership clause', async () => {
                // A structural operation on the tree cannot run off a view of the tree that is
                // missing rows: an unseen child still holds the RESTRICT foreign key.
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                runViewResultQueue.push({ Success: true, Results: [] });

                await engine.DeleteProject('p1', contextUser);

                const childRead = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
                expect(String(childRead['ExtraFilter'])).toBe("ParentID='p1'");
                expect(String(childRead['ExtraFilter'])).not.toContain('OwnerUserID');
            });

            it('reparents a child that was never in the cache at all', async () => {
                // Someone else's personal subfolder under a shared parent. Before this, the cache
                // had no such row, nothing was reparented, and the delete died on the FK.
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1', ParentID: null })] });
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(1);

                const unseenChild = createMockProject({ ID: 'p9', ParentID: 'p1', OwnerUserID: 'user-2' });
                runViewResultQueue.push({ Success: true, Results: [unseenChild] });

                await engine.DeleteProject('p1', contextUser);

                expect(unseenChild['ParentID']).toBeNull();
                expect(unseenChild['Save']).toHaveBeenCalled();
            });

            it('leaves a subfolder another user owns in place when it refuses the move, and still deletes', async () => {
                // A row-filtered owner cannot move someone else's subfolder; the server's folder delete moves it.
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1', ParentID: null })] });
                await engine.LoadProjects('env-1', contextUser);
                const othersChild = createMockProject({
                    ID: 'p9', ParentID: 'p1', OwnerUserID: 'user-2',
                    Save: vi.fn().mockResolvedValue(false),
                    LatestResult: { Success: false, CompleteMessage: 'Record not found or access denied for MJ: Projects' },
                });
                runViewResultQueue.push({ Success: true, Results: [othersChild] });
                const folder = engine.Projects[0] as unknown as { Delete: ReturnType<typeof vi.fn> };

                await engine.DeleteProject('p1', contextUser);

                expect(othersChild['ParentID']).toBe('p1');
                expect(folder.Delete).toHaveBeenCalled();
            });

            it('still stops when a subfolder the caller owns refuses the move', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1', ParentID: null })] });
                await engine.LoadProjects('env-1', contextUser);
                const ownChild = createMockProject({
                    ID: 'p8', ParentID: 'p1', OwnerUserID: 'user-1',
                    Save: vi.fn().mockResolvedValue(false),
                    LatestResult: { Success: false, CompleteMessage: 'cycle' },
                });
                runViewResultQueue.push({ Success: true, Results: [ownChild] });

                await expect(engine.DeleteProject('p1', contextUser)).rejects.toThrow('cycle');
            });

            it('does not let the entity\'s own MaxRows truncate a completeness-critical read', async () => {
                // One child left out is one foreign key left pointing at the row. Omitting
                // MaxRows is not enough: the entity's UserViewMaxRows would then apply.
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                runViewResultQueue.push({ Success: true, Results: [] });

                await engine.DeleteProject('p1', contextUser);

                const childRead = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
                expect(childRead['IgnoreMaxRows']).toBe(true);
            });

            it('reads children through the engine\'s provider, not the process-global default', async () => {
                // In a multi-provider client the global default can be a different server from
                // the one this delete runs against — and a child set read from the wrong server
                // is as incomplete as one read from the narrowed cache.
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                runViewResultQueue.push({ Success: true, Results: [] });

                await engine.DeleteProject('p1', contextUser);

                const childRead = runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects').at(-1)!;
                expect(String(childRead['ExtraFilter'])).toBe("ParentID='p1'");
                // null would mean a bare `new RunView()`; the mock engine's ProviderToUse is the
                // only provider in this suite carrying this CurrentUser.
                expect(runViewProviderByParams.get(childRead)).toMatchObject({ CurrentUser: { ID: 'user-1' } });
            });

            it('refuses to read children without an id, instead of answering "none"', async () => {
                // EscapeSQLString would turn an empty id into ParentID = '', which matches
                // nothing — and "no children" reads as permission to delete.
                const read = (engine as unknown as {
                    readChildFolders(id: string, u: UserInfo): Promise<unknown[]>;
                }).readChildFolders('   ', contextUser);
                await expect(read).rejects.toThrow(/without a folder id/i);
            });

            it('refuses to delete when the child read fails, rather than deleting blind', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'timeout' });

                await expect(engine.DeleteProject('p1', contextUser)).rejects.toThrow(/subfolders/i);
                expect(engine.Projects).toHaveLength(1);   // untouched
            });
        });

        // A delete can still fail on a row the caller may not read. The message has to say so.
        describe('ExplainProjectDeleteFailure', () => {
            it('explains an FK failure on the folder tree in terms the reader can act on', () => {
                const msg = ExplainProjectDeleteFailure(
                    'The DELETE statement conflicted with the REFERENCE constraint "FK_Project_Parent".');
                expect(msg).toMatch(/subfolders that you do not have access to/i);
                expect(msg).toContain('FK_Project_Parent');   // the constraint name survives, for support
            });

            it('passes an unrelated database error through untouched', () => {
                expect(ExplainProjectDeleteFailure('Login timeout expired')).toBe('Login timeout expired');
            });

            it('does not claim a permissions problem just because a message mentions ProjectID', () => {
                // Answering "conversations you do not have access to" to a schema error would be
                // worse than saying nothing: it sends the reader after a cause that is not there.
                const raw = "Invalid column name 'ProjectID'.";
                expect(ExplainProjectDeleteFailure(raw)).toBe(raw);
            });

            it('explains an FK failure on conversations by its constraint name', () => {
                const msg = ExplainProjectDeleteFailure(
                    'The DELETE statement conflicted with the REFERENCE constraint "FK_Conversation_Project".');
                expect(msg).toMatch(/conversations that you do not have access to/i);
            });

            it('has something to say when the provider gave no message at all', () => {
                expect(ExplainProjectDeleteFailure(null)).toBe('Failed to delete folder.');
                expect(ExplainProjectDeleteFailure('   ')).toBe('Failed to delete folder.');
            });
        });

        describe('MoveConversationToProject', () => {
            it('should set ProjectID on the cached conversation', async () => {
                runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', ProjectID: null })] });
                await engine.LoadConversations('env-1', contextUser);

                const ok = await engine.MoveConversationToProject('c1', 'p1', contextUser);
                expect(ok).toBe(true);
                expect((engine.GetConversation('c1') as { ProjectID?: string | null })?.ProjectID).toBe('p1');
            });

            it('should clear ProjectID when moving to null (ungroup)', async () => {
                runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', ProjectID: 'p1' })] });
                await engine.LoadConversations('env-1', contextUser);

                await engine.MoveConversationToProject('c1', null, contextUser);
                expect((engine.GetConversation('c1') as { ProjectID?: string | null })?.ProjectID).toBeNull();
            });
        });

        describe('DeleteProject', () => {
            it('should delete a folder with no references and remove it from the cache', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);

                const ok = await engine.DeleteProject('p1', contextUser);
                expect(ok).toBe(true);
                expect(engine.Projects).toHaveLength(0);
            });

            it('should reparent child folders to the deleted folder\'s parent', async () => {
                const child = createMockProject({ ID: 'p2', ParentID: 'p1' });
                runViewResultQueue.push({ Success: true, Results: [
                    createMockProject({ ID: 'p1', ParentID: null }),
                    child,
                ] });
                await engine.LoadProjects('env-1', contextUser);
                // The child set now comes from a keyed read, not from the cache.
                runViewResultQueue.push({ Success: true, Results: [child] });

                await engine.DeleteProject('p1', contextUser);

                // Child survives, reparented to root (p1's parent was null)
                expect(engine.Projects).toHaveLength(1);
                expect((engine.Projects[0] as { ID: string }).ID).toBe('p2');
                expect((engine.Projects[0] as { ParentID: string | null }).ParentID).toBeNull();
            });

            it('should unassign conversations directly in the deleted folder', async () => {
                runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', ProjectID: 'p1' })] });
                await engine.LoadConversations('env-1', contextUser);
                // LoadConversations already triggered a (guarded) projects load, so force this one
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser, true);

                await engine.DeleteProject('p1', contextUser);

                expect((engine.GetConversation('c1') as { ProjectID?: string | null })?.ProjectID).toBeNull();
            });
        });

        describe('MoveProjectToParent', () => {
            it('should set ParentID on the cached folder', async () => {
                runViewResultQueue.push({ Success: true, Results: [
                    createMockProject({ ID: 'p1' }),
                    createMockProject({ ID: 'p2' }),
                ] });
                await engine.LoadProjects('env-1', contextUser);

                const ok = await engine.MoveProjectToParent('p2', 'p1', contextUser);
                expect(ok).toBe(true);
                const moved = engine.Projects.find(p => (p as { ID: string }).ID === 'p2') as { ParentID: string | null };
                expect(moved.ParentID).toBe('p1');
            });

            it('should clear ParentID when moving to top level (null)', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p2', ParentID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);

                await engine.MoveProjectToParent('p2', null, contextUser);
                const moved = engine.Projects.find(p => (p as { ID: string }).ID === 'p2') as { ParentID: string | null };
                expect(moved.ParentID).toBeNull();
            });
        });

        describe('ClearCache', () => {
            it('should clear the projects list', async () => {
                runViewResultQueue.push({ Success: true, Results: [createMockProject({ ID: 'p1' })] });
                await engine.LoadProjects('env-1', contextUser);
                expect(engine.Projects).toHaveLength(1);

                engine.ClearCache();
                expect(engine.Projects).toHaveLength(0);
            });
        });
    });

    // ========================================================================
    // ASSEMBLE CONTEXT WINDOW (pure static fold — shared by the cached client
    // path and the server-side fresh-per-request loaders)
    // ========================================================================
    describe('AssembleContextWindow', () => {
        const row = (sequence: number, role: string, message: string, summary?: string) => ({
            ID: `detail-${sequence}`,
            Sequence: sequence,
            Role: role,
            Message: message,
            SummaryOfEarlierConversation: summary || null,
        });

        it('no boundary → all messages, chronological, metadata stamped (plain rows, no entities)', () => {
            const window = ConversationEngine.AssembleContextWindow([
                row(2, 'AI', 'm2'), // deliberately out of order
                row(1, 'User', 'm1'),
                row(3, 'User', 'm3'),
            ]);
            expect(window.map(m => m.content)).toEqual(['m1', 'm2', 'm3']);
            expect(window.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
            expect(window[0].metadata?.sequence).toBe(1);
            expect(window[0].metadata?.conversationDetailId).toBe('detail-1');
        });

        it('maxTailMessages caps the no-boundary window only', () => {
            const rows = [1, 2, 3, 4].map(n => row(n, 'User', `m${n}`));
            expect(ConversationEngine.AssembleContextWindow(rows, { maxTailMessages: 2 }).map(m => m.content)).toEqual(['m3', 'm4']);

            // With a boundary, the cap is deliberately ignored (post-boundary tail must stay whole)
            const withBoundary = [1, 2, 3, 4].map(n => row(n, 'User', `m${n}`, n === 3 ? 'SUMMARY' : undefined));
            const window = ConversationEngine.AssembleContextWindow(withBoundary, { maxTailMessages: 1 });
            expect(window).toHaveLength(3); // summary + boundary raw + tail
        });

        it('drops an orphaned leading assistant message when maxTailMessages slices mid-exchange', () => {
            // 23 alternating messages: U1, A2, U3, A4, ..., U21, A22, U23
            const rows = Array.from({ length: 23 }, (_, idx) =>
                row(idx + 1, idx % 2 === 0 ? 'User' : 'AI', `m${idx + 1}`)
            );
            const window = ConversationEngine.AssembleContextWindow(rows, { maxTailMessages: 20 });
            // Slicing the last 20 starts on A4 (sequence 4); dropping orphaned A4 yields 19 messages starting on U5.
            expect(window).toHaveLength(19);
            expect(window[0].role).toBe('user');
            expect(window[0].content).toBe('m5');
            expect(window[window.length - 1].content).toBe('m23');
        });

        it('keeps an all-assistant capped window intact rather than emptying it', () => {
            const rows = [1, 2, 3, 4, 5].map(n => row(n, 'AI', `a${n}`));
            const window = ConversationEngine.AssembleContextWindow(rows, { maxTailMessages: 3 });
            expect(window.map(m => m.content)).toEqual(['a3', 'a4', 'a5']);
        });

        it('drops multiple consecutive orphaned leading assistant messages and keeps a 2-message [assistant, user] or 1-message window intact', () => {
            const multiAssistantRows = [
                row(1, 'User', 'u1'),
                row(2, 'AI', 'a1'),
                row(3, 'AI', 'a2'),
                row(4, 'User', 'u2'),
                row(5, 'AI', 'a3'),
                row(6, 'User', 'u3'),
            ];
            expect(ConversationEngine.AssembleContextWindow(multiAssistantRows, { maxTailMessages: 5 }).map(m => m.content))
                .toEqual(['u2', 'a3', 'u3']);

            const twoMsgWindowRows = [row(1, 'User', 'u1'), row(2, 'AI', 'a2'), row(3, 'User', 'u3')];
            expect(ConversationEngine.AssembleContextWindow(twoMsgWindowRows, { maxTailMessages: 2 }).map(m => m.content))
                .toEqual(['a2', 'u3']);

            expect(ConversationEngine.AssembleContextWindow(twoMsgWindowRows, { maxTailMessages: 1 }).map(m => m.content))
                .toEqual(['u3']);
            expect(ConversationEngine.AssembleContextWindow([row(1, 'User', 'u1'), row(2, 'AI', 'a2')], { maxTailMessages: 1 }).map(m => m.content))
                .toEqual(['a2']);
        });

        it('preserves a leading system message on a capped window', () => {
            const rows = [
                row(1, 'User', 'u1'),
                row(2, 'System', 'sys'),
                row(3, 'User', 'u2'),
                row(4, 'AI', 'a2'),
            ];
            const window = ConversationEngine.AssembleContextWindow(rows, { maxTailMessages: 3 });
            expect(window.map(m => ({ role: m.role, content: m.content }))).toEqual([
                { role: 'system', content: 'sys' },
                { role: 'user', content: 'u2' },
                { role: 'assistant', content: 'a2' },
            ]);
        });

        it('folds at the highest-sequence summary and includes the boundary row raw', () => {
            const rows = [1, 2, 3, 4].map(n => row(n, 'User', `m${n}`, n === 2 || n === 3 ? `SUMMARY@${n}` : undefined));
            const window = ConversationEngine.AssembleContextWindow(rows);
            expect(window[0].metadata?.isConversationSummary).toBe(true);
            expect(window[0].content).toBe('SUMMARY@3'); // highest wins (recursive pattern)
            expect(window.slice(1).map(m => m.content)).toEqual(['m3', 'm4']);
        });

        it('excludeDetailIds drops rows before boundary selection (UUID-case-insensitive)', () => {
            const rows = [1, 2, 3].map(n => row(n, 'User', `m${n}`, n === 3 ? 'SUMMARY' : undefined));
            const window = ConversationEngine.AssembleContextWindow(rows, { excludeDetailIds: ['DETAIL-3'] });
            // With the boundary row excluded, no summary participates → plain passthrough
            expect(window.every(m => !m.metadata?.isConversationSummary)).toBe(true);
            expect(window.map(m => m.content)).toEqual(['m1', 'm2']);
        });

        it('leaves out a replaced answer (ReplacedAt set), whatever its type', () => {
            const window = ConversationEngine.AssembleContextWindow([
                row(1, 'User', 'm1'),
                { ...row(2, 'AI', 'old answer'), ReplacedAt: '2026-10-07T10:00:00.000Z' },
                { ...row(3, 'AI', 'other old answer'), ReplacedAt: new Date('2026-10-07T10:00:00.000Z') },
                { ...row(4, 'AI', 'new answer'), ReplacedAt: null },
            ]);
            expect(window.map(m => m.content)).toEqual(['m1', 'new answer']);
        });

        describe('history floor (historyFrom)', () => {
            const floor = new Date('2026-09-01T12:00:00.000Z');
            const dated = (sequence: number, createdAt: Date | string | null, summary?: string) => ({
                ...row(sequence, sequence % 2 ? 'User' : 'AI', `m${sequence}`, summary),
                __mj_CreatedAt: createdAt,
            });

            it('drops rows written before the floor and keeps the row written exactly at it', () => {
                const window = ConversationEngine.AssembleContextWindow([
                    dated(1, '2026-09-01T11:59:59.999Z'),
                    dated(2, new Date('2026-09-01T12:00:00.000Z')),
                    dated(3, '2026-09-01T12:00:00.001Z'),
                ], { historyFrom: floor });
                expect(window.map(m => m.content)).toEqual(['m2', 'm3']);
            });

            it('uses no summary, even one written after the floor (it folds in history from before it)', () => {
                const window = ConversationEngine.AssembleContextWindow([
                    dated(1, '2026-09-01T11:00:00.000Z'),
                    dated(2, '2026-09-01T12:30:00.000Z', 'SUMMARY of 1'),
                    dated(3, '2026-09-01T13:00:00.000Z'),
                ], { historyFrom: floor });
                expect(window.every(m => !m.metadata?.isConversationSummary)).toBe(true);
                expect(window.map(m => m.content)).toEqual(['m2', 'm3']);
            });

            it('caps to the most recent maxTailMessages rows at or after the floor', () => {
                const rows = [1, 2, 3, 4, 5].map(n => dated(n, `2026-09-01T1${n}:00:00.000Z`, n === 4 ? 'SUMMARY' : undefined));
                const window = ConversationEngine.AssembleContextWindow(rows, { historyFrom: floor, maxTailMessages: 2 });
                expect(window.map(m => m.content)).toEqual(['m4', 'm5']);
            });

            it('drops a row whose timestamp is missing or unreadable', () => {
                const window = ConversationEngine.AssembleContextWindow([
                    dated(1, null),
                    dated(2, 'not a date'),
                    { ...row(3, 'User', 'm3') },
                    dated(4, '2026-09-02T00:00:00.000Z'),
                ], { historyFrom: floor });
                expect(window.map(m => m.content)).toEqual(['m4']);
            });

            it('without a floor, ignores timestamps entirely (unchanged behaviour)', () => {
                const window = ConversationEngine.AssembleContextWindow([dated(1, null), dated(2, 'not a date')]);
                expect(window.map(m => m.content)).toEqual(['m1', 'm2']);
            });
        });

        describe('speaker attribution (multi-user / multi-agent)', () => {
            const ALICE_ID = 'AAAAAAAA-0000-0000-0000-000000000001';
            const BOB_ID = 'BBBBBBBB-0000-0000-0000-000000000002';
            const RESEARCH_ID = 'CCCCCCCC-0000-0000-0000-000000000001';
            const WRITER_ID = 'DDDDDDDD-0000-0000-0000-000000000002';

            it('single-user rows stay unprefixed by default (auto), even when multiple agents reply', () => {
                const window = ConversationEngine.AssembleContextWindow([
                    { ...row(1, 'User', 'Hello'), UserID: ALICE_ID, User: 'Alice Chen' },
                    { ...row(2, 'AI', 'Hi there'), AgentID: RESEARCH_ID, Agent: 'Research', ParentID: 'detail-1' },
                    { ...row(3, 'AI', 'Draft ready'), AgentID: WRITER_ID, Agent: 'Writer', ParentID: 'detail-1' },
                ]);
                expect(window.map(m => m.content)).toEqual(['Hello', 'Hi there', 'Draft ready']);
                expect(window[0].metadata).toEqual({
                    sequence: 1,
                    conversationDetailId: 'detail-1',
                    userId: ALICE_ID,
                    userName: 'Alice Chen',
                });
                expect(window[1].metadata).toEqual({
                    sequence: 2,
                    conversationDetailId: 'detail-2',
                    agentId: RESEARCH_ID,
                    agentName: 'Research',
                    parentId: 'detail-1',
                });
            });

            it('prefixes speakers, reply targets, and preserves metadata.rawContent when multiple users participate (auto)', () => {
                const window = ConversationEngine.AssembleContextWindow([
                    { ...row(1, 'User', 'Can someone check Q3?'), UserID: ALICE_ID, User: 'Alice Chen' },
                    { ...row(2, 'User', 'I have the spreadsheet'), UserID: BOB_ID, User: 'Bob Rivera', ParentID: 'detail-1' },
                    { ...row(3, 'AI', 'Found 3 variances'), AgentID: RESEARCH_ID, Agent: 'Research', ParentID: 'detail-1' },
                    { ...row(4, 'AI', 'Drafted executive summary'), AgentID: WRITER_ID, Agent: 'Writer', ParentID: 'detail-3' },
                ]);
                expect(window.map(m => m.content)).toEqual([
                    '[Alice Chen]: Can someone check Q3?',
                    '[Bob Rivera -> replying to Alice Chen]: I have the spreadsheet',
                    '[Research -> replying to Alice Chen]: Found 3 variances',
                    '[Writer -> replying to Research]: Drafted executive summary',
                ]);
                expect(window.map(m => m.metadata?.rawContent)).toEqual([
                    'Can someone check Q3?',
                    'I have the spreadsheet',
                    'Found 3 variances',
                    'Drafted executive summary',
                ]);
            });

            it('uses speakerLabels (case-insensitive UUID match) and respects speakerAttribution off/always', () => {
                const rows = [
                    { ...row(1, 'User', 'Check the renewal clause'), UserID: ALICE_ID.toLowerCase(), User: 'Alice' },
                    { ...row(2, 'AI', 'Clause 4.2 applies'), AgentID: RESEARCH_ID, Agent: 'Space Agent', ParentID: 'detail-1' },
                ];
                const labels = new Map<string, string>([[ALICE_ID, 'Alice Chen (Team)']]);

                const withAlways = ConversationEngine.AssembleContextWindow(rows, {
                    speakerAttribution: 'always',
                    speakerLabels: labels,
                });
                expect(withAlways.map(m => m.content)).toEqual([
                    '[Alice Chen (Team)]: Check the renewal clause',
                    '[Space Agent -> replying to Alice Chen (Team)]: Clause 4.2 applies',
                ]);

                const withOff = ConversationEngine.AssembleContextWindow(rows, {
                    speakerAttribution: 'off',
                    speakerLabels: labels,
                });
                expect(withOff.map(m => m.content)).toEqual(['Check the renewal clause', 'Clause 4.2 applies']);
            });
        });
    });

    describe('LiveRowsFilter and IsReplacedRow', () => {
        it('appends the replaced-row clause and leaves the trunk predicate as it is', () => {
            expect(ConversationEngine.LiveRowsFilter(`[ConversationID]='c' AND [BranchID] IS NULL`))
                .toBe(`[ConversationID]='c' AND [BranchID] IS NULL AND [ReplacedAt] IS NULL`);
        });

        it('says a row is replaced only when ReplacedAt is set', () => {
            expect(ConversationEngine.IsReplacedRow({ ReplacedAt: new Date() })).toBe(true);
            expect(ConversationEngine.IsReplacedRow({ ReplacedAt: '2026-10-07T10:00:00.000Z' })).toBe(true);
            expect(ConversationEngine.IsReplacedRow({ ReplacedAt: null })).toBe(false);
            expect(ConversationEngine.IsReplacedRow({})).toBe(false);
        });

        it('lists ReplacedAt and speaker identity columns among the window fields', () => {
            expect(ConversationWindowFields).toContain('ReplacedAt');
            expect(ConversationWindowFields).toEqual(
                expect.arrayContaining(['UserID', 'User', 'AgentID', 'Agent', 'ParentID'])
            );
        });
    });

    describe('LoadWindowRowsFresh', () => {
        it('loads the whole trunk, with the window fields including __mj_CreatedAt', async () => {
            await ConversationEngine.LoadWindowRowsFresh('conv-1', contextUser);
            expect(runViewParamsLog).toHaveLength(1);
            expect(runViewParamsLog[0].ExtraFilter).toBe(`[ConversationID]='conv-1' AND [BranchID] IS NULL AND [ReplacedAt] IS NULL`);
            expect(runViewParamsLog[0].Fields).toContain('__mj_CreatedAt');
        });

        it('applies a history floor in the query, so earlier rows never leave the database', async () => {
            const floor = new Date('2026-09-01T12:00:00.000Z');
            await ConversationEngine.LoadWindowRowsFresh('conv-1', contextUser, undefined, floor);
            expect(runViewParamsLog[0].ExtraFilter).toBe(`[ConversationID]='conv-1' AND [BranchID] IS NULL AND __mj_CreatedAt >= '2026-09-01T12:00:00.000Z' AND [ReplacedAt] IS NULL`);
        });

        it('fails before querying when the floor is an invalid date', async () => {
            await expect(ConversationEngine.LoadWindowRowsFresh('conv-1', contextUser, undefined, new Date('nope'))).rejects.toThrow(RangeError);
            expect(runViewParamsLog).toHaveLength(0);
        });

        it('loads the branch rows first, then the rows on the branch path', async () => {
            runViewResultQueue.push({ Success: true, Results: [
                { ID: 'B', ConversationID: 'conv-1', ParentBranchID: null, ForkFromSequence: 2, Name: null },
            ] });
            runViewResultQueue.push({ Success: true, Results: [] });
            await ConversationEngine.LoadWindowRowsFresh('conv-1', contextUser, undefined, undefined, 'B');
            expect(runViewParamsLog[0].EntityName).toBe('MJ: Conversation Branches');
            expect(runViewParamsLog[0].ExtraFilter).toBe(`ConversationID='conv-1'`);
            expect(runViewParamsLog[1].ExtraFilter).toBe(`[ConversationID]='conv-1' AND ([BranchID]='B' OR ([BranchID] IS NULL AND [Sequence] <= 2)) AND [ReplacedAt] IS NULL`);
        });

        it('does not query branches for the trunk', async () => {
            await ConversationEngine.LoadWindowRowsFresh('conv-1', contextUser, undefined, undefined, null);
            expect(runViewParamsLog).toHaveLength(1);
        });
    });

    describe('LoadWindowRowsFromLatestBoundaryFresh & Home Thread Context', () => {
        it('probes the latest summary boundary and reads only rows at or after that Sequence', async () => {
            runViewResultQueue.push({ Success: true, Results: [{ Sequence: 42 }] });
            runViewResultQueue.push({
                Success: true,
                Results: [{ ID: 'd42', Sequence: 42, Role: 'User', Message: 'hi', SummaryOfEarlierConversation: 'Prior summary' }],
            });

            await ConversationEngine.LoadWindowRowsFromLatestBoundaryFresh('conv-home', contextUser);

            expect(runViewParamsLog).toHaveLength(2);
            expect(runViewParamsLog[0].MaxRows).toBe(1);
            expect(runViewParamsLog[0].SkipTotalRowCount).toBe(true);
            expect(runViewParamsLog[0].OrderBy).toBe('Sequence DESC');
            expect(runViewParamsLog[0].ExtraFilter).toContain('[SummaryOfEarlierConversation] IS NOT NULL');
            expect(runViewParamsLog[1].ExtraFilter).toContain('[Sequence] >= 42');
            expect(runViewParamsLog[1].Fields).toEqual(expect.arrayContaining(['SourceTypeID', 'SourceType', 'SourceEntityID', 'SourceRecordID']));
        });

        it('ADV-4: falls back to full LoadWindowRowsFresh when the latest non-null summary row is blank/whitespace', async () => {
            runViewResultQueue.push({ Success: true, Results: [{ Sequence: 50 }] });
            runViewResultQueue.push({
                Success: true,
                Results: [{ ID: 'd50', Sequence: 50, Role: 'User', Message: 'latest', SummaryOfEarlierConversation: '   ' }],
            });
            runViewResultQueue.push({
                Success: true,
                Results: [
                    { ID: 'd20', Sequence: 20, Role: 'User', Message: 'earlier', SummaryOfEarlierConversation: 'Real earlier summary' },
                    { ID: 'd50', Sequence: 50, Role: 'User', Message: 'latest', SummaryOfEarlierConversation: '   ' },
                ],
            });

            const rows = await ConversationEngine.LoadWindowRowsFromLatestBoundaryFresh('conv-blank', contextUser);
            expect(runViewParamsLog).toHaveLength(3);
            expect(rows).toHaveLength(2);
            const assembled = ConversationEngine.AssembleContextWindow(rows);
            expect(assembled[0].metadata?.isConversationSummary).toBe(true);
            expect(assembled[0].content).toContain('Real earlier summary');
        });

        it('falls back to loading all live rows when no summary boundary exists yet', async () => {
            runViewResultQueue.push({ Success: true, Results: [] });
            runViewResultQueue.push({ Success: true, Results: [] });

            await ConversationEngine.LoadWindowRowsFromLatestBoundaryFresh('conv-fresh', contextUser);

            expect(runViewParamsLog).toHaveLength(2);
            expect(runViewParamsLog[1].ExtraFilter).toBe(`[ConversationID]='conv-fresh' AND [BranchID] IS NULL AND [ReplacedAt] IS NULL`);
        });

        it('caps the post-boundary tail when capTailAfterBoundary is true while preserving the summary message', () => {
            const rows = [
                { ID: 'd1', Sequence: 1, Role: 'User', Message: 'old', SummaryOfEarlierConversation: null },
                { ID: 'd2', Sequence: 2, Role: 'User', Message: 'b2', SummaryOfEarlierConversation: 'Prior summary' },
                { ID: 'd3', Sequence: 3, Role: 'AI', Message: 'a3', SummaryOfEarlierConversation: null },
                { ID: 'd4', Sequence: 4, Role: 'User', Message: 'u4', SummaryOfEarlierConversation: null },
                { ID: 'd5', Sequence: 5, Role: 'AI', Message: 'a5', SummaryOfEarlierConversation: null },
            ];
            const assembled = ConversationEngine.AssembleContextWindow(rows, {
                maxTailMessages: 2,
                capTailAfterBoundary: true,
            });
            expect(assembled[0].metadata?.isConversationSummary).toBe(true);
            expect(assembled.slice(1).map((m) => m.content)).toEqual(['u4', 'a5']);
        });

        it('stamps [Source: <Name>] prefix on non-chat user turns while leaving direct chat turns untouched', () => {
            const rows = [
                { ID: 'd1', Sequence: 1, Role: 'User', Message: 'Hello directly', SummaryOfEarlierConversation: null, SourceTypeID: null },
                { ID: 'd2', Sequence: 2, Role: 'User', Message: 'Check overdue tasks', SummaryOfEarlierConversation: null, SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE },
                { ID: 'd3', Sequence: 3, Role: 'AI', Message: 'Checked!', SummaryOfEarlierConversation: null, SourceTypeID: BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.WAKE },
            ];
            const assembled = ConversationEngine.AssembleContextWindow(rows);
            expect(assembled[0].content).toBe('Hello directly');
            expect(assembled[1].content).toBe('[Source: Wake] Check overdue tasks');
            expect(assembled[1].metadata?.sourceTypeName).toBe('Wake');
            expect(assembled[1].metadata?.rawContent).toBe('Check overdue tasks');
            expect(assembled[2].content).toBe('Checked!');
            expect(IsProactiveConversationDetailSource(null)).toBe(false);
            expect(IsProactiveConversationDetailSource(BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS.EMAIL)).toBe(true);
            expect(GetBuiltInConversationDetailSourceTypeMeta('SMS')?.IconClass).toBe('fa-solid fa-comment-sms');
        });
    });

    describe('BranchPathFilterFresh', () => {
        it('returns the trunk predicate without a query', async () => {
            const filter = await ConversationEngine.BranchPathFilterFresh('conv-1', null, contextUser);
            expect(filter).toBe(`[ConversationID]='conv-1' AND [BranchID] IS NULL`);
            expect(runViewParamsLog).toHaveLength(0);
        });
        it('throws when the branch load fails', async () => {
            runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'boom' });
            await expect(ConversationEngine.BranchPathFilterFresh('conv-1', 'B', contextUser)).rejects.toThrow(/boom/);
        });
    });

    describe('HistoryFromFilter', () => {
        it('writes an ISO-8601 comparison against __mj_CreatedAt, or a named column', () => {
            const floor = new Date('2026-09-01T12:00:00.000Z');
            expect(ConversationEngine.HistoryFromFilter(floor)).toBe(`__mj_CreatedAt >= '2026-09-01T12:00:00.000Z'`);
            expect(ConversationEngine.HistoryFromFilter(floor, 'cd.__mj_CreatedAt')).toBe(`cd.__mj_CreatedAt >= '2026-09-01T12:00:00.000Z'`);
        });
    });

    // ========================================================================
    // REMOTE NEW-ROW SAVE → CACHE EVICTION (a warm cache would otherwise keep
    // serving without the row forever — loads short-circuit on cache hits)
    // ========================================================================
    describe('remote new-detail save eviction', () => {
        it('evicts the warm detail cache when a remote save arrives for an uncached row', async () => {
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            expect(engine.GetCachedDetails('conv-1')).toBeDefined();

            // Remote event: no baseEntity, new row ID not in the cache. The handler now receives
            // the row from the dispatcher (which hydrates once, from recordData or a keyed
            // re-read) rather than extracting it itself, so it is passed explicitly here.
            const row = { ID: 'd-new', ConversationID: 'conv-1' };
            const internals = engine as unknown as {
                handleConversationDetailEntityEvent(
                    event: Record<string, unknown>, action: string, data: Record<string, unknown> | null): boolean;
            };
            internals.handleConversationDetailEntityEvent({
                baseEntity: null,
                payload: { primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'd-new' }]) },
            }, 'save', row);

            expect(engine.GetCachedDetails('conv-1')).toBeUndefined(); // next load re-queries
        });

        // The dispatcher is where the row now comes from, so cover that seam too: a remote event
        // whose row was WITHHELD by the server must still reach the handler with a row, via the
        // re-read, and still evict. Without the hydration step this is the silent no-op that
        // withholding recordData would otherwise cause.
        it('hydrates a withheld row at the dispatcher and still evicts', async () => {
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            expect(engine.GetCachedDetails('conv-1')).toBeDefined();
            rowResolverCalls.count = 0;

            // What the keyed re-read hands back for this session. This is the only place the row
            // exists — it is deliberately NOT on the payload below.
            reReadFixture.row = { ID: 'd-new', ConversationID: 'conv-1' };

            const dispatcher = engine as unknown as {
                HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
            };
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Conversation Details',
                // No recordData — exactly what the server sends for an entity that is not on the
                // broadcast allowlist. The row above can only have arrived through the re-read.
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'd-new' }]),
                },
            });

            expect(rowResolverCalls.count).toBe(1);
            expect(engine.GetCachedDetails('conv-1')).toBeUndefined();
        });

        it('does nothing when the withheld row cannot be re-read', async () => {
            // A refused read and a deleted record both come back null. Neither may evict: the
            // detail's ConversationID is unknown, so there is no way to tell whose cache to touch.
            enqueueDetailsResults([
                createMockDetail({ ID: 'd1', ConversationID: 'conv-1' }),
            ]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            reReadFixture.row = null;

            await (engine as unknown as {
                HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Conversation Details',
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'd-new' }]),
                },
            });

            expect(engine.GetCachedDetails('conv-1')).toBeDefined();
        });
    });

    // ========================================================================
    // A REMOTE CONVERSATION SAVE WHOSE ROW CANNOT BE RE-READ
    // ========================================================================
    // `eventNeedsRow` says yes for a conversation we hold, and the re-read can still come back
    // null — refused, gone, or failed. The save branch used to hand that null straight to
    // `BaseEntity.SetMany`, which throws, and nothing above the dispatcher catches it: the list
    // silently stopped updating. The project handler had this guard; this one did not.
    describe('remote conversation save (row withheld)', () => {
        const remoteSave = (id: string) => ({
            type: 'remote-invalidate',
            baseEntity: null,
            entityName: 'MJ: Conversations',
            payload: { action: 'save', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: id }]) },
        });
        const dispatch = (evt: Record<string, unknown>) =>
            (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent(evt);

        it('keeps the conversation, unchanged, when the re-read comes back empty', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', Name: 'Original' })] });
            await engine.LoadConversations('env-1', contextUser);
            reReadFixture.row = null;

            // The faithful SetMany on the mock is what makes this assertion mean something: with
            // the guard missing, this rejects instead of resolving.
            await expect(dispatch(remoteSave('c1'))).resolves.toBe(true);

            expect(engine.GetConversation('c1')?.Name).toBe('Original');
            expect(engine.Conversations).toHaveLength(1);
        });

        it('merges the row when the re-read succeeds', async () => {
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [createMockConversation({ ID: 'c1', Name: 'Original' })] });
            await engine.LoadConversations('env-1', contextUser);
            rowResolverCalls.count = 0;
            reReadFixture.row = { ID: 'c1', Name: 'Renamed elsewhere' };

            await dispatch(remoteSave('c1'));

            expect(rowResolverCalls.count).toBe(1);
            expect(engine.GetConversation('c1')?.Name).toBe('Renamed elsewhere');
        });
    });

    // ========================================================================
    // THE ROW IS ONLY FETCHED WHEN SOMETHING WILL USE IT
    // ========================================================================
    // On a remote event for an entity off the broadcast allowlist, asking for the row means a READ
    // through the provider — in every connected browser, for every save of these entities anywhere
    // in the system. These assert the ASK, not just the outcome: skipping the read and
    // reading-then-discarding produce the same handler result, so only a call count tells them
    // apart.
    describe('row hydration is gated', () => {
        const remote = (entityName: string, action: string, id: string) => ({
            type: 'remote-invalidate',
            baseEntity: null,
            entityName,
            payload: { action, primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: id }]) },
        });
        const dispatch = (evt: Record<string, unknown>) =>
            (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent(evt);

        beforeEach(() => { rowResolverCalls.count = 0; });

        it('does not read for a project save we do not hold — the handler would discard it', async () => {
            // NOT "because ID is the primary key", which was the original justification and was only
            // ever true of the delete. A save uses EnvironmentID and IsArchived; it is skipped here
            // solely because a remote save for a project this session does not hold does nothing.
            await dispatch(remote('MJ: Projects', 'save', 'proj-1'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('does not read for a project delete — the id really is all it needs', async () => {
            await dispatch(remote('MJ: Projects', 'delete', 'proj-1'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('does not read for a conversation delete — the id is all it needs', async () => {
            await dispatch(remote('MJ: Conversations', 'delete', 'conv-nope'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('does not read for a conversation save we do not hold', async () => {
            await dispatch(remote('MJ: Conversations', 'save', 'conv-not-ours'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('does not read for a detail event when nothing is cached', async () => {
            // The common case for most sessions: someone else's conversation, in some other
            // tenant, on the hottest write path in the product.
            await dispatch(remote('MJ: Conversation Details', 'save', 'd-someone-elses'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('does not read for a detail DELETE even with a conversation cached — the row is gone', async () => {
            // The re-read of a deleted record can only come back null, and every handler on this
            // path early-returns on the missing foreign key, so the round trip could never change
            // an outcome. (That remote deletes cannot be applied here at all is a pre-existing gap:
            // deletes never carried recordData at either publish site.)
            enqueueDetailsResults([createMockDetail({ ID: 'd1', ConversationID: 'conv-1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            rowResolverCalls.count = 0;

            await dispatch(remote('MJ: Conversation Details', 'delete', 'd1'));
            await dispatch(remote('MJ: AI Agent Runs', 'delete', 'run-1'));
            await dispatch(remote('MJ: Conversation Detail Artifacts', 'delete', 'art-1'));
            expect(rowResolverCalls.count).toBe(0);
        });

        it('DOES read for a detail event once a conversation is cached', async () => {
            // ConversationID is a foreign key, so the primary key cannot tell us whether this
            // detail belongs to a conversation we hold — the read is the only way to find out.
            enqueueDetailsResults([createMockDetail({ ID: 'd1', ConversationID: 'conv-1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            rowResolverCalls.count = 0;

            await dispatch(remote('MJ: Conversation Details', 'save', 'd-new'));
            expect(rowResolverCalls.count).toBe(1);
        });
    });

    // ========================================================================
    // A REMOTE PROJECT SAVE MUST NOT DELETE THE PROJECT FROM THE LIST
    // ========================================================================
    // `MJ: Projects` IS on the server's broadcast allowlist, so a remote save arrives with the
    // row already on the payload. The dispatcher used to drop it anyway, on the reasoning that
    // "projects are keyed by ID" — true of a DELETE, which needs only the id, and false of a
    // SAVE, which reads EnvironmentID and IsArchived off the row. With the row nulled those read
    // as undefined and false, `inLoadedEnvironment` comes out false, and the archive branch
    // FILTERS THE PROJECT OUT of the folder list — in exactly the sessions that have it on
    // screen. A rename broadcast from one browser made the folder vanish in every other one.
    describe('remote project save (row present on the payload)', () => {
        const projectSave = (id: string, row: Record<string, unknown>) => ({
            type: 'remote-invalidate',
            baseEntity: null,
            entityName: 'MJ: Projects',
            payload: {
                action: 'save',
                primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: id }]),
                recordData: JSON.stringify(row),
            },
        });
        const dispatch = (evt: Record<string, unknown>) =>
            (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent(evt);

        /** A loaded folder list — which is also what sets `_lastProjectsEnvironmentId`. */
        async function loadOneProject() {
            runViewResultQueue.push({ Success: true, Results: [
                { ID: 'p1', Name: 'Work', EnvironmentID: 'env-1', IsArchived: false,
                  Set: vi.fn(), GetAll: vi.fn().mockReturnValue({}) },
            ] });
            await engine.LoadProjects('env-1', contextUser);
            expect(engine.Projects).toHaveLength(1);
        }

        it('keeps a project that someone else renamed — and applies the new name', async () => {
            await loadOneProject();

            await dispatch(projectSave('p1', {
                ID: 'p1', Name: 'Work (renamed)', EnvironmentID: 'env-1', IsArchived: false,
            }));

            expect(engine.Projects).toHaveLength(1);
            expect((engine.Projects[0] as unknown as { Name: string }).Name).toBe('Work (renamed)');
        });

        it('still drops one that was genuinely archived', async () => {
            // The archive branch is correct behaviour — it just needs the real row to decide.
            await loadOneProject();

            await dispatch(projectSave('p1', {
                ID: 'p1', Name: 'Work', EnvironmentID: 'env-1', IsArchived: true,
            }));

            expect(engine.Projects).toHaveLength(0);
        });

        it('still drops one that moved to another environment', async () => {
            await loadOneProject();

            await dispatch(projectSave('p1', {
                ID: 'p1', Name: 'Work', EnvironmentID: 'env-2', IsArchived: false,
            }));

            expect(engine.Projects).toHaveLength(0);
        });

        it('costs no read — the row was already on the payload', async () => {
            // The whole point of the allowlist. Taking the free row must not reintroduce the
            // provider round trip the skip existed to avoid.
            await loadOneProject();
            rowResolverCalls.count = 0;

            await dispatch(projectSave('p1', {
                ID: 'p1', Name: 'Work', EnvironmentID: 'env-1', IsArchived: false,
            }));

            expect(rowResolverCalls.count).toBe(1);   // resolved from the payload, not re-read
            expect(runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Projects')).toHaveLength(1);
        });

        // ── Robert's regression (#4595 review) ──────────────────────────────────────────────────
        // The exact trace he asked for: a remote save for a project we HOLD, with no recordData on
        // the payload, while an environment is loaded. Before the fix the row was skipped, the
        // handler read the absent EnvironmentID as "moved away", and the project vanished from the
        // sidebar of every connected client whenever anyone renamed one. `recordDataBroadcastEntities`
        // defaults to `[]`, so "no recordData" is the DEFAULT deployment, not an edge case.
        it('survives a remote save that carries no row, while an environment is loaded', async () => {
            await loadOneProject();
            expect((engine as unknown as { _lastProjectsEnvironmentId: string })._lastProjectsEnvironmentId)
                .toBe('env-1');

            await dispatch({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Projects',
                payload: { action: 'save', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'p1' }]) },
            });

            expect(engine.Projects).toHaveLength(1);
        });

        it('hydrates that save rather than guessing — the row decides, so it must be fetched', async () => {
            await loadOneProject();
            rowResolverCalls.count = 0;

            await dispatch({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Projects',
                payload: { action: 'save', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'p1' }]) },
            });

            expect(rowResolverCalls.count).toBe(1);
        });

        it('keeps the project even if hydration comes back empty', async () => {
            // Belt and braces, and not hypothetical: ResolveEntityEventRow returns null rather than
            // throwing when a read fails, so the handler must never treat "no row" as "archived or
            // moved". This is the assertion that survives someone re-optimising eventNeedsRow.
            await loadOneProject();

            await (engine as unknown as {
                handleProjectEntityEvent(e: unknown, a: string, d: unknown): boolean;
            }).handleProjectEntityEvent(
                { type: 'remote-invalidate', baseEntity: null, entityName: 'MJ: Projects',
                  payload: { action: 'save', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'p1' }]) } },
                'save',
                null,
            );

            expect(engine.Projects).toHaveLength(1);
        });

        it('a delete still needs no row at all', async () => {
            // The original reasoning, kept: no recordData, nothing to hydrate, still removes it.
            await loadOneProject();
            rowResolverCalls.count = 0;

            await dispatch({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Projects',
                payload: { action: 'delete', primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'p1' }]) },
            });

            expect(engine.Projects).toHaveLength(0);
            expect(rowResolverCalls.count).toBe(0);
        });
    });

    // ========================================================================
    // LOAD DETAIL WINDOW (paged transcript read)
    // ========================================================================
    describe('LoadDetailWindow', () => {
        /**
         * Detail rows as the engine's fetch receives them: NEWEST FIRST, because the read is
         * `Sequence DESC`. `LoadDetailWindow` reverses them, so pass sequences descending.
         */
        function createWindowRows(
            sequences: number[],
            overrides: Record<string, unknown> = {}
        ): Array<Record<string, unknown>> {
            return sequences.map(seq => ({
                ID: `d-${seq}`,
                ConversationID: 'conv-1',
                Sequence: seq,
                AgentSessionID: null,
                Role: 'AI',
                UserID: null,
                ...overrides,
            }));
        }

        /** The two reads every successful window makes before peripherals: page, then probe. */
        function enqueuePageAndProbe(rows: Array<Record<string, unknown>>, hasMoreAbove: boolean) {
            runViewResultQueue.push({ Success: true, Results: rows });
            runViewResultQueue.push({
                Success: true,
                Results: hasMoreAbove ? [{ ID: 'older-row' }] : [],
            });
        }

        it('returns the newest page in chronological order with its Sequence bounds', async () => {
            // 10 of a notional 25 rows, newest-first as the DESC query returns them.
            enqueuePageAndProbe(createWindowRows([25, 24, 23, 22, 21, 20, 19, 18, 17, 16]), true);

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toHaveLength(10);
            // Reversed: the UI consumes oldest-to-newest.
            expect(result.Details.map(d => d.Sequence)).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
            expect(result.OldestSequence).toBe(16);
            expect(result.NewestSequence).toBe(25);
        });

        it('reports HasMoreAbove from a one-row probe below the oldest loaded Sequence', async () => {
            enqueuePageAndProbe(createWindowRows([20, 19, 18]), true);

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.HasMoreAbove).toBe(true);
            const probe = runViewParamsLog[1];
            expect(String(probe.ExtraFilter)).toContain('Sequence < 18');
            expect(probe.MaxRows).toBe(1);
            expect(probe.SkipTotalRowCount).toBe(true);
            // A probe must never pay for entity hydration.
            expect(probe.ResultType).toBe('simple');
        });

        it('reports HasMoreAbove false when the probe comes back empty', async () => {
            enqueuePageAndProbe(createWindowRows([3, 2, 1]), false);

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.HasMoreAbove).toBe(false);
        });

        it('seeks on Sequence — never on the primary key — for the latest window', async () => {
            enqueuePageAndProbe(createWindowRows([2, 1]), false);

            await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            const fetch = runViewParamsLog[0];
            expect(fetch.EntityName).toBe('MJ: Conversation Details');
            expect(fetch.ExtraFilter).toBe(`[ConversationID]='conv-1' AND [BranchID] IS NULL AND [ReplacedAt] IS NULL`);
            expect(fetch.OrderBy).toBe('Sequence DESC');
            expect(fetch.AfterKey).toBeUndefined();
        });

        it('treats BeforeSequence 0 as a real bound, not as "latest window"', async () => {
            // `Sequence` defaults to 0, so very old conversations can genuinely hold row 0.
            // The bound check must be `== null`, never falsy — `if (!before)` would turn a
            // request for "everything below row 0" into a request for the newest page.
            enqueuePageAndProbe(createWindowRows([]), false);

            await engine.LoadDetailWindow(
                { ConversationID: 'conv-1', BeforeSequence: 0 },
                contextUser
            );

            expect(String(runViewParamsLog[0].ExtraFilter)).toContain('Sequence < 0');
        });

        it('probes below Sequence 0 when the oldest loaded row is row 0', async () => {
            enqueuePageAndProbe(createWindowRows([2, 1, 0]), false);

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.OldestSequence).toBe(0);
            expect(String(runViewParamsLog[1].ExtraFilter)).toContain('Sequence < 0');
        });

        it('bounds an older page with Sequence < BeforeSequence', async () => {
            enqueuePageAndProbe(createWindowRows([15, 14, 13]), true);

            await engine.LoadDetailWindow(
                { ConversationID: 'conv-1', BeforeSequence: 16 },
                contextUser
            );

            expect(String(runViewParamsLog[0].ExtraFilter)).toContain('Sequence < 16');
        });

        it('honors RawOverread, and defaults it to three times the page size', async () => {
            enqueuePageAndProbe(createWindowRows([1]), false);
            await engine.LoadDetailWindow(
                { ConversationID: 'conv-1', RawOverread: 75 },
                contextUser
            );
            expect(runViewParamsLog[0].MaxRows).toBe(75);

            runViewParamsLog = [];
            enqueuePageAndProbe(createWindowRows([1]), false);
            await engine.LoadDetailWindow({ ConversationID: 'conv-1', PageSize: 10 }, contextUser);
            // Over-read exists because a page of N rows can collapse to ONE session card.
            expect(runViewParamsLog[0].MaxRows).toBe(30);
            expect(runViewParamsLog[0].SkipTotalRowCount).toBe(true);
        });

        it('returns an empty window and does not throw when the row read fails', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'boom' });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toEqual([]);
            expect(result.HasMoreAbove).toBe(false);
            expect(result.OldestSequence).toBeNull();
            expect(result.NewestSequence).toBeNull();
            expect(result.AgentRunsByDetailId.size).toBe(0);
            // The flag is the whole point: an empty window from a FAILED read must not be
            // mistaken for the start of the conversation by whoever holds the paging cursor.
            expect(result.Failed).toBe(true);
            expect(errorSpy).toHaveBeenCalled();
        });

        it('returns an empty window for a conversation with no rows', async () => {
            runViewResultQueue.push({ Success: true, Results: [] });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toEqual([]);
            expect(result.HasMoreAbove).toBe(false);
            // No probe, no peripheral batch — nothing to load peripherals FOR.
            expect(runViewsBatchLog).toHaveLength(0);
        });

        it('completes a realtime session the page landed part-way through', async () => {
            // Newest-first; the LAST entry becomes the oldest row after the reversal.
            runViewResultQueue.push({
                Success: true,
                Results: [
                    ...createWindowRows([20, 19]),
                    ...createWindowRows([18], { AgentSessionID: 'sess-a' }),
                ],
            });
            // The session's remaining rows, also newest-first.
            runViewResultQueue.push({
                Success: true,
                Results: createWindowRows([17, 16], { AgentSessionID: 'sess-a' }),
            });
            runViewResultQueue.push({ Success: true, Results: [] }); // probe

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            const expansion = runViewParamsLog[1];
            expect(String(expansion.ExtraFilter)).toContain(`AgentSessionID='sess-a'`);
            expect(String(expansion.ExtraFilter)).toContain('Sequence < 18');
            // Bounded so one pathological session cannot drag in the whole conversation.
            expect(expansion.MaxRows).toBe(200);
            expect(expansion.SkipTotalRowCount).toBe(true);

            expect(result.Details.map(d => d.Sequence)).toEqual([16, 17, 18, 19, 20]);
            expect(result.OldestSequence).toBe(16);
        });

        it('issues no expansion read when the oldest row is a normal message', async () => {
            enqueuePageAndProbe(createWindowRows([20, 19, 18]), false);

            await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            // Second call is the probe, not a session read.
            expect(String(runViewParamsLog[1].ExtraFilter)).not.toContain('AgentSessionID');
            expect(runViewParamsLog[1].MaxRows).toBe(1);
        });

        it('treats a whitespace-only session stamp as unstamped', async () => {
            enqueuePageAndProbe(
                [...createWindowRows([20]), ...createWindowRows([19], { AgentSessionID: '   ' })],
                false
            );

            await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(String(runViewParamsLog[1].ExtraFilter)).not.toContain('AgentSessionID');
        });

        it('loads peripherals in ONE batch scoped to the window ids, not a per-row loop', async () => {
            enqueuePageAndProbe(createWindowRows([2, 1]), false);

            await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(runViewsBatchLog).toHaveLength(1);
            const batch = runViewsBatchLog[0];
            expect(batch.map(p => p.EntityName)).toEqual([
                'MJ: AI Agent Runs',
                'MJ: Conversation Detail Ratings',
                'MJ: Conversation Detail Artifacts',
            ]);
            for (const params of batch) {
                expect(String(params.ExtraFilter)).toContain(
                    `ConversationDetailID IN ('d-1','d-2')`
                );
                expect(params.ResultType).toBe('simple');
                expect(Array.isArray(params.Fields) && params.Fields.length > 0).toBe(true);
            }
            // Mirrors GetConversationComplete — input artifacts are not rendered.
            expect(String(batch[2].ExtraFilter)).toContain(`Direction='Output'`);
            // Detail Artifacts explicit column list omits ArtifactVersion virtual FK join (eliminating cascading RLS).
            expect(batch[2].Fields).toEqual([
                'ID',
                'ConversationDetailID',
                'ArtifactVersionID',
                'Direction',
                '__mj_CreatedAt',
                '__mj_UpdatedAt',
            ]);
            // Agent Runs uses explicit narrow Fields + ResultType 'simple' to bypass heavy view joins/LOBs.
            expect(batch[0].Fields).toContain('AgentID');
            expect(batch[0].Fields).not.toContain('FinalStepOutput');
            expect(batch[0].Fields).not.toContain('Data');
        });

        it('omits MJ: Conversation Detail Ratings from peripheral RunViews when user lacks CanRead permission', async () => {
            enqueuePageAndProbe(createWindowRows([2, 1]), false);

            const originalProvider = engine.ProviderToUse;
            const restrictedProvider = {
                Entities: [
                    {
                        Name: 'MJ: Conversation Detail Ratings',
                        GetUserPermisions: () => ({ CanRead: false }),
                    },
                ],
            };
            Object.defineProperty(engine, 'ProviderToUse', {
                configurable: true,
                get: () => restrictedProvider,
            });

            try {
                const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

                expect(runViewsBatchLog).toHaveLength(1);
                const batch = runViewsBatchLog[0];
                expect(batch.map(p => p.EntityName)).toEqual([
                    'MJ: AI Agent Runs',
                    'MJ: Conversation Detail Artifacts',
                ]);
                expect(result.RatingsByDetailId.size).toBe(0);
            } finally {
                Object.defineProperty(engine, 'ProviderToUse', {
                    configurable: true,
                    get: () => originalProvider,
                });
            }
        });

        it('includes MJ: Conversation Detail Ratings in peripheral RunViews when user has CanRead permission', async () => {
            enqueuePageAndProbe(createWindowRows([1]), false);

            const originalProvider = engine.ProviderToUse;
            const permittedProvider = {
                Entities: [
                    {
                        Name: 'MJ: Conversation Detail Ratings',
                        GetUserPermisions: () => ({ CanRead: true }),
                    },
                ],
            };
            Object.defineProperty(engine, 'ProviderToUse', {
                configurable: true,
                get: () => permittedProvider,
            });

            try {
                await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

                expect(runViewsBatchLog).toHaveLength(1);
                const batch = runViewsBatchLog[0];
                expect(batch.map(p => p.EntityName)).toEqual([
                    'MJ: AI Agent Runs',
                    'MJ: Conversation Detail Ratings',
                    'MJ: Conversation Detail Artifacts',
                ]);
            } finally {
                Object.defineProperty(engine, 'ProviderToUse', {
                    configurable: true,
                    get: () => originalProvider,
                });
            }
        });

        it('rebuilds artifact cards from the junction, version, and artifact rows', async () => {
            enqueuePageAndProbe(createWindowRows([1]), false);
            // Peripheral batch: agent runs, ratings, then one artifact junction row.
            runViewResultQueue.push({ Success: true, Results: [] });
            runViewResultQueue.push({ Success: true, Results: [] });
            runViewResultQueue.push({
                Success: true,
                Results: [{
                    ID: 'j-1',
                    ConversationDetailID: 'd-1',
                    ArtifactVersionID: 'ver-1',
                    Direction: 'Output',
                }],
            });
            // Follow-up hops: the version, then its artifact.
            runViewResultQueue.push({
                Success: true,
                Results: [{
                    ID: 'ver-1',
                    ArtifactID: 'art-1',
                    VersionNumber: 3,
                    Name: 'v3',
                    Description: 'third pass',
                    __mj_CreatedAt: new Date('2026-01-02'),
                }],
            });
            runViewResultQueue.push({
                Success: true,
                Results: [{
                    ID: 'art-1',
                    Name: 'Sales Report',
                    Type: 'Report',
                    Description: 'Q1 numbers',
                    Visibility: 'Public',
                }],
            });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            const artifacts = result.ArtifactsByDetailId.get('d-1');
            expect(artifacts).toHaveLength(1);
            expect(artifacts?.[0].ArtifactName).toBe('Sales Report');
            expect(artifacts?.[0].ArtifactType).toBe('Report');
            expect(artifacts?.[0].VersionNumber).toBe(3);
            expect(artifacts?.[0].Visibility).toBe('Public');

            // Verify version + artifact follow-ups request explicit narrow Fields (excluding Content LOB)
            const versionRead = runViewParamsLog.find(p => p.EntityName === 'MJ: Artifact Versions');
            const artifactRead = runViewParamsLog.find(p => p.EntityName === 'MJ: Artifacts');
            expect(versionRead?.ResultType).toBe('simple');
            expect(versionRead?.Fields).toEqual(['ID', 'ArtifactID', 'VersionNumber', 'Name', 'Description', '__mj_CreatedAt']);
            expect(artifactRead?.ResultType).toBe('simple');
            expect(artifactRead?.Fields).toEqual(['ID', 'Name', 'Type', 'Description', 'Visibility']);
        });

        it('drops an artifact whose version or artifact row is missing (INNER JOIN parity)', async () => {
            enqueuePageAndProbe(createWindowRows([1]), false);
            runViewResultQueue.push({ Success: true, Results: [] });
            runViewResultQueue.push({ Success: true, Results: [] });
            runViewResultQueue.push({
                Success: true,
                Results: [{
                    ID: 'j-1',
                    ConversationDetailID: 'd-1',
                    ArtifactVersionID: 'ver-missing',
                    Direction: 'Output',
                }],
            });
            runViewResultQueue.push({ Success: true, Results: [] }); // version not found

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.ArtifactsByDetailId.size).toBe(0);
        });

        it('keys agent runs by their conversation detail', async () => {
            enqueuePageAndProbe(createWindowRows([2, 1]), false);
            runViewResultQueue.push({
                Success: true,
                Results: [createMockAgentRun({ ID: 'run-1', ConversationDetailID: 'd-2' })],
            });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.AgentRunsByDetailId.get('d-2')).toBeDefined();
            expect(result.AgentRunsByDetailId.has('d-1')).toBe(false);
        });

        it('does NOT populate the full-history detail cache', async () => {
            // The invariant that protects agents: _detailCache is keyed by conversation id
            // alone and GetAgentContextWindow reads it as COMPLETE history. A window written
            // there would silently drop everything before the summary boundary.
            enqueuePageAndProbe(createWindowRows([25, 24, 23]), true);

            await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(engine.GetCachedDetails('conv-1')).toBeUndefined();
            expect(engine.HasCachedDetails('conv-1')).toBe(false);
        });

        it('distinguishes an empty conversation from a failed read', async () => {
            // Same rows (none), same HasMoreAbove (false) — `Failed` is the ONLY thing that
            // separates "there is nothing here" from "we could not find out".
            runViewResultQueue.push({ Success: true, Results: [] });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toEqual([]);
            expect(result.HasMoreAbove).toBe(false);
            expect(result.Failed).toBe(false);
        });

        it('flags a failed older-rows probe while still returning the rows it read', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            // The page read succeeds; only the probe fails. Its `false` is indistinguishable
            // from a real "nothing older", so the rows are kept and the window is flagged.
            runViewResultQueue.push({ Success: true, Results: createWindowRows([20, 19, 18]) });
            runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'probe boom' });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toHaveLength(3);
            expect(result.HasMoreAbove).toBe(false);
            expect(result.Failed).toBe(true);
            expect(errorSpy).toHaveBeenCalled();
        });

        it('does not flag a window whose PERIPHERALS failed — the transcript still renders', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            enqueuePageAndProbe(createWindowRows([20, 19, 18]), true);
            // Peripheral reads already degrade to empty maps by design. Flagging them would
            // make the caller refuse a window it can perfectly well display.
            runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'runs boom' });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1' }, contextUser);

            expect(result.Details).toHaveLength(3);
            expect(result.Failed).toBe(false);
            errorSpy.mockRestore();
        });

        it('filters every window query to the branch path', async () => {
            runViewResultQueue.push({ Success: true, Results: [
                { ID: 'B', ConversationID: 'conv-1', ParentBranchID: null, ForkFromSequence: 2, Name: null },
            ] });
            await engine.LoadDetailWindow({ ConversationID: 'conv-1', BranchID: 'B', PageSize: 5 }, contextUser);
            const expected = `[ConversationID]='conv-1' AND ([BranchID]='B' OR ([BranchID] IS NULL AND [Sequence] <= 2))`;
            const detailQueries = runViewParamsLog.filter(p => p.EntityName === 'MJ: Conversation Details');
            expect(detailQueries.length).toBeGreaterThan(0);
            for (const q of detailQueries) {
                expect(String(q.ExtraFilter)).toContain(expected);
            }
        });

        it('filters the session expansion and the older-rows probe to the branch path', async () => {
            runViewResultQueue.push({ Success: true, Results: [
                { ID: 'B', ConversationID: 'conv-1', ParentBranchID: null, ForkFromSequence: 2, Name: null },
            ] });
            // The oldest row is session-stamped, so the page read, the expansion and the probe all run.
            runViewResultQueue.push({
                Success: true,
                Results: [...createWindowRows([5, 4]), ...createWindowRows([3], { AgentSessionID: 'sess-a' })],
            });
            runViewResultQueue.push({ Success: true, Results: createWindowRows([2], { AgentSessionID: 'sess-a' }) });
            runViewResultQueue.push({ Success: true, Results: [] }); // probe

            await engine.LoadDetailWindow({ ConversationID: 'conv-1', BranchID: 'B', PageSize: 5 }, contextUser);

            const expected = `[ConversationID]='conv-1' AND ([BranchID]='B' OR ([BranchID] IS NULL AND [Sequence] <= 2))`;
            const detailQueries = runViewParamsLog.filter(p => p.EntityName === 'MJ: Conversation Details');
            // Page (PageSize x 3), session expansion, then the one-row probe.
            expect(detailQueries.map(q => q.MaxRows)).toEqual([15, 200, 1]);
            for (const q of detailQueries) {
                expect(String(q.ExtraFilter)).toContain(expected);
                expect(String(q.ExtraFilter)).toContain('[ReplacedAt] IS NULL');
            }
        });

        it('returns a Failed window, with no detail query, when the branch read fails', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            runViewResultQueue.push({ Success: false, Results: [], ErrorMessage: 'boom' });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1', BranchID: 'B' }, contextUser);

            expect(result.Failed).toBe(true);
            expect(result.Details).toEqual([]);
            expect(runViewParamsLog[0].EntityName).toBe('MJ: Conversation Branches');
            expect(runViewParamsLog.filter(p => p.EntityName === 'MJ: Conversation Details')).toHaveLength(0);
            expect(errorSpy).toHaveBeenCalled();
            errorSpy.mockRestore();
        });

        it('returns a Failed window, never the trunk, when the branch is not found', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            runViewResultQueue.push({ Success: true, Results: [] });

            const result = await engine.LoadDetailWindow({ ConversationID: 'conv-1', BranchID: 'B' }, contextUser);

            expect(result.Failed).toBe(true);
            expect(result.Details).toEqual([]);
            expect(runViewParamsLog.filter(p => p.EntityName === 'MJ: Conversation Details')).toHaveLength(0);
            expect(errorSpy).toHaveBeenCalled();
            errorSpy.mockRestore();
        });
    });

    // ======================================================================
    // sortConversations with string dates (poisoned cache)
    // ======================================================================

    /**
     * `ConversationEngine` is a `BaseEngine` subclass, so `_conversations` is an engine-cached
     * array — the same class of array a cross-server cache event can replace with plain JSON
     * objects whose `__mj_UpdatedAt` is a raw ISO string. Pre-fix this comparator called
     * `.getTime()` on it directly, which throws in exactly that state.
     *
     * `BaseEngine.OnExternalCacheChange` no longer produces that state, so this is defence in
     * depth rather than the live crash path — but the comparator is the one remaining unguarded
     * date sort over an engine cache, so it gets the same guarantee as the agent-context sorts.
     */
    describe('sortConversations tolerates string dates', () => {
        const OLDER = '2026-08-01T00:00:00.000Z';
        const NEWER = '2026-08-02T00:00:00.000Z';

        type SortAccess = {
            sortConversations(conversations: Array<Record<string, unknown>>): Array<Record<string, unknown>>;
        };

        function sort(rows: Array<Record<string, unknown>>): string[] {
            const sorted = (engine as unknown as SortAccess).sortConversations(rows);
            return sorted.map((c) => c.ID as string);
        }

        it('sorts newest-first on string dates instead of throwing', () => {
            expect(sort([
                { ID: 'old', IsPinned: false, __mj_UpdatedAt: OLDER },
                { ID: 'new', IsPinned: false, __mj_UpdatedAt: NEWER },
            ])).toEqual(['new', 'old']);
        });

        it('still puts pinned conversations first', () => {
            expect(sort([
                { ID: 'unpinned-new', IsPinned: false, __mj_UpdatedAt: NEWER },
                { ID: 'pinned-old', IsPinned: true, __mj_UpdatedAt: OLDER },
            ])).toEqual(['pinned-old', 'unpinned-new']);
        });

        it('handles a mixed array of real Date and string dates', () => {
            expect(sort([
                { ID: 'string-old', IsPinned: false, __mj_UpdatedAt: OLDER },
                { ID: 'date-new', IsPinned: false, __mj_UpdatedAt: new Date(NEWER) },
            ])).toEqual(['date-new', 'string-old']);
        });

        it('treats missing and unparseable dates as epoch 0 rather than NaN', () => {
            expect(sort([
                { ID: 'garbage', IsPinned: false, __mj_UpdatedAt: 'not-a-date' },
                { ID: 'dated', IsPinned: false, __mj_UpdatedAt: OLDER },
                { ID: 'missing', IsPinned: false, __mj_UpdatedAt: null },
            ])).toEqual(['dated', 'garbage', 'missing']);
        });

        it('does not mutate the caller\'s array', () => {
            const input = [
                { ID: 'old', IsPinned: false, __mj_UpdatedAt: OLDER },
                { ID: 'new', IsPinned: false, __mj_UpdatedAt: NEWER },
            ];
            (engine as unknown as SortAccess).sortConversations(input);
            expect(input.map((c) => c.ID)).toEqual(['old', 'new']);
        });
    });

    describe('SaveConversation optimistic emission (NG0100 prevention)', () => {
        it('emits Conversations$ synchronously when mutating the cached entity before Save() resolves', async () => {
            let resolveSave!: (ok: boolean) => void;
            const conv = createMockConversation({ ID: 'c1', Name: 'New Conversation' });
            (conv as Record<string, unknown>)['Save'] = vi.fn().mockImplementation(
                () => new Promise<boolean>((resolve) => { resolveSave = resolve; }),
            );
            runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [conv] });
            await engine.LoadConversations('env-1', contextUser);

            const namesSeenOnEmit: string[] = [];
            const sub = engine.Conversations$.subscribe((list) => {
                if (list[0]) namesSeenOnEmit.push(list[0].Name ?? '');
            });
            namesSeenOnEmit.length = 0; // ignore BehaviorSubject initial replay

            const savePromise = engine.SaveConversation('c1', { Name: 'Renamed Title' }, contextUser);
            // Synchronously (before await savePromise resolves), Conversations$ must have emitted the new Name
            expect(namesSeenOnEmit).toEqual(['Renamed Title']);

            resolveSave(true);
            await savePromise;
            sub.unsubscribe();
        });
    });

    describe('ShouldReplaceDetailAgentRun (primary orchestrating run vs continuation synthesis run)', () => {
        const primaryRun = {
            ID: '05FCC2C8-6D72-416D-A774-0C7F15F4CA6E',
            ParentRunID: null,
            ContinuationDepth: 0,
            __mj_CreatedAt: '2026-10-19T14:00:00.000Z',
        };
        const continuationRun = {
            ID: '858AB1A5-20AD-425A-896E-58D34494FCF3',
            ParentRunID: null,
            ContinuationDepth: 1,
            __mj_CreatedAt: '2026-10-19T14:06:00.000Z',
        };
        const childSubAgentRun = {
            ID: '11111111-2222-3333-4444-555555555555',
            ParentRunID: '05FCC2C8-6D72-416D-A774-0C7F15F4CA6E',
            ContinuationDepth: 0,
            __mj_CreatedAt: '2026-10-19T14:03:00.000Z',
        };

        it('keeps the primary orchestrating run (ContinuationDepth=0) over a newer post-workflow continuation synthesis run (ContinuationDepth=1)', () => {
            expect(ShouldReplaceDetailAgentRun(primaryRun, continuationRun)).toBe(false);
        });

        it('replaces a continuation synthesis run (ContinuationDepth=1) when the primary orchestrating run (ContinuationDepth=0) is evaluated', () => {
            expect(ShouldReplaceDetailAgentRun(continuationRun, primaryRun)).toBe(true);
        });

        it('keeps a root run (ParentRunID=null) over a child sub-agent run (ParentRunID!=null)', () => {
            expect(ShouldReplaceDetailAgentRun(continuationRun, childSubAgentRun)).toBe(false);
            expect(ShouldReplaceDetailAgentRun(childSubAgentRun, continuationRun)).toBe(true);
        });

        it('prefers the newer root primary run when a user retries a message (both ContinuationDepth=0)', () => {
            const retriedPrimaryRun = {
                ID: '99999999-8888-7777-6666-555555555555',
                ParentRunID: null,
                ContinuationDepth: 0,
                __mj_CreatedAt: '2026-10-19T14:10:00.000Z',
            };
            expect(ShouldReplaceDetailAgentRun(primaryRun, retriedPrimaryRun)).toBe(true);
            expect(ShouldReplaceDetailAgentRun(retriedPrimaryRun, primaryRun)).toBe(false);
        });
    });

    describe('Shared folder automatic conversation sharing (View-only)', () => {
        /** `AdditionalData` of a conversation whose owner turned on folder inheritance (it is off by default). */
        const INHERITS = '{"inheritFolderAccess":true}';

        function createSharedOrPersonalProject(overrides: Record<string, unknown> = {}) {
            return {
                ID: overrides['ID'] ?? 'proj-shared-1',
                Name: overrides['Name'] ?? 'Team Shared Folder',
                EnvironmentID: overrides['EnvironmentID'] ?? 'env-1',
                ParentID: overrides['ParentID'] ?? null,
                OwnerUserID: overrides['OwnerUserID'] ?? null,
                IsArchived: overrides['IsArchived'] ?? false,
                Save: vi.fn().mockResolvedValue(true),
                Delete: vi.fn().mockResolvedValue(true),
                GetAll: vi.fn().mockReturnValue({}),
                LatestResult: { Success: true, CompleteMessage: '' },
                ...overrides,
            };
        }

        it('includes shared folder IDs in GetVisibleConversationsFilter and excludes personal folders', async () => {
            runViewResultQueue.push({
                Success: true,
                Results: [
                    createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null }),
                    createSharedOrPersonalProject({ ID: 'proj-personal-1', OwnerUserID: 'user-1' }),
                    createSharedOrPersonalProject({ ID: 'proj-archived', OwnerUserID: null, IsArchived: true }),
                ],
            });
            await engine.LoadProjects('env-1', contextUser);

            const filter = await engine.GetVisibleConversationsFilter('env-1', contextUser);
            expect(filter).toBe(
                `EnvironmentID='env-1' AND (UserID='user-1' OR (ParentID IS NULL AND ProjectID IN ('proj-shared-1') AND (AdditionalData LIKE '%"inheritFolderAccess":true%' OR AdditionalData LIKE '%"inheritFolderAccess": true%'))) AND (IsArchived IS NULL OR IsArchived=0) AND ApplicationScope IN ('Global', 'Both') AND AnchorType IS NULL AND LinkedEntityID IS NULL AND (TypeID IS NULL OR TypeID <> '09E7A069-DB29-4329-BB29-4DF8CB998D94')`
            );
        });

        it('automatically loads conversations in shared folders and marks non-owned ones as View-only', async () => {
            const ownConvoInSharedFolder = createMockConversation({
                ID: 'c-own',
                UserID: 'user-1',
                ProjectID: 'proj-shared-1',
            });
            const colleagueConvoInSharedFolder = createMockConversation({
                ID: 'c-colleague',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-shared-1',
                AdditionalData: INHERITS,
            });

            // LoadProjects discovers a shared folder (OwnerUserID: null)
            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null })],
            });
            // A single query reads MJ: Conversations including OR (ProjectID IN ('proj-shared-1') AND ...)
            runViewResultQueue.push({
                Success: true,
                Results: [ownConvoInSharedFolder, colleagueConvoInSharedFolder],
            });
            // Resolve grantor email from MJ: Users
            runViewResultQueue.push({
                Success: true,
                Results: [{ ID: 'user-2', Email: 'colleague@example.com' }],
            });

            await engine.LoadConversations('env-1', contextUser, true);

            expect(engine.Conversations).toHaveLength(2);

            expect(runViewParamsLog.filter(p => p['EntityName'] === 'MJ: Conversations')).toHaveLength(1);
            const updatedConvoQuery = runViewParamsLog
                .filter((p) => p['EntityName'] === 'MJ: Conversations')
                .at(-1)!;
            expect(String(updatedConvoQuery['ExtraFilter'])).toContain(
                `OR (ParentID IS NULL AND ProjectID IN ('proj-shared-1') AND ${INHERIT_FOLDER_ACCESS_SQL_CLAUSE})`
            );

            // Colleague's conversation in the shared folder gets View-only access automatically
            const sharedInfo = engine.GetSharedByInfo('c-colleague');
            expect(sharedInfo).toEqual({
                UserID: 'user-2',
                Name: 'Colleague Two',
                Email: 'colleague@example.com',
                Level: 'View',
            });
            expect(engine.CanEditConversation(colleagueConvoInSharedFolder as never, 'user-1')).toBe(false);
            expect(engine.CanShareConversation(colleagueConvoInSharedFolder as never, 'user-1')).toBe(false);

            // Current user's own conversation in the shared folder stays editable and owned
            expect(engine.GetSharedByInfo('c-own')).toBeNull();
            expect(engine.CanEditConversation(ownConvoInSharedFolder as never, 'user-1')).toBe(true);
            expect(engine.CanShareConversation(ownConvoInSharedFolder as never, 'user-1')).toBe(true);
        });

        it('preserves explicit Edit or Owner resource permission grants on conversations inside a shared folder', async () => {
            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null })],
            });
            await engine.LoadProjects('env-1', contextUser);

            vi.mocked(ResourcePermissionEngine.Instance.GetUserAvailableResources).mockReturnValueOnce([
                {
                    ResourceRecordID: 'c-colleague',
                    SharedByUserID: 'user-2',
                    SharedByUser: 'Colleague Two',
                    PermissionLevel: 'Edit',
                },
            ] as unknown as ReturnType<typeof ResourcePermissionEngine.Instance.GetUserAvailableResources>);

            const colleagueConvo = createMockConversation({
                ID: 'c-colleague',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-shared-1',
                AdditionalData: INHERITS,
            });
            runViewResultQueue.push({ Success: true, Results: [colleagueConvo] });
            runViewResultQueue.push({
                Success: true,
                Results: [{ ID: 'user-2', Email: 'colleague@example.com' }],
            });

            await engine.LoadConversations('env-1', contextUser);

            expect(engine.GetSharedByInfo('c-colleague')?.Level).toBe('Edit');
            expect(engine.CanEditConversation(colleagueConvo as never, 'user-1')).toBe(true);
        });

        it('drops another user\'s folder-shared conversation when it is moved out of the shared folder', async () => {
            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null })],
            });
            await engine.LoadProjects('env-1', contextUser);

            const colleagueConvo = createMockConversation({
                ID: 'c-colleague',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-shared-1',
                AdditionalData: INHERITS,
            });
            runViewResultQueue.push({ Success: true, Results: [colleagueConvo] });
            runViewResultQueue.push({ Success: true, Results: [] });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);
            expect(engine.GetSharedByInfo('c-colleague')?.Level).toBe('View');

            // Remote event: colleague moves their conversation out of the shared folder (ProjectID -> null)
            await (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                entityName: 'MJ: Conversations',
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'c-colleague' }]),
                    recordData: JSON.stringify({
                        ID: 'c-colleague',
                        UserID: 'user-2',
                        ProjectID: null,
                        AdditionalData: INHERITS,
                        EnvironmentID: 'env-1',
                        IsArchived: false,
                    }),
                },
            });

            expect(engine.Conversations).toHaveLength(0);
            expect(engine.GetSharedByInfo('c-colleague')).toBeNull();
        });

        it('keeps another user\'s folder-shared conversation when a save leaves it in the shared folder', async () => {
            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null })],
            });
            await engine.LoadProjects('env-1', contextUser);

            const colleagueConvo = createMockConversation({
                ID: 'c-colleague',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-shared-1',
                AdditionalData: INHERITS,
            });
            runViewResultQueue.push({ Success: true, Results: [colleagueConvo] });
            runViewResultQueue.push({ Success: true, Results: [] });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            // Remote event: colleague renames the conversation; it stays in the shared folder
            await (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                entityName: 'MJ: Conversations',
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'c-colleague' }]),
                    recordData: JSON.stringify({
                        ID: 'c-colleague',
                        Name: 'Renamed by colleague',
                        UserID: 'user-2',
                        ProjectID: 'proj-shared-1',
                        AdditionalData: INHERITS,
                        EnvironmentID: 'env-1',
                        IsArchived: false,
                    }),
                },
            });

            expect(engine.Conversations.map((c) => c.ID)).toEqual(['c-colleague']);
            expect(engine.GetSharedByInfo('c-colleague')?.Level).toBe('View');
        });

        it('drops another user\'s folder-shared conversation when its owner turns inheritance off', async () => {
            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-shared-1', OwnerUserID: null })],
            });
            await engine.LoadProjects('env-1', contextUser);

            const colleagueConvo = createMockConversation({
                ID: 'c-colleague',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-shared-1',
                AdditionalData: INHERITS,
            });
            runViewResultQueue.push({ Success: true, Results: [colleagueConvo] });
            runViewResultQueue.push({ Success: true, Results: [] });

            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(1);

            // Remote event: the owner turns inheritance off; the conversation stays in the shared folder
            await (engine as unknown as {
                HandleIndividualBaseEntityEvent(e: Record<string, unknown>): Promise<boolean>;
            }).HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                entityName: 'MJ: Conversations',
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'c-colleague' }]),
                    recordData: JSON.stringify({
                        ID: 'c-colleague',
                        UserID: 'user-2',
                        ProjectID: 'proj-shared-1',
                        AdditionalData: null,
                        EnvironmentID: 'env-1',
                        IsArchived: false,
                    }),
                },
            });

            expect(engine.Conversations).toHaveLength(0);
            expect(engine.GetSharedByInfo('c-colleague')).toBeNull();
        });

        describe('folders shared through a User or a Role grant', () => {
            /** user-1, holding role-1, as LoadProjects/LoadConversations see them. */
            const viewerWithRole = () => {
                const viewer = new UserInfo();
                viewer.ID = 'user-1';
                (viewer as unknown as { UserRoles: unknown[] }).UserRoles = [{ RoleID: 'role-1' }];
                return viewer;
            };
            const grant = (projectId: string, overrides: Record<string, unknown>) => ({
                ResourceTypeID: PROJECTS_RESOURCE_TYPE_ID,
                ResourceRecordID: projectId,
                Status: 'Approved',
                UserID: null,
                RoleID: null,
                PermissionLevel: 'View',
                SharedByUserID: null,
                SharedByUser: null,
                ...overrides,
            });
            const engineHandlers = () =>
                engine as unknown as {
                    handleProjectEntityEvent(e: Record<string, unknown>, action: string, d: Record<string, unknown> | null): boolean;
                    handleConversationEntityEvent(e: Record<string, unknown>, action: string, d: Record<string, unknown> | null): boolean;
                };

            it('keeps both folders, and their conversations, when another user saves them', async () => {
                (ResourcePermissionEngine.Instance as unknown as { Permissions: unknown[] }).Permissions = [
                    grant('proj-user', { Type: 'User', UserID: 'user-1' }),
                    grant('proj-role', { Type: 'Role', RoleID: 'role-1' }),
                ];
                const viewer = viewerWithRole();
                runViewResultQueue.push({
                    Success: true,
                    Results: [
                        createSharedOrPersonalProject({ ID: 'proj-user', OwnerUserID: 'user-2' }),
                        createSharedOrPersonalProject({ ID: 'proj-role', OwnerUserID: 'user-3' }),
                    ],
                });
                await engine.LoadProjects('env-1', viewer);
                runViewResultQueue.push({
                    Success: true,
                    Results: [
                        createMockConversation({ ID: 'c-user', UserID: 'user-2', ProjectID: 'proj-user', AdditionalData: INHERITS }),
                        createMockConversation({ ID: 'c-role', UserID: 'user-3', ProjectID: 'proj-role', AdditionalData: INHERITS }),
                    ],
                });
                runViewResultQueue.push({ Success: true, Results: [] });
                await engine.LoadConversations('env-1', viewer);
                expect(engine.Conversations).toHaveLength(2);

                // The owners rename their folders; each event re-checks whether this viewer still sees the folder.
                for (const [id, owner] of [['proj-user', 'user-2'], ['proj-role', 'user-3']]) {
                    const row = { ID: id, Name: 'Renamed', EnvironmentID: 'env-1', OwnerUserID: owner, IsArchived: false };
                    engineHandlers().handleProjectEntityEvent({ baseEntity: null, payload: { recordData: JSON.stringify(row) } }, 'save', row);
                }

                expect(engine.Projects.map((p) => p.ID).sort()).toEqual(['proj-role', 'proj-user']);
                expect(engine.Conversations.map((c) => c.ID).sort()).toEqual(['c-role', 'c-user']);
            });

            it('gives a conversation that arrives by event the Role grant\'s level, not View', async () => {
                (ResourcePermissionEngine.Instance as unknown as { Permissions: unknown[] }).Permissions = [
                    grant('proj-role', { Type: 'Role', RoleID: 'role-1', PermissionLevel: 'Edit' }),
                ];
                const viewer = viewerWithRole();
                runViewResultQueue.push({
                    Success: true,
                    Results: [createSharedOrPersonalProject({ ID: 'proj-role', OwnerUserID: 'user-3' })],
                });
                await engine.LoadProjects('env-1', viewer);
                runViewResultQueue.push({ Success: true, Results: [] });
                await engine.LoadConversations('env-1', viewer);

                const row = { ID: 'c-new', UserID: 'user-3', ProjectID: 'proj-role', AdditionalData: INHERITS, EnvironmentID: 'env-1', IsArchived: false };
                const conversation = createMockConversation(row);
                engineHandlers().handleConversationEntityEvent({ baseEntity: conversation }, 'save', row);

                expect(engine.GetSharedByInfo('c-new')?.Level).toBe('Edit');
            });

            it('skips inserting AGENT_CHANNEL conversations in handleConversationEntityEvent even if ApplicationScope is Global', async () => {
                runViewResultQueue.push(DEFAULT_RV_RESULT, { Success: true, Results: [] });
                await engine.LoadConversations('env-1', contextUser, true);
                expect(engine.Conversations).toHaveLength(0);

                const channelRow = {
                    ID: 'chan-agent-1',
                    UserID: 'user-1',
                    TypeID: '09e7a069-db29-4329-bb29-4df8cb998d94',
                    ApplicationScope: 'Global',
                    EnvironmentID: 'env-1',
                    IsArchived: false,
                };
                const channelConvo = createMockConversation(channelRow);
                engineHandlers().handleConversationEntityEvent({ baseEntity: channelConvo }, 'save', channelRow);

                expect(engine.Conversations).toHaveLength(0);
            });

            it('answers with the Role grant\'s level when no contextUser is passed after a load', async () => {
                (ResourcePermissionEngine.Instance as unknown as { Permissions: unknown[] }).Permissions = [
                    grant('proj-role', { Type: 'Role', RoleID: 'role-1', PermissionLevel: 'Edit' }),
                ];
                runViewResultQueue.push({
                    Success: true,
                    Results: [createSharedOrPersonalProject({ ID: 'proj-role', OwnerUserID: 'user-3' })],
                });
                await engine.LoadProjects('env-1', viewerWithRole());

                expect(engine.GetEffectiveProjectPermission('proj-role')?.Level).toBe('Edit');
            });
        });

        it('classifies folders into Private, Shared (ACL), and Public tiers from each folder\'s own grants, as the server does', async () => {
            const privateProject = createSharedOrPersonalProject({ ID: 'proj-priv', OwnerUserID: 'user-1' });
            const sharedProject = createSharedOrPersonalProject({ ID: 'proj-acl', OwnerUserID: 'user-2' });
            const childSubfolder = createSharedOrPersonalProject({
                ID: 'proj-sub',
                OwnerUserID: 'user-2',
                ParentID: 'proj-acl',
            });
            const publicProject = createSharedOrPersonalProject({ ID: 'proj-pub', OwnerUserID: null });

            (ResourcePermissionEngine.Instance as unknown as { Permissions: unknown[] }).Permissions = [
                {
                    ResourceTypeID: PROJECTS_RESOURCE_TYPE_ID,
                    ResourceRecordID: 'proj-acl',
                    Status: 'Approved',
                    Type: 'User',
                    UserID: 'user-1',
                    RoleID: null,
                    PermissionLevel: 'Edit',
                    SharedByUserID: 'user-2',
                    SharedByUser: 'Colleague Two',
                },
            ];

            runViewResultQueue.push({
                Success: true,
                Results: [privateProject, sharedProject, childSubfolder, publicProject],
            });
            await engine.LoadProjects('env-1', contextUser);

            // LoadProjects query includes shared project IDs from ResourcePermissionEngine
            const projectQuery = runViewParamsLog.find((p) => p['EntityName'] === 'MJ: Projects')!;
            expect(String(projectQuery['ExtraFilter'])).toContain("OR ID IN ('proj-acl')");

            expect(engine.GetProjectVisibilityTier(privateProject as never)).toBe('Private');
            expect(engine.GetProjectVisibilityTier(sharedProject as never)).toBe('Shared');
            expect(engine.GetProjectVisibilityTier(publicProject as never)).toBe('Public');

            // The grant on 'proj-acl' gives Edit there...
            expect(engine.GetEffectiveProjectPermission('proj-acl', contextUser)).toEqual({
                Level: 'Edit',
                SharedByUserID: 'user-2',
                SharedByUser: 'Colleague Two',
            });
            // ...but not on its subfolder: the server's read filter and write check see each folder's own
            // grants only, so the subfolder is Private and carries only the View any visible folder gives.
            expect(engine.GetProjectVisibilityTier(childSubfolder as never)).toBe('Private');
            expect(engine.GetEffectiveProjectPermission('proj-sub', contextUser)?.Level).toBe('View');

            // A conversation directly in the Shared folder inherits its Edit access: it can be pinned,
            // but only its owner can move it or change its folder inheritance.
            const colleagueConvoInSharedFolder = createMockConversation({
                ID: 'c-acl',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-acl',
                AdditionalData: INHERITS,
            });
            runViewResultQueue.push({ Success: true, Results: [colleagueConvoInSharedFolder] });
            runViewResultQueue.push({
                Success: true,
                Results: [{ ID: 'user-2', Email: 'colleague@example.com' }],
            });

            await engine.LoadConversations('env-1', contextUser);

            expect(engine.GetSharedByInfo('c-acl')?.Level).toBe('Edit');
            expect(engine.CanEditConversation(colleagueConvoInSharedFolder as never, 'user-1')).toBe(true);
            expect(engine.CanMoveConversation(colleagueConvoInSharedFolder as never, 'user-1')).toBe(false);
            expect(engine.CanMoveConversation(colleagueConvoInSharedFolder as never, 'user-2')).toBe(true);
        });

        it('keeps a conversation in a Shared or Public folder private unless its owner turns on InheritFolderAccess', async () => {
            expect(IsInheritingFolderAccess({ AdditionalData: null })).toBe(false);
            expect(IsInheritingFolderAccess({ AdditionalData: '{"x":1}' })).toBe(false);
            expect(IsInheritingFolderAccess({ AdditionalData: '{"inheritFolderAccess":false}' })).toBe(false);
            expect(IsInheritingFolderAccess({ AdditionalData: '{"x":{"inheritFolderAccess":true}}' })).toBe(false);
            expect(IsInheritingFolderAccess({ AdditionalData: INHERITS })).toBe(true);
            expect(IsInheritingFolderAccess({ AdditionalData: '{"inheritFolderAccess": true}' })).toBe(true);
            expect(IsInheritingFolderAccess({ AdditionalData: '{"inheritFolderAccess": true, broken' })).toBe(true);

            // The SQL clause the conversation list and search filter on is pinned to the exact opt-in predicate
            // and agrees with the parser on both spellings.
            expect(INHERIT_FOLDER_ACCESS_SQL_CLAUSE).toBe(
                `(AdditionalData LIKE '%"inheritFolderAccess":true%' OR AdditionalData LIKE '%"inheritFolderAccess": true%')`
            );
            const likePatterns = [...INHERIT_FOLDER_ACCESS_SQL_CLAUSE.matchAll(/LIKE '%([^%']+)%'/g)].map((m) => m[1]);
            expect(likePatterns).toHaveLength(2);
            const clauseInherits = (data: string) => likePatterns.some((pattern) => data.includes(pattern));
            for (const data of [INHERITS, '{"x":1,"inheritFolderAccess": true}', '{"inheritFolderAccess":false}', '{"x":1}']) {
                expect(clauseInherits(data)).toBe(IsInheritingFolderAccess({ AdditionalData: data }));
            }

            const enabledJson = BuildUpdatedAdditionalDataForFolderInheritance('{"customKey":1}', true);
            expect(JSON.parse(enabledJson!)).toEqual({ customKey: 1, inheritFolderAccess: true });
            const disabledJson = BuildUpdatedAdditionalDataForFolderInheritance(enabledJson, false);
            expect(JSON.parse(disabledJson!)).toEqual({ customKey: 1 });
            expect(BuildUpdatedAdditionalDataForFolderInheritance(INHERITS, false)).toBeNull();

            runViewResultQueue.push({
                Success: true,
                Results: [createSharedOrPersonalProject({ ID: 'proj-pub', OwnerUserID: null })],
            });
            await engine.LoadProjects('env-1', contextUser);

            const notInheriting = createMockConversation({
                ID: 'c-private',
                UserID: 'user-2',
                User: 'Colleague Two',
                ProjectID: 'proj-pub',
                AdditionalData: null,
            });
            runViewResultQueue.push({ Success: true, Results: [notInheriting] });

            await engine.LoadConversations('env-1', contextUser);

            // Without the opt-in, a folder's audience gets no access, and the list drops the row.
            expect(engine.Conversations).toHaveLength(0);
            expect(engine.GetSharedByInfo('c-private')).toBeNull();
            expect(engine.CanEditConversation(notInheriting as never, 'user-1')).toBe(false);
        });
    });

    describe('Concurrency and entity-event safety invariants', () => {
        afterEach(() => {
            runQueryHook.before = undefined;
        });

        it('does not drop remote-invalidate events while a local self-mutation is in flight', async () => {
            let resolveSave!: (value: boolean) => void;
            const conv1 = createMockConversation({
                ID: 'c-1',
                Name: 'Conv 1',
                UserID: 'user-1',
                Save: vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSave = r; })),
            });
            const conv2 = createMockConversation({
                ID: 'c-2',
                Name: 'Conv 2',
                UserID: 'user-1',
            });

            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [conv1, conv2],
            });
            await engine.LoadConversations('env-1', contextUser);
            expect(engine.Conversations).toHaveLength(2);

            const savePromise = engine.SaveConversation('c-1', { Name: 'Renamed' }, contextUser);

            const dispatcher = engine as unknown as {
                HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
            };
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: Conversations',
                payload: {
                    action: 'delete',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'c-2' }]),
                },
            });

            expect(engine.GetConversation('c-2')).toBeUndefined();

            resolveSave(true);
            await savePromise;
        });

        it('keeps local self-mutation guard active across overlapping mutations until all finish', async () => {
            let resolveSave1!: (v: boolean) => void;
            let resolveSave2!: (v: boolean) => void;
            const conv1 = createMockConversation({
                ID: 'c-ov-1',
                UserID: 'user-1',
                Save: vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSave1 = r; })),
            });
            const conv2 = createMockConversation({
                ID: 'c-ov-2',
                UserID: 'user-1',
                Save: vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSave2 = r; })),
            });
            const localSyntheticConv = createMockConversation({ ID: 'c-local-dup', UserID: 'user-1' });

            runViewResultQueue.push(DEFAULT_RV_RESULT, {
                Success: true,
                Results: [conv1, conv2],
            });
            await engine.LoadConversations('env-1', contextUser);

            const save1 = engine.SaveConversation('c-ov-1', { Name: 'One' }, contextUser);
            const save2 = engine.SaveConversation('c-ov-2', { Name: 'Two' }, contextUser);

            // First mutation finishes while second is still in flight
            resolveSave1(true);
            await save1;

            // Local event arriving while save2 is still in flight must still be suppressed
            const dispatcher = engine as unknown as {
                HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
            };
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'save',
                baseEntity: {
                    ...localSyntheticConv,
                    EntityInfo: { Name: 'MJ: Conversations' },
                    GetAll: () => localSyntheticConv,
                },
            });
            expect(engine.GetConversation('c-local-dup')).toBeUndefined();

            resolveSave2(true);
            await save2;
        });

        it('DeleteConversationDetail removes the cached entity even when Delete() wipes detail.ID', async () => {
            const detail1 = createMockDetail({
                ID: 'd-wipe-1',
                ConversationID: 'conv-1',
                Delete: vi.fn().mockImplementation(async function (this: { ID: string }) {
                    // BaseEntity.Delete() calls NewRecord(), clearing ID before resolving
                    this.ID = '';
                    return true;
                }),
            });
            const detail2 = createMockDetail({
                ID: 'd-keep-2',
                ConversationID: 'conv-1',
            });
            enqueueDetailsResults([detail1, detail2]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            await engine.DeleteConversationDetail('conv-1', 'd-wipe-1', contextUser);

            const remaining = engine.GetCachedDetails('conv-1');
            expect(remaining).toBeDefined();
            expect(remaining).toHaveLength(1);
            expect(remaining![0].ID).toBe('d-keep-2');
        });

        it('handleAgentRunEntityEvent ignores child sub-agent runs (ParentRunID != null) so they never overwrite or delete the root run', async () => {
            const detail = createMockDetail({ ID: 'd-run-1', ConversationID: 'conv-1' });
            enqueueDetailsResults([detail]);
            await engine.LoadConversationDetails('conv-1', contextUser);

            const rootRun = {
                ID: 'run-root',
                ConversationDetailID: 'd-run-1',
                ParentRunID: null,
                ContinuationDepth: 0,
                Status: 'Running',
            };
            engine.SetAgentRunForDetail('conv-1', 'd-run-1', rootRun as never);

            const dispatcher = engine as unknown as {
                HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
            };

            // Local save of a child sub-agent run
            const childRun = {
                ID: 'run-child',
                ConversationDetailID: 'd-run-1',
                ParentRunID: 'run-root',
                Status: 'Completed',
                EntityInfo: { Name: 'MJ: AI Agent Runs' },
                GetAll: () => ({
                    ID: 'run-child',
                    ConversationDetailID: 'd-run-1',
                    ParentRunID: 'run-root',
                    Status: 'Completed',
                }),
            };
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'save',
                baseEntity: childRun,
            });
            expect(engine.GetAgentRunForDetail('conv-1', 'd-run-1')?.ID).toBe('run-root');
            expect(engine.GetAgentRunForDetail('conv-1', 'd-run-1')?.Status).toBe('Running');

            // Remote save of a child sub-agent run
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName: 'MJ: AI Agent Runs',
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: 'run-child' }]),
                    recordData: JSON.stringify({
                        ID: 'run-child',
                        ConversationDetailID: 'd-run-1',
                        ParentRunID: 'run-root',
                        Status: 'Failed',
                    }),
                },
            });
            expect(engine.GetAgentRunForDetail('conv-1', 'd-run-1')?.ID).toBe('run-root');
            expect(engine.GetAgentRunForDetail('conv-1', 'd-run-1')?.Status).toBe('Running');

            // Delete of a child sub-agent run
            await dispatcher.HandleIndividualBaseEntityEvent({
                type: 'delete',
                baseEntity: childRun,
            });
            expect(engine.GetAgentRunForDetail('conv-1', 'd-run-1')?.ID).toBe('run-root');
        });

        it('LoadConversationDetails does not repopulate _detailCache if ClearCache() runs while the query is in flight', async () => {
            let releaseQuery!: () => void;
            runQueryHook.before = () => new Promise<void>((r) => { releaseQuery = r; });

            enqueueDetailsResults([createMockDetail({ ID: 'd-stale', ConversationID: 'conv-stale' })]);

            const loadPromise = engine.LoadConversationDetails('conv-stale', contextUser);
            await Promise.resolve();

            engine.ClearCache();

            releaseQuery();
            await loadPromise;

            expect(engine.GetCachedDetails('conv-stale')).toBeUndefined();
        });

        interface RemoteEventDispatcher {
            HandleIndividualBaseEntityEvent(event: Record<string, unknown>): Promise<boolean>;
        }
        const dispatchRemoteSave = (entityName: string, row: Record<string, unknown>): Promise<boolean> =>
            (engine as unknown as RemoteEventDispatcher).HandleIndividualBaseEntityEvent({
                type: 'remote-invalidate',
                baseEntity: null,
                entityName,
                payload: {
                    action: 'save',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: row['ID'] }]),
                    recordData: JSON.stringify(row),
                },
            });

        it.each([
            ['a plain object', (data: Record<string, unknown>) => createMockAgentRun(data)],
            ['an entity', (data: Record<string, unknown>) => new RunEntityStub(data)],
        ])('shows a remote retry run in place of the earlier root run when the cached run is %s', async (_kind, createRun) => {
            enqueueDetailsResults([createMockDetail({ ID: 'd-1' })]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            const cachedRun = createRun({
                ID: 'run-old', ConversationDetailID: 'd-1', Status: 'Failed', __mj_CreatedAt: new Date(1000),
            });
            engine.SetAgentRunForDetail('conv-1', 'd-1', cachedRun as never);
            const retryRun = {
                ID: 'run-new', ConversationDetailID: 'd-1', ParentRunID: null, ContinuationDepth: 0,
                Status: 'Running', __mj_CreatedAt: new Date(2000).toISOString(),
            };

            await dispatchRemoteSave('MJ: AI Agent Runs', retryRun);
            expect(engine.GetAgentRunForDetail('conv-1', 'd-1')?.ID).toBe('run-new');
            expect(engine.GetAgentRunForDetail('conv-1', 'd-1')?.Status).toBe('Running');

            await dispatchRemoteSave('MJ: AI Agent Runs', { ...retryRun, Status: 'Completed' });
            expect(engine.GetAgentRunForDetail('conv-1', 'd-1')?.Status).toBe('Completed');
            expect(engine.GetAgentRunForDetail('conv-1', 'd-1')).toBe(cachedRun);
        });

        it('a refresh shows a retry run, with its own ID, in place of the earlier run entity', async () => {
            const detail = createMockDetail({ ID: 'd-1', LoadFromData: vi.fn() });
            enqueueDetailsResults([detail]);
            await engine.LoadConversationDetails('conv-1', contextUser);
            const cachedRun = new RunEntityStub({
                ID: 'run-old', ConversationDetailID: 'd-1', Status: 'Failed', __mj_CreatedAt: new Date(1000),
            });
            engine.SetAgentRunForDetail('conv-1', 'd-1', cachedRun as never);

            enqueueDetailsResults([detail], [{
                ID: 'run-new', ConversationDetailID: 'd-1', Status: 'Running', __mj_CreatedAt: new Date(2000).toISOString(),
            }]);
            await engine.RefreshConversationDetails('conv-1', contextUser);

            expect(engine.GetAgentRunForDetail('conv-1', 'd-1')).toBe(cachedRun);
            expect(cachedRun['ID']).toBe('run-new');
            expect(cachedRun['Status']).toBe('Running');
        });

        it('does not cache a load that was in flight when a remote message was saved', async () => {
            let releaseQuery!: () => void;
            runQueryHook.before = () => new Promise<void>((r) => { releaseQuery = r; });
            enqueueDetailsResults([createMockDetail({ ID: 'd-1' })]);

            const load = engine.LoadConversationDetails('conv-1', contextUser);
            await Promise.resolve();
            await dispatchRemoteSave('MJ: Conversation Details', { ID: 'd-2', ConversationID: 'conv-1' });
            releaseQuery();
            await load;

            expect(engine.GetCachedDetails('conv-1')).toBeUndefined();
        });
    });
});
