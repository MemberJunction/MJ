/**
 * Unit tests for AIEngine class.
 *
 * Tests cover pure-logic methods that can be tested without real AI API calls:
 * - PrepareChatMessages (message construction)
 * - Parameter validation in SimpleLLMCompletion and ParallelLLMCompletions
 * - LocalEmbeddingModels filtering and sorting
 * - packageNoteMetadata / packageExampleMetadata helpers
 * - markupUserMessage template substitution
 * - GetStringOutputFromActionResults
 * - AddOrUpdateSingleNoteEmbedding / AddOrUpdateSingleExampleEmbedding error states
 * - Config concurrency and loading state
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock external dependencies BEFORE importing source
// ---------------------------------------------------------------------------

vi.mock('@memberjunction/ai', async () => {
    const {
        ApplyEmbeddingInputPrefix,
        GetActiveAIPrivacyScope,
        RunWithAuthorizedPrivacyDriver,
        MarkDriverPrivacyVerified,
        RunWithAIPrivacyScope,
    } = await vi.importActual<typeof import('@memberjunction/ai')>('@memberjunction/ai');
    const ChatMessageRole = {
        system: 'system',
        user: 'user',
        assistant: 'assistant'
    } as const;

    class ChatParams {
        messages: unknown[] = [];
        model = '';
        temperature?: number;
    }

    return {
        ChatMessageRole,
        ChatParams,
        BaseLLM: class BaseLLM {},
        BaseModel: class BaseModel {},
        BaseResult: class BaseResult {},
        BaseEmbeddings: class BaseEmbeddings {},
        GetAIAPIKey: vi.fn().mockReturnValue('mock-api-key'),
        EmbedTextResult: class EmbedTextResult {},
        EmbedTextParams: class EmbedTextParams {},
        SummarizeResult: class SummarizeResult {},
        ClassifyResult: class ClassifyResult {},
        ChatResult: class ChatResult {},
        createBase64DataUrl: vi.fn(),
        parseBase64DataUrl: vi.fn(),
        ApplyEmbeddingInputPrefix,
        GetActiveAIPrivacyScope,
        RegisterAIPrivacyDirectEvaluator: vi.fn(),
        RunWithAuthorizedPrivacyDriver,
        MarkDriverPrivacyVerified,
        RunWithAIPrivacyScope,
    };
});

const { mockRegistrations, mockStartupManagerInstance } = vi.hoisted(() => {
    const registrations: any[] = [];
    return {
        mockRegistrations: registrations,
        mockStartupManagerInstance: {
            Register: (reg: any) => registrations.push(reg),
            GetRegistrations: () => registrations,
            Reset: () => { registrations.length = 0; }
        }
    };
});

// Shared mock surface for RefreshActions() — the BaseEngineRegistry "reuse what's
// already cached" lookup, plus the ActionEngineBase fallback load.
const { mockTryGetCachedRecords, mockActionEngineBaseConfig, actionEngineBaseState } = vi.hoisted(() => ({
    mockTryGetCachedRecords: vi.fn(),
    mockActionEngineBaseConfig: vi.fn().mockResolvedValue(undefined),
    actionEngineBaseState: { actions: [] as any[] },
}));

vi.mock('@memberjunction/core', async () => ({
    // The real SharedLoad, so Config's load sharing runs as it does in production. Imported from its
    // own module: the whole of @memberjunction/core would load the @memberjunction/global mocked here.
    SharedLoad: (await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core/dist/generic/sharedLoad.js')).SharedLoad,
    BaseEntity: class BaseEntity {
        // Matches the real BaseEntity.BaseEventCode static used by the catalog listener
        // to distinguish BaseEntity events from other ComponentEvents on the global bus.
        static BaseEventCode = 'BaseEntityEvent';
        Get(field: string) { return ''; }
        Set(_field: string, _val: unknown) {}
    },
    LogError: vi.fn(),
    LogWarning: vi.fn(),
    Metadata: class Metadata {},
    UserInfo: class UserInfo {},
    IMetadataProvider: class IMetadataProvider {},
    BaseEngine: class BaseEngine<T> {
        protected static getInstance<T>(): T { return {} as T; }
        Loaded = false;
        ContextUser: unknown = null;
        async Load() {}
    },
    BaseEnginePropertyConfig: class BaseEnginePropertyConfig {},
    RunView: class RunView {},
    RegisterForStartup: (constructorOrOptions: any) => {
        if (typeof constructorOrOptions === 'function') {
            mockStartupManagerInstance.Register({
                constructor: constructorOrOptions,
                options: {}
            });
            return constructorOrOptions;
        }
        const options = constructorOrOptions || {};
        return function(constructor: any) {
            mockStartupManagerInstance.Register({
                constructor,
                options
            });
            return constructor;
        };
    },
    IStartupSink: class IStartupSink {},
    StartupManager: {
        Instance: mockStartupManagerInstance
    },
    BaseEngineRegistry: {
        Instance: {
            TryGetCachedRecords: mockTryGetCachedRecords
        }
    }
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const { ToEpochMs, Float32VectorToBase64, Base64ToFloat32Vector, UUIDSet } = await importOriginal<typeof import('@memberjunction/global')>();
    // Minimal in-memory LRU stand-in — the real MJLruCache is in @memberjunction/global
    // but the mock above replaces the entire module export, so we re-implement just
    // the surface AIEngine uses.
    class TestLruCache<K, V> {
        private map = new Map<K, V>();
        constructor(_opts?: { maxSize?: number }) {}
        public Get(k: K): V | undefined {
            const v = this.map.get(k);
            if (v === undefined) return undefined;
            // Refresh recency to mimic real LRU behavior
            this.map.delete(k);
            this.map.set(k, v);
            return v;
        }
        public Set(k: K, v: V): void { this.map.set(k, v); }
        public Has(k: K): boolean { return this.map.has(k); }
        public Delete(k: K): boolean { return this.map.delete(k); }
        public Clear(): void { this.map.clear(); }
        public get Size(): number { return this.map.size; }
    }

    // Controllable event listener: AIEngine.ensureAgentCatalogListener() subscribes to
    // MJGlobal.Instance.GetEventListener(false). We back it with a tiny subject so the
    // catalog-invalidation tests can push BaseEntity events and observe the side effect.
    // `__testEventSubscribers` is exported on the mock module so tests can emit events.
    const eventSubscribers: Array<(evt: unknown) => void> = [];
    const eventListener = {
        subscribe: (cb: (evt: unknown) => void) => {
            eventSubscribers.push(cb);
            return { unsubscribe: () => { /* no-op for tests */ } };
        },
    };

    return {
        BaseSingleton: class BaseSingleton<T> {
            protected static getInstance<T>(): T {
                return new (this as unknown as new () => T)();
            }
        },
        MJGlobal: {
            Instance: {
                ClassFactory: {
                    CreateInstance: vi.fn().mockReturnValue({
                        ChatCompletion: vi.fn(),
                        ChatCompletions: vi.fn(),
                        EmbedText: vi.fn(),
                    }),
                    GetRegistration: vi.fn().mockReturnValue(null),
                },
                GetEventListener: vi.fn().mockReturnValue(eventListener),
            }
        },
        // Mirror the real @memberjunction/global MJEventType surface that AIEngine reads.
        MJEventType: {
            ComponentEvent: 'ComponentEvent',
            ComponentRegistered: 'ComponentRegistered',
            ComponentUnregistered: 'ComponentUnregistered',
            DisplaySimpleNotificationRequest: 'DisplaySimpleNotificationRequest',
            LoggingEnabledChanged: 'LoggingEnabledChanged',
            ManualResizeRequest: 'ManualResizeRequest',
        },
        // Test-only handle: emit an event to every subscriber registered via GetEventListener.
        __emitGlobalEvent: (evt: unknown) => { for (const cb of eventSubscribers) cb(evt); },
        __resetGlobalEventSubscribers: () => { eventSubscribers.length = 0; },
        MJLruCache: TestLruCache,
        RegisterClass: () => (target: unknown) => target,
        UUIDsEqual: (a: string | null | undefined, b: string | null | undefined): boolean => {
            if (a == null && b == null) return true;
            if (a == null || b == null) return false;
            return a.trim().toUpperCase() === b.trim().toUpperCase();
        },
        // The real implementation, imported from the module itself — a stub would test
        // nothing, and a hand-rolled copy would drift from the contract MJGlobal's own
        // util.toEpochMs.test.ts pins. importOriginal only evaluates the module; the
        // singletons this mock replaces are created lazily, so none are instantiated.
        UUIDSet,
        ToEpochMs,
        // Real binary-vector codecs — the stored-vector tests encode with one and
        // ReadStoredVector (real, below) decodes with the other.
        Float32VectorToBase64,
        Base64ToFloat32Vector,
    };
});

vi.mock('@memberjunction/dynamic-packages', () => ({
    ImportFromHost: vi.fn().mockResolvedValue({}),
}));

vi.mock('@memberjunction/core-entities', () => ({
    // Real behaviour, mirroring INJECTABLE_NOTE_STATUSES — the fallback-cache note filter calls
    // this before sorting, so an empty mock makes it throw before the sort is ever reached.
    IsInjectableNoteStatus: (status: string | null | undefined): boolean =>
        status === 'Active' || status === 'Provisional',
}));
vi.mock('@memberjunction/ai-core-plus', () => ({
    MJAIAgentEntityExtended: class MJAIAgentEntityExtended {},
    MJAIModelEntityExtended: class MJAIModelEntityExtended {},
    MJAIPromptEntityExtended: class MJAIPromptEntityExtended {},
    MJAIPromptCategoryEntityExtended: class MJAIPromptCategoryEntityExtended {},
}));

const { mockBaseInstance } = vi.hoisted(() => ({ mockBaseInstance: {
    Loaded: true,
    Agents: [],
    AgentRelationships: [],
    AgentTypes: [],
    AgentActions: [],
    AgentPrompts: [],
    AgentConfigurations: [],
    AgentNoteTypes: [],
    AgentPermissions: [],
    AgentNotes: [],
    AgentExamples: [],
    VendorTypeDefinitions: [],
    Vendors: [],
    ModelVendors: [],
    CredentialBindings: [],
    ModelTypes: [],
    Prompts: [],
    PromptModels: [],
    PromptTypes: [],
    PromptCategories: [],
    Models: [],
    ArtifactTypes: [],
    LanguageModels: [],
    VectorDatabases: [],
    ModelCosts: [],
    ModelPriceTypes: [],
    ModelPriceUnitTypes: [],
    Configurations: [],
    ConfigurationParams: [],
    AgentDataSources: [],
    AgentSteps: [],
    AgentStepPaths: [],
    ModelActions: [],
    Actions: [],
    EntityAIActions: [],
    Modalities: [],
    AgentModalities: [],
    ModelModalities: [],
    GetModalityByName: vi.fn(),
    GetEffectiveModelConfiguration: vi.fn().mockReturnValue(null),
    IsInferenceProvider: vi.fn((mv: { TypeID?: string }) => mv.TypeID !== 'model-developer'),
    GetAgentModalities: vi.fn().mockReturnValue([]),
    GetModelModalities: vi.fn().mockReturnValue([]),
    AgentSupportsModality: vi.fn().mockReturnValue(false),
    ModelSupportsModality: vi.fn().mockReturnValue(false),
    AgentSupportsAttachments: vi.fn().mockReturnValue(false),
    GetAgentSupportedInputModalities: vi.fn().mockReturnValue(['Text']),
    GetHighestPowerModel: vi.fn(),
    GetHighestPowerLLM: vi.fn(),
    GetActiveModelCost: vi.fn(),
    GetSubAgents: vi.fn().mockReturnValue([]),
    GetAgentByName: vi.fn(),
    GetAgentConfigurationPresets: vi.fn().mockReturnValue([]),
    GetDefaultAgentConfigurationPreset: vi.fn(),
    GetAgentConfigurationPresetByName: vi.fn(),
    AgenteNoteTypeIDByName: vi.fn(),
    GetConfigurationParams: vi.fn().mockReturnValue([]),
    GetConfigurationParam: vi.fn(),
    GetConfigurationChain: vi.fn().mockReturnValue([]),
    GetConfigurationParamsWithInheritance: vi.fn().mockReturnValue([]),
    GetAgentSteps: vi.fn().mockReturnValue([]),
    GetAgentStepByID: vi.fn(),
    GetPathsFromStep: vi.fn().mockReturnValue([]),
    CheckResultCache: vi.fn(),
    CacheResult: vi.fn(),
    CanUserViewAgent: vi.fn(),
    CanUserRunAgent: vi.fn(),
    CanUserEditAgent: vi.fn(),
    CanUserDeleteAgent: vi.fn(),
    GetUserAgentPermissions: vi.fn(),
    GetAccessibleAgents: vi.fn(),
    GetUserRunnableAgentDirectory: vi.fn().mockReturnValue([]),
    ClearUserRunnableAgentDirectoryCache: vi.fn(),
    ClearAgentPermissionsCache: vi.fn(),
    RefreshAgentPermissionsCache: vi.fn(),
    GetCredentialBindingsForTarget: vi.fn().mockReturnValue([]),
    HasCredentialBindings: vi.fn().mockReturnValue(false),
    Config: vi.fn().mockResolvedValue(undefined),
} }));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        Instance: mockBaseInstance,
    },
    EffectiveAgentPermissions: class EffectiveAgentPermissions {},
}));

// Every SimpleVectorService the engine constructs is recorded here so tests can assert
// on what RefreshNoteEmbeddings / RefreshExampleEmbeddings handed to LoadVectors.
const { createdVectorServices } = vi.hoisted(() => ({
    createdVectorServices: [] as Array<{
        options: unknown;
        LoadVectors: ReturnType<typeof vi.fn>;
        AddOrUpdateVector: ReturnType<typeof vi.fn>;
        RemoveVector: ReturnType<typeof vi.fn>;
    }>,
}));

vi.mock('@memberjunction/ai-vectors-memory', async (importOriginal) => {
    // ReadStoredVector is the real implementation: the point of the stored-vector tests is
    // the engine's binary-first / JSON-fallback behaviour, which a stub would not exercise.
    const { ReadStoredVector } = await importOriginal<typeof import('@memberjunction/ai-vectors-memory')>();
    return {
        ReadStoredVector,
        SimpleVectorService: class SimpleVectorService<T = unknown> {
            options: unknown;
            LoadVectors = vi.fn();
            AddOrUpdateVector = vi.fn();
            RemoveVector = vi.fn().mockReturnValue(true);
            FindNearest = vi.fn().mockReturnValue([]);
            FindSimilar = vi.fn().mockReturnValue([]);
            Similarity = vi.fn().mockReturnValue(0);
            Has = vi.fn().mockReturnValue(false);
            constructor(options?: unknown) {
                this.options = options;
                createdVectorServices.push(this);
            }
        },
        VectorEntry: class VectorEntry {},
    };
});

vi.mock('@memberjunction/actions-base', () => ({
    ActionEngineBase: {
        Instance: {
            Config: mockActionEngineBaseConfig,
            get Actions() { return actionEngineBaseState.actions; },
        }
    }
}));

vi.mock('@memberjunction/templates-base-types', () => ({
    TemplateEngineBase: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
        }
    },
}));

// ---------------------------------------------------------------------------
// Import subject under test AFTER mocks
// ---------------------------------------------------------------------------

import { AIEngine, AIActionParams, EntityAIActionParams } from '../AIEngine';
import { MJGlobal, Float32VectorToBase64 } from '@memberjunction/global';
import { ImportFromHost } from '@memberjunction/dynamic-packages';
import { GetAIAPIKey } from '@memberjunction/ai';
import { LogError, LogWarning } from '@memberjunction/core';
import type { ChatMessageContent } from '@memberjunction/ai';
import type { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
// Test-only handles exported from the @memberjunction/global mock above (see vi.mock).
// Typed locally so we avoid `any` while reaching into the mocked module surface.
import * as MockGlobal from '@memberjunction/global';
const emitGlobalEvent = (MockGlobal as unknown as { __emitGlobalEvent: (evt: unknown) => void }).__emitGlobalEvent;
const resetGlobalEventSubscribers = (MockGlobal as unknown as { __resetGlobalEventSubscribers: () => void }).__resetGlobalEventSubscribers;

// Builds a MJGlobal event mirroring BaseEntity.RaiseEvent's shape:
//   { event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: BaseEntityEvent }
// where the inner BaseEntityEvent carries `type` and `baseEntity.EntityInfo.Name`.
function makeBaseEntityEvent(opts: {
    type: 'save' | 'delete' | 'remote-invalidate' | 'new_record' | 'transaction_complete';
    entityName: string;
    event?: string;
    eventCode?: string;
}): unknown {
    return {
        event: opts.event ?? 'ComponentEvent',
        eventCode: opts.eventCode ?? 'BaseEntityEvent',
        args: {
            type: opts.type,
            baseEntity: { EntityInfo: { Name: opts.entityName } },
        },
    };
}
import type { NoteEmbeddingMetadata } from '../types/NoteMatchResult';
import type { ExampleEmbeddingMetadata } from '../types/ExampleMatchResult';
import { ChatMessageRole } from '@memberjunction/ai';

// Minimal vector-service shape the Remove tests need. Kept local to the test file
// so we don't couple to SimpleVectorService's full generic signature.
interface TestVectorService {
    RemoveVector(key: string): boolean;
    AddOrUpdateVector?(key: string, vector: ArrayLike<number>, metadata: unknown): void;
}

// Subclass that exposes the protected filter composition methods for testing.
// Using a subclass avoids `as unknown as` casts and keeps the test strongly typed.
class TestableAIEngine extends AIEngine {
    public invokeComposeNoteFilters(
        agentId?: string,
        userId?: string,
        companyId?: string,
        additionalFilter?: (metadata: NoteEmbeddingMetadata) => boolean
    ): (metadata: NoteEmbeddingMetadata) => boolean {
        return this.composeNoteFilters(agentId, userId, companyId, additionalFilter);
    }

    public invokeComposeExampleFilters(
        agentId?: string,
        userId?: string,
        companyId?: string,
        additionalFilter?: (metadata: ExampleEmbeddingMetadata) => boolean
    ): (metadata: ExampleEmbeddingMetadata) => boolean {
        return this.composeExampleFilters(agentId, userId, companyId, additionalFilter);
    }

    // Test-only setters for the private vector service fields. Declared as `unknown`
    // assignment targets through a typed bracket access into `this` so unit tests can
    // inject a minimal mock without casting via `as unknown as`.
    /** Builds an instance from inside the class, where the inherited protected constructor is accessible. */
    public static CreateForTest(): TestableAIEngine {
        return new TestableAIEngine();
    }

    public setNoteVectorServiceForTest(service: TestVectorService | null): void {
        (this as unknown as { _noteVectorService: TestVectorService | null })._noteVectorService = service;
    }

    public setExampleVectorServiceForTest(service: TestVectorService | null): void {
        (this as unknown as { _exampleVectorService: TestVectorService | null })._exampleVectorService = service;
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AIEngine', () => {
    let engine: AIEngine;

    beforeEach(() => {
        vi.clearAllMocks();
        // Get a fresh instance (BaseSingleton returns new each time in test mock)
        engine = AIEngine.Instance;
    });

    // ======================================================================
    // Agent base-catalog cache (#12)
    // ======================================================================

    describe('Agent base-catalog cache', () => {
        it('returns undefined before a catalog is set', () => {
            expect(engine.GetAgentBaseCatalog('agent-1')).toBeUndefined();
        });

        it('stores and retrieves a catalog by agent ID (same reference)', () => {
            const catalog = { subAgentCount: 2, actionDetails: 'md' };
            engine.SetAgentBaseCatalog('agent-1', catalog);
            expect(engine.GetAgentBaseCatalog('agent-1')).toBe(catalog);
        });

        it('keeps catalogs isolated per agent ID', () => {
            const a = { subAgentCount: 1 };
            const b = { subAgentCount: 9 };
            engine.SetAgentBaseCatalog('agent-a', a);
            engine.SetAgentBaseCatalog('agent-b', b);
            expect(engine.GetAgentBaseCatalog('agent-a')).toBe(a);
            expect(engine.GetAgentBaseCatalog('agent-b')).toBe(b);
        });

        it('ClearAgentBaseCatalogCache wipes all entries', () => {
            engine.SetAgentBaseCatalog('agent-1', { x: 1 });
            engine.SetAgentBaseCatalog('agent-2', { x: 2 });
            engine.ClearAgentBaseCatalogCache();
            expect(engine.GetAgentBaseCatalog('agent-1')).toBeUndefined();
            expect(engine.GetAgentBaseCatalog('agent-2')).toBeUndefined();
        });

        it('typed accessor returns the stored shape', () => {
            interface Shape { subAgentCount: number; actionDetails: string; }
            engine.SetAgentBaseCatalog('agent-1', { subAgentCount: 3, actionDetails: 'x' });
            const got = engine.GetAgentBaseCatalog<Shape>('agent-1');
            expect(got?.subAgentCount).toBe(3);
            expect(got?.actionDetails).toBe('x');
        });

        // ------------------------------------------------------------------
        // Fix 3 (cache-poisoning): the cache hands out the stored object by
        // reference, so callers on the no-override fast path MUST clone before
        // mutating. base-agent.gatherPromptTemplateData does exactly this for
        // baseAgentTypePromptParams ({ ...catalog.baseAgentTypePromptParams }).
        // These tests prove (a) the contract (same reference is returned) and
        // (b) that the documented clone-before-mutate discipline leaves the
        // stored catalog untouched across a simulated fast-path "run".
        // ------------------------------------------------------------------
        interface CatalogShape {
            baseAgentTypePromptParams: Record<string, unknown>;
            activeActions: Array<{ Name: string }>;
        }

        it('hands out the stored catalog object by reference (callers must treat it read-only)', () => {
            const stored: CatalogShape = {
                baseAgentTypePromptParams: { includeScratchpadDocs: true, temperature: 0.5 },
                activeActions: [{ Name: 'A' }, { Name: 'B' }],
            };
            engine.SetAgentBaseCatalog('agent-ref', stored);
            const got = engine.GetAgentBaseCatalog<CatalogShape>('agent-ref');
            // Same top-level reference AND same nested references — proving the cache does not
            // defensively copy, which is exactly why fast-path consumers must clone before mutating.
            expect(got).toBe(stored);
            expect(got!.baseAgentTypePromptParams).toBe(stored.baseAgentTypePromptParams);
            expect(got!.activeActions).toBe(stored.activeActions);
        });

        it('clone-before-mutate (the fast-path discipline) leaves the cached catalog intact', () => {
            const stored: CatalogShape = {
                baseAgentTypePromptParams: { includeScratchpadDocs: true, temperature: 0.5 },
                activeActions: [{ Name: 'A' }, { Name: 'B' }],
            };
            engine.SetAgentBaseCatalog('agent-clone', stored);

            // Simulate a fast-path "run": shallow-clone the params object before handing it to the
            // prompt, exactly as gatherPromptTemplateData now does, then mutate the clone.
            const catalog = engine.GetAgentBaseCatalog<CatalogShape>('agent-clone')!;
            const handedOut = { ...catalog.baseAgentTypePromptParams };
            handedOut.temperature = 0.99;
            handedOut.injectedAtRun = 'run-1';

            // The cached object must NOT be poisoned by the run's mutation of its clone.
            const after = engine.GetAgentBaseCatalog<CatalogShape>('agent-clone')!;
            expect(after.baseAgentTypePromptParams.temperature).toBe(0.5);
            expect(after.baseAgentTypePromptParams).not.toHaveProperty('injectedAtRun');
            // And the original object identity is preserved across the run.
            expect(after).toBe(stored);
        });
    });

    // ======================================================================
    // Agent base-catalog cache — BaseEntity-event invalidation (Part C.2)
    //
    // ensureAgentCatalogListener() subscribes to MJGlobal's event bus and coarse-
    // wipes the entire catalog cache when a row of an *invalidating* entity is
    // saved / deleted / remote-invalidated. The invalidating set (lowercased) is:
    //   'ai agents', 'mj: ai agent actions',
    //   'mj: ai agent relationships', 'mj: ai agent types'.
    // These tests drive the real listener via the mocked global event bus.
    // ======================================================================
    describe('Agent base-catalog cache — event-driven invalidation', () => {
        beforeEach(() => {
            // Drop subscribers from prior tests so each test's engine is the only listener.
            resetGlobalEventSubscribers();
        });

        // Primes the cache AND forces listener subscription (Get/Set both call
        // ensureAgentCatalogListener internally). Returns the primed engine.
        function primeEngineWithCatalog(): AIEngine {
            const e = AIEngine.Instance;
            e.SetAgentBaseCatalog('agent-1', { v: 1 });
            e.SetAgentBaseCatalog('agent-2', { v: 2 });
            return e;
        }

        const invalidatingEntities = [
            'MJ: AI Agents',
            'MJ: AI Agent Actions',
            'MJ: AI Agent Relationships',
            'MJ: AI Agent Types',
            'MJ: AI Agent Configurations',
        ];
        const invalidatingEventTypes: Array<'save' | 'delete' | 'remote-invalidate'> = [
            'save', 'delete', 'remote-invalidate',
        ];

        for (const entityName of invalidatingEntities) {
            for (const type of invalidatingEventTypes) {
                it(`wipes the catalog on a "${type}" event for "${entityName}"`, () => {
                    const e = primeEngineWithCatalog();
                    expect(e.GetAgentBaseCatalog('agent-1')).toBeDefined();
                    expect(e.GetAgentBaseCatalog('agent-2')).toBeDefined();

                    emitGlobalEvent(makeBaseEntityEvent({ type, entityName }));

                    expect(e.GetAgentBaseCatalog('agent-1')).toBeUndefined();
                    expect(e.GetAgentBaseCatalog('agent-2')).toBeUndefined();
                });
            }
        }

        it('is case-insensitive on the entity name (lowercased comparison)', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'mj: ai AGENTS' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toBeUndefined();
        });

        it('trims surrounding whitespace on the entity name', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: '  MJ: AI Agent Types  ' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toBeUndefined();
        });

        it('does NOT wipe the catalog for a non-invalidating entity (e.g. "Users")', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'Users' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
            expect(e.GetAgentBaseCatalog('agent-2')).toEqual({ v: 2 });
        });

        it('does NOT wipe for an unrelated AI entity ("MJ: AI Prompts")', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'MJ: AI Prompts' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
        });

        it('does NOT wipe for a non-invalidating event type on an invalidating entity', () => {
            // e.g. a 'new_record' / 'transaction_complete' event must be ignored — only
            // save/delete/remote-invalidate trigger a wipe.
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'new_record', entityName: 'MJ: AI Agents' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
            emitGlobalEvent(makeBaseEntityEvent({ type: 'transaction_complete', entityName: 'MJ: AI Agents' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
        });

        it('ignores non-BaseEntity ComponentEvents (wrong eventCode)', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'MJ: AI Agents', eventCode: 'SomeOtherCode' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
        });

        it('ignores events whose event type is not ComponentEvent', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'MJ: AI Agents', event: 'LoggingEnabledChanged' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
        });

        it('tolerates a malformed event (missing args / entity name) without throwing', () => {
            const e = primeEngineWithCatalog();
            expect(() => emitGlobalEvent({ event: 'ComponentEvent', eventCode: 'BaseEntityEvent', args: undefined })).not.toThrow();
            expect(() => emitGlobalEvent({ event: 'ComponentEvent', eventCode: 'BaseEntityEvent', args: { type: 'save', baseEntity: null } })).not.toThrow();
            // Cache untouched by the malformed events.
            expect(e.GetAgentBaseCatalog('agent-1')).toEqual({ v: 1 });
        });

        it('a fresh catalog set after a wipe survives until the next invalidating event', () => {
            const e = primeEngineWithCatalog();
            emitGlobalEvent(makeBaseEntityEvent({ type: 'delete', entityName: 'MJ: AI Agents' }));
            expect(e.GetAgentBaseCatalog('agent-1')).toBeUndefined();

            e.SetAgentBaseCatalog('agent-3', { v: 3 });
            // A non-invalidating event leaves it alone...
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'Users' }));
            expect(e.GetAgentBaseCatalog('agent-3')).toEqual({ v: 3 });
            // ...the next invalidating event wipes it again.
            emitGlobalEvent(makeBaseEntityEvent({ type: 'save', entityName: 'MJ: AI Agent Relationships' }));
            expect(e.GetAgentBaseCatalog('agent-3')).toBeUndefined();
        });
    });

    // ======================================================================
    // AIActionParams / EntityAIActionParams type shapes
    // ======================================================================

    describe('AIActionParams', () => {
        it('should allow constructing an AIActionParams with all fields', () => {
            const params = new AIActionParams();
            params.actionId = 'action-1';
            params.modelId = 'model-1';
            params.modelName = 'GPT-4';
            params.systemPrompt = 'You are helpful';
            params.userPrompt = 'Hello';

            expect(params.actionId).toBe('action-1');
            expect(params.modelId).toBe('model-1');
            expect(params.modelName).toBe('GPT-4');
            expect(params.systemPrompt).toBe('You are helpful');
            expect(params.userPrompt).toBe('Hello');
        });

        it('should allow optional fields to be undefined', () => {
            const params = new AIActionParams();
            params.actionId = 'a1';
            params.modelId = 'm1';

            expect(params.modelName).toBeUndefined();
            expect(params.systemPrompt).toBeUndefined();
            expect(params.userPrompt).toBeUndefined();
        });
    });

    describe('EntityAIActionParams', () => {
        it('should extend AIActionParams with entityAIActionId and entityRecord', () => {
            const params = new EntityAIActionParams();
            params.actionId = 'a1';
            params.modelId = 'm1';
            params.entityAIActionId = 'eaa-1';
            // entityRecord is typed as BaseEntity
            expect(params.entityAIActionId).toBe('eaa-1');
        });
    });

    // ======================================================================
    // PrepareChatMessages
    // ======================================================================

    describe('PrepareChatMessages', () => {
        it('should return only a user message when no system prompt is given', () => {
            const messages = engine.PrepareChatMessages('Hello');

            expect(messages).toHaveLength(1);
            expect(messages[0]).toEqual({
                role: ChatMessageRole.user,
                content: 'Hello',
            });
        });

        it('should return system and user messages when system prompt is provided', () => {
            const messages = engine.PrepareChatMessages('Hello', 'You are a helper');

            expect(messages).toHaveLength(2);
            expect(messages[0]).toEqual({
                role: ChatMessageRole.system,
                content: 'You are a helper',
            });
            expect(messages[1]).toEqual({
                role: ChatMessageRole.user,
                content: 'Hello',
            });
        });

        it('should skip empty system prompt', () => {
            const messages = engine.PrepareChatMessages('Hello', '');

            expect(messages).toHaveLength(1);
            expect(messages[0].role).toBe(ChatMessageRole.user);
        });

        it('should preserve whitespace-only system prompt', () => {
            // A whitespace string has length > 0 so it will be included
            const messages = engine.PrepareChatMessages('Hello', '   ');

            expect(messages).toHaveLength(2);
            expect(messages[0].role).toBe(ChatMessageRole.system);
            expect(messages[0].content).toBe('   ');
        });
    });

    // ======================================================================
    // SimpleLLMCompletion validation
    // ======================================================================

    describe('SimpleLLMCompletion', () => {
        it('should throw when user prompt is empty', async () => {
            await expect(
                engine.SimpleLLMCompletion('', {} as never)
            ).rejects.toThrow('User prompt not provided.');
        });

        it('should throw when user prompt is null/undefined equivalent (empty string)', async () => {
            await expect(
                engine.SimpleLLMCompletion('', {} as never)
            ).rejects.toThrow('User prompt not provided.');
        });
    });

    // ======================================================================
    // ParallelLLMCompletions validation
    // ======================================================================

    describe('ParallelLLMCompletions', () => {
        it('should throw when user prompt is empty', async () => {
            await expect(
                engine.ParallelLLMCompletions('', {} as never)
            ).rejects.toThrow('User prompt not provided.');
        });

        it('should throw when iterations is less than 1', async () => {
            await expect(
                engine.ParallelLLMCompletions('Hello', {} as never, undefined, 0)
            ).rejects.toThrow('Iterations must be at least 1');
        });

        it('should throw when iterations is negative', async () => {
            await expect(
                engine.ParallelLLMCompletions('Hello', {} as never, undefined, -5)
            ).rejects.toThrow('Iterations must be at least 1');
        });
    });

    // ======================================================================
    // LocalEmbeddingModels
    // ======================================================================

    describe('LocalEmbeddingModels', () => {
        it('should return empty array when no models match', () => {
            mockBaseInstance.Models = [];
            const models = engine.LocalEmbeddingModels;
            expect(models).toEqual([]);
        });

        it('should filter models by EmbeddingModelTypeName and LocalEmbeddingModelVendorName', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 10, Name: 'Local-Embed-1' },
                { IsActive: true, AIModelType: 'LLM', Vendor: 'OpenAI', PowerRank: 50, Name: 'GPT-4' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'OpenAI', PowerRank: 20, Name: 'text-embed-3' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 5, Name: 'Local-Embed-2' },
            ] as never[];

            const models = engine.LocalEmbeddingModels;
            expect(models).toHaveLength(2);
            expect(models[0].Name).toBe('Local-Embed-1'); // PowerRank 10 > 5
            expect(models[1].Name).toBe('Local-Embed-2');
        });

        it('should sort by PowerRank descending (highest first)', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 3, Name: 'Low' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 100, Name: 'High' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 50, Name: 'Mid' },
            ] as never[];

            const models = engine.LocalEmbeddingModels;
            expect(models.map((m: { Name: string }) => m.Name)).toEqual(['High', 'Mid', 'Low']);
        });

        it('should handle models with null/undefined PowerRank gracefully', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: null, Name: 'NullRank' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 10, Name: 'Ranked' },
            ] as never[];

            const models = engine.LocalEmbeddingModels;
            // (null || 0) = 0, so Ranked (10) should be first
            expect(models[0].Name).toBe('Ranked');
            expect(models[1].Name).toBe('NullRank');
        });

        it('should be case-insensitive for AIModelType and Vendor', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'EMBEDDINGS', Vendor: 'LOCALEMBEDDINGS', PowerRank: 1, Name: 'Upper' },
                { IsActive: true, AIModelType: '  embeddings  ', Vendor: '  localembeddings  ', PowerRank: 2, Name: 'Trimmed' },
            ] as never[];

            const models = engine.LocalEmbeddingModels;
            expect(models).toHaveLength(2);
        });

        it('should handle non-string AIModelType/Vendor defensively', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: undefined, Vendor: 'LocalEmbeddings', PowerRank: 1, Name: 'Bad1' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: null, PowerRank: 1, Name: 'Bad2' },
                { IsActive: true, AIModelType: 123, Vendor: 'LocalEmbeddings', PowerRank: 1, Name: 'Bad3' },
            ] as never[];

            const models = engine.LocalEmbeddingModels;
            // None should match because the guard checks typeof === 'string'
            expect(models).toHaveLength(0);
        });
    });

    // ======================================================================
    // HighestPowerLocalEmbeddingModel / LowestPowerLocalEmbeddingModel
    // ======================================================================

    describe('HighestPowerLocalEmbeddingModel', () => {
        it('should return null when no local embedding models exist', () => {
            mockBaseInstance.Models = [];
            expect(engine.HighestPowerLocalEmbeddingModel).toBeNull();
        });

        it('should return the model with highest PowerRank', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 5, Name: 'Low' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 99, Name: 'High' },
            ] as never[];

            expect(engine.HighestPowerLocalEmbeddingModel!.Name).toBe('High');
        });
    });

    describe('LowestPowerLocalEmbeddingModel', () => {
        it('should return null when no local embedding models exist', () => {
            mockBaseInstance.Models = [];
            expect(engine.LowestPowerLocalEmbeddingModel).toBeNull();
        });

        it('should return the model with lowest PowerRank', () => {
            mockBaseInstance.Models = [
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 5, Name: 'Low' },
                { IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 99, Name: 'High' },
            ] as never[];

            expect(engine.LowestPowerLocalEmbeddingModel!.Name).toBe('Low');
        });
    });

    // ======================================================================
    // packageNoteMetadata (protected, testable via typing)
    // ======================================================================

    describe('packageNoteMetadata', () => {
        it('should correctly map note properties to NoteEmbeddingMetadata', () => {
            const mockNote = {
                ID: 'note-1',
                AgentID: 'agent-1',
                UserID: 'user-1',
                CompanyID: 'company-1',
                Type: 'Instruction',
                Note: 'Remember: always be polite.',
            };

            // Access protected method via bracket notation
            const metadata = (engine as unknown as Record<string, Function>)['packageNoteMetadata'](mockNote);

            expect(metadata).toEqual({
                id: 'note-1',
                agentId: 'agent-1',
                userId: 'user-1',
                companyId: 'company-1',
                type: 'Instruction',
                noteText: 'Remember: always be polite.',
                noteEntity: mockNote,
            });
        });

        it('should handle null agent/user/company IDs', () => {
            const mockNote = {
                ID: 'note-2',
                AgentID: null,
                UserID: null,
                CompanyID: null,
                Type: 'Global',
                Note: 'Global note',
            };

            const metadata = (engine as unknown as Record<string, Function>)['packageNoteMetadata'](mockNote);

            expect(metadata.agentId).toBeNull();
            expect(metadata.userId).toBeNull();
            expect(metadata.companyId).toBeNull();
        });
    });

    // ======================================================================
    // packageExampleMetadata (protected, testable via typing)
    // ======================================================================

    describe('packageExampleMetadata', () => {
        it('should correctly map example properties to ExampleEmbeddingMetadata', () => {
            const mockExample = {
                ID: 'ex-1',
                AgentID: 'agent-1',
                UserID: 'user-1',
                CompanyID: 'company-1',
                Type: 'Positive',
                ExampleInput: 'What is the weather?',
                ExampleOutput: 'The weather is sunny.',
                SuccessScore: 0.95,
            };

            const metadata = (engine as unknown as Record<string, Function>)['packageExampleMetadata'](mockExample);

            expect(metadata).toEqual({
                id: 'ex-1',
                agentId: 'agent-1',
                userId: 'user-1',
                companyId: 'company-1',
                type: 'Positive',
                exampleInput: 'What is the weather?',
                exampleOutput: 'The weather is sunny.',
                successScore: 0.95,
                exampleEntity: mockExample,
            });
        });

        it('should handle null SuccessScore', () => {
            const mockExample = {
                ID: 'ex-2',
                AgentID: 'agent-1',
                UserID: null,
                CompanyID: null,
                Type: 'Neutral',
                ExampleInput: 'Input',
                ExampleOutput: 'Output',
                SuccessScore: null,
            };

            const metadata = (engine as unknown as Record<string, Function>)['packageExampleMetadata'](mockExample);
            expect(metadata.successScore).toBeNull();
        });
    });

    // ======================================================================
    // markupUserMessage (protected, template substitution logic)
    // ======================================================================

    describe('markupUserMessage', () => {
        function callMarkup(entityRecord: Record<string, unknown>, userMessage: string): string {
            const mockEntity = {
                Get(field: string) { return entityRecord[field] ?? ''; }
            };
            return (engine as unknown as Record<string, Function>)['markupUserMessage'](mockEntity, userMessage);
        }

        it('should replace single token with field value', () => {
            const result = callMarkup(
                { Name: 'John' },
                'Hello {Name}, how are you?'
            );
            expect(result).toBe('Hello John, how are you?');
        });

        // ── B7/B8 smoke: semantics unchanged by the #3171 conversion ──
        //
        // The search argument is a STRING, so each `.replace` hits only the FIRST
        // occurrence. That is still correct here because `match(/g)` yields one
        // entry PER occurrence, so the loop runs once per instance — verify that
        // rather than assume it, since the conversion touched this exact line.
        it('replaces every occurrence of a repeated token', () => {
            expect(callMarkup({ N: 'x' }, '{N} {N} {N}')).toBe('x x x');
        });

        it('replaces a repeated token whose value contains $&', () => {
            expect(callMarkup({ N: 'a$&b' }, '{N} and {N}')).toBe('a$&b and a$&b');
        });

        // Coercion parity: the old form passed the raw value to replace() and let
        // it coerce; the new form calls String() explicitly. These must agree.
        it.each([
            [0, ''],
            [false, ''],
            [null, ''],
            [undefined, ''],
            [42, '42'],
            [true, 'true'],
        ])('coerces field value %p to %p exactly as the string form did', (value, expected) => {
            expect(callMarkup({ N: value }, '[{N}]')).toBe(`[${expected}]`);
        });

        it('should replace multiple tokens', () => {
            const result = callMarkup(
                { FirstName: 'Jane', LastName: 'Doe' },
                '{FirstName} {LastName} is here.'
            );
            expect(result).toBe('Jane Doe is here.');
        });

        it('should replace missing field with empty string', () => {
            const result = callMarkup(
                {},
                'Value is {Missing}.'
            );
            expect(result).toBe('Value is .');
        });

        it('should return message unchanged when no tokens present', () => {
            const result = callMarkup(
                { Name: 'John' },
                'No tokens here.'
            );
            expect(result).toBe('No tokens here.');
        });

        it('should handle empty user message', () => {
            const result = callMarkup({}, '');
            expect(result).toBe('');
        });

        /**
         * Field values are data. A string replacement expanded `$$`/`$&`/`` $` ``/`$'`
         * inside them, splicing the surrounding message into the substituted value.
         * See issue #3171.
         */
        for (const value of ['a$$b', 'a$&b', 'a$`b', "a$'b", 'a$1b', 'a$b']) {
            it(`should substitute a field value containing ${JSON.stringify(value)} verbatim`, () => {
                const result = callMarkup({ Name: value }, 'Hello {Name}!');
                expect(result).toBe(`Hello ${value}!`);
            });
        }

        it('should handle multiple occurrences of the same token', () => {
            const result = callMarkup(
                { Name: 'Bob' },
                '{Name} said hi to {Name}.'
            );
            // The regex match finds both, and each gets replaced
            expect(result).toBe('Bob said hi to Bob.');
        });
    });

    // ======================================================================
    // GetStringOutputFromActionResults (protected)
    // ======================================================================

    describe('getDriver', () => {
        type DriverModel = { DriverClass: string; DriverImportPath: string | null };
        function callGetDriver(model: DriverModel): Promise<unknown> {
            return (engine as unknown as { getDriver(m: DriverModel, key: string): Promise<unknown> }).getDriver(model, 'key');
        }

        it('loads DriverImportPath from the host when the driver class is not registered (#3741)', async () => {
            await callGetDriver({ DriverClass: 'CustomLLM', DriverImportPath: '@acme/custom-llm' });
            expect(ImportFromHost).toHaveBeenCalledWith('@acme/custom-llm');
            expect(MJGlobal.Instance.ClassFactory.CreateInstance).toHaveBeenCalled();
        });

        it('skips the import when the driver class is already registered', async () => {
            vi.mocked(MJGlobal.Instance.ClassFactory.GetRegistration).mockReturnValueOnce({} as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>);
            await callGetDriver({ DriverClass: 'OpenAILLM', DriverImportPath: '@memberjunction/ai-openai' });
            expect(ImportFromHost).not.toHaveBeenCalled();
            expect(MJGlobal.Instance.ClassFactory.CreateInstance).toHaveBeenCalled();
        });

        it('wraps an import failure with the driver names', async () => {
            vi.mocked(ImportFromHost).mockRejectedValueOnce(new Error("Cannot find package '@acme/missing'"));
            await expect(callGetDriver({ DriverClass: 'MissingLLM', DriverImportPath: '@acme/missing' }))
                .rejects.toThrow("Error loading driver '@acme/missing' / 'MissingLLM' : Cannot find package '@acme/missing'");
        });
    });

    describe('GetStringOutputFromActionResults', () => {
        function callGetStringOutput(actionName: string, result: Record<string, unknown>): string {
            const action = { Name: actionName };
            return (engine as unknown as Record<string, Function>)['GetStringOutputFromActionResults'](action, result);
        }

        it('should extract tags for classify action', () => {
            const result = {
                tags: [{ tag: 'urgent' }, { tag: 'billing' }, { tag: 'support' }],
            };
            expect(callGetStringOutput('classify', result)).toBe('urgent, billing, support');
        });

        it('should extract summary text for summarize action', () => {
            const result = { summaryText: 'This is a summary.' };
            expect(callGetStringOutput('summarize', result)).toBe('This is a summary.');
        });

        it('should extract chat content for chat action', () => {
            const result = {
                data: {
                    choices: [{ message: { content: 'Hello, world!' } }],
                },
            };
            expect(callGetStringOutput('chat', result)).toBe('Hello, world!');
        });

        it('should be case-insensitive and trim-aware', () => {
            const result = { summaryText: 'Test' };
            expect(callGetStringOutput('  Summarize  ', result)).toBe('Test');
        });

        it('should throw for unsupported action', () => {
            expect(() => callGetStringOutput('unknown', {}))
                .toThrow('Action unknown not supported.');
        });
    });

    // ======================================================================
    // AddOrUpdateSingleNoteEmbedding error state
    // ======================================================================

    describe('AddOrUpdateSingleNoteEmbedding', () => {
        it('should throw when note vector service is not initialized', () => {
            // The engine starts with _noteVectorService = null
            const mockNote = {
                ID: 'note-1',
                EmbeddingVector: JSON.stringify([0.1, 0.2, 0.3]),
                AgentID: 'a1',
                UserID: 'u1',
                CompanyID: null,
                Type: 'Test',
                Note: 'test note',
            };

            expect(() => engine.AddOrUpdateSingleNoteEmbedding(mockNote as never))
                .toThrow('note vector service not initialized, error state');
        });
    });

    // ======================================================================
    // AddOrUpdateSingleExampleEmbedding error state
    // ======================================================================

    describe('AddOrUpdateSingleExampleEmbedding', () => {
        it('should throw when example vector service is not initialized', () => {
            const mockExample = {
                ID: 'ex-1',
                EmbeddingVector: JSON.stringify([0.1, 0.2]),
                AgentID: 'a1',
                UserID: null,
                CompanyID: null,
                Type: 'Positive',
                ExampleInput: 'in',
                ExampleOutput: 'out',
                SuccessScore: 1,
            };

            expect(() => engine.AddOrUpdateSingleExampleEmbedding(mockExample as never))
                .toThrow('example vector service not initialized, error state');
        });
    });

    // ======================================================================
    // FindSimilarAgentNotes validation
    // ======================================================================

    describe('FindSimilarAgentNotes', () => {
        it('should throw when queryText is empty and vector service exists', async () => {
            // Set the _noteVectorService to a non-null value to bypass the fallback
            (engine as unknown as Record<string, unknown>)['_noteVectorService'] = {
                FindNearest: vi.fn().mockReturnValue([]),
            };

            await expect(engine.FindSimilarAgentNotes(''))
                .rejects.toThrow('queryText cannot be empty');
        });

        it('should throw when queryText is whitespace only and vector service exists', async () => {
            (engine as unknown as Record<string, unknown>)['_noteVectorService'] = {
                FindNearest: vi.fn().mockReturnValue([]),
            };

            await expect(engine.FindSimilarAgentNotes('   '))
                .rejects.toThrow('queryText cannot be empty');
        });
    });

    // ======================================================================
    // composeNoteFilters — scope-only filter.
    //
    // Status filtering is NOT performed here — the vector store is kept in sync
    // with persisted Status by MJAIAgentNoteEntityServer.Save/Delete. Retrieval
    // just scope-filters the vector hits. See composeNoteFilters() doc comment.
    // ======================================================================

    describe('composeNoteFilters', () => {
        let testEngine: TestableAIEngine;

        const buildNoteMetadata = (
            id: string,
            overrides: Partial<NoteEmbeddingMetadata> = {}
        ): NoteEmbeddingMetadata => ({
            id,
            agentId: 'agent-1',
            userId: null,
            companyId: null,
            type: 'Preference',
            noteText: 'test note',
            noteEntity: {} as never,
            ...overrides,
        });

        beforeEach(() => {
            testEngine = new TestableAIEngine();
        });

        it('should return true only for unscoped global notes when no scope filters are set', () => {
            const filter = testEngine.invokeComposeNoteFilters();
            expect(filter(buildNoteMetadata('note-global', { agentId: null }))).toBe(true);
            expect(filter(buildNoteMetadata('note-agent-scoped'))).toBe(false);
        });

        it('should return true when agentId matches', () => {
            const filter = testEngine.invokeComposeNoteFilters('agent-1');
            expect(filter(buildNoteMetadata('note-1'))).toBe(true);
        });

        it('should return false when agentId does not match', () => {
            const filter = testEngine.invokeComposeNoteFilters('different-agent');
            expect(filter(buildNoteMetadata('note-1'))).toBe(false);
        });

        it('should compose with additionalFilter (accept path)', () => {
            const acceptsPreference = (m: NoteEmbeddingMetadata) => m.type === 'Preference';
            const filter = testEngine.invokeComposeNoteFilters('agent-1', undefined, undefined, acceptsPreference);
            expect(filter(buildNoteMetadata('note-1'))).toBe(true);
        });

        it('should compose with additionalFilter (reject path)', () => {
            const rejectsPreference = (m: NoteEmbeddingMetadata) => m.type === 'Constraint';
            const filter = testEngine.invokeComposeNoteFilters('agent-1', undefined, undefined, rejectsPreference);
            expect(filter(buildNoteMetadata('note-1'))).toBe(false);
        });

        it('should reject scope-matching note when additionalFilter returns false', () => {
            const filter = testEngine.invokeComposeNoteFilters('agent-1', undefined, undefined, () => false);
            expect(filter(buildNoteMetadata('note-1'))).toBe(false);
        });
    });

    // ======================================================================
    // composeExampleFilters — scope-only filter (mirrors composeNoteFilters).
    //
    // Status filtering happens write-side via MJAIAgentExampleEntityServer.
    // Retrieval just scope-filters the vector hits.
    // ======================================================================

    describe('composeExampleFilters', () => {
        let testEngine: TestableAIEngine;

        const buildExampleMetadata = (
            id: string,
            overrides: Partial<ExampleEmbeddingMetadata> = {}
        ): ExampleEmbeddingMetadata => ({
            id,
            agentId: 'agent-1',
            userId: null,
            companyId: null,
            type: 'Positive',
            exampleInput: 'test input',
            exampleOutput: 'test output',
            successScore: null,
            exampleEntity: {} as never,
            ...overrides,
        });

        beforeEach(() => {
            testEngine = new TestableAIEngine();
        });

        it('should return true when no scope filters are set (accept everything)', () => {
            const filter = testEngine.invokeComposeExampleFilters();
            expect(filter(buildExampleMetadata('ex-1'))).toBe(true);
        });

        it('should return true when agentId matches', () => {
            const filter = testEngine.invokeComposeExampleFilters('agent-1');
            expect(filter(buildExampleMetadata('ex-1'))).toBe(true);
        });

        it('should return false when agentId does not match', () => {
            const filter = testEngine.invokeComposeExampleFilters('different-agent');
            expect(filter(buildExampleMetadata('ex-1'))).toBe(false);
        });

        it('should compose with additionalFilter (accept path)', () => {
            const acceptsPositive = (m: ExampleEmbeddingMetadata) => m.type === 'Positive';
            const filter = testEngine.invokeComposeExampleFilters('agent-1', undefined, undefined, acceptsPositive);
            expect(filter(buildExampleMetadata('ex-1'))).toBe(true);
        });

        it('should compose with additionalFilter (reject path)', () => {
            const rejectsPositive = (m: ExampleEmbeddingMetadata) => m.type === 'Negative';
            const filter = testEngine.invokeComposeExampleFilters('agent-1', undefined, undefined, rejectsPositive);
            expect(filter(buildExampleMetadata('ex-1'))).toBe(false);
        });

        it('should reject scope-matching example when additionalFilter returns false', () => {
            const filter = testEngine.invokeComposeExampleFilters('agent-1', undefined, undefined, () => false);
            expect(filter(buildExampleMetadata('ex-1'))).toBe(false);
        });
    });

    // ======================================================================
    // RemoveSingleNoteEmbedding / RemoveSingleExampleEmbedding —
    // write-side invariant maintenance.
    // ======================================================================

    describe('RemoveSingleNoteEmbedding', () => {
        it('should no-op safely when the vector service is not initialized', () => {
            const engine2 = new TestableAIEngine();
            engine2.setNoteVectorServiceForTest(null);
            expect(() => engine2.RemoveSingleNoteEmbedding('note-1')).not.toThrow();
        });

        it('should delegate to SimpleVectorService.RemoveVector with the note ID', () => {
            const engine2 = new TestableAIEngine();
            const removeSpy = vi.fn().mockReturnValue(true);
            engine2.setNoteVectorServiceForTest({ RemoveVector: removeSpy });
            engine2.RemoveSingleNoteEmbedding('note-42');
            expect(removeSpy).toHaveBeenCalledTimes(1);
            expect(removeSpy).toHaveBeenCalledWith('note-42');
        });
    });

    describe('RemoveSingleExampleEmbedding', () => {
        it('should no-op safely when the vector service is not initialized', () => {
            const engine2 = new TestableAIEngine();
            engine2.setExampleVectorServiceForTest(null);
            expect(() => engine2.RemoveSingleExampleEmbedding('ex-1')).not.toThrow();
        });

        it('should delegate to SimpleVectorService.RemoveVector with the example ID', () => {
            const engine2 = new TestableAIEngine();
            const removeSpy = vi.fn().mockReturnValue(true);
            engine2.setExampleVectorServiceForTest({ RemoveVector: removeSpy });
            engine2.RemoveSingleExampleEmbedding('ex-42');
            expect(removeSpy).toHaveBeenCalledTimes(1);
            expect(removeSpy).toHaveBeenCalledWith('ex-42');
        });
    });

    // ======================================================================
    // FindSimilarAgentExamples validation
    // ======================================================================

    describe('FindSimilarAgentExamples', () => {
        it('should throw when queryText is empty and vector service exists', async () => {
            (engine as unknown as Record<string, unknown>)['_exampleVectorService'] = {
                FindNearest: vi.fn().mockReturnValue([]),
            };

            await expect(engine.FindSimilarAgentExamples(''))
                .rejects.toThrow('queryText cannot be empty');
        });
    });

    // ======================================================================
    // Loaded property
    // ======================================================================

    describe('Config load sharing', () => {
        /** Replaces the load with one that records its forceRefresh and lands when the test releases it. */
        function gateLoads(): { Calls: Array<boolean | undefined>; Release: () => void } {
            const calls: Array<boolean | undefined> = [];
            const pending: Array<() => void> = [];
            (engine as unknown as { innerLoad: (forceRefresh?: boolean) => Promise<void> }).innerLoad = (forceRefresh) => {
                calls.push(forceRefresh);
                return new Promise<void>((resolve) => pending.push(resolve));
            };
            (engine as unknown as Record<string, unknown>)['_loaded'] = false;
            return { Calls: calls, Release: () => pending.shift()!() };
        }

        const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

        it('REGRESSION: a forced Config during a running load runs another load after it', async () => {
            const loads = gateLoads();
            const running = engine.Config(false, {} as never);
            const forced = engine.Config(true, {} as never);
            expect(loads.Calls).toEqual([false]);

            loads.Release();
            await running;
            await settle();
            expect(loads.Calls).toEqual([false, true]);

            loads.Release();
            await forced;
        });

        it('a Config without forceRefresh joins the running load', async () => {
            const loads = gateLoads();
            const running = engine.Config(true, {} as never);
            const joined = engine.Config(false, {} as never);

            loads.Release();
            await Promise.all([running, joined]);
            await settle();
            expect(loads.Calls).toEqual([true]);
        });
    });

    describe('Loaded', () => {
        it('should return false when engine is not loaded', () => {
            (engine as unknown as Record<string, unknown>)['_loaded'] = false;
            mockBaseInstance.Loaded = true;
            expect(engine.Loaded).toBe(false);
        });

        it('should return false when base is not loaded', () => {
            (engine as unknown as Record<string, unknown>)['_loaded'] = true;
            mockBaseInstance.Loaded = false;
            expect(engine.Loaded).toBe(false);
        });

        it('should return true when both are loaded', () => {
            (engine as unknown as Record<string, unknown>)['_loaded'] = true;
            mockBaseInstance.Loaded = true;
            expect(engine.Loaded).toBe(true);
        });
    });

    // ======================================================================
    // SystemActions
    // ======================================================================

    describe('SystemActions', () => {
        it('should return empty array initially', () => {
            expect(engine.SystemActions).toEqual([]);
        });
    });

    // ======================================================================
    // RefreshActions — reuse already-cached 'MJ: Actions' metadata via the
    // BaseEngineRegistry instead of loading a second copy into ActionEngineBase
    // (the duplicate-RunView telemetry fix). Only loads the base engine on a miss.
    // ======================================================================

    describe('RefreshActions', () => {
        beforeEach(() => {
            mockTryGetCachedRecords.mockReset();
            mockActionEngineBaseConfig.mockClear();
            actionEngineBaseState.actions = [];
        });

        it('reuses registry-cached Actions and does NOT load ActionEngineBase', async () => {
            mockTryGetCachedRecords.mockReturnValue([
                { Status: 'Active', Name: 'A' },
                { Status: 'Inactive', Name: 'B' },
                { Status: 'Active', Name: 'C' },
            ]);

            const e = AIEngine.Instance;
            await e.RefreshActions(undefined);

            expect(mockTryGetCachedRecords).toHaveBeenCalledWith('MJ: Actions', { unfilteredOnly: true });
            expect(mockActionEngineBaseConfig).not.toHaveBeenCalled();
            // Only Active actions are kept
            expect(e.SystemActions.map((a: { Name: string }) => a.Name)).toEqual(['A', 'C']);
        });

        it('falls back to loading ActionEngineBase when the registry has no cache', async () => {
            mockTryGetCachedRecords.mockReturnValue(null);
            actionEngineBaseState.actions = [
                { Status: 'Active', Name: 'X' },
                { Status: 'Pending', Name: 'Y' },
            ];

            const e = AIEngine.Instance;
            await e.RefreshActions(undefined);

            expect(mockTryGetCachedRecords).toHaveBeenCalledWith('MJ: Actions', { unfilteredOnly: true });
            expect(mockActionEngineBaseConfig).toHaveBeenCalledTimes(1);
            expect(e.SystemActions.map((a: { Name: string }) => a.Name)).toEqual(['X']);
        });

        it('sets an empty actions array when no active actions are found anywhere', async () => {
            mockTryGetCachedRecords.mockReturnValue([{ Status: 'Inactive', Name: 'Z' }]);

            const e = AIEngine.Instance;
            await e.RefreshActions(undefined);

            expect(e.SystemActions).toEqual([]);
        });
    });

    // ======================================================================
    // EmbeddingModelTypeName / LocalEmbeddingModelVendorName constants
    // ======================================================================

    describe('Constants', () => {
        it('should have correct EmbeddingModelTypeName', () => {
            expect(engine.EmbeddingModelTypeName).toBe('Embeddings');
        });

        it('should have correct LocalEmbeddingModelVendorName', () => {
            expect(engine.LocalEmbeddingModelVendorName).toBe('LocalEmbeddings');
        });
    });

    describe('Embedding Cache', () => {
        let mockEmbeddingInstance: any;

        beforeEach(() => {
            mockEmbeddingInstance = {
                EmbedText: vi.fn().mockResolvedValue({
                    success: true,
                    vector: [0.1, 0.2, 0.3]
                })
            };
            const CreateInstanceMock = (MJGlobal.Instance.ClassFactory.CreateInstance as any);
            CreateInstanceMock.mockReturnValue(mockEmbeddingInstance);
            engine.ClearEmbeddingCache();
        });

        it('should cache embedding results and return cached value on subsequent calls', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;
            
            const res1 = await engine.EmbedText(model, 'hello');
            const res2 = await engine.EmbedText(model, 'hello');

            expect(res1).toEqual(res2);
            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(1);
        });

        it('should bypass cache when bypassCache is set to true', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;
            
            await engine.EmbedText(model, 'hello');
            await engine.EmbedText(model, 'hello', undefined, { bypassCache: true });

            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(2);
        });

        it('should not cache results when noCache is set to true', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;
            
            await engine.EmbedText(model, 'hello', undefined, { noCache: true });
            await engine.EmbedText(model, 'hello');

            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(2);
        });

        it('should clear cache when ClearEmbeddingCache is called', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;

            await engine.EmbedText(model, 'hello');
            engine.ClearEmbeddingCache();
            await engine.EmbedText(model, 'hello');

            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(2);
        });

        it('should return null without invoking the provider for empty/whitespace text', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;

            const r1 = await engine.EmbedText(model, '');
            const r2 = await engine.EmbedText(model, '   \n\t  ');

            expect(r1).toBeNull();
            expect(r2).toBeNull();
            expect(mockEmbeddingInstance.EmbedText).not.toHaveBeenCalled();
        });

        it('should deduplicate concurrent calls for the same (model, text) pair', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;

            // Make the provider's promise resolve only when we tell it to
            let resolveProvider: (v: any) => void;
            mockEmbeddingInstance.EmbedText.mockReturnValueOnce(
                new Promise(resolve => { resolveProvider = resolve; })
            );

            const p1 = engine.EmbedText(model, 'concurrent-text');
            const p2 = engine.EmbedText(model, 'concurrent-text');
            const p3 = engine.EmbedText(model, 'concurrent-text');

            // Provider should have been called exactly once even though three
            // callers raced for the same key.
            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(1);

            resolveProvider!({ success: true, vector: [0.5, 0.6] });

            const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
            expect(r1).toEqual(r2);
            expect(r2).toEqual(r3);
        });

        it('should evict failed embedding results from the cache so subsequent calls retry', async () => {
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;

            // First call: provider returns an empty vector (a failure, returned as null)
            mockEmbeddingInstance.EmbedText.mockResolvedValueOnce({ success: false, vector: [] });
            const r1 = await engine.EmbedText(model, 'failtext');
            expect(r1).toBeNull();

            // Second call: provider returns a valid result; cache should not have
            // trapped the failure
            mockEmbeddingInstance.EmbedText.mockResolvedValueOnce({ success: true, vector: [0.9, 0.1] });
            const r2 = await engine.EmbedText(model, 'failtext');
            expect(r2).toEqual({ success: true, vector: [0.9, 0.1] });
            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(2);
        });

        it('should produce identical cache keys regardless of text length (hashed key)', async () => {
            // Sanity check: a very long text reuses the cached result on the second call,
            // proving the key fingerprint is stable.
            const model = { ID: 'model-1', APIName: 'm1', DriverClass: 'd1' } as any;
            const longText = 'x'.repeat(50_000);

            await engine.EmbedText(model, longText);
            await engine.EmbedText(model, longText);

            expect(mockEmbeddingInstance.EmbedText).toHaveBeenCalledTimes(1);
        });
    });

    // ======================================================================
    // Embedding API key resolution (#5056)
    // ======================================================================

    /**
     * A keyed embedding model (Gemini, OpenAI, ...) must be constructed with its provider key even
     * when the caller passes none — the same fallback `PrepareLLMInstance` applies to chat models.
     * `SearchEntity`'s semantic pass embeds the query with the EntityDocument's model and no key,
     * so without the fallback the driver gets `undefined` and the provider rejects the call.
     */
    describe('Embedding API key resolution', () => {
        const keyedModel = { ID: 'model-keyed', Name: 'Gemini Embedding 2', APIName: 'gemini-embedding-2', DriverClass: 'GeminiEmbedding' } as unknown as MJAIModelEntityExtended;
        const mediaContent: ChatMessageContent = [
            { type: 'text', content: 'a caption' },
            { type: 'image_url', content: 'data:image/png;base64,AAAA' }
        ];
        let createInstanceMock: ReturnType<typeof vi.fn>;

        beforeEach(() => {
            vi.mocked(GetAIAPIKey).mockImplementation((driverClass: string) => `env-key-for-${driverClass}`);
            createInstanceMock = MJGlobal.Instance.ClassFactory.CreateInstance as unknown as ReturnType<typeof vi.fn>;
            createInstanceMock.mockReturnValue({
                EmbedText: vi.fn().mockResolvedValue({ vector: [0.1, 0.2] }),
                EmbedContent: vi.fn().mockResolvedValue({ vector: [0.3, 0.4] })
            });
            engine.ClearEmbeddingCache();
        });

        it('EmbedText resolves the driver key when the caller passes none', async () => {
            await engine.EmbedText(keyedModel, 'find me an agent');

            expect(createInstanceMock).toHaveBeenCalledWith(expect.anything(), 'GeminiEmbedding', 'env-key-for-GeminiEmbedding');
        });

        it('EmbedText uses the caller-supplied key instead of the resolved one', async () => {
            await engine.EmbedText(keyedModel, 'find me an agent', 'caller-key');

            expect(createInstanceMock).toHaveBeenCalledWith(expect.anything(), 'GeminiEmbedding', 'caller-key');
        });

        it('EmbedContent with text-only content resolves the driver key when the caller passes none', async () => {
            await engine.EmbedContent(keyedModel, 'find me an agent');

            expect(createInstanceMock).toHaveBeenCalledWith(expect.anything(), 'GeminiEmbedding', 'env-key-for-GeminiEmbedding');
        });

        it('EmbedContent with media content resolves the driver key when the caller passes none', async () => {
            await engine.EmbedContent(keyedModel, mediaContent);

            expect(createInstanceMock).toHaveBeenCalledWith(expect.anything(), 'GeminiEmbedding', 'env-key-for-GeminiEmbedding');
        });

        it('EmbedContent with media content uses the caller-supplied key instead of the resolved one', async () => {
            await engine.EmbedContent(keyedModel, mediaContent, 'caller-key');

            expect(createInstanceMock).toHaveBeenCalledWith(expect.anything(), 'GeminiEmbedding', 'caller-key');
        });
    });

    // ======================================================================
    // Fallback-from-cache sorts with string dates (poisoned cache)
    // ======================================================================

    /**
     * These two fallbacks are the widest exposure of the date-sort crash. `FindSimilarAgentNotes`
     * / `FindSimilarAgentExamples` drop into them whenever the vector service is uninitialized or
     * the query embedding fails — so even a 'Relevant'/'Semantic' call with real input text
     * reaches them. Pre-fix they called `.getTime()` directly, which throws once a cross-server
     * cache event has replaced the cached entities with plain JSON objects whose `__mj_CreatedAt`
     * is a raw ISO string.
     *
     * The getters are shadowed with an own instance property (which wins over the prototype
     * getter) so the sorts can be driven without standing up the engine's config machinery,
     * which this suite mocks away wholesale.
     */
    describe('fallback-from-cache sorts tolerate string dates', () => {
        const OLDER = '2026-08-01T00:00:00.000Z';
        const NEWER = '2026-08-02T00:00:00.000Z';

        function seed(property: 'AgentNotes' | 'AgentExamples', rows: unknown[]): void {
            Object.defineProperty(engine, property, { value: rows, configurable: true, writable: true });
        }

        function callFallback(method: string): Array<Record<string, unknown>> {
            return (engine as unknown as Record<string, (...args: unknown[]) => Array<Record<string, unknown>>>)[method]();
        }

        it('fallbackGetNotesFromCache sorts newest-first instead of throwing', () => {
            seed('AgentNotes', [
                { ID: 'old', Status: 'Active', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: OLDER },
                { ID: 'new', Status: 'Active', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: NEWER },
            ]);

            const results = callFallback('fallbackGetNotesFromCache');

            expect(results.map((r) => (r.note as { ID: string }).ID)).toEqual(['new', 'old']);
            // Similarity 0 signals "no semantic ranking applied" — the fallback's contract.
            expect(results.every((r) => r.similarity === 0)).toBe(true);
        });

        it('fallbackGetNotesFromCache still excludes non-injectable statuses', () => {
            seed('AgentNotes', [
                { ID: 'active', Status: 'Active', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: OLDER },
                { ID: 'provisional', Status: 'Provisional', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: NEWER },
                { ID: 'archived', Status: 'Archived', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: NEWER },
            ]);

            const results = callFallback('fallbackGetNotesFromCache');

            expect(results.map((r) => (r.note as { ID: string }).ID)).toEqual(['provisional', 'active']);
        });

        it('fallbackGetExamplesFromCache breaks a SuccessScore tie by date instead of throwing', () => {
            seed('AgentExamples', [
                { ID: 'old', Status: 'Active', SuccessScore: 5, AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: OLDER },
                { ID: 'new', Status: 'Active', SuccessScore: 5, AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: NEWER },
            ]);

            const results = callFallback('fallbackGetExamplesFromCache');

            expect(results.map((r) => (r.example as { ID: string }).ID)).toEqual(['new', 'old']);
        });

        it('fallbackGetExamplesFromCache still ranks by SuccessScore first', () => {
            seed('AgentExamples', [
                { ID: 'low-but-new', Status: 'Active', SuccessScore: 1, AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: NEWER },
                { ID: 'high-but-old', Status: 'Active', SuccessScore: 9, AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: OLDER },
            ]);

            const results = callFallback('fallbackGetExamplesFromCache');

            expect(results.map((r) => (r.example as { ID: string }).ID)).toEqual(['high-but-old', 'low-but-new']);
        });

        it('handles a mixed array of real Date and string dates', () => {
            seed('AgentNotes', [
                { ID: 'string-old', Status: 'Active', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: OLDER },
                { ID: 'date-new', Status: 'Active', AgentID: null, UserID: null, CompanyID: null, __mj_CreatedAt: new Date(NEWER) },
            ]);

            const results = callFallback('fallbackGetNotesFromCache');

            expect(results.map((r) => (r.note as { ID: string }).ID)).toEqual(['date-new', 'string-old']);
        });
    });

    // ======================================================================
    // Stored vectors: binary column first, JSON column as the fallback
    // ======================================================================

    describe('stored embedding vectors (binary + JSON columns)', () => {
        // Values chosen to be exact in float32, so a binary round-trip compares equal.
        const BINARY_VEC = [0.5, 0.25, -1];
        const JSON_VEC = [0.125, 2, 4];

        interface StoredVectorRow {
            ID: string;
            Status: string;
            EmbeddingVector: string | null;
            EmbeddingVectorBinary: string | null;
            EmbeddingModelID: string | null;
            AgentID: string;
            UserID: string | null;
            CompanyID: string | null;
            Type: string;
            Note?: string;
            ExampleInput?: string;
            ExampleOutput?: string;
            SuccessScore?: number;
        }

        const baseState = mockBaseInstance as unknown as { AgentNotes: StoredVectorRow[]; AgentExamples: StoredVectorRow[]; Models: unknown[] };
        const LOCAL_MODEL = { ID: 'local-model', Name: 'Local', IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings', PowerRank: 9 };

        function row(id: string, binary: string | null, json: string | null): StoredVectorRow {
            return {
                ID: id, Status: 'Active', EmbeddingVector: json, EmbeddingVectorBinary: binary, EmbeddingModelID: LOCAL_MODEL.ID,
                AgentID: 'a1', UserID: null, CompanyID: null, Type: 'Preference',
                Note: `note ${id}`, ExampleInput: 'in', ExampleOutput: 'out', SuccessScore: 1,
            };
        }

        /** The entries the engine handed to the most recently constructed vector service. */
        function loadedEntries(): Array<{ key: string; vector: ArrayLike<number> }> {
            const service = createdVectorServices[createdVectorServices.length - 1];
            expect(service).toBeDefined();
            expect(service.LoadVectors).toHaveBeenCalledTimes(1);
            return service.LoadVectors.mock.calls[0][0] as Array<{ key: string; vector: ArrayLike<number> }>;
        }

        function vectorOf(entries: Array<{ key: string; vector: ArrayLike<number> }>, key: string): number[] | undefined {
            const entry = entries.find(e => e.key === key);
            return entry ? Array.from(entry.vector) : undefined;
        }

        beforeEach(() => {
            createdVectorServices.length = 0;
            baseState.Models = [LOCAL_MODEL];
        });

        afterEach(() => {
            baseState.AgentNotes = [];
            baseState.AgentExamples = [];
            baseState.Models = [];
        });

        const cases = [
            { label: 'notes', set: (rows: StoredVectorRow[]) => { baseState.AgentNotes = rows; }, refresh: (e: AIEngine) => e.RefreshNoteEmbeddings() },
            { label: 'examples', set: (rows: StoredVectorRow[]) => { baseState.AgentExamples = rows; }, refresh: (e: AIEngine) => e.RefreshExampleEmbeddings() },
        ];

        for (const c of cases) {
            describe(`Refresh (${c.label})`, () => {
                it('loads a record that has only the binary column', async () => {
                    c.set([row('bin-only', Float32VectorToBase64(BINARY_VEC), null)]);
                    await c.refresh(engine);
                    expect(vectorOf(loadedEntries(), 'bin-only')).toEqual(BINARY_VEC);
                });

                it('prefers the binary column over a disagreeing JSON column', async () => {
                    c.set([row('both', Float32VectorToBase64(BINARY_VEC), JSON.stringify(JSON_VEC))]);
                    await c.refresh(engine);
                    const entries = loadedEntries();
                    expect(entries[0].vector).toBeInstanceOf(Float32Array);
                    expect(vectorOf(entries, 'both')).toEqual(BINARY_VEC);
                });

                it('falls back to JSON when the binary column is invalid', async () => {
                    // 3 bytes — not a whole number of float32 values
                    const partialFloat = Buffer.from([1, 2, 3]).toString('base64');
                    // a NaN — whole floats but not finite
                    const nonFinite = Float32VectorToBase64([1, Number.NaN]);
                    c.set([
                        row('partial', partialFloat, JSON.stringify(JSON_VEC)),
                        row('nan', nonFinite, JSON.stringify(JSON_VEC)),
                        row('empty', '', JSON.stringify(JSON_VEC)),
                    ]);
                    await c.refresh(engine);
                    const entries = loadedEntries();
                    expect(vectorOf(entries, 'partial')).toEqual(JSON_VEC);
                    expect(vectorOf(entries, 'nan')).toEqual(JSON_VEC);
                    expect(vectorOf(entries, 'empty')).toEqual(JSON_VEC);
                });

                it('skips a record with neither column, and malformed JSON does not abort the refresh', async () => {
                    c.set([
                        row('none', null, null),
                        row('bad-json', null, '{not json'),
                        row('good', null, JSON.stringify(JSON_VEC)),
                        row('good-bin', Float32VectorToBase64(BINARY_VEC), null),
                    ]);
                    await expect(c.refresh(engine)).resolves.toBeUndefined();
                    const entries = loadedEntries();
                    expect(entries.map(e => e.key).sort()).toEqual(['good', 'good-bin']);
                    expect(vectorOf(entries, 'good')).toEqual(JSON_VEC);
                    expect(vectorOf(entries, 'good-bin')).toEqual(BINARY_VEC);
                });
            });
        }

        describe('AddOrUpdateSingleNoteEmbedding', () => {
            it('adds the binary vector in preference to the JSON one', () => {
                const engine2 = TestableAIEngine.CreateForTest();
                const service = { RemoveVector: vi.fn().mockReturnValue(true), AddOrUpdateVector: vi.fn() };
                engine2.setNoteVectorServiceForTest(service);
                engine2.AddOrUpdateSingleNoteEmbedding(row('n1', Float32VectorToBase64(BINARY_VEC), JSON.stringify(JSON_VEC)) as never);
                expect(service.AddOrUpdateVector).toHaveBeenCalledTimes(1);
                const [key, vector] = service.AddOrUpdateVector.mock.calls[0] as [string, ArrayLike<number>];
                expect(key).toBe('n1');
                expect(Array.from(vector)).toEqual(BINARY_VEC);
                expect(service.RemoveVector).not.toHaveBeenCalled();
            });

            it('removes the note when it has no usable vector, instead of throwing', () => {
                const engine2 = TestableAIEngine.CreateForTest();
                const service = { RemoveVector: vi.fn().mockReturnValue(true), AddOrUpdateVector: vi.fn() };
                engine2.setNoteVectorServiceForTest(service);
                expect(() => engine2.AddOrUpdateSingleNoteEmbedding(row('n2', null, '{not json') as never)).not.toThrow();
                engine2.AddOrUpdateSingleNoteEmbedding(row('n3', null, null) as never);
                expect(service.AddOrUpdateVector).not.toHaveBeenCalled();
                expect(service.RemoveVector.mock.calls).toEqual([['n2'], ['n3']]);
            });
        });

        describe('AddOrUpdateSingleExampleEmbedding', () => {
            it('falls back to JSON when the binary column is invalid', () => {
                const engine2 = TestableAIEngine.CreateForTest();
                const service = { RemoveVector: vi.fn().mockReturnValue(true), AddOrUpdateVector: vi.fn() };
                engine2.setExampleVectorServiceForTest(service);
                engine2.AddOrUpdateSingleExampleEmbedding(row('e1', Buffer.from([9]).toString('base64'), JSON.stringify(JSON_VEC)) as never);
                const [key, vector] = service.AddOrUpdateVector.mock.calls[0] as [string, ArrayLike<number>];
                expect(key).toBe('e1');
                expect(Array.from(vector)).toEqual(JSON_VEC);
            });

            it('removes the example when it has no usable vector, instead of throwing', () => {
                const engine2 = TestableAIEngine.CreateForTest();
                const service = { RemoveVector: vi.fn().mockReturnValue(true), AddOrUpdateVector: vi.fn() };
                engine2.setExampleVectorServiceForTest(service);
                expect(() => engine2.AddOrUpdateSingleExampleEmbedding(row('e2', null, '[1, "x"]') as never)).not.toThrow();
                expect(service.AddOrUpdateVector).not.toHaveBeenCalled();
                expect(service.RemoveVector).toHaveBeenCalledWith('e2');
            });
        });
    });

    // ======================================================================
    // FindActiveAgentConfigurationPreset
    // ======================================================================
    describe('FindActiveAgentConfigurationPreset', () => {
        it('matches Name before DisplayName, trims and compares case-insensitively, and excludes inactive presets', () => {
            const activePresets = [
                {
                    ID: 'p-1',
                    AgentID: 'agent-1',
                    Name: 'Standard',
                    DisplayName: 'Draft',
                    Status: 'Active',
                },
                {
                    ID: 'p-2',
                    AgentID: 'agent-1',
                    Name: 'Draft',
                    DisplayName: 'Draft Mode (Fast)',
                    Status: 'Active',
                },
            ];
            mockBaseInstance.GetAgentConfigurationPresets.mockImplementation((agentId: string, activeOnly = true) => {
                if (agentId !== 'agent-1') return [];
                const all = [
                    ...activePresets,
                    {
                        ID: 'p-inactive',
                        AgentID: 'agent-1',
                        Name: 'Retired',
                        DisplayName: 'Retired Mode',
                        Status: 'Inactive',
                    },
                ];
                return activeOnly ? all.filter((p) => p.Status === 'Active') : all;
            });

            // Name beats DisplayName when another preset has DisplayName='Draft'
            expect(engine.FindActiveAgentConfigurationPreset('agent-1', '  draft  ')?.ID).toBe('p-2');
            // Falls back to DisplayName when no Name matches, trimmed and case-insensitive
            expect(engine.FindActiveAgentConfigurationPreset('agent-1', '  DRAFT MODE (FAST) ')?.ID).toBe('p-2');
            // Excludes inactive presets because GetAgentConfigurationPresets(agentId, true) is used
            expect(engine.FindActiveAgentConfigurationPreset('agent-1', 'Retired')).toBeUndefined();
            // Blank presetName returns undefined
            expect(engine.FindActiveAgentConfigurationPreset('agent-1', '   ')).toBeUndefined();
        });
    });

    // ======================================================================
    // Startup Registration & delayed startup
    // ======================================================================
    describe('default local embedding model and model-aware loading', () => {
        const base = mockBaseInstance as unknown as { Models: unknown[]; AgentNotes: unknown[]; GetEffectiveModelConfiguration: ReturnType<typeof vi.fn> };
        const local = (name: string, rank: number, extra: Record<string, unknown> = {}) => ({
            ID: `id-${name}`, Name: name, IsActive: true, AIModelType: 'Embeddings', Vendor: 'LocalEmbeddings',
            PowerRank: rank, APIName: `Xenova/${name}`, DriverClass: 'LocalEmbedding', ModelVendors: [], ...extra,
        });
        let driver: { EmbedText: ReturnType<typeof vi.fn> };

        beforeEach(() => {
            base.Models = [local('mpnet', 9), local('gte', 7), local('retired', 99, { IsActive: false })];
            driver = { EmbedText: vi.fn().mockResolvedValue({ vector: [0.1, 0.2] }) };
            (MJGlobal.Instance.ClassFactory.CreateInstance as unknown as ReturnType<typeof vi.fn>).mockReturnValue(driver);
            engine.ClearEmbeddingCache();
            resetDefault();
        });

        /** Forgets the default resolved for this process, as a restart does. */
        const resetDefault = () => {
            (engine as unknown as { _defaultLocalEmbeddingModelID: string | null | undefined })._defaultLocalEmbeddingModelID = undefined;
        };

        /** Resolves the default with MJ_DEFAULT_LOCAL_EMBEDDING_MODEL set to `name`. */
        const withDefault = <T>(name: string, fn: () => T): T => {
            process.env.MJ_DEFAULT_LOCAL_EMBEDDING_MODEL = name;
            try {
                resetDefault();
                return fn();
            } finally {
                delete process.env.MJ_DEFAULT_LOCAL_EMBEDDING_MODEL;
            }
        };

        afterEach(() => {
            resetDefault();
            base.Models = [];
            base.AgentNotes = [];
            base.GetEffectiveModelConfiguration.mockReturnValue(null);
        });

        it('breaks PowerRank ties by name, so every process picks the same default', () => {
            base.Models = [local('zeta', 9), local('alpha', 9)];
            expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('alpha');
        });

        it('never picks an inactive model', () => {
            expect(engine.LocalEmbeddingModels.map(m => m.Name)).toEqual(['mpnet', 'gte']);
            expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('mpnet');
        });

        it('reads the default from MJ_DEFAULT_LOCAL_EMBEDDING_MODEL, case-insensitively, over PowerRank', () => {
            withDefault('GTE', () => expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('gte'));
        });

        it('turns local embedding off, with an error, when the configured model is missing or inactive', () => {
            withDefault('retired', () => {
                expect(engine.DefaultLocalEmbeddingModel).toBeNull();
                expect(engine.DefaultLocalEmbeddingModel).toBeNull();
            });
            expect(vi.mocked(LogError)).toHaveBeenCalledTimes(1);
        });

        it('keeps the resolved default for the process, even if the catalog ranks change', () => {
            expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('mpnet');
            base.Models = [local('mpnet', 9), local('gte', 70)];
            expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('mpnet');
            resetDefault();
            expect(engine.DefaultLocalEmbeddingModel?.Name).toBe('gte');
        });

        it('EmbedTextLocal embeds with the default model', async () => {
            const result = await withDefault('gte', () => engine.EmbedTextLocal('hello'));
            expect(result?.model.Name).toBe('gte');
            expect(driver.EmbedText).toHaveBeenCalledWith(expect.objectContaining({ model: 'Xenova/gte' }));
        });

        it('returns null, and caches nothing, when the driver returns an empty vector', async () => {
            driver.EmbedText.mockResolvedValue({ vector: [] });
            // the second call shares the first one's in-flight inference
            expect(await Promise.all([engine.EmbedTextLocal('hello'), engine.EmbedTextLocal('hello')])).toEqual([null, null]);
            expect(driver.EmbedText).toHaveBeenCalledTimes(1);
            driver.EmbedText.mockResolvedValue({ vector: [0.3] });
            expect((await engine.EmbedTextLocal('hello'))?.result.vector).toEqual([0.3]);
        });

        it('applies the catalog prefix for the input type and passes the vendor row token cap', async () => {
            const gemma = local('gemma', 10, {
                ModelVendors: [{ ID: 'mv-1', VendorID: 'v-1', DriverClass: 'LocalEmbedding', APIName: 'Xenova/gemma', MaxInputTokens: 8192 }],
            });
            base.GetEffectiveModelConfiguration.mockReturnValue({ Embedding: { QueryPrefix: 'q: ', DocumentPrefix: 'd: ' } });

            await engine.EmbedText(gemma as never, 'red planet', undefined, { inputType: 'query' });
            await engine.EmbedText(gemma as never, 'Mars');

            expect(base.GetEffectiveModelConfiguration).toHaveBeenCalledWith('id-gemma', 'mv-1');
            expect(driver.EmbedText.mock.calls[0][0]).toMatchObject({ text: 'q: red planet', inputType: 'query', maxInputTokens: 8192 });
            expect(driver.EmbedText.mock.calls[1][0]).toMatchObject({ text: 'd: Mars', maxInputTokens: 8192 });
        });

        it('reads prefixes and the token cap from the inference-provider row, not the model-developer row', async () => {
            const gemini = local('gemini-like', 5, {
                ModelVendors: [
                    { ID: 'mv-dev', VendorID: 'v-1', TypeID: 'model-developer', DriverClass: 'LocalEmbedding', APIName: 'Xenova/gemini-like', MaxInputTokens: null },
                    { ID: 'mv-inf', VendorID: 'v-1', TypeID: 'inference', DriverClass: 'LocalEmbedding', APIName: 'Xenova/gemini-like', MaxInputTokens: 2048 },
                ],
            });
            expect(engine.PrepareEmbeddingInput(gemini as never, ['x'], 'query', 'v-1').maxInputTokens).toBe(2048);
            expect(base.GetEffectiveModelConfiguration).toHaveBeenLastCalledWith('id-gemini-like', 'mv-inf');
        });

        it('keys the cache on the prefixed text, so a prefix edit is not served a stale vector', async () => {
            const model = local('cached', 5);
            await engine.EmbedText(model as never, 'same text');
            await engine.EmbedText(model as never, 'same text');
            expect(driver.EmbedText).toHaveBeenCalledTimes(1);
            base.GetEffectiveModelConfiguration.mockReturnValue({ Embedding: { DocumentPrefix: 'd: ' } });
            await engine.EmbedText(model as never, 'same text');
            expect(driver.EmbedText).toHaveBeenCalledTimes(2);
        });

        it('caches each input type, an omitted one included, and each dimension separately', async () => {
            const model = local('cohere-like', 5);
            await engine.EmbedText(model as never, 'same text', undefined, { inputType: 'query' });
            await engine.EmbedText(model as never, 'same text', undefined, { inputType: 'document' });
            await engine.EmbedText(model as never, 'same text', undefined, { inputType: 'document', dimensions: 256 });
            await engine.EmbedText(model as never, 'same text');
            expect(driver.EmbedText).toHaveBeenCalledTimes(4); // an omitted input type can map differently from 'document'
        });

        it('embeds the agent-memory search text as a query', async () => {
            const engine2 = TestableAIEngine.CreateForTest();
            engine2.setNoteVectorServiceForTest({ RemoveVector: vi.fn(), AddOrUpdateVector: vi.fn(), FindNearestAsync: vi.fn().mockResolvedValue([]) } as never);
            const embedLocal = vi.spyOn(engine2, 'EmbedTextLocal').mockResolvedValue(null);
            vi.spyOn(engine2 as unknown as { ensureEmbeddingsGenerated: () => Promise<void> }, 'ensureEmbeddingsGenerated').mockResolvedValue();
            await engine2.FindSimilarAgentNotes('what charts does the user like?');
            expect(embedLocal).toHaveBeenCalledWith('what charts does the user like?', { inputType: 'query' });
        });

        it('skips query embedding in FindSimilarAgentNotes and FindSimilarAgentExamples when no vector candidate matches filter', async () => {
            const engine2 = TestableAIEngine.CreateForTest();
            const findNearestNotes = vi.fn().mockResolvedValue([]);
            const findNearestExamples = vi.fn().mockResolvedValue([]);
            const hasMatchingNotes = vi.fn().mockReturnValue(false);
            const hasMatchingExamples = vi.fn().mockReturnValue(false);
            engine2.setNoteVectorServiceForTest({
                RemoveVector: vi.fn(),
                AddOrUpdateVector: vi.fn(),
                FindNearestAsync: findNearestNotes,
                HasMatching: hasMatchingNotes,
            } as never);
            engine2.setExampleVectorServiceForTest({
                RemoveVector: vi.fn(),
                AddOrUpdateVector: vi.fn(),
                FindNearestAsync: findNearestExamples,
                HasMatching: hasMatchingExamples,
            } as never);
            const embedLocal = vi.spyOn(engine2, 'EmbedTextLocal');
            vi.spyOn(engine2 as unknown as { ensureEmbeddingsGenerated: () => Promise<void> }, 'ensureEmbeddingsGenerated').mockResolvedValue();

            const notes = await engine2.FindSimilarAgentNotes('what charts?', 'agent-empty');
            const examples = await engine2.FindSimilarAgentExamples('how to query?', 'agent-empty');

            expect(notes).toEqual([]);
            expect(examples).toEqual([]);
            expect(hasMatchingNotes).toHaveBeenCalledTimes(1);
            expect(hasMatchingExamples).toHaveBeenCalledTimes(1);
            expect(embedLocal).not.toHaveBeenCalled();
            expect(findNearestNotes).not.toHaveBeenCalled();
            expect(findNearestExamples).not.toHaveBeenCalled();
        });

        it('loads only notes embedded by the default model, and warns with the count left out', () => {
            const vec = JSON.stringify([1, 0]);
            const note = (id: string, modelID: string | null, json: string | null = vec) => ({
                ID: id, Status: 'Active', EmbeddingVector: json, EmbeddingVectorBinary: null, EmbeddingModelID: modelID,
                AgentID: 'a1', UserID: null, CompanyID: null, Type: 'Preference', Note: id,
            });
            base.AgentNotes = [note('current', 'id-mpnet'), note('stale', 'id-gte'), note('never-embedded', null, null), note('no-model', null)];
            createdVectorServices.length = 0;

            return engine.RefreshNoteEmbeddings().then(() => {
                const loaded = createdVectorServices[0].LoadVectors.mock.calls[0][0] as Array<{ key: string }>;
                expect(loaded.map(e => e.key)).toEqual(['current']);
                expect(vi.mocked(LogWarning)).toHaveBeenCalledWith(expect.stringContaining('left out 2 agent note(s)'));
            });
        });

        it('constructs both _noteVectorService and _exampleVectorService with Precision: float32', async () => {
            createdVectorServices.length = 0;
            base.AgentNotes = [];
            base.AgentExamples = [];
            await engine.RefreshNoteEmbeddings();
            await engine.RefreshExampleEmbeddings();
            expect(createdVectorServices).toHaveLength(2);
            expect(createdVectorServices[0].options).toEqual({ Precision: 'float32' });
            expect(createdVectorServices[1].options).toEqual({ Precision: 'float32' });
        });

        it('drops a saved note embedded by another model instead of adding it to the index', () => {
            const engine2 = TestableAIEngine.CreateForTest();
            const service = { RemoveVector: vi.fn().mockReturnValue(true), AddOrUpdateVector: vi.fn() };
            engine2.setNoteVectorServiceForTest(service);
            engine2.AddOrUpdateSingleNoteEmbedding({ ID: 'n1', EmbeddingModelID: 'id-gte', EmbeddingVector: '[1,0]', EmbeddingVectorBinary: null } as never);
            expect(service.AddOrUpdateVector).not.toHaveBeenCalled();
            expect(service.RemoveVector).toHaveBeenCalledWith('n1');
        });
    });

    describe('Config partial-load retry when AIEngineBase fails to mark Loaded', () => {
        it('retries AIEngineBase.Config on subsequent Config(false) and EnsureLoaded() calls when the base engine stayed unloaded', async () => {
            const engine2 = TestableAIEngine.CreateForTest();
            const originalLoaded = mockBaseInstance.Loaded;
            let baseConfigCalls = 0;
            mockBaseInstance.Config.mockImplementation(async () => {
                baseConfigCalls++;
                // First call simulates a transient SQL timeout where AIEngineBase catches the error
                // and leaves Loaded=false; second call succeeds.
                mockBaseInstance.Loaded = baseConfigCalls >= 2;
            });

            try {
                mockBaseInstance.Loaded = false;
                await engine2.Config(false);
                expect(baseConfigCalls).toBe(1);
                expect(engine2.Loaded).toBe(false);

                // Subsequent Config(false) must NOT short-circuit when base stayed unloaded
                await engine2.Config(false);
                expect(baseConfigCalls).toBe(2);
                expect(engine2.Loaded).toBe(true);

                // Once loaded, EnsureLoaded() is idempotent
                await engine2.EnsureLoaded();
                expect(baseConfigCalls).toBe(2);
            } finally {
                mockBaseInstance.Loaded = originalLoaded;
                mockBaseInstance.Config.mockResolvedValue(undefined);
            }
        });

        it('retries via EnsureLoaded() after a partial base load failure', async () => {
            const engine2 = TestableAIEngine.CreateForTest();
            const originalLoaded = mockBaseInstance.Loaded;
            let baseConfigCalls = 0;
            mockBaseInstance.Config.mockImplementation(async () => {
                baseConfigCalls++;
                mockBaseInstance.Loaded = baseConfigCalls >= 2;
            });

            try {
                mockBaseInstance.Loaded = false;
                await engine2.EnsureLoaded();
                expect(baseConfigCalls).toBe(1);
                expect(engine2.Loaded).toBe(false);

                await engine2.EnsureLoaded();
                expect(baseConfigCalls).toBe(2);
                expect(engine2.Loaded).toBe(true);
            } finally {
                mockBaseInstance.Loaded = originalLoaded;
                mockBaseInstance.Config.mockResolvedValue(undefined);
            }
        });
    });

    describe('Startup Registration', () => {
        it('should be registered with StartupManager as a deferred engine with a 15s delay', () => {
            const registrations = mockStartupManagerInstance.GetRegistrations();
            const aiEngineReg = registrations.find((r: any) => r.constructor.name === 'AIEngine');
            
            expect(aiEngineReg).toBeDefined();
            expect(aiEngineReg.options.deferred).toBe(true);
            expect(aiEngineReg.options.deferredDelay).toBe(15000);
            expect(aiEngineReg.options.description).toContain('Server-side AI Engine and Embeddings Pre-Warming');
        });
    });
});
