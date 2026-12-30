/**
 * Unit tests for {@link AgentRunner.ProcessAgentArtifacts} — specifically the branch-widened
 * `conversationDetailId?: string | undefined` contract added for realtime voice delegations:
 * outside a conversation context the artifact + version are still created, but the
 * previous-artifact lookup and the `ConversationDetailArtifact` junction link are SKIPPED.
 *
 * The DB-backed helpers (FindPreviousArtifactForMessage / LinkArtifactToConversationDetail /
 * GetMaxVersionForArtifact / CheckForDuplicateVersion) are overridden on a test subclass, the
 * provider is a fake entity factory, and AIEngine is module-mocked. No DB, no network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo, IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import type {
    BaseAgentNextStep,
    ExecuteAgentParams,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';

// Controllable agent cache — ProcessAgentArtifacts reads ArtifactCreationMode from it.
const engineAgents: Array<{ ID: string; Name: string; ArtifactCreationMode?: string; DefaultArtifactTypeID?: string }> = [];
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                Config: vi.fn(async () => undefined),
                get Agents() { return engineAgents; },
            };
        },
    },
}));

import { ArtifactMetadataEngine } from '@memberjunction/core-entities';
import { AgentRunner } from '../AgentRunner';
import { BaseAgent } from '../base-agent';

interface FakeEntity {
    [key: string]: unknown;
    ID: string;
    Save: () => Promise<boolean>;
    Load: (id: string) => Promise<boolean>;
    NewRecord: () => void;
}

function makeEntity(id: string, overrides: Partial<FakeEntity> = {}): FakeEntity {
    return {
        ID: id,
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        NewRecord: vi.fn(),
        ...overrides,
    };
}

/**
 * Real UUIDs throughout. Ids reach raw `ExtraFilter` fragments, and the runner rejects any id that
 * is not UUID-shaped — a fixture like `'art-B'` would silently exercise the REJECTION path while
 * appearing to test the happy one, which is how the injection assertion below used to pass by
 * accident (its two fixtures merely differed).
 */
const TARGET_UUID = '7a1b2c3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d';
const SOURCE_UUID = '9f8e7d6c-5b4a-4938-8271-6a5b4c3d2e1f';
const OTHER_UUID = '11112222-3333-4444-5555-666677778888';
const PRIOR_UUID = 'aaaabbbb-cccc-4ddd-8eee-ffff00001111';
const SQL_INJECTION = "' OR '1'='1";

/** How the fake provider answers the existence + authorization probe. */
interface ArtifactWorld {
    /** artifactId (lowercased) → owning user id. A missing key means "no such artifact". */
    owners: Map<string, string>;
    /** artifactIds (lowercased) the context user holds a CanEdit grant on. */
    grants: Set<string>;
    /** When set, RunViews throws instead of answering. */
    throws?: string;
}

function world(overrides: Partial<ArtifactWorld> = {}): ArtifactWorld {
    const defaultOwners = new Map<string, string>([
        [SOURCE_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001'],
        [PRIOR_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001'],
    ]);
    return {
        owners: overrides.owners ?? defaultOwners,
        grants: overrides.grants ?? new Set(),
        throws: overrides.throws,
    };
}

/** Pulls the value out of either a literal `Field='value'` or parameterized `Field=@param` fragment so the fake can answer by id. */
function filterValue(view: RunViewParams, field: string): string {
    const filter = (view.ExtraFilter as string | undefined) ?? '';
    const literalMatch = new RegExp(`${field}='([^']*)'`).exec(filter);
    if (literalMatch) {
        return literalMatch[1];
    }
    const paramMatch = new RegExp(`${field}=@([A-Za-z0-9_]+)`).exec(filter);
    if (paramMatch && view.Parameters) {
        const raw = view.Parameters[paramMatch[1]];
        if (Array.isArray(raw)) {
            return raw.length > 0 ? String(raw[0]) : '';
        }
        return raw != null ? String(raw) : '';
    }
    return '';
}

/**
 * Provider handing out fakes per entity name and recording every request.
 *
 * `RunViews` answers the target-vetting probe (does the artifact exist, may this user add to it)
 * from `world`, and every batch is recorded so tests can assert on the ExtraFilter fragments
 * themselves — which is where id escaping has to be proven.
 */
function makeProvider(factory: (entityName: string) => FakeEntity, w: ArtifactWorld = world()): {
    provider: IMetadataProvider;
    requested: string[];
    runViewsCalls: RunViewParams[][];
} {
    const requested: string[] = [];
    const runViewsCalls: RunViewParams[][] = [];
    const answerView = (view: RunViewParams): RunViewResult => {
        if (view.EntityName === 'MJ: Artifacts') {
            const id = filterValue(view, 'ID');
            const owner = w.owners.get(id.toLowerCase());
            return {
                Success: true,
                Results: owner === undefined ? [] : [{ ID: id, UserID: owner }],
            } as unknown as RunViewResult;
        }
        if (view.EntityName === 'MJ: Artifact Permissions') {
            const id = filterValue(view, 'ArtifactID');
            return {
                Success: true,
                Results: w.grants.has(id.toLowerCase())
                    ? [{ ID: 'perm-1', CanRead: true, CanEdit: true, CanDelete: false, CanShare: false }]
                    : [],
            } as unknown as RunViewResult;
        }
        return { Success: true, Results: [] } as unknown as RunViewResult;
    };
    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            requested.push(entityName);
            return factory(entityName);
        }),
        RunView: vi.fn(async (view: RunViewParams): Promise<RunViewResult> => {
            runViewsCalls.push([view]);
            if (w.throws) {
                throw new Error(w.throws);
            }
            return answerView(view);
        }),
        RunViews: vi.fn(async (params: RunViewParams[]): Promise<RunViewResult[]> => {
            runViewsCalls.push(params);
            if (w.throws) {
                throw new Error(w.throws);
            }
            return params.map(answerView);
        }),
    } as unknown as IMetadataProvider;
    return { provider, requested, runViewsCalls };
}

/** Overrides the four DB-backed helpers with controllable spies. */
class TestableAgentRunner extends AgentRunner {
    public PreviousArtifact: { artifactId: string; versionNumber: number } | null = null;
    public FindPreviousSpy = vi.fn();
    public LinkSpy = vi.fn();
    public MaxVersion = 0;
    public MaxVersionSpy = vi.fn();
    public DuplicateVersionId: string | null = null;
    public DuplicateSpy = vi.fn();

    public override async FindPreviousArtifactForMessage(
        conversationDetailId: string
    ): Promise<{ artifactId: string; versionNumber: number } | null> {
        this.FindPreviousSpy(conversationDetailId);
        return this.PreviousArtifact;
    }

    protected override async LinkArtifactToConversationDetail(
        versionId: string,
        conversationDetailId: string,
        artifactId: string,
        versionNumber: number
    ): Promise<{ artifactId: string; versionId: string; versionNumber: number }> {
        this.LinkSpy(versionId, conversationDetailId, artifactId, versionNumber);
        return { artifactId, versionId, versionNumber };
    }

    public override async GetMaxVersionForArtifact(artifactId: string): Promise<number> {
        this.MaxVersionSpy(artifactId);
        return this.MaxVersion;
    }

    protected override async CheckForDuplicateVersion(artifactId: string): Promise<string | null> {
        this.DuplicateSpy(artifactId);
        return this.DuplicateVersionId;
    }

    /** artifactId (lowercased) → TypeID for an existing artifact being versioned. */
    public ExistingArtifactTypes = new Map<string, string>();

    protected override async GetArtifactTypeIDForArtifact(artifactId: string): Promise<string | null> {
        return this.ExistingArtifactTypes.get(artifactId.toLowerCase()) ?? null;
    }
}

/** Artifact types the engine answers with; ids are the runner's built-in JSON type plus two others. */
const JSON_TYPE_ID = 'ae674c7e-ea0d-49ea-89e4-0649f5eb20d4';
const IMAGE_TYPE_ID = 'b1b2b3b4-c5c6-4d7d-8e8e-f9f9f0f0a1a1';
const HTML_TYPE_ID = 'c1c2c3c4-d5d6-4e7e-8f8f-a9a9a0a0b1b1';
type EngineTypes = { _artifactTypes: Array<{ ID: string; Name: string; ContentType: string }> };
let priorEngineTypes: EngineTypes['_artifactTypes'];

beforeEach(() => {
    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    const internals = ArtifactMetadataEngine.Instance as unknown as EngineTypes;
    priorEngineTypes = internals._artifactTypes;
    internals._artifactTypes = [
        { ID: JSON_TYPE_ID, Name: 'JSON', ContentType: 'application/json' },
        { ID: IMAGE_TYPE_ID, Name: 'Image', ContentType: 'image/*' },
        { ID: HTML_TYPE_ID, Name: 'HTML', ContentType: 'text/html' },
    ];
});

afterEach(() => {
    (ArtifactMetadataEngine.Instance as unknown as EngineTypes)._artifactTypes = priorEngineTypes;
    vi.restoreAllMocks();
});

const contextUser = { ID: '11111111-0001-4000-8000-000000000001', Email: 'u@example.com' } as unknown as UserInfo;

function makeResult(overrides: Partial<ExecuteAgentResult> = {}): ExecuteAgentResult {
    return {
        success: true,
        payload: { report: { title: 'Quarterly Summary' } },
        agentRun: { ID: 'run-1', AgentID: 'agent-1' },
        ...overrides,
    } as unknown as ExecuteAgentResult;
}

beforeEach(() => {
    engineAgents.length = 0;
    engineAgents.push({ ID: 'agent-1', Name: 'Test Agent', ArtifactCreationMode: 'Always' });
});

describe('AgentRunner.ProcessAgentArtifacts — conversationDetailId-optional widening', () => {
    it('creates the artifact + version WITHOUT previous-artifact lookup or junction link when detail id is undefined', async () => {
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(info).toEqual({ artifactId: 'art-1', versionId: 'ver-1', versionNumber: 1 });
        // Outside a conversation context: no look-behind, no junction link.
        expect(runner.FindPreviousSpy).not.toHaveBeenCalled();
        expect(runner.LinkSpy).not.toHaveBeenCalled();
        // The artifact header and version were still created.
        expect(artifact.Save).toHaveBeenCalledTimes(1);
        expect(artifact.Visibility).toBe('Always');
        expect(artifact.UserID).toBe('11111111-0001-4000-8000-000000000001');
        expect(version.Save).toHaveBeenCalledTimes(1);
        expect(version.ArtifactID).toBe('art-1');
        expect(version.VersionNumber).toBe(1);
        expect(JSON.parse(version.Content as string)).toEqual({ report: { title: 'Quarterly Summary' } });
    });

    it('keeps the conversation path intact: looks behind the message and links the junction when a detail id IS supplied', async () => {
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), 'detail-9', undefined, contextUser, provider);

        expect(runner.FindPreviousSpy).toHaveBeenCalledWith('detail-9');
        expect(runner.LinkSpy).toHaveBeenCalledWith('ver-1', 'detail-9', 'art-1', 1);
        expect(info).toEqual({ artifactId: 'art-1', versionId: 'ver-1', versionNumber: 1 });
    });

    it('versions an existing artifact when the previous-artifact lookup hits (conversation path)', async () => {
        const version = makeEntity('ver-2');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.PreviousArtifact = { artifactId: PRIOR_UUID, versionNumber: 3 };

        const info = await runner.ProcessAgentArtifacts(makeResult(), 'detail-9', undefined, contextUser, provider);

        // No new artifact header — only the version row was created.
        expect(requested).not.toContain('MJ: Artifacts');
        expect(version.ArtifactID).toBe(PRIOR_UUID);
        expect(version.VersionNumber).toBe(4);
        expect(info).toEqual({ artifactId: PRIOR_UUID, versionId: 'ver-2', versionNumber: 4 });
    });

    it('honors an explicit sourceArtifactId identically with or without a conversation detail', async () => {
        const version = makeEntity('ver-5');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 4;

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, SOURCE_UUID, contextUser, provider);

        expect(runner.FindPreviousSpy).not.toHaveBeenCalled();
        expect(requested).not.toContain('MJ: Artifacts');
        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-5', versionNumber: 5 });
        expect(runner.LinkSpy).not.toHaveBeenCalled(); // no detail id → no junction
    });

    it("returns undefined without touching the provider when the agent's ArtifactCreationMode is 'Never'", async () => {
        engineAgents[0].ArtifactCreationMode = 'Never';
        const { provider, requested } = makeProvider(() => makeEntity('x'));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(info).toBeUndefined();
        expect(requested).toHaveLength(0);
    });

    it('persists an SVG Image artifact with raw SVG markup when payload contains infographic.svg', async () => {
        const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="100" height="50"/></svg>';
        const artifact = makeEntity('art-svg-1');
        const version = makeEntity('ver-svg-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({
                payload: {
                    infographic: {
                        svg: svgMarkup,
                        metadata: { panelCount: 1 },
                    },
                },
            }),
            undefined,
            undefined,
            contextUser,
            provider
        );

        expect(info).toEqual({ artifactId: 'art-svg-1', versionId: 'ver-svg-1', versionNumber: 1 });
        expect(String(artifact.TypeID).toLowerCase()).toBe('21f6fcaa-1179-40f7-8f09-5044e645e9b4');
        expect(version.Content).toBe(svgMarkup);
    });

    it('extracts raw SVG markup from nested or custom payload keys like chartSvg and actionsChart.svg', async () => {
        const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="420"><rect width="60" height="200"/></svg>';

        const artifact1 = makeEntity('art-svg-2');
        const version1 = makeEntity('ver-svg-2');
        const { provider: provider1 } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact1 : version1));
        await new TestableAgentRunner(provider1).ProcessAgentArtifacts(
            makeResult({ payload: { chartSvg: svgMarkup } }),
            undefined,
            undefined,
            contextUser,
            provider1
        );
        expect(String(artifact1.TypeID).toLowerCase()).toBe('21f6fcaa-1179-40f7-8f09-5044e645e9b4');
        expect(version1.Content).toBe(svgMarkup);

        const artifact2 = makeEntity('art-svg-3');
        const version2 = makeEntity('ver-svg-3');
        const { provider: provider2 } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact2 : version2));
        await new TestableAgentRunner(provider2).ProcessAgentArtifacts(
            makeResult({ payload: { actionsChart: { title: 'Actions', svg: svgMarkup } } }),
            undefined,
            undefined,
            contextUser,
            provider2
        );
        expect(String(artifact2.TypeID).toLowerCase()).toBe('21f6fcaa-1179-40f7-8f09-5044e645e9b4');
        expect(version2.Content).toBe(svgMarkup);
    });

    it('persists an interactive ECharts payload as a Chart artifact even when the agent DefaultArtifactTypeID is SVG Image', async () => {
        engineAgents[0].DefaultArtifactTypeID = '21f6fcaa-1179-40f7-8f09-5044e645e9b4';
        const artifact = makeEntity('art-chart-1');
        const version = makeEntity('ver-chart-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({
                payload: {
                    chart: {
                        engine: 'echarts',
                        title: 'MJ: Actions by Category',
                        option: {
                            xAxis: { type: 'category', data: ['Data', 'System'] },
                            yAxis: { type: 'value' },
                            series: [{ type: 'bar', data: [65, 57] }],
                        },
                    },
                },
            }),
            undefined,
            undefined,
            contextUser,
            provider
        );

        expect(info).toEqual({ artifactId: 'art-chart-1', versionId: 'ver-chart-1', versionNumber: 1 });
        expect(String(artifact.TypeID).toLowerCase()).toBe('17719c80-c816-4641-a729-f8a31915a3f5');
        const parsed = JSON.parse(String(version.Content));
        expect(parsed.engine).toBe('echarts');
        expect(parsed.title).toBe('MJ: Actions by Category');
        expect(parsed.option.series[0].type).toBe('bar');
    });

    it('falls back to option.title.text to name a Chart artifact when top-level chart.title is omitted', async () => {
        engineAgents[0].DefaultArtifactTypeID = '21f6fcaa-1179-40f7-8f09-5044e645e9b4';
        const artifact = makeEntity('art-chart-title');
        const version = makeEntity('ver-chart-title');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({
                payload: {
                    chart: {
                        engine: 'echarts',
                        option: {
                            title: { text: 'AI Agents by Status' },
                            series: [{ type: 'pie', data: [{ name: 'Active', value: 42 }] }],
                        },
                    },
                },
            }),
            undefined,
            undefined,
            contextUser,
            provider
        );

        expect(artifact.Name).toBe('AI Agents by Status');
        expect(version.Name).toBe('AI Agents by Status');
    });

    it("stamps Visibility 'System Only' per the agent's ArtifactCreationMode", async () => {
        engineAgents[0].ArtifactCreationMode = 'System Only';
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(artifact.Visibility).toBe('System Only');
    });

    it('returns undefined for an empty payload (nothing to create)', async () => {
        const { provider, requested } = makeProvider(() => makeEntity('x'));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult({ payload: {} }), undefined, undefined, contextUser, provider);

        expect(info).toBeUndefined();
        expect(requested).toHaveLength(0);
    });

    it('outside a conversation, skips the duplicate version (returns undefined) and writes nothing', async () => {
        const version = makeEntity('ver-never-saved');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 3;
        runner.DuplicateVersionId = 'ver-existing-3';

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, SOURCE_UUID, contextUser, provider);

        expect(info).toBeUndefined();
        expect(runner.DuplicateSpy).toHaveBeenCalledWith(SOURCE_UUID);
        expect(requested).toHaveLength(0);
        expect(version.Save).not.toHaveBeenCalled();
        expect(runner.LinkSpy).not.toHaveBeenCalled();
    });

    it('contains a save failure (returns undefined, never throws)', async () => {
        const artifact = makeEntity('art-1', { Save: vi.fn(async () => false) });
        const { provider } = makeProvider(() => artifact);
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(info).toBeUndefined();
    });
});

/**
 * A duplicate hit inside a conversation reuses the existing version for the current reply: the
 * reply gets an `Output` link to that version (so the version is visible on the reply's branch
 * path) and the same `{ artifactId, versionId, versionNumber }` result the normal path returns.
 * The real `LinkArtifactToConversationDetail` runs here so the saved link row can be inspected.
 */
describe('AgentRunner.ProcessAgentArtifacts — duplicate content reuses the version for the reply', () => {
    const DETAIL_UUID = 'dddd0000-1111-4222-8333-444455556666';
    const EXISTING_VERSION_UUID = 'eeee0000-1111-4222-8333-444455556666';
    const EXISTING_LINK_UUID = 'cccc0000-1111-4222-8333-444455556666';

    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** Stubs the version lookups only; linking runs for real against the fake provider. */
    class ReuseRunner extends AgentRunner {
        public PreviousArtifact: { artifactId: string; versionNumber: number } | null = null;
        public MaxVersion = 0;
        public DuplicateVersionId: string | null = null;
        public DuplicateSpy = vi.fn();

        public override async FindPreviousArtifactForMessage(): Promise<{ artifactId: string; versionNumber: number } | null> {
            return this.PreviousArtifact;
        }

        public override async GetMaxVersionForArtifact(): Promise<number> {
            return this.MaxVersion;
        }

        protected override async CheckForDuplicateVersion(artifactId: string, candidateContent: string, latestVersionNumber: number): Promise<string | null> {
            this.DuplicateSpy(artifactId, latestVersionNumber);
            return this.DuplicateVersionId;
        }
    }

    /** How the fake provider answers the link-exists read, detail-path read, and the link save. */
    interface LinkWorld {
        /** Rows the link-exists read returns. */
        existingLinks?: Array<{ ID: string; ConversationDetailID?: string }>;
        /** Rows returned when querying `MJ: Conversation Details` to check conversation/branch path. */
        detailRows?: Array<{
            ID: string;
            ConversationID: string;
            BranchID?: string | null;
            Sequence: number;
            ReplacedAt?: Date | string | null;
            HiddenToUser?: boolean | null;
        }>;
        /** Rows returned when querying `MJ: Conversation Branches` for forked-branch scope checks. */
        branchRows?: Array<{ ID: string; ConversationID: string; ParentBranchID?: string | null; ForkFromSequence: number }>;
        /** What each `Save` resolves to. */
        saveResult?: boolean;
        /** When set, the link-exists read fails with this message. */
        readError?: string;
    }

    /**
     * Provider whose `RunView` answers the link-exists check from `world` and whose
     * `GetEntityObject` hands out one fake per request, recording every request.
     */
    function reuseProvider({ existingLinks = [], detailRows = [], branchRows = [], saveResult = true, readError }: LinkWorld = {}): {
        provider: IMetadataProvider;
        requested: string[];
        junctions: FakeEntity[];
        runViewCalls: RunViewParams[];
    } {
        const requested: string[] = [];
        const junctions: FakeEntity[] = [];
        const runViewCalls: RunViewParams[] = [];
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                requested.push(entityName);
                const entity = makeEntity(`new-${requested.length}`, { Save: vi.fn(async () => saveResult) });
                if (entityName === 'MJ: Conversation Detail Artifacts') {
                    junctions.push(entity);
                }
                return entity;
            }),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: Artifacts') {
                    const id = filterValue(params, 'ID');
                    return {
                        Success: true,
                        Results: [{ ID: id, UserID: '11111111-0001-4000-8000-000000000001' }],
                    } as unknown as RunViewResult;
                }
                if (params.EntityName === 'MJ: Conversation Details') {
                    return { Success: true, Results: detailRows } as unknown as RunViewResult;
                }
                if (params.EntityName === 'MJ: Conversation Branches') {
                    return { Success: true, Results: branchRows } as unknown as RunViewResult;
                }
                if (params.EntityName !== 'MJ: Conversation Detail Artifacts') {
                    return { Success: true, Results: [] } as unknown as RunViewResult;
                }
                if (readError) {
                    return { Success: false, Results: [], ErrorMessage: readError } as unknown as RunViewResult;
                }
                return { Success: true, Results: existingLinks } as unknown as RunViewResult;
            }),
            RunViews: vi.fn(async (params: RunViewParams[]): Promise<RunViewResult[]> => {
                return params.map((view) => {
                    if (view.EntityName === 'MJ: Artifacts') {
                        const id = filterValue(view, 'ID');
                        return {
                            Success: true,
                            Results: [{ ID: id, UserID: '11111111-0001-4000-8000-000000000001' }],
                        } as unknown as RunViewResult;
                    }
                    return { Success: true, Results: [] } as unknown as RunViewResult;
                });
            }),
        } as unknown as IMetadataProvider;
        return { provider, requested, junctions, runViewCalls };
    }

    function duplicateRunner(provider: IMetadataProvider): ReuseRunner {
        const runner = new ReuseRunner(provider);
        runner.PreviousArtifact = { artifactId: PRIOR_UUID, versionNumber: 3 };
        runner.DuplicateVersionId = EXISTING_VERSION_UUID;
        return runner;
    }

    it('links the existing version to the reply with one Output row and returns it, creating no new version', async () => {
        const { provider, requested, junctions, runViewCalls } = reuseProvider();
        const runner = duplicateRunner(provider);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

        const info = await runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, contextUser, provider);

        // The reply's artifact result points at the reused version, as the normal path's result does.
        expect(info).toEqual({ artifactId: PRIOR_UUID, versionId: EXISTING_VERSION_UUID, versionNumber: 3 });
        expect(runner.DuplicateSpy).toHaveBeenCalledWith(PRIOR_UUID, 3);
        // Only the link row is created: no artifact header and no new version.
        expect(requested).toEqual(['MJ: Conversation Detail Artifacts']);
        expect(junctions).toHaveLength(1);
        expect(junctions[0].ConversationDetailID).toBe(DETAIL_UUID);
        expect(junctions[0].ArtifactVersionID).toBe(EXISTING_VERSION_UUID);
        expect(junctions[0].Direction).toBe('Output');
        expect(junctions[0].Save).toHaveBeenCalledTimes(1);
        // The link-exists check inspects all Output links for this version.
        const linkCheck = runViewCalls.find((p) => p.EntityName === 'MJ: Conversation Detail Artifacts');
        expect(linkCheck?.ExtraFilter).toBe(
            `ArtifactVersionID='${EXISTING_VERSION_UUID}' AND Direction='Output'`
        );
        expect(logSpy).toHaveBeenCalledWith(
            `Reusing version 3 of artifact ${PRIOR_UUID} for this reply (identical content)`
        );
    });

    it('does not write a second link when the reply already has an Output link to that version', async () => {
        const { provider, requested, junctions } = reuseProvider({
            existingLinks: [{ ID: EXISTING_LINK_UUID, ConversationDetailID: DETAIL_UUID }],
        });
        const runner = duplicateRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, contextUser, provider);

        expect(info).toBeUndefined();
        expect(junctions).toHaveLength(0);
        expect(requested).toHaveLength(0);
    });

    it('Turn 1 -> Turn 2 (unchanged) -> Turn 3 (changed): skips duplicate ConversationDetailArtifact link on Turn 2 and creates v2 on Turn 3', async () => {
        const CONV_UUID = 'aaaa1111-1111-4111-8111-111111111111';
        const TURN1_DETAIL = 'bbbb1111-1111-4111-8111-111111111111';
        const TURN2_DETAIL = 'bbbb2222-2222-4222-8222-222222222222';
        const TURN3_DETAIL = 'bbbb3333-3333-4333-8333-333333333333';
        const V1_UUID = 'cccc1111-1111-4111-8111-111111111111';

        // Turn 1: brand-new artifact v1 created and linked to TURN1_DETAIL
        const turn1World = reuseProvider();
        const turn1Runner = new ReuseRunner(turn1World.provider);
        const turn1Info = await turn1Runner.ProcessAgentArtifacts(
            makeResult({ payload: { summary: 'initial' } }),
            TURN1_DETAIL,
            undefined,
            contextUser,
            turn1World.provider
        );
        expect(turn1Info).toBeDefined();
        expect(turn1Info?.versionNumber).toBe(1);
        expect(turn1World.junctions).toHaveLength(1);
        expect(turn1World.junctions[0].ConversationDetailID).toBe(TURN1_DETAIL);

        // Turn 2: unchanged payload — V1_UUID is already linked to TURN1_DETAIL on the same trunk path
        const turn2World = reuseProvider({
            existingLinks: [{ ID: EXISTING_LINK_UUID, ConversationDetailID: TURN1_DETAIL }],
            detailRows: [
                { ID: TURN1_DETAIL, ConversationID: CONV_UUID, BranchID: null, Sequence: 2 },
                { ID: TURN2_DETAIL, ConversationID: CONV_UUID, BranchID: null, Sequence: 4 },
            ],
        });
        const turn2Runner = new ReuseRunner(turn2World.provider);
        turn2Runner.MaxVersion = 1;
        turn2Runner.DuplicateVersionId = V1_UUID;
        const turn2Info = await turn2Runner.ProcessAgentArtifacts(
            makeResult({ payload: { summary: 'initial' } }),
            TURN2_DETAIL,
            SOURCE_UUID,
            contextUser,
            turn2World.provider
        );
        expect(turn2Info).toBeUndefined();
        expect(turn2World.junctions).toHaveLength(0);
        expect(turn2World.requested).not.toContain('MJ: Artifact Versions');
        expect(turn2World.requested).not.toContain('MJ: Conversation Detail Artifacts');

        // Turn 3: changed payload (CheckForDuplicateVersion returns null) -> creates v2 and links TURN3_DETAIL
        const turn3World = reuseProvider();
        const turn3Runner = new ReuseRunner(turn3World.provider);
        turn3Runner.MaxVersion = 1;
        turn3Runner.DuplicateVersionId = null;
        const turn3Info = await turn3Runner.ProcessAgentArtifacts(
            makeResult({ payload: { summary: 'updated' } }),
            TURN3_DETAIL,
            SOURCE_UUID,
            contextUser,
            turn3World.provider
        );
        expect(turn3Info).toBeDefined();
        expect(turn3Info?.artifactId).toBe(SOURCE_UUID);
        expect(turn3Info?.versionNumber).toBe(2);
        expect(turn3World.junctions).toHaveLength(1);
        expect(turn3World.junctions[0].ConversationDetailID).toBe(TURN3_DETAIL);
    });

    it('still links an existing version onto a forked branch when it was only linked on a sibling branch outside scope', async () => {
        const CONV_UUID = 'aaaa1111-1111-4111-8111-111111111111';
        const BRANCH_B_UUID = 'f0000000-0000-4000-8000-00000000000b';
        const TRUNK_AFTER_FORK_DETAIL = 'bbbb1111-1111-4111-8111-111111111111';
        const BRANCH_B_DETAIL = 'bbbb2222-2222-4222-8222-222222222222';

        const { provider, junctions } = reuseProvider({
            existingLinks: [{ ID: EXISTING_LINK_UUID, ConversationDetailID: TRUNK_AFTER_FORK_DETAIL }],
            detailRows: [
                // Fork happened at sequence 2; trunk row at sequence 4 is NOT on Branch B's path
                { ID: TRUNK_AFTER_FORK_DETAIL, ConversationID: CONV_UUID, BranchID: null, Sequence: 4 },
                { ID: BRANCH_B_DETAIL, ConversationID: CONV_UUID, BranchID: BRANCH_B_UUID, Sequence: 5 },
            ],
            branchRows: [
                { ID: BRANCH_B_UUID, ConversationID: CONV_UUID, ParentBranchID: null, ForkFromSequence: 2 },
            ],
        });
        const runner = duplicateRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult(),
            BRANCH_B_DETAIL,
            undefined,
            contextUser,
            provider
        );

        expect(info).toEqual({ artifactId: PRIOR_UUID, versionId: EXISTING_VERSION_UUID, versionNumber: 3 });
        expect(junctions).toHaveLength(1);
        expect(junctions[0].ConversationDetailID).toBe(BRANCH_B_DETAIL);
    });

    it('still links an existing version when the only prior link on the same path belongs to a replaced or hidden detail', async () => {
        const CONV_UUID = 'aaaa1111-1111-4111-8111-111111111111';
        const REPLACED_DETAIL = 'bbbb1111-1111-4111-8111-111111111111';
        const HIDDEN_DETAIL = 'bbbb2222-2222-4222-8222-222222222222';
        const REGEN_LIVE_DETAIL = 'bbbb3333-3333-4333-8333-333333333333';

        const { provider, junctions } = reuseProvider({
            existingLinks: [
                { ID: 'link-replaced', ConversationDetailID: REPLACED_DETAIL },
                { ID: 'link-hidden', ConversationDetailID: HIDDEN_DETAIL },
            ],
            detailRows: [
                {
                    ID: REPLACED_DETAIL,
                    ConversationID: CONV_UUID,
                    BranchID: null,
                    Sequence: 2,
                    ReplacedAt: '2026-12-08T10:00:00Z',
                    HiddenToUser: false,
                },
                {
                    ID: HIDDEN_DETAIL,
                    ConversationID: CONV_UUID,
                    BranchID: null,
                    Sequence: 3,
                    ReplacedAt: null,
                    HiddenToUser: true,
                },
                {
                    ID: REGEN_LIVE_DETAIL,
                    ConversationID: CONV_UUID,
                    BranchID: null,
                    Sequence: 4,
                    ReplacedAt: null,
                    HiddenToUser: false,
                },
            ],
        });
        const runner = duplicateRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult(),
            REGEN_LIVE_DETAIL,
            undefined,
            contextUser,
            provider
        );

        expect(info).toEqual({ artifactId: PRIOR_UUID, versionId: EXISTING_VERSION_UUID, versionNumber: 3 });
        expect(junctions).toHaveLength(1);
        expect(junctions[0].ConversationDetailID).toBe(REGEN_LIVE_DETAIL);
    });

    it('dedups semantically identical payloads with reordered JSON keys (including pre-existing unsorted Content fallback) and uses GetMaxVersionForArtifact when previousArtifact.versionNumber is stale', async () => {
        const ART_UUID = '99990000-1111-4222-8333-444455556666';
        const STALE_VER_UUID = '88880000-1111-4222-8333-444455556666';
        const CONV_UUID = 'aaaa1111-1111-4111-8111-111111111111';
        const TURN1_DETAIL = 'bbbb1111-1111-4111-8111-111111111111';
        const TURN2_DETAIL = 'bbbb2222-2222-4222-8222-222222222222';
        const TURN3_DETAIL = 'bbbb3333-3333-4333-8333-333333333333';

        // Unsorted legacy JSON stored on v4 — key order { z, a } differs from canonical { a, z }
        const legacyUnsortedJson = JSON.stringify({ z: [2, 1], a: { d: 4, c: 3 } }, null, 2);

        class RealDupCheckRunner extends AgentRunner {
            public PreviousArtifact: { artifactId: string; versionNumber: number } | null = null;
            public MaxVersion = 4;

            public override async FindPreviousArtifactForMessage(): Promise<{ artifactId: string; versionNumber: number } | null> {
                return this.PreviousArtifact;
            }

            public override async GetMaxVersionForArtifact(): Promise<number> {
                return this.MaxVersion;
            }
        }

        const runViewCalls: RunViewParams[] = [];
        const savedVersions: FakeEntity[] = [];
        const savedLinks: FakeEntity[] = [];
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                const entity = makeEntity(`created-${savedVersions.length + savedLinks.length + 1}`);
                if (entityName === 'MJ: Artifact Versions') savedVersions.push(entity);
                if (entityName === 'MJ: Conversation Detail Artifacts') savedLinks.push(entity);
                return entity;
            }),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                runViewCalls.push(params);
                if (params.EntityName === 'MJ: Artifacts') {
                    const id = filterValue(params, 'ID');
                    return {
                        Success: true,
                        Results: [{ ID: id, UserID: '11111111-0001-4000-8000-000000000001', TypeID: null }],
                    } as unknown as RunViewResult;
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{ ID: STALE_VER_UUID, ContentHash: 'legacy-unsorted-hash', Content: legacyUnsortedJson }],
                    } as unknown as RunViewResult;
                }
                if (params.EntityName === 'MJ: Conversation Detail Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: 'link-1', ConversationDetailID: TURN1_DETAIL }],
                    } as unknown as RunViewResult;
                }
                if (params.EntityName === 'MJ: Conversation Details') {
                    return {
                        Success: true,
                        Results: [
                            { ID: TURN1_DETAIL, ConversationID: CONV_UUID, BranchID: null, Sequence: 2 },
                            { ID: TURN2_DETAIL, ConversationID: CONV_UUID, BranchID: null, Sequence: 4 },
                        ],
                    } as unknown as RunViewResult;
                }
                return { Success: true, Results: [] } as unknown as RunViewResult;
            }),
            RunViews: vi.fn(async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map((view) => {
                    if (view.EntityName === 'MJ: Artifacts') {
                        const id = filterValue(view, 'ID');
                        return {
                            Success: true,
                            Results: [{ ID: id, UserID: '11111111-0001-4000-8000-000000000001' }],
                        } as unknown as RunViewResult;
                    }
                    return { Success: true, Results: [] } as unknown as RunViewResult;
                })
            ),
        } as unknown as IMetadataProvider;

        const runner = new RealDupCheckRunner(provider);
        // Stale previousArtifact reports versionNumber=2 even though GetMaxVersionForArtifact is 4
        runner.PreviousArtifact = { artifactId: ART_UUID, versionNumber: 2 };
        runner.MaxVersion = 4;

        // 1. Reordered keys { a: { c, d }, z: [2, 1] } match legacyUnsortedJson -> dedups against v4, skips link!
        const dupInfo = await runner.ProcessAgentArtifacts(
            makeResult({ payload: { a: { c: 3, d: 4 }, z: [2, 1] } }),
            TURN2_DETAIL,
            undefined,
            contextUser,
            provider
        );
        expect(dupInfo).toBeUndefined();
        expect(savedVersions).toHaveLength(0);
        expect(savedLinks).toHaveLength(0);
        const dupVersionQuery = runViewCalls.find((c) => c.EntityName === 'MJ: Artifact Versions');
        expect(dupVersionQuery?.ExtraFilter).toContain('VersionNumber=4');

        // 2. Changed array order [1, 2] vs [2, 1] IS a real change -> creates v5 (not v3!)
        const changedInfo = await runner.ProcessAgentArtifacts(
            makeResult({ payload: { a: { c: 3, d: 4 }, z: [1, 2] } }),
            TURN3_DETAIL,
            undefined,
            contextUser,
            provider
        );
        expect(changedInfo).toBeDefined();
        expect(changedInfo?.versionNumber).toBe(5);
        expect(savedVersions).toHaveLength(1);
        expect(savedVersions[0].VersionNumber).toBe(5);
        expect(savedLinks).toHaveLength(1);
    });

    it('reuses the version named by sourceArtifactId the same way', async () => {
        const { provider, junctions } = reuseProvider();
        const runner = new ReuseRunner(provider);
        runner.DuplicateVersionId = EXISTING_VERSION_UUID;
        runner.MaxVersion = 5;

        const info = await runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, SOURCE_UUID, contextUser, provider);

        expect(runner.DuplicateSpy).toHaveBeenCalledWith(SOURCE_UUID, 5);
        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: EXISTING_VERSION_UUID, versionNumber: 5 });
        expect(junctions).toHaveLength(1);
        expect(junctions[0].Direction).toBe('Output');
    });

    it('returns undefined (never throws) when saving the link fails', async () => {
        const { provider, junctions } = reuseProvider({ saveResult: false });
        const runner = duplicateRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, contextUser, provider);

        expect(info).toBeUndefined();
        expect(junctions).toHaveLength(1);
        expect(junctions[0].Save).toHaveBeenCalledTimes(1);
    });

    it('writes no link and returns undefined when the link-exists read fails', async () => {
        const { provider, requested, junctions, runViewCalls } = reuseProvider({ readError: 'boom' });
        const runner = duplicateRunner(provider);
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const info = await runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, contextUser, provider);

        expect(info).toBeUndefined();
        expect(runViewCalls.some((p) => p.EntityName === 'MJ: Conversation Detail Artifacts')).toBe(true);
        expect(requested).not.toContain('MJ: Conversation Detail Artifacts');
        expect(junctions).toHaveLength(0);
        const logged = errorSpy.mock.calls.map((call) => String(call[0]));
        expect(logged.some((message) => message.includes('boom'))).toBe(true);
    });
});

describe('AgentRunner.ProcessAgentArtifacts — artifactDirective (#529)', () => {
    it("'create-new' ignores sourceArtifactId, skips the previous-artifact lookup, and names the artifact from the directive", async () => {
        const artifact = makeEntity('art-new');
        const version = makeEntity('ver-1');
        const { provider, requested } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 2;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'create-new', name: 'Entity Catalog Explorer', description: 'Schema explorer' } }),
            'detail-1', OTHER_UUID, contextUser, provider
        );

        expect(info).toEqual({ artifactId: 'art-new', versionId: 'ver-1', versionNumber: 1 });
        expect(artifact.Name).toBe('Entity Catalog Explorer');
        expect(artifact.Description).toBe('Schema explorer');
        expect(requested).toContain('MJ: Artifacts');
        expect(runner.FindPreviousSpy).not.toHaveBeenCalled();
    });

    it("'version-source' with a targetArtifactId versions the target, not the run's sourceArtifactId", async () => {
        // The directive-named target is vetted first: it must exist AND be writable by this user.
        const version = makeEntity('ver-9');
        const { provider, requested, runViewsCalls } = makeProvider(
            () => version,
            world({ owners: new Map([[TARGET_UUID, '11111111-0001-4000-8000-000000000001']]) })
        );
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 4;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: TARGET_UUID } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        expect(info).toEqual({ artifactId: TARGET_UUID, versionId: 'ver-9', versionNumber: 5 });
        expect(version.ArtifactID).toBe(TARGET_UUID);
        // Existence and owner authorization resolved via ArtifactPermissionEngine in a single MJ: Artifacts query.
        expect(runViewsCalls).toHaveLength(1);
        expect(runViewsCalls[0].map((v) => v.EntityName)).toEqual(['MJ: Artifacts']);
        // Writable target -> versioned in place; no new artifact header was created.
        expect(requested).not.toContain('MJ: Artifacts');
    });

    it("'version-source' without a target versions the run's sourceArtifactId", async () => {
        const version = makeEntity('ver-3');
        const { provider } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 2;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source' } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-3', versionNumber: 3 });
        expect(version.ArtifactID).toBe(SOURCE_UUID);
    });

    it("'suppress' creates nothing and never touches the provider", async () => {
        const { provider, requested } = makeProvider(() => makeEntity('unused'));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'suppress' } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        expect(info).toBeUndefined();
        expect(requested).toEqual([]);
        expect(runner.LinkSpy).not.toHaveBeenCalled();
    });

    it('absent directive keeps legacy behavior: sourceArtifactId is versioned', async () => {
        const version = makeEntity('ver-2');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 1;

        const info = await runner.ProcessAgentArtifacts(makeResult(), 'detail-1', SOURCE_UUID, contextUser, provider);

        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-2', versionNumber: 2 });
        expect(requested).not.toContain('MJ: Artifacts');
    });

    it("'create-new' without a name keeps the historical placeholder name", async () => {
        const artifact = makeEntity('art-new');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : makeEntity('ver-1')));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(makeResult({ artifactDirective: { behavior: 'create-new' } }), 'detail-1', undefined, contextUser, provider);

        expect(String(artifact.Name)).toMatch(/^Test Agent Payload - /);
    });

    it("rejects a non-UUID targetArtifactId and falls back to the run's sourceArtifactId, never passing it to a filter", async () => {
        const version = makeEntity('ver-7');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 2;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: SQL_INJECTION } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        // Identical to the legacy sourceArtifactId case.
        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-7', versionNumber: 3 });
        expect(requested).not.toContain('MJ: Artifacts');
        expect(version.ArtifactID).toBe(SOURCE_UUID);
        // The injected string never reaches either raw ExtraFilter.
        expect(runner.MaxVersionSpy).toHaveBeenCalledWith(SOURCE_UUID);
        expect(runner.MaxVersionSpy).not.toHaveBeenCalledWith(SQL_INJECTION);
        expect(runner.DuplicateSpy).toHaveBeenCalledWith(SOURCE_UUID);
        expect(runner.DuplicateSpy).not.toHaveBeenCalledWith(SQL_INJECTION);
    });

    it('rejects a non-UUID targetArtifactId with no sourceArtifactId and creates a new artifact instead', async () => {
        const artifact = makeEntity('art-fresh');
        const version = makeEntity('ver-1');
        const { provider, requested } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: SQL_INJECTION } }),
            undefined, undefined, contextUser, provider
        );

        expect(info).toEqual({ artifactId: 'art-fresh', versionId: 'ver-1', versionNumber: 1 });
        expect(requested).toContain('MJ: Artifacts');
        expect(version.VersionNumber).toBe(1);
        // No version lookup at all — nothing was versioned, so no filter was built.
        expect(runner.MaxVersionSpy).not.toHaveBeenCalled();
        expect(runner.DuplicateSpy).not.toHaveBeenCalled();
    });

    it('ignores a NON-STRING targetArtifactId without throwing and versions the source instead', async () => {
        const version = makeEntity('ver-11');
        const { provider, requested } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 1;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: 5 as unknown as string } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        // A defined result proves nothing threw: the catch-all around the whole body returns undefined.
        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-11', versionNumber: 2 });
        expect(version.ArtifactID).toBe(SOURCE_UUID);
        expect(requested).not.toContain('MJ: Artifacts');
        expect(runner.MaxVersionSpy).toHaveBeenCalledWith(SOURCE_UUID);
        expect(runner.MaxVersionSpy).not.toHaveBeenCalledWith(5);
    });

    it("falls back to the run's sourceArtifactId when the directive-named target does not exist", async () => {
        const version = makeEntity('ver-12');
        // Target id resolves to no row; sourceArtifactId belongs to 11111111-0001-4000-8000-000000000001.
        const { provider, requested, runViewsCalls } = makeProvider(
            () => version,
            world({ owners: new Map([[SOURCE_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001']]) })
        );
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 6;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: TARGET_UUID } }),
            'detail-1', SOURCE_UUID, contextUser, provider
        );

        expect(runViewsCalls).toHaveLength(2);
        expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-12', versionNumber: 7 });
        expect(version.ArtifactID).toBe(SOURCE_UUID);
        // The missing target never reached either raw ExtraFilter, and nothing new was created.
        expect(runner.MaxVersionSpy).toHaveBeenCalledWith(SOURCE_UUID);
        expect(runner.MaxVersionSpy).not.toHaveBeenCalledWith(TARGET_UUID);
        expect(runner.DuplicateSpy).not.toHaveBeenCalledWith(TARGET_UUID);
        expect(requested).not.toContain('MJ: Artifacts');
    });

    it("keeps the directive's name even when the first version exposes an extracted name attribute", async () => {
        const artifact = makeEntity('art-new');
        const version = makeEntity('ver-1', { Attributes: [{ StandardProperty: 'name', Value: 'Extracted Name' }] });
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'create-new', name: 'Entity Catalog Explorer' } }),
            'detail-1', undefined, contextUser, provider
        );

        expect(artifact.Name).toBe('Entity Catalog Explorer');
        // Header saved once; the extracted-name rename pass never ran.
        expect(artifact.Save).toHaveBeenCalledTimes(1);
    });

    /**
     * `vwArtifacts` has no per-user predicate and no row-level-security filter, so a row resolving
     * proves only that it EXISTS. Without an ownership test an agent could name any artifact id in
     * the instance and have the run's payload appended to it as a new version.
     */
    describe('authorization on a directive-named target', () => {
        it("versions an artifact owned by ANOTHER user when this user holds a CanEdit grant", async () => {
            const version = makeEntity('ver-20');
            const { provider, runViewsCalls } = makeProvider(
                () => version,
                world({ owners: new Map([[TARGET_UUID, 'somebody-else']]), grants: new Set([TARGET_UUID]) })
            );
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 1;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: TARGET_UUID } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            expect(info).toEqual({ artifactId: TARGET_UUID, versionId: 'ver-20', versionNumber: 2 });
            // The grant lookup via ArtifactPermissionEngine is scoped to BOTH the artifact and this user.
            const permQuery = runViewsCalls
                .flat()
                .find((v) => v.EntityName === 'MJ: Artifact Permissions');
            expect(permQuery).toBeDefined();
            const grantFilter = permQuery?.ExtraFilter as string;
            expect(grantFilter).toContain('ArtifactID=@ids');
            expect(grantFilter).toContain('UserID=@userId');
            expect(permQuery?.Parameters).toMatchObject({
                ids: TARGET_UUID,
                userId: '11111111-0001-4000-8000-000000000001',
            });
            expect(permQuery?.Fields).toContain('CanEdit');
        });

        it("REFUSES an artifact owned by another user with no grant, and falls back", async () => {
            const version = makeEntity('ver-21');
            const { provider, requested } = makeProvider(
                () => version,
                world({
                    owners: new Map([
                        [TARGET_UUID.toLowerCase(), 'somebody-else'],
                        [SOURCE_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001'],
                    ]),
                })
            );
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 3;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: TARGET_UUID } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            // Falls back to the caller's own artifact — the other user's is untouched.
            expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-21', versionNumber: 4 });
            expect(runner.MaxVersionSpy).not.toHaveBeenCalledWith(TARGET_UUID);
            expect(requested).not.toContain('MJ: Artifacts');
        });

        it('falls back rather than losing the artifact when the lookup THROWS', async () => {
            // BaseEntity.Load throws on a permission denial, a SQL conversion error or any transient
            // fault. When RunViews throws continuously, every version rung fails closed and degrades
            // cleanly to create-new so the deliverable is never lost.
            const artifact = makeEntity('art-fresh-fallback');
            const version = makeEntity('ver-22');
            const { provider } = makeProvider(
                (name) => (name === 'MJ: Artifacts' ? artifact : version),
                world({ throws: 'Conversion failed when converting from a character string to uniqueidentifier' })
            );
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 8;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: TARGET_UUID } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            expect(info).toEqual({ artifactId: 'art-fresh-fallback', versionId: 'ver-22', versionNumber: 1 });
        });

        it('does not re-admit a rejected id when the agent echoed the run\'s own sourceArtifactId', async () => {
            // A model told the source id is apt to name it back as its target. The id is model
            // output on that rung, so it is vetted — and once rejected it must NOT reappear as a
            // "trusted" caller id on the next rung, which used to log "not readable" and then
            // version it anyway.
            const artifact = makeEntity('art-fresh');
            const version = makeEntity('ver-23');
            const { provider } = makeProvider(
                (name) => (name === 'MJ: Artifacts' ? artifact : version),
                world({ owners: new Map() }) // the echoed id resolves to nothing
            );
            const runner = new TestableAgentRunner(provider);

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: SOURCE_UUID } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            // Legacy chain, ending in a new artifact — NOT a version of the rejected id.
            expect(info).toEqual({ artifactId: 'art-fresh', versionId: 'ver-23', versionNumber: 1 });
            expect(runner.MaxVersionSpy).not.toHaveBeenCalled();
            expect(runner.DuplicateSpy).not.toHaveBeenCalled();
        });

        it('Blocker 5: falls back to create-new with logged reason when user B continues user A\'s artifact via sourceArtifactId or legacy look-behind without CanEdit', async () => {
            const artifact = makeEntity('art-user-b-fork');
            const version = makeEntity('ver-user-b-1');
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

            const permGrant = makeEntity('perm-user-a-read');
            const { provider } = makeProvider(
                (name) =>
                    name === 'MJ: Artifacts'
                        ? artifact
                        : name === 'MJ: Artifact Versions'
                          ? version
                          : permGrant,
                world({
                    owners: new Map([
                        [SOURCE_UUID.toLowerCase(), '11111111-0002-4000-8000-000000000002'],
                        [PRIOR_UUID.toLowerCase(), '11111111-0002-4000-8000-000000000002'],
                    ]),
                })
            );
            const runner = new TestableAgentRunner(provider);
            runner.PreviousArtifact = { artifactId: PRIOR_UUID, versionNumber: 2 };

            // Both sourceArtifactId AND legacy previousArtifact are owned by 11111111-0002-4000-8000-000000000002 without CanEdit -> creates new artifact!
            const info = await runner.ProcessAgentArtifacts(
                makeResult(),
                'detail-shared',
                SOURCE_UUID,
                contextUser,
                provider
            );

            expect(info).toEqual({ artifactId: 'art-user-b-fork', versionId: 'ver-user-b-1', versionNumber: 1 });
            expect(artifact.Save).toHaveBeenCalledTimes(1);
            expect(version.Save).toHaveBeenCalledTimes(1);
            const loggedErrors = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
            expect(loggedErrors).toContain('no CanEdit grant on it');
            expect(loggedErrors).toContain('falling back to create-new');
            errorSpy.mockRestore();
        });

        it('trims a target id before it reaches a filter or the version row', async () => {
            // IsValidUUID tolerates surrounding whitespace, so a model writing the id on its own
            // line passes validation; the raw value would then land in ArtifactID='<uuid>\n'.
            const version = makeEntity('ver-24');
            const { provider, runViewsCalls } = makeProvider(
                () => version,
                world({ owners: new Map([[TARGET_UUID, '11111111-0001-4000-8000-000000000001']]) })
            );
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 0;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'version-source', targetArtifactId: `  ${TARGET_UUID}\n` } }),
                'detail-1', undefined, contextUser, provider
            );

            expect(info).toEqual({ artifactId: TARGET_UUID, versionId: 'ver-24', versionNumber: 1 });
            expect(version.ArtifactID).toBe(TARGET_UUID);
            expect(runViewsCalls[0][0].ExtraFilter).toBe('ID=@ids');
            expect(runViewsCalls[0][0].Parameters).toEqual({ ids: TARGET_UUID });
            expect(runner.MaxVersionSpy).toHaveBeenCalledWith(TARGET_UUID);
        });
    });

    describe("the directive's free-text fields are model output", () => {
        it('clamps an over-long name to the column instead of failing the save', async () => {
            // MJ: Artifacts.Name is nvarchar(255) and BaseEntity.Validate enforces MaxLength, so an
            // unclamped LLM title made Save() return false and took the whole artifact down.
            const artifact = makeEntity('art-new');
            const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : makeEntity('ver-1')));
            const runner = new TestableAgentRunner(provider);

            await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'create-new', name: 'T'.repeat(400) } }),
                'detail-1', undefined, contextUser, provider
            );

            expect(String(artifact.Name)).toHaveLength(255);
            expect(artifact.Save).toHaveBeenCalledTimes(1);
        });

        it('ignores a NON-STRING name and keeps the placeholder', async () => {
            const artifact = makeEntity('art-new');
            const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : makeEntity('ver-1')));
            const runner = new TestableAgentRunner(provider);

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'create-new', name: 42 as unknown as string, description: ['x'] as unknown as string } }),
                'detail-1', undefined, contextUser, provider
            );

            // A defined result proves nothing threw on `.trim()`.
            expect(info).toEqual({ artifactId: 'art-new', versionId: 'ver-1', versionNumber: 1 });
            expect(String(artifact.Name)).toMatch(/^Test Agent Payload - /);
            expect(artifact.Description).toBe('Payload returned by Test Agent');
        });

        it('does not throw on a value whose toString is not callable', async () => {
            // `String({ toString: 'x' })` throws — and it used to be called while BUILDING the log
            // line that reports the rejection, so the guard itself killed the artifact.
            const artifact = makeEntity('art-new');
            const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : makeEntity('ver-1')));
            const runner = new TestableAgentRunner(provider);

            const info = await runner.ProcessAgentArtifacts(
                makeResult({
                    artifactDirective: {
                        behavior: 'version-source',
                        targetArtifactId: { toString: 'not a function' } as unknown as string,
                    },
                }),
                'detail-1', undefined, contextUser, provider
            );

            expect(info).toEqual({ artifactId: 'art-new', versionId: 'ver-1', versionNumber: 1 });
        });
    });

    describe('a behavior this build does not recognize', () => {
        it("is no WORSE than no directive: the caller's sourceArtifactId is still versioned", async () => {
            // 'legacy' means "previous artifact on this message, else a new one", and on a fresh
            // agent-response detail there is no previous artifact — so dropping the run's
            // sourceArtifactId would make a garbled directive STRICTER than none at all.
            const version = makeEntity('ver-30');
            const { provider, requested } = makeProvider(() => version);
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 5;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: 'createNew' as unknown as 'create-new' } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-30', versionNumber: 6 });
            expect(requested).not.toContain('MJ: Artifacts');
        });

        it('tolerates a non-string behavior', async () => {
            const version = makeEntity('ver-31');
            const { provider } = makeProvider(() => version);
            const runner = new TestableAgentRunner(provider);
            runner.MaxVersion = 1;

            const info = await runner.ProcessAgentArtifacts(
                makeResult({ artifactDirective: { behavior: null as unknown as 'suppress' } }),
                'detail-1', SOURCE_UUID, contextUser, provider
            );

            expect(info).toEqual({ artifactId: SOURCE_UUID, versionId: 'ver-31', versionNumber: 2 });
        });
    });

    it('rejects a non-UUID CALLER sourceArtifactId and falls back to the legacy chain', async () => {
        // Not only directive ids reach the ExtraFilter builders. A caller id that cannot name an
        // artifact used to be interpolated anyway, producing either a SQL error or — for a value
        // shaped like `x' OR 'a'='a` — a predicate.
        const artifact = makeEntity('art-fresh');
        const version = makeEntity('ver-32');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(makeResult(), 'detail-1', SQL_INJECTION, contextUser, provider);

        expect(info).toEqual({ artifactId: 'art-fresh', versionId: 'ver-32', versionNumber: 1 });
        expect(runner.MaxVersionSpy).not.toHaveBeenCalled();
        expect(runner.DuplicateSpy).not.toHaveBeenCalled();
    });

    it("adopts the version's extracted name when the directive did NOT name the artifact", async () => {
        const artifact = makeEntity('art-new');
        const version = makeEntity('ver-1', { Attributes: [{ StandardProperty: 'name', Value: 'Extracted Name' }] });
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'create-new', description: 'Schema explorer' } }),
            'detail-1', undefined, contextUser, provider
        );

        expect(artifact.Name).toBe('Extracted Name');
        // Header save + the rename save.
        expect(artifact.Save).toHaveBeenCalledTimes(2);
    });
});

/**
 * `RunViewParams.ExtraFilter` is a raw SQL fragment with no parameterized form, and the upstream
 * `ValidateUserProvidedSQLClause` blacklists statement keywords but permits `OR` — so an
 * unescaped id in one of these predicates is a real injection surface. Escaping is asserted at the
 * BUILDER rather than at one audited call site, which is what makes it cover every caller,
 * including the `sourceArtifactId` that arrives straight from the GraphQL boundary.
 */
describe('AgentRunner query builders — id escaping', () => {
    class ExposedRunner extends AgentRunner {
        public CheckDuplicate(artifactId: string, content: string, latestVersion: number, user: UserInfo, provider: IMetadataProvider) {
            return this.CheckForDuplicateVersion(artifactId, content, latestVersion, user, provider);
        }
    }

    /** Provider that records every single-view RunView and answers with no rows. */
    function capturingProvider(): { provider: IMetadataProvider; filters: string[] } {
        const filters: string[] = [];
        const provider = {
            GetEntityObject: vi.fn(async () => makeEntity('unused')),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                filters.push(params.ExtraFilter as string);
                return { Success: true, Results: [] } as unknown as RunViewResult;
            }),
        } as unknown as IMetadataProvider;
        return { provider, filters };
    }

    it('escapes a quote-bearing id in GetMaxVersionForArtifact', async () => {
        const { provider, filters } = capturingProvider();
        const runner = new AgentRunner(provider);

        await runner.GetMaxVersionForArtifact(SQL_INJECTION, contextUser, provider);

        // The closing quote is doubled, so the value stays one string literal instead of becoming
        // `ArtifactID='' OR '1'='1'`.
        expect(filters[0]).toBe(`ArtifactID=''' OR ''1''=''1'`);
        expect(filters[0]).not.toContain("' OR '1'='1'");
    });

    it('escapes a quote-bearing id in CheckForDuplicateVersion', async () => {
        const { provider, filters } = capturingProvider();
        const runner = new ExposedRunner(provider);

        await runner.CheckDuplicate(SQL_INJECTION, '{}', 3, contextUser, provider);

        expect(filters[0]).toBe(`ArtifactID=''' OR ''1''=''1' AND VersionNumber=3`);
    });

    it('escapes a quote-bearing conversation detail id in FindPreviousArtifactForMessage', async () => {
        const { provider, filters } = capturingProvider();
        const runner = new AgentRunner(provider);

        await runner.FindPreviousArtifactForMessage(SQL_INJECTION, contextUser, provider);

        expect(filters[0]).toBe(`ConversationDetailID=''' OR ''1''=''1' AND Direction='Output'`);
    });

    it('leaves a well-formed id untouched', async () => {
        const { provider, filters } = capturingProvider();
        const runner = new AgentRunner(provider);

        await runner.GetMaxVersionForArtifact(TARGET_UUID, contextUser, provider);

        expect(filters[0]).toBe(`ArtifactID='${TARGET_UUID}'`);
    });
});

/**
 * Review follow-ups from #4300.
 *
 * The first two pin the contract the type doc and log line state: an unrecognized `behavior`
 * is treated as NO directive, not merely as no targeting. Before this, `planArtifactTarget`
 * correctly ignored such a directive for targeting while `createArtifactHeader` still consumed
 * its `name`/`description` — so a directive the log said was being ignored silently changed two
 * things: it named the artifact, and it suppressed the extracted-name fallback.
 */
describe('AgentRunner.ProcessAgentArtifacts — unrecognized directive behavior (#4300 review)', () => {
    it('does not take the name or description from a directive whose behavior it cannot parse', async () => {
        const artifact = makeEntity('art-new');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({
                artifactDirective: {
                    behavior: 'createNew' as unknown as 'create-new',
                    name: 'Sales Dashboard',
                    description: 'Should not be used',
                },
            }),
            'detail-1', undefined, contextUser, provider
        );

        expect(artifact.Name).not.toBe('Sales Dashboard');
        expect(artifact.Description).not.toBe('Should not be used');
        expect(artifact.Name).toContain('Test Agent');
    });

    it('still adopts the extracted name when the behavior is unrecognized', async () => {
        // The second, subtler effect: a garbled directive's `name` used to suppress this fallback.
        const artifact = makeEntity('art-new');
        const version = makeEntity('ver-1', { Attributes: [{ StandardProperty: 'name', Value: 'Extracted Name' }] });
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'nonsense' as unknown as 'create-new', name: 'Sales Dashboard' } }),
            'detail-1', undefined, contextUser, provider
        );

        expect(artifact.Name).toBe('Extracted Name');
    });

    it('an unrecognized behavior still versions the run sourceArtifactId, exactly like no directive', async () => {
        const version = makeEntity('ver-2');
        const { provider } = makeProvider(
            () => version,
            world({ owners: new Map([[TARGET_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001']]) })
        );
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 1;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({ artifactDirective: { behavior: 'createNew' as unknown as 'create-new' } }),
            'detail-1', TARGET_UUID, contextUser, provider
        );

        expect(info).toEqual({ artifactId: TARGET_UUID, versionId: 'ver-2', versionNumber: 2 });
    });
});

/** Exposes the real (un-stubbed) dedup check. */
class DedupRunner extends AgentRunner {
    public callCheckForDuplicateVersion(
        artifactId: string,
        candidateContent: string,
        latestVersionNumber: number,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<string | null> {
        return this.CheckForDuplicateVersion(artifactId, candidateContent, latestVersionNumber, user, provider);
    }
}

describe('AgentRunner.CheckForDuplicateVersion — non-numeric version guard (#4300 review)', () => {
    /** Provider exposing only the single-view RunView the dedup check uses. */
    function dedupProvider(): { provider: IMetadataProvider; runView: ReturnType<typeof vi.fn> } {
        const runView = vi.fn(async () => ({ Success: true, Results: [] } as unknown as RunViewResult));
        return { provider: { RunView: runView } as unknown as IMetadataProvider, runView };
    }

    it('skips the query rather than emitting VersionNumber=NaN', async () => {
        const { provider, runView } = dedupProvider();
        const runner = new DedupRunner(provider);

        const result = await runner.callCheckForDuplicateVersion(
            TARGET_UUID, '{}', 'not-a-number' as unknown as number, contextUser, provider
        );

        expect(result).toBeNull();
        expect(runView).not.toHaveBeenCalled();
    });

    it('still queries for a finite version number', async () => {
        const { provider, runView } = dedupProvider();
        const runner = new DedupRunner(provider);

        await runner.callCheckForDuplicateVersion(TARGET_UUID, '{}', 3, contextUser, provider);

        expect(runView).toHaveBeenCalledTimes(1);
        const params = runView.mock.calls[0][0] as RunViewParams;
        expect(params.ExtraFilter).toContain('VersionNumber=3');
    });
});

describe('AgentRunner.ProcessAgentArtifacts — payload title/description fallback & version naming', () => {
    it('adopts payload.title and payload.interpretation onto both artifact header and version when directive name is omitted', async () => {
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({
                payload: {
                    title: 'Top 10 Customers by Total Spend',
                    interpretation: 'Enterprise customers account for 74% of lifetime order value.',
                    columns: [{ field: 'Customer' }],
                    rows: [{ Customer: 'Acme Corp' }],
                },
            }),
            'detail-1',
            undefined,
            contextUser,
            provider
        );

        expect(artifact.Name).toBe('Top 10 Customers by Total Spend');
        expect(artifact.Description).toBe('Enterprise customers account for 74% of lifetime order value.');
        expect(version.Name).toBe('Top 10 Customers by Total Spend');
        expect(version.Description).toBe('Enterprise customers account for 74% of lifetime order value.');
    });

    it('populates version.Name and version.Description when versioning an existing artifact', async () => {
        const version = makeEntity('ver-2');
        const { provider } = makeProvider(() => version, world({ owners: new Map([[TARGET_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001']]) }));
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 1;

        await runner.ProcessAgentArtifacts(
            makeResult({
                artifactDirective: {
                    behavior: 'version-source',
                    targetArtifactId: TARGET_UUID,
                    name: 'Top 10 Customers — Q4 Only',
                    description: 'Filtered to Q4 orders',
                },
            }),
            'detail-2',
            undefined,
            contextUser,
            provider
        );

        expect(version.ArtifactID).toBe(TARGET_UUID);
        expect(version.VersionNumber).toBe(2);
        expect(version.Name).toBe('Top 10 Customers — Q4 Only');
        expect(version.Description).toBe('Filtered to Q4 orders');
    });
});

import { LoopAgentType } from '../agent-types/loop-agent-type';
import { QueryBuilderAgent } from '../query-builder-agent';

describe('LoopAgentType.DetermineNextStep — artifactDirective forwarding', () => {
    it('forwards artifactDirective on Chat, Success, and Sub-Agent steps', async () => {
        const loopType = new LoopAgentType();

        const chatStep = await loopType.DetermineNextStep(
            {
                success: true,
                result: JSON.stringify({
                    taskComplete: false,
                    message: 'Here are your results.',
                    artifactDirective: {
                        behavior: 'create-new',
                        name: 'Top 10 Customers by Total Spend',
                        description: 'Ranks top customers by lifetime spend',
                    },
                    payloadChangeRequest: {
                        replaceElements: {
                            title: 'Top 10 Customers by Total Spend',
                            columns: [{ field: 'Customer' }],
                            rows: [{ Customer: 'Acme' }],
                        },
                    },
                    nextStep: { type: 'Chat' },
                }),
            } as unknown as Parameters<LoopAgentType['DetermineNextStep']>[0],
            {} as unknown as Parameters<LoopAgentType['DetermineNextStep']>[1],
            {}
        );

        expect(chatStep.step).toBe('Chat');
        expect(chatStep.artifactDirective).toEqual({
            behavior: 'create-new',
            name: 'Top 10 Customers by Total Spend',
            description: 'Ranks top customers by lifetime spend',
        });

        const subAgentStep = await loopType.DetermineNextStep(
            {
                success: true,
                result: JSON.stringify({
                    taskComplete: false,
                    artifactDirective: {
                        behavior: 'version-source',
                        targetArtifactId: 'A',
                        name: 'Refined Dashboard',
                    },
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'Query Strategist',
                            message: 'Filter by Q4',
                            terminateAfter: false,
                        },
                    },
                }),
            } as unknown as Parameters<LoopAgentType['DetermineNextStep']>[0],
            {} as unknown as Parameters<LoopAgentType['DetermineNextStep']>[1],
            {}
        );

        expect(subAgentStep.step).toBe('Sub-Agent');
        expect(subAgentStep.artifactDirective).toEqual({
            behavior: 'version-source',
            targetArtifactId: 'A',
            name: 'Refined Dashboard',
        });
    });
});

describe('QueryBuilderAgent — single-table vs multi-table payload normalization', () => {
    class TestableQueryBuilderAgent extends QueryBuilderAgent {
        public normalize(payload: Record<string, unknown>, replaceElements: Record<string, unknown>): Record<string, unknown> {
            return this.normalizePayloadFormat(payload, {
                step: 'Success',
                payloadChangeRequest: { replaceElements },
            });
        }
    }

    it('strips stale multi-table fields (tables, computations, interpretation) when transitioning to single-table', () => {
        const agent = new TestableQueryBuilderAgent();
        const prev = {
            title: 'Executive Dashboard',
            tables: [{ name: 't1', rows: [] }],
            computations: [{ name: 'c1' }],
            interpretation: 'Multi-table summary',
        };
        const next = {
            source: 'query',
            title: 'Top 10 Customers',
            columns: [{ field: 'Name' }],
            rows: [{ Name: 'Acme' }],
            metadata: { sql: 'SELECT Name FROM vwCustomers' },
        };
        // Simulate merged payload where PayloadManager kept prev.tables alongside next.columns/rows
        const merged = agent.normalize({ ...prev, ...next }, next);

        expect(merged.tables).toBeUndefined();
        expect(merged.computations).toBeUndefined();
        expect(merged.interpretation).toBeUndefined();
        expect(merged.columns).toEqual([{ field: 'Name' }]);
        expect(merged.rows).toEqual([{ Name: 'Acme' }]);
    });

    it('strips stale single-table fields (columns, rows, metadata) when transitioning to multi-table', () => {
        const agent = new TestableQueryBuilderAgent();
        const prev = {
            source: 'query',
            title: 'Top 10 Customers',
            columns: [{ field: 'Name' }],
            rows: [{ Name: 'Acme' }],
            metadata: { sql: 'SELECT Name FROM vwCustomers' },
        };
        const next = {
            title: 'Executive Dashboard',
            tables: [{ name: 't1', rows: [] }],
        };
        const merged = agent.normalize({ ...prev, ...next }, next);

        expect(merged.columns).toBeUndefined();
        expect(merged.rows).toBeUndefined();
        expect(merged.metadata).toBeUndefined();
        expect(merged.tables).toEqual([{ name: 't1', rows: [] }]);
    });
});

describe('AgentRunner.ProcessAgentArtifacts — payloadArtifactTypeID precedence', () => {
    it('prefers agentResult.payloadArtifactTypeID over parent agent.DefaultArtifactTypeID when creating an artifact header', async () => {
        engineAgents[0].DefaultArtifactTypeID = 'type-component-parent';
        const artifact = makeEntity('art-delegated');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult({
                payloadArtifactTypeID: 'type-data-child',
                artifactDirective: {
                    behavior: 'create-new',
                    name: 'Top 10 Customers',
                },
            }),
            'detail-1',
            undefined,
            contextUser,
            provider
        );

        expect(artifact.TypeID).toBe('type-data-child');
        expect(artifact.Name).toBe('Top 10 Customers');
    });

    it('falls back to parent agent.DefaultArtifactTypeID when agentResult.payloadArtifactTypeID is undefined', async () => {
        engineAgents[0].DefaultArtifactTypeID = 'type-component-parent';
        const artifact = makeEntity('art-parent');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(
            makeResult(),
            'detail-1',
            undefined,
            contextUser,
            provider
        );

        expect(artifact.TypeID).toBe('type-component-parent');
    });

    it('skips Execute Related Sub-Agent steps in the step-scan fallback when parent has no DefaultArtifactTypeID', async () => {
        engineAgents[0].DefaultArtifactTypeID = undefined;
        engineAgents.push({
            ID: '88888888-8888-4888-8888-888888888888',
            Name: 'Related Helper',
            ArtifactCreationMode: 'Always',
            DefaultArtifactTypeID: 'type-related-should-not-win',
        });

        const artifact = makeEntity('art-step-scan');
        const version = makeEntity('ver-step-scan');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const baseRes = makeResult();
        const resultWithRelatedStep: ExecuteAgentResult<Record<string, unknown>> = {
            ...baseRes,
            agentRun: {
                ...baseRes.agentRun,
                Steps: [
                    {
                        StepType: 'Sub-Agent',
                        StepName: 'Execute Related Sub-Agent: Related Helper',
                        Success: true,
                        TargetID: '88888888-8888-4888-8888-888888888888',
                    },
                ],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        await runner.ProcessAgentArtifacts(
            resultWithRelatedStep,
            'detail-1',
            undefined,
            contextUser,
            provider
        );

        // Related step skipped -> falls back to JSON_TYPE_ID rather than 'type-related-should-not-win'
        expect(artifact.TypeID).toBe(JSON_TYPE_ID);
    });
});

describe('BaseAgent — delegated sub-agent artifactDirective and payloadArtifactTypeID propagation', () => {
    class DelegatingTestAgent extends BaseAgent {
        public SimulatedSubAgentResult!: ExecuteAgentResult<Record<string, unknown>>;

        public attachParentAgentRun(runId = 'parent-run-1', agentId = 'parent-router-id'): MJAIAgentRunEntityExtended {
            const run = {
                ID: runId,
                AgentID: agentId,
                Status: 'Running',
                Success: false,
                Message: null as string | null | undefined,
                FinalStep: null as string | null | undefined,
                FinalPayload: null as string | null | undefined,
                FinalPayloadObject: null as unknown,
                ErrorMessage: null as string | null | undefined,
                CompletedAt: null as Date | null | undefined,
                Steps: [],
                Save: vi.fn(async () => true),
            } as unknown as MJAIAgentRunEntityExtended;
            this._agentRun = run;
            return run;
        }

        protected override async createStepEntity(
            options: { stepName?: string; inputData?: unknown }
        ): Promise<never> {
            return {
                ID: 'step-sub-1',
                StepName: options?.stepName ?? 'Execute Sub-Agent',
                InputData: options?.inputData ? JSON.stringify(options.inputData) : null,
                Save: vi.fn(async () => true),
            } as unknown as never;
        }

        protected override async finalizeStepEntity(): Promise<void> {
            // no-op in unit test
        }

        protected override cachePriorTurnToolResults(): void {
            // no-op in unit test
        }

        protected override startPostTurnCompaction(): void {
            // no-op in unit test
        }

        public override async ExecuteSubAgent(): Promise<ExecuteAgentResult<Record<string, unknown>>> {
            return this.SimulatedSubAgentResult;
        }

        public async runChildSubAgentStep(
            params: ExecuteAgentParams,
            previousDecision: BaseAgentNextStep<Record<string, unknown>>,
            subAgentEntity: MJAIAgentEntityExtended
        ): Promise<BaseAgentNextStep<Record<string, unknown>>> {
            if (!this._agentRun) {
                this.attachParentAgentRun();
            }
            return await this.executeChildSubAgentStep(
                params,
                previousDecision,
                undefined,
                { rows: [{ id: 1 }] },
                0,
                subAgentEntity
            );
        }

        public async runRelatedSubAgentStep(
            params: ExecuteAgentParams,
            previousDecision: BaseAgentNextStep<Record<string, unknown>>,
            subAgentEntity: MJAIAgentEntityExtended,
            relationship: MJAIAgentRelationshipEntity
        ): Promise<BaseAgentNextStep<Record<string, unknown>>> {
            if (!this._agentRun) {
                this.attachParentAgentRun();
            }
            return await this.executeRelatedSubAgentStep(
                params,
                previousDecision,
                subAgentEntity,
                relationship,
                undefined,
                undefined,
                0
            );
        }

        public async finalizeParentRun(
            finalStep: BaseAgentNextStep<Record<string, unknown>>,
            payload?: Record<string, unknown>
        ): Promise<ExecuteAgentResult<Record<string, unknown>>> {
            if (!this._agentRun) {
                this.attachParentAgentRun();
            }
            return await this.finalizeAgentRun(finalStep, payload, contextUser);
        }
    }

    const parentAgentEntity = {
        ID: 'parent-router-id',
        Name: 'Skip',
        DefaultArtifactTypeID: 'type-component',
        PayloadDownstreamPaths: '*',
        PayloadUpstreamPaths: '*',
    } as unknown as MJAIAgentEntityExtended;

    const childAgentEntity = {
        ID: 'child-specialist-id',
        Name: 'Data Answerer',
        Status: 'Active',
        ParentID: 'parent-router-id',
        DefaultArtifactTypeID: 'type-json-data',
        PayloadDownstreamPaths: '*',
        PayloadUpstreamPaths: '*',
    } as unknown as MJAIAgentEntityExtended;

    it('propagates child message, artifactDirective, and DefaultArtifactTypeID through finalizeAgentRun -> ExecuteAgentResult -> ProcessAgentArtifacts when terminateAfter is true', async () => {
        const agent = new DelegatingTestAgent();
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { rows: [{ id: 1 }] },
            artifactDirective: {
                behavior: 'create-new',
                name: 'Revenue By Region',
                description: 'Regional breakdown',
            },
            agentRun: {
                ID: 'child-run-1',
                Status: 'Completed',
                FinalStep: 'Success',
                Message: 'Total revenue across 4 regions is $1.2M.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const params: ExecuteAgentParams = {
            agent: parentAgentEntity,
            conversationMessages: [],
            contextUser,
        };

        const stepResult = await agent.runChildSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: {},
                previousPayload: {},
                subAgent: {
                    name: 'Data Answerer',
                    message: 'Get revenue by region',
                    terminateAfter: true,
                },
            },
            childAgentEntity
        );

        expect(stepResult.terminate).toBe(true);
        expect(stepResult.message).toBe('Total revenue across 4 regions is $1.2M.');
        expect(stepResult.artifactDirective).toEqual({
            behavior: 'create-new',
            name: 'Revenue By Region',
            description: 'Regional breakdown',
        });
        expect(stepResult.payloadArtifactTypeID).toBe('type-json-data');

        // Verify BaseAgent.finalizeAgentRun copies payloadArtifactTypeID, artifactDirective, and Message onto ExecuteAgentResult
        const finalResult = await agent.finalizeParentRun(stepResult, stepResult.newPayload);
        expect(finalResult.payloadArtifactTypeID).toBe('type-json-data');
        expect(finalResult.artifactDirective?.name).toBe('Revenue By Region');
        expect(finalResult.agentRun.Message).toBe('Total revenue across 4 regions is $1.2M.');

        // Verify ProcessAgentArtifacts consumes that ExecuteAgentResult over parent's DefaultArtifactTypeID
        engineAgents[0].ID = 'parent-router-id';
        engineAgents[0].DefaultArtifactTypeID = 'type-component';
        const artifact = makeEntity('art-e2e');
        const version = makeEntity('ver-e2e');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(finalResult, 'detail-1', undefined, contextUser, provider);
        expect(artifact.TypeID).toBe('type-json-data');
        expect(artifact.Name).toBe('Revenue By Region');
    });

    it('drops child message, artifactDirective, and payloadArtifactTypeID when terminateAfter is false (and ignores DefaultArtifactTypeID when child ArtifactCreationMode is Never)', async () => {
        const agent = new DelegatingTestAgent();
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { rows: [{ id: 1 }] },
            artifactDirective: {
                behavior: 'create-new',
                name: 'Intermediate Query',
            },
            payloadArtifactTypeID: 'type-json-data',
            agentRun: {
                ID: 'child-run-2',
                Status: 'Completed',
                FinalStep: 'Success',
                Message: 'Fetched 42 intermediate rows.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const params: ExecuteAgentParams = {
            agent: parentAgentEntity,
            conversationMessages: [],
            contextUser,
        };

        const stepResult = await agent.runChildSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: {},
                previousPayload: {},
                subAgent: {
                    name: 'Data Answerer',
                    message: 'Fetch intermediate rows',
                    terminateAfter: false,
                },
            },
            childAgentEntity
        );

        expect(stepResult.terminate).toBe(false);
        expect(stepResult.message).toBeUndefined();
        expect(stepResult.artifactDirective).toBeUndefined();
        expect(stepResult.payloadArtifactTypeID).toBeUndefined();

        // Child with ArtifactCreationMode === 'Never' does not lend its DefaultArtifactTypeID to the parent
        const neverChildEntity = {
            ...childAgentEntity,
            ArtifactCreationMode: 'Never',
            DefaultArtifactTypeID: 'type-never-child',
        } as unknown as MJAIAgentEntityExtended;
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { rows: [{ id: 1 }] },
            agentRun: {
                ID: 'child-run-never',
                Status: 'Completed',
                FinalStep: 'Success',
                Message: 'Done silently.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };
        const neverStep = await agent.runChildSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: {},
                previousPayload: {},
                subAgent: { name: 'Data Answerer', message: 'Run', terminateAfter: true },
            },
            neverChildEntity
        );
        expect(neverStep.payloadArtifactTypeID).toBeUndefined();
    });

    it('captures _lastSubAgentPayloadArtifactTypeID and _lastSubAgentArtifactDirective on folded 1-node taskGraph steps and surfaces them via finalizeAgentRun', async () => {
        const agent = new DelegatingTestAgent();
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { report: 'Q4 Analysis' },
            artifactDirective: {
                behavior: 'create-new',
                name: 'Q4 Analysis Report',
            },
            agentRun: {
                ID: 'folded-run-1',
                Status: 'Completed',
                FinalStep: 'Success',
                Message: 'Completed Q4 analysis.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const params: ExecuteAgentParams = {
            agent: parentAgentEntity,
            conversationMessages: [],
            contextUser,
        };

        // Folded 1-node task graph runs with terminateAfter=false so the orchestrator synthesizes its reply on the next turn
        const foldedStep = await agent.runChildSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: {},
                previousPayload: {},
                taskGraph: {
                    folded: true,
                    workflowName: 'Q4 Analysis',
                    tasks: [{ id: 't1', name: 'Analyze', agentName: 'Data Answerer' }],
                },
                subAgent: {
                    name: 'Data Answerer',
                    message: 'Run Q4 analysis',
                    terminateAfter: false,
                },
            },
            childAgentEntity
        );

        expect(foldedStep.terminate).toBe(false);
        expect(foldedStep.payloadArtifactTypeID).toBeUndefined();

        // Next turn ends with parent's own Success step (no payloadArtifactTypeID or artifactDirective on finalStep)
        const finalResult = await agent.finalizeParentRun(
            {
                step: 'Success',
                terminate: true,
                message: 'Here is your Q4 analysis.',
                newPayload: { report: 'Q4 Analysis' },
                previousPayload: {},
            },
            { report: 'Q4 Analysis' }
        );

        expect(finalResult.payloadArtifactTypeID).toBe('type-json-data');
        expect(finalResult.artifactDirective?.name).toBe('Q4 Analysis Report');
    });

    it('propagates payloadArtifactTypeID, artifactDirective, and launch message when a child sub-agent parks on a durable workflow (Status === Paused)', async () => {
        const agent = new DelegatingTestAgent();
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { workflowId: 'wf-99' },
            artifactDirective: {
                behavior: 'create-new',
                name: 'Workflow Plan',
            },
            agentRun: {
                ID: 'parked-child-run',
                Status: 'Paused',
                FinalStep: 'Success',
                Message: 'Started durable workflow wf-99.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const params: ExecuteAgentParams = {
            agent: parentAgentEntity,
            conversationMessages: [],
            contextUser,
        };

        const parkedStep = await agent.runChildSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: {},
                previousPayload: {},
                subAgent: {
                    name: 'Data Answerer',
                    message: 'Launch workflow',
                    terminateAfter: false,
                },
            },
            childAgentEntity
        );

        expect(parkedStep.terminate).toBe(true);
        expect(parkedStep.message).toBe('Started durable workflow wf-99.');
        expect(parkedStep.payloadArtifactTypeID).toBe('type-json-data');
        expect(parkedStep.artifactDirective?.name).toBe('Workflow Plan');

        const finalResult = await agent.finalizeParentRun(parkedStep, parkedStep.newPayload);
        expect(finalResult.payloadArtifactTypeID).toBe('type-json-data');
    });

    it('propagates payloadArtifactTypeID on propagated child Chat steps, and clears it on Consult rounds and Retry remappings', async () => {
        const chatChildResult: ExecuteAgentResult<Record<string, unknown>> = {
            success: true,
            payload: { draft: true },
            artifactDirective: {
                behavior: 'create-new',
                name: 'Clarification Draft',
            },
            agentRun: {
                ID: 'chat-child-run',
                Status: 'AwaitingFeedback',
                FinalStep: 'Chat',
                Message: 'Which fiscal year would you like?',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const baseDecision: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Sub-Agent',
            terminate: false,
            newPayload: {},
            previousPayload: {},
            subAgent: {
                name: 'Data Answerer',
                message: 'Ask if ambiguous',
                terminateAfter: false,
            },
        };

        // 1. Default propagate (ChatHandlingOption: null) -> step === 'Chat', carries child's payloadArtifactTypeID
        const propagateAgent = new DelegatingTestAgent();
        propagateAgent.SimulatedSubAgentResult = chatChildResult;
        const propagated = await propagateAgent.runChildSubAgentStep(
            {
                agent: { ...parentAgentEntity, ChatHandlingOption: null } as unknown as MJAIAgentEntityExtended,
                conversationMessages: [],
                contextUser,
            },
            baseDecision,
            childAgentEntity
        );
        expect(propagated.step).toBe('Chat');
        expect(propagated.terminate).toBe(true);
        expect(propagated.payloadArtifactTypeID).toBe('type-json-data');
        expect(propagated.artifactDirective?.name).toBe('Clarification Draft');

        // 2. Active Consult round (ChatHandlingOption: 'Consult') -> clears both directive and payloadArtifactTypeID
        const consultAgent = new DelegatingTestAgent();
        consultAgent.SimulatedSubAgentResult = chatChildResult;
        const consulted = await consultAgent.runChildSubAgentStep(
            {
                agent: {
                    ...parentAgentEntity,
                    ChatHandlingOption: 'Consult',
                    MaxSubAgentConsultRounds: 3,
                } as unknown as MJAIAgentEntityExtended,
                conversationMessages: [],
                contextUser,
            },
            baseDecision,
            childAgentEntity
        );
        expect(consulted.terminate).toBe(false);
        expect(consulted.artifactDirective).toBeUndefined();
        expect(consulted.payloadArtifactTypeID).toBeUndefined();

        // 3. Remapped to Retry (ChatHandlingOption: 'Retry') -> resets both directive and payloadArtifactTypeID
        const retryAgent = new DelegatingTestAgent();
        retryAgent.SimulatedSubAgentResult = chatChildResult;
        const retried = await retryAgent.runChildSubAgentStep(
            {
                agent: { ...parentAgentEntity, ChatHandlingOption: 'Retry' } as unknown as MJAIAgentEntityExtended,
                conversationMessages: [],
                contextUser,
            },
            baseDecision,
            childAgentEntity
        );
        expect(retried.step).toBe('Retry');
        expect(retried.terminate).toBe(false);
        expect(retried.artifactDirective).toBeUndefined();
        expect(retried.payloadArtifactTypeID).toBeUndefined();
    });

    it('does NOT stamp related sub-agent artifact type on AgentRelationships delegations (normal, parked, or Chat), while still propagating terminating message', async () => {
        const relatedAgentEntity = {
            ID: 'related-specialist-id',
            Name: 'Related Specialist',
            Status: 'Active',
            ParentID: null,
            DefaultArtifactTypeID: 'type-related-child',
        } as unknown as MJAIAgentEntityExtended;

        const relationship = {
            ID: 'rel-1',
            AgentID: 'parent-router-id',
            SubAgentID: 'related-specialist-id',
            Status: 'Active',
            SubAgentInputMapping: null,
            SubAgentOutputMapping: null,
            SubAgentContextPaths: null,
            ChatHandlingOption: null,
        } as unknown as MJAIAgentRelationshipEntity;

        const params: ExecuteAgentParams = {
            agent: parentAgentEntity,
            conversationMessages: [],
            contextUser,
        };

        // 1. Terminating related sub-agent (even when subAgentResult.payloadArtifactTypeID is set!)
        const agent = new DelegatingTestAgent();
        agent.SimulatedSubAgentResult = {
            success: true,
            payload: { childField: 'abc' },
            payloadArtifactTypeID: 'type-related-child',
            artifactDirective: {
                behavior: 'create-new',
                name: 'Parent Artifact With Related Assist',
            },
            agentRun: {
                ID: 'rel-run-1',
                Status: 'Completed',
                FinalStep: 'Success',
                Message: 'Related specialist finished analysis.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };

        const relatedStep = await agent.runRelatedSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { parentShape: true },
                previousPayload: { parentShape: true },
                subAgent: {
                    name: 'Related Specialist',
                    message: 'Assist parent',
                    terminateAfter: true,
                },
            },
            relatedAgentEntity,
            relationship
        );

        expect(relatedStep.terminate).toBe(true);
        expect(relatedStep.message).toBe('Related specialist finished analysis.');
        expect(relatedStep.newPayload).toEqual({ parentShape: true });
        expect(relatedStep.payloadArtifactTypeID).toBeUndefined();

        // 2. Parked related sub-agent (Status === 'Paused')
        const parkedAgent = new DelegatingTestAgent();
        parkedAgent.SimulatedSubAgentResult = {
            success: true,
            payload: { childField: 'abc' },
            payloadArtifactTypeID: 'type-related-child',
            agentRun: {
                ID: 'rel-run-parked',
                Status: 'Paused',
                FinalStep: 'Success',
                Message: 'Related workflow started.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };
        const relatedParked = await parkedAgent.runRelatedSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { parentShape: true },
                previousPayload: { parentShape: true },
                subAgent: { name: 'Related Specialist', message: 'Launch', terminateAfter: false },
            },
            relatedAgentEntity,
            relationship
        );
        expect(relatedParked.terminate).toBe(true);
        expect(relatedParked.payloadArtifactTypeID).toBeUndefined();

        // 3. Propagated Chat on related sub-agent
        const chatAgent = new DelegatingTestAgent();
        chatAgent.SimulatedSubAgentResult = {
            success: true,
            payload: { childField: 'abc' },
            payloadArtifactTypeID: 'type-related-child',
            agentRun: {
                ID: 'rel-run-chat',
                Status: 'AwaitingFeedback',
                FinalStep: 'Chat',
                Message: 'Need clarification from user.',
                Steps: [],
            } as unknown as MJAIAgentRunEntityExtended,
        };
        const relatedChat = await chatAgent.runRelatedSubAgentStep(
            params,
            {
                step: 'Sub-Agent',
                terminate: false,
                newPayload: { parentShape: true },
                previousPayload: { parentShape: true },
                subAgent: { name: 'Related Specialist', message: 'Clarify', terminateAfter: false },
            },
            relatedAgentEntity,
            relationship
        );
        expect(relatedChat.step).toBe('Chat');
        expect(relatedChat.payloadArtifactTypeID).toBeUndefined();
    });
});




/** Payload versions carry their artifact type's concrete ContentType so preview plugins can match it (#4597). */
describe('AgentRunner.ProcessAgentArtifacts — payload version MimeType', () => {
    it('stamps application/json on a new artifact of the default JSON type', async () => {
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(artifact.TypeID).toBe(JSON_TYPE_ID);
        expect(version.MimeType).toBe('application/json');
    });

    it('leaves MimeType null when the artifact type is a wildcard (Image → image/*)', async () => {
        engineAgents[0].DefaultArtifactTypeID = IMAGE_TYPE_ID;
        const artifact = makeEntity('art-1');
        const version = makeEntity('ver-1');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        await runner.ProcessAgentArtifacts(makeResult(), undefined, undefined, contextUser, provider);

        expect(artifact.TypeID).toBe(IMAGE_TYPE_ID);
        expect(version.MimeType).toBeNull();
    });

    it("gives a new version of an existing artifact that artifact's type, not the agent default", async () => {
        const version = makeEntity('ver-5');
        const { provider } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 4;
        runner.ExistingArtifactTypes.set(SOURCE_UUID, HTML_TYPE_ID);

        await runner.ProcessAgentArtifacts(makeResult(), undefined, SOURCE_UUID, contextUser, provider);

        expect(version.MimeType).toBe('text/html');
    });

    it('leaves MimeType null when the existing artifact type cannot be read', async () => {
        const version = makeEntity('ver-5');
        const { provider } = makeProvider(() => version);
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 4;

        const info = await runner.ProcessAgentArtifacts(makeResult(), undefined, SOURCE_UUID, contextUser, provider);

        expect(info?.versionNumber).toBe(5);
        expect(version.MimeType).toBeNull();
    });

    it('PayloadVersionMimeType keeps concrete types and drops wildcards and blanks', () => {
        expect(AgentRunner.PayloadVersionMimeType('application/json')).toBe('application/json');
        expect(AgentRunner.PayloadVersionMimeType(' text/html ')).toBe('text/html');
        expect(AgentRunner.PayloadVersionMimeType('image/*')).toBeNull();
        expect(AgentRunner.PayloadVersionMimeType('*/*')).toBeNull();
        expect(AgentRunner.PayloadVersionMimeType('')).toBeNull();
        expect(AgentRunner.PayloadVersionMimeType(null)).toBeNull();
        expect(AgentRunner.PayloadVersionMimeType(undefined)).toBeNull();
    });
});

describe('AgentRunner.ProcessAgentArtifacts — touchedArtifacts clobber guard', () => {
    beforeEach(() => {
        engineAgents.length = 0;
        engineAgents.push({ ID: 'agent-1', Name: 'Sage', ArtifactCreationMode: 'Always' });
    });

    it('skips versioning an artifact already persisted via governed artifact tools in touchedArtifacts', async () => {
        const version = makeEntity('ver-should-not-save');
        const { provider } = makeProvider(() => version, world({
            owners: new Map([[SOURCE_UUID.toLowerCase(), '11111111-0001-4000-8000-000000000001']]),
        }));
        const runner = new TestableAgentRunner(provider);
        runner.MaxVersion = 5;

        const info = await runner.ProcessAgentArtifacts(
            makeResult({
                payload: { D: { sheets: [] }, E: { blocks: [] } },
                artifactDirective: {
                    behavior: 'version-source',
                    targetArtifactId: SOURCE_UUID,
                    description: 'Re-added embed',
                },
                touchedArtifacts: [
                    {
                        ArtifactID: SOURCE_UUID,
                        ArtifactVersionID: 'ver-5',
                        VersionNumber: 5,
                        Name: 'The Silk Road',
                        ArtifactTypeName: 'Markdown Document',
                        Operation: 'mutated',
                    },
                ],
            }),
            'detail-1',
            undefined,
            contextUser,
            provider,
        );

        expect(info).toBeUndefined();
        expect(version.Save).not.toHaveBeenCalled();
    });

    it('skips creating a legacy payload artifact when governed artifact tools already persisted touchedArtifacts', async () => {
        const artifact = makeEntity('art-should-not-create');
        const version = makeEntity('ver-should-not-create');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({
                payload: { D: { sheets: [] }, E: { blocks: [] } },
                touchedArtifacts: [
                    {
                        ArtifactID: SOURCE_UUID,
                        ArtifactVersionID: 'ver-5',
                        VersionNumber: 5,
                        Name: 'The Silk Road',
                        ArtifactTypeName: 'Markdown Document',
                        Operation: 'mutated',
                    },
                ],
            }),
            'detail-1',
            undefined,
            contextUser,
            provider,
        );

        expect(info).toBeUndefined();
        expect(artifact.Save).not.toHaveBeenCalled();
        expect(version.Save).not.toHaveBeenCalled();
    });

    it('still honors explicit create-new deliverable directive even when touchedArtifacts is non-empty', async () => {
        const artifact = makeEntity('art-new-deliverable');
        const version = makeEntity('ver-new-deliverable');
        const { provider } = makeProvider((name) => (name === 'MJ: Artifacts' ? artifact : version));
        const runner = new TestableAgentRunner(provider);

        const info = await runner.ProcessAgentArtifacts(
            makeResult({
                payload: { summary: 'Final analysis' },
                artifactDirective: {
                    behavior: 'create-new',
                    name: 'Trade Summary',
                },
                touchedArtifacts: [
                    {
                        ArtifactID: SOURCE_UUID,
                        ArtifactVersionID: 'ver-5',
                        VersionNumber: 5,
                        Name: 'The Silk Road',
                        ArtifactTypeName: 'Markdown Document',
                        Operation: 'mutated',
                    },
                ],
            }),
            'detail-1',
            undefined,
            contextUser,
            provider,
        );

        expect(info?.artifactId).toBe('art-new-deliverable');
        expect(version.Save).toHaveBeenCalledTimes(1);
    });
});
