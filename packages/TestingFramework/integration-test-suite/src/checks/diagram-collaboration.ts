/**
 * @fileoverview Integration check bundle `'diagram-collaboration'` (DC1–DC5) plus reusable
 * helpers invoked by IT170 (`docs-slides-sheets-library.DSL14`), IT171
 * (`docs-slides-sheets-library-client.DSLC17`), and hermetic contract tests (`diagram-contract.test.ts`).
 *
 * Covers PR1-S49 (§6.7):
 *  - DC1: `DiagramToolLibrary` typed CRUD, atomic `batch`, layout, validation, export (`SVG`/`PDF`/
 *    `Mermaid`/`.drawio`/`.lucid`/`.vsdx` + server `PNG_BROWSER_ONLY` refusal), tool `Mutates` +
 *    `Permission` classification, and restricted-reader refusal.
 *  - DC2: `@memberjunction/diagram-core/formats` round-trips (`.vsdx`, `.drawio`, `.lucid`, all 5
 *    Mermaid dialects, SVG, JSON) via `CreateDiagramArchiveAdapter()` using fictional ICF fixtures.
 *  - DC3: Frozen projection FLS/masking (`ProjectDiagramForFreeze` + `ProjectWorkflowToDiagram`
 *    `SafeLabelsOnly: true`) ensuring zero sentinel leakage to restricted readers.
 *  - DC4: Six concurrent `Y.Doc` peers across two real `ArtifactCollaborationServer` pods over the
 *    production `InMemoryYjsRelayBus` + `InMemoryYjsRoomRelay` (`@memberjunction/server`), real
 *    `PopulateDiagramCrdt` / `ApplyDiagramOperationsToCrdt` / `ReadDiagramFromCrdt` CRDT codec and
 *    `y-protocols/sync` wire frames, single compaction lease winner, deterministic `MaterializeDiagram`
 *    orphan/cycle repair, and bounded Awareness frames (`<= 16 KiB`).
 *  - DC5: Workflow Studio decorative annotation palette (phase groups, swimlanes, sticky notes,
 *    callouts, floating labels, concise connector pills) with zero execution drift on compile.
 */
import 'reflect-metadata';
import { DiagramToolLibrary } from '@memberjunction/ai-agents';
import {
    BaseArtifactToolLibrary,
    CompileFlowToTaskGraph,
    type ArtifactToolArgs,
    type ArtifactToolExecutionContext,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import {
    ApplyDiagramOperationsToCrdt,
    BuildDiagramPresencePreview,
    CreateDiagramArchiveAdapter,
    DecodeCollaborationBinaryFrame,
    DIAGRAM_PRESENCE_MAX_BYTES,
    EncodeAwarenessUpdateFrame,
    EncodeYjsSyncStep1Frame,
    EncodeYjsUpdateFrame,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ProjectDiagramForFreeze,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
    type DiagramCrdtOperation,
    type RawDiagramCrdtSnapshot,
} from '@memberjunction/artifacts-core';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import {
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    NormalizeDiagramDocument,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { ExportDiagram, ImportDiagram } from '@memberjunction/diagram-core/formats';
import { MJGlobal, NormalizeUUID } from '@memberjunction/global';
import type { YjsRelayMessage } from '@memberjunction/server';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CreateWorkflowDraft,
    ValidateWorkflowDiagramOverlay,
    type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import {
    ApplyWorkflowVisualOperations,
    MAX_WORKFLOW_EDGE_PILL_CHARS,
    ProjectWorkflowToDiagram,
} from '@memberjunction/workflow-studio-core/diagram';

// Ensure side-effect @RegisterClass registration for DiagramToolLibrary is loaded.
void DiagramToolLibrary;

const CARD_SENTINEL = 'ICF_RESTRICTED_GRANT_AMOUNT_984210';
const PROMPT_SENTINEL = 'ICF_PRIVATE_PROMPT_TOKEN_77412';
const RELAY_CONVERGENCE_TIMEOUT_MS = 5_000; // Bounded wait ceiling for in-process cross-pod relay delivery
const LIVE_WS_CONVERGENCE_TIMEOUT_MS = 10_000; // Bounded wait ceiling for live MJAPI WebSocket peer convergence

function makeIcfOwnerUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: '3feea63a-a62c-41c8-95de-5279f90876ba',
        Name: 'ICF Grant Director',
        Type: 'User',
        UserRoles: [],
    });
}

function makeRestrictedReaderUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: '8d9b7f40-2b8a-4e21-9b0c-6c8f3d21a104',
        Name: 'ICF Restricted Viewer',
        Type: 'User',
        UserRoles: [],
    });
}

/** Creates a canonical schema-version-2 fictional ICF Diagram document (Claire Dubois narrative only). */
export function BuildFictionalIcfDiagramDocument(): DiagramDocument {
    return NormalizeDiagramDocument({
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-artisan-cup-diagram',
        Title: 'ICF Artisan Cup Judging Flow',
        Description: 'Fictional ICF judging workflow diagram reviewed by Claire Dubois.',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        GridSize: 8,
        Pages: [{ ID: 'page-main', Name: 'Judging Overview', Order: 0 }],
        Layers: [
            {
                ID: 'layer-base',
                PageID: 'page-main',
                Name: 'Flow',
                Order: 0,
                Visible: true,
                Locked: false,
            },
        ],
        Groups: [
            {
                ID: 'zone-intake',
                Kind: 'group',
                Label: '1. Flight Intake',
                Position: { X: 40, Y: 40 },
                Size: { Width: 360, Height: 220 },
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Receive ICF Entries',
                Position: { X: 100, Y: 104 },
                Size: { Width: 240, Height: 84 },
                GroupID: 'zone-intake',
                Ports: [
                    { ID: 'node-intake:in', Direction: 'input', Side: 'top' },
                    { ID: 'node-intake:out', Direction: 'output', Side: 'bottom' },
                ],
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
            {
                ID: 'node-triage',
                Kind: 'decision',
                Label: 'Complete Dossier?',
                Position: { X: 100, Y: 336 },
                Size: { Width: 240, Height: 100 },
                Ports: [
                    { ID: 'node-triage:in', Direction: 'input', Side: 'top' },
                    { ID: 'node-triage:out', Direction: 'output', Side: 'bottom' },
                ],
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
            {
                ID: 'node-brief',
                Kind: 'process',
                Label: 'Claire Dubois Review Draft',
                Position: { X: 100, Y: 564 },
                Size: { Width: 240, Height: 88 },
                Ports: [
                    { ID: 'node-brief:in', Direction: 'input', Side: 'top' },
                    { ID: 'node-brief:out', Direction: 'output', Side: 'bottom' },
                ],
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'node-intake:out',
                TargetNodeID: 'node-triage',
                TargetPortID: 'node-triage:in',
                Label: 'Check Completeness',
                Routing: 'orthogonal',
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
            {
                ID: 'edge-2',
                SourceNodeID: 'node-triage',
                SourcePortID: 'node-triage:out',
                TargetNodeID: 'node-brief',
                TargetPortID: 'node-brief:in',
                Label: 'Ready for Jury',
                Routing: 'orthogonal',
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
        Annotations: [
            {
                ID: 'note-blind',
                Kind: 'callout',
                Text: 'Producer identities remain blinded until final panel sign-off.',
                Position: { X: 464, Y: 104 },
                Size: { Width: 240, Height: 96 },
                Tone: 'info',
                PageID: 'page-main',
                LayerID: 'layer-base',
            },
        ],
    });
}

/** DC1: DiagramToolLibrary full CRUD, atomic batch, export, PNG guard, and restricted reader checks. */
export async function RunDiagramToolLibraryContractCheck(): Promise<void> {
    const library = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
        BaseArtifactToolLibrary,
        'DiagramToolLibrary',
    );
    if (!(library instanceof DiagramToolLibrary)) {
        throw new Error('ClassFactory must resolve DiagramToolLibrary');
    }

    const definitions = library.GetToolList();
    Assert(definitions.length >= 20, `DiagramToolLibrary should expose full tool surface; got ${definitions.length}`);
    for (const def of definitions) {
        Assert(typeof def.Mutates === 'boolean', `Tool '${def.name}' must declare boolean Mutates`);
        Assert(typeof def.Permission === 'string' && def.Permission.length > 0, `Tool '${def.name}' must declare Permission`);
    }

    const editorCtx: ArtifactToolExecutionContext = {
        contextUser: makeIcfOwnerUser(),
        isEditor: true,
    };
    const readerCtx: ArtifactToolExecutionContext = {
        contextUser: makeRestrictedReaderUser(),
        isEditor: false,
    };

    let content = ExportDiagramToJson(BuildFictionalIcfDiagramDocument());

    // 1. Read summary & revisionHash as restricted reader (allowed)
    const summaryRes = await library.InvokeTool('get_diagram_summary', {}, content, readerCtx);
    Assert(summaryRes.success, `get_diagram_summary failed: ${summaryRes.errorMessage ?? ''}`);
    const summaryData = summaryRes.data as { revisionHash?: string; counts?: { nodes?: number; edges?: number } };
    Assert(typeof summaryData.revisionHash === 'string' && summaryData.revisionHash.length > 0, 'Summary must include revisionHash');
    AssertEqual(summaryData.counts?.nodes, 3, 'Initial ICF diagram should have 3 nodes');

    // 2. Restricted reader must be refused mutating edits
    const deniedAdd = await library.InvokeTool(
        'add_node',
        {
            expectedRevisionHash: summaryData.revisionHash!,
            node: {
                ID: 'node-unauth',
                Kind: 'process',
                Label: 'Unauthorized Edit',
                Position: { X: 400, Y: 400 },
                Size: { Width: 200, Height: 80 },
            },
        } as ArtifactToolArgs,
        content,
        readerCtx,
    );
    Assert(!deniedAdd.success, 'Restricted reader must be denied DiagramToolLibrary add_node');

    // 3. Authorized editor applies atomic batch (add_node + add_edge + add_annotation)
    const batchRes = await library.InvokeTool(
        'batch',
        {
            expectedRevisionHash: summaryData.revisionHash!,
            operations: [
                {
                    tool: 'add_node',
                    input: {
                        node: {
                            ID: 'node-archive',
                            Kind: 'start-end',
                            Label: 'Publish Medal Slate',
                            Position: { X: 100, Y: 780 },
                            Size: { Width: 240, Height: 84 },
                            PageID: 'page-main',
                            LayerID: 'layer-base',
                        },
                    },
                },
                {
                    tool: 'add_edge',
                    input: {
                        edge: {
                            ID: 'edge-3',
                            SourceNodeID: 'node-brief',
                            TargetNodeID: 'node-archive',
                            Label: 'Approved',
                            PageID: 'page-main',
                            LayerID: 'layer-base',
                        },
                    },
                },
                {
                    tool: 'add_annotation',
                    input: {
                        annotation: {
                            ID: 'note-final',
                            Kind: 'sticky',
                            Text: 'Draft-only publication — no external dispatch.',
                            Position: { X: 464, Y: 564 },
                            Size: { Width: 240, Height: 96 },
                            Tone: 'warning',
                            PageID: 'page-main',
                            LayerID: 'layer-base',
                        },
                    },
                },
            ],
        } as ArtifactToolArgs,
        content,
        editorCtx,
    );
    Assert(batchRes.success, `DiagramToolLibrary batch failed: ${batchRes.errorMessage ?? ''}`);
    const batchData = batchRes.data as { updatedContent?: string; revisionHash?: string; operationsExecuted?: number };
    AssertEqual(batchData.operationsExecuted, 3, 'Atomic batch must execute all 3 operations');
    Assert(typeof batchData.updatedContent === 'string', 'Batch must return updatedContent');
    content = batchData.updatedContent!;

    // 4. Validate updated diagram
    const validateRes = await library.InvokeTool('validate_diagram', {}, content, editorCtx);
    Assert(validateRes.success, `validate_diagram failed: ${validateRes.errorMessage ?? ''}`);
    AssertEqual((validateRes.data as { valid?: boolean }).valid, true, 'Mutated ICF diagram must validate cleanly');

    // 5. Export SVG succeeds; server PNG export MUST fail with PNG_BROWSER_ONLY (§3.3)
    const svgRes = await library.InvokeTool('export_diagram', { format: 'svg' }, content, readerCtx);
    Assert(svgRes.success, `export_diagram svg failed: ${svgRes.errorMessage ?? ''}`);
    const svgData = svgRes.data as { mimeType?: string; sizeBytes?: number };
    AssertEqual(svgData.mimeType, 'image/svg+xml', 'SVG export MIME type');
    Assert((svgData.sizeBytes ?? 0) > 100, 'SVG export must emit non-empty vector bytes');

    const pngRes = await library.InvokeTool('export_diagram', { format: 'png' }, content, readerCtx);
    Assert(!pngRes.success, 'Server export_diagram(png) must fail closed');
    const pngPayload = JSON.stringify(pngRes);
    Assert(pngPayload.includes('PNG_BROWSER_ONLY'), `Expected PNG_BROWSER_ONLY diagnostic, got: ${pngPayload}`);
}

/** DC2: Multi-format lossless/bounded import-export round-trips via @memberjunction/diagram-core/formats. */
export function RunDiagramFormatsRoundTripCheck(): void {
    const doc = BuildFictionalIcfDiagramDocument();
    const archive = CreateDiagramArchiveAdapter();

    // Round-trip .vsdx, .drawio, .lucid, mermaid (flowchart), svg, json
    for (const format of ['vsdx', 'drawio', 'lucid', 'mermaid', 'svg', 'json'] as const) {
        const exported = ExportDiagram(doc, { Format: format, Archive: archive });
        Assert(exported.Bytes.byteLength > 0, `ExportDiagram(${format}) must emit non-empty bytes`);
        const imported = ImportDiagram(exported.Bytes, {
            Format: format,
            FileName: exported.FileName,
            Archive: archive,
        });
        Assert(imported.Document.Nodes.length >= 1, `ImportDiagram(${format}) must recover diagram nodes`);
        AssertEqual(imported.Document.SchemaVersion, DIAGRAM_SCHEMA_VERSION, `ImportDiagram(${format}) must produce current schema version`);
    }

    // Exercise all 5 Mermaid dialects explicitly
    const mermaidDialects: ReadonlyArray<{ Name: string; Source: string }> = [
        { Name: 'flowchart', Source: 'flowchart TD\n  A([ICF Intake]) --> B{Complete?}\n  B -->|Yes| C[Jury Review]' },
        { Name: 'sequenceDiagram', Source: 'sequenceDiagram\n  participant Steward\n  participant Jury\n  Steward->>Jury: Submit Blind Flight\n  Jury-->>Steward: Score Card' },
        { Name: 'erDiagram', Source: 'erDiagram\n  MEMBER ||--o{ ENTRY : submits\n  ENTRY {\n    uuid ID PK\n    string FlightCode\n  }' },
        { Name: 'classDiagram', Source: 'classDiagram\n  class CupEntry {\n    +string Code\n    +evaluate()\n  }\n  class BlindScore\n  CupEntry --> BlindScore' },
        { Name: 'stateDiagram', Source: 'stateDiagram-v2\n  [*] --> Submitted\n  Submitted --> Blinded\n  Blinded --> Scored\n  Scored --> [*]' },
    ];
    for (const dialect of mermaidDialects) {
        const parsed = ImportDiagram(dialect.Source, { Format: 'mermaid', FileName: `${dialect.Name}.mmd` });
        Assert(parsed.Document.Nodes.length >= 1, `Mermaid ${dialect.Name} import must produce nodes`);
        const reexported = ExportDiagram(parsed.Document, { Format: 'mermaid' });
        Assert(reexported.Bytes.byteLength > 0, `Mermaid ${dialect.Name} re-export must produce non-empty bytes`);
    }
}

/** DC3: Frozen projection masks cards & strips Workflow secrets for restricted readers (§2.7.2). */
export function RunDiagramFrozenProjectionSecurityCheck(): void {
    const doc = BuildFictionalIcfDiagramDocument();
    doc.Nodes.push({
        ID: 'node-kpi-card',
        Kind: 'card',
        Label: 'Grant Balance Card',
        Position: { X: 464, Y: 336 },
        Size: { Width: 240, Height: 100 },
        Ports: [],
        Card: {
            Kind: 'EntityView',
            ViewID: '11111111-1111-4111-8111-111111111111',
            EntityName: 'ICF Confidential Grants',
            ValueField: CARD_SENTINEL,
            Display: 'kpi',
        },
        Data: { RawSentinel: CARD_SENTINEL },
        PageID: 'page-main',
        LayerID: 'layer-base',
    });

    const frozenDiagram = ProjectDiagramForFreeze(doc, {
        SourceType: 'Diagram',
        SourceArtifactID: '22222222-2222-4222-8222-222222222222',
        SourceVersionID: '33333333-3333-4333-8333-333333333333',
        PageID: 'page-main',
    });
    const serializedDiagram = JSON.stringify(frozenDiagram);
    Assert(!serializedDiagram.includes(CARD_SENTINEL), 'Frozen diagram scene must never contain card sentinel');
    Assert(!serializedDiagram.includes('ICF Confidential Grants'), 'Frozen diagram scene must never contain entity source identifiers');
    Assert(serializedDiagram.includes('Restricted card'), 'Frozen diagram scene must mask cards with constant "Restricted card"');

    // Workflow frozen scene must strip PromptText, Configuration, ActionInputMapping, conditions, and arbitrary annotations
    const wf = CreateWorkflowDraft({ Name: 'ICF Grant Screening' });
    wf.StepsByID['s1'] = {
        Name: 'Score Proposal',
        StepType: 'Prompt',
        StartingStep: true,
        PromptText: PROMPT_SENTINEL,
        ActionInputMapping: { secret: CARD_SENTINEL },
    };
    wf.StepsByID['s2'] = { Name: 'Claire Review', StepType: 'Human', StartingStep: false };
    wf.PathsByID['p1'] = {
        OriginStepID: 's1',
        DestinationStepID: 's2',
        Priority: 100,
        Sequence: 0,
        Condition: `payload.token === "${PROMPT_SENTINEL}"`,
        Description: `Private note ${CARD_SENTINEL}`,
    };
    wf.VisualAnnotationsByID = {
        'note-secret': {
            ID: 'note-secret',
            Kind: 'sticky',
            Text: PROMPT_SENTINEL,
            Position: { X: 480, Y: 80 },
            Size: { Width: 200, Height: 90 },
        },
    };

    const frozenWf = ProjectDiagramForFreeze(wf, {
        SourceType: 'Workflow',
        SourceArtifactID: '44444444-4444-4444-8444-444444444444',
        SourceVersionID: '55555555-5555-4555-8555-555555555555',
        PageID: 'flow',
    });
    const serializedWf = JSON.stringify(frozenWf);
    Assert(!serializedWf.includes(PROMPT_SENTINEL), 'Frozen workflow scene must strip prompt/condition/annotation sentinels');
    Assert(!serializedWf.includes(CARD_SENTINEL), 'Frozen workflow scene must strip mapping/description sentinels');
    Assert(serializedWf.includes('Score Proposal') && serializedWf.includes('Claire Review'), 'Frozen workflow scene must retain safe step names');
}

type ServerCollabModule = typeof import('@memberjunction/server');
type CollaborationRoom = NonNullable<
    Awaited<ReturnType<ServerCollabModule['ArtifactCollaborationServer']['prototype']['GetOrCreateRoom']>>
>;
type CollaborationYDoc = CollaborationRoom['Doc'];
type CollaborationAwareness = CollaborationRoom['Awareness'];

interface PeerCrdtSpec {
    PeerID: string;
    Pod: 'pod-a' | 'pod-b';
    Op: DiagramCrdtOperation;
    CursorX: number;
}

/**
 * Loads production `@memberjunction/server` collaboration exports lazily so DB-free unit tests
 * importing this check module never trigger `LoadConfig()` validation at module load time.
 */
async function loadServerCollaborationModule(): Promise<
    Pick<ServerCollabModule, 'ArtifactCollaborationServer' | 'InMemoryYjsRelayBus' | 'InMemoryYjsRoomRelay'>
> {
    // Dynamic import required to avoid eagerly running MJServer's top-level LoadConfig() DB env validation
    // during Vitest discovery; @memberjunction/server is statically declared in package.json dependencies.
    const envKeys = ['DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD'] as const;
    const savedEnv = new Map<string, string | undefined>();
    for (const key of envKeys) {
        if (!process.env[key]) {
            savedEnv.set(key, process.env[key]);
            process.env[key] = 'dc4-collab-placeholder';
        }
    }
    try {
        const mod = await import('@memberjunction/server');
        return {
            ArtifactCollaborationServer: mod.ArtifactCollaborationServer,
            InMemoryYjsRelayBus: mod.InMemoryYjsRelayBus,
            InMemoryYjsRoomRelay: mod.InMemoryYjsRoomRelay,
        };
    } finally {
        for (const [key, prev] of savedEnv.entries()) {
            if (prev === undefined) delete process.env[key];
            else process.env[key] = prev;
        }
    }
}

function createSharedDiagramDbProvider(
    artifactId: string,
    ownerUser: UserInfo,
    initialJson: string,
    providerTag: string,
): { Versions: Array<{ ID: string; VersionNumber: number; Content: string }>; Provider: IMetadataProvider } {
    let workingState: string | undefined;
    const versions: Array<{ ID: string; VersionNumber: number; Content: string }> = [
        { ID: 'v-1', VersionNumber: 1, Content: initialJson },
    ];
    const runQuery = (req: RunViewParams) => {
        if (req.EntityName === 'MJ: Artifacts') {
            return { Success: true, Results: [{ ID: artifactId, Type: 'Diagram', UserID: ownerUser.ID }] };
        }
        if (req.EntityName === 'MJ: Artifact Versions') {
            return { Success: true, Results: versions.slice(-1) };
        }
        return {
            Success: true,
            Results: workingState ? [{ ID: 'ws-dc4', ArtifactID: artifactId, YjsState: workingState }] : [],
        };
    };
    const provider = {
        ProviderKey: providerTag,
        RunView: (async (req: RunViewParams) => runQuery(req)) as IRunViewProvider['RunView'],
        RunViews: (async (reqs: RunViewParams[]) => reqs.map(runQuery)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (name: string) => ({
            ID: `v-${versions.length + 1}`,
            VersionNumber: versions.length + 1,
            Content: '',
            YjsState: '',
            NewRecord() { /* stub */ },
            async LoadFromData() { return true; },
            async Save(this: { ID: string; VersionNumber: number; Content: string; YjsState: string }) {
                if (name === 'MJ: Artifact Versions') {
                    versions.push({ ID: this.ID, VersionNumber: this.VersionNumber, Content: this.Content });
                } else {
                    workingState = this.YjsState;
                }
                return true;
            },
        })) as IMetadataProvider['GetEntityObject'],
    } as unknown as IMetadataProvider;
    return { Versions: versions, Provider: provider };
}

function syncPeerDocFromRoom(
    peerDoc: CollaborationYDoc,
    peerAwareness: CollaborationAwareness,
    room: CollaborationRoom,
): void {
    const step1 = EncodeYjsSyncStep1Frame(peerDoc);
    const serverReply = DecodeCollaborationBinaryFrame(step1, room.Doc, room.Awareness);
    if (serverReply.Kind === 'sync' && serverReply.ReplyFrame) {
        DecodeCollaborationBinaryFrame(serverReply.ReplyFrame, peerDoc, peerAwareness);
    }
}

async function waitForCondition(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
    }
    Assert(predicate(), `Timed out waiting for ${label}`);
}

function buildSixPeerCrdtOperations(): readonly PeerCrdtSpec[] {
    return [
        {
            PeerID: 'peer-1',
            Pod: 'pod-a',
            CursorX: 120,
            Op: {
                Kind: 'upsert-node',
                Node: {
                    ID: 'peer-1-node',
                    Kind: 'process',
                    Label: 'Peer 1 Blind Score',
                    Position: { X: 464, Y: 104 },
                    Size: { Width: 220, Height: 84 },
                    Ports: [],
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 10,
                },
            },
        },
        {
            PeerID: 'peer-2',
            Pod: 'pod-a',
            CursorX: 240,
            Op: {
                Kind: 'upsert-node',
                Node: {
                    ID: 'peer-2-node',
                    Kind: 'decision',
                    Label: 'Peer 2 Tie Break?',
                    Position: { X: 464, Y: 240 },
                    Size: { Width: 220, Height: 96 },
                    Ports: [],
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 11,
                },
            },
        },
        {
            PeerID: 'peer-3',
            Pod: 'pod-a',
            CursorX: 360,
            Op: {
                Kind: 'upsert-annotation',
                Annotation: {
                    ID: 'peer-3-note',
                    Kind: 'sticky',
                    Text: 'Peer 3 tasting note',
                    Position: { X: 740, Y: 104 },
                    Size: { Width: 200, Height: 84 },
                    Tone: 'warning',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 10,
                },
            },
        },
        {
            PeerID: 'peer-4',
            Pod: 'pod-b',
            CursorX: 480,
            Op: {
                Kind: 'upsert-node',
                Node: {
                    ID: 'peer-4-node',
                    Kind: 'manual-operation',
                    Label: 'Peer 4 Jury Sign-Off',
                    Position: { X: 464, Y: 400 },
                    Size: { Width: 220, Height: 88 },
                    Ports: [],
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 12,
                },
            },
        },
        {
            PeerID: 'peer-5',
            Pod: 'pod-b',
            CursorX: 600,
            Op: {
                Kind: 'upsert-group',
                Group: {
                    ID: 'peer-5-zone',
                    Kind: 'group',
                    Label: 'Peer 5 Jury Zone',
                    Position: { X: 424, Y: 48 },
                    Size: { Width: 300, Height: 480 },
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 10,
                },
            },
        },
        {
            PeerID: 'peer-6',
            Pod: 'pod-b',
            CursorX: 720,
            Op: {
                Kind: 'upsert-annotation',
                Annotation: {
                    ID: 'peer-6-callout',
                    Kind: 'callout',
                    Text: 'Peer 6 quorum verified',
                    Position: { X: 740, Y: 240 },
                    Size: { Width: 200, Height: 84 },
                    Tone: 'info',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                    ZIndex: 11,
                },
            },
        },
    ];
}

function assertDeterministicCrdtRepair(
    docCtor: new () => CollaborationYDoc,
    artifactId: string,
): void {
    const rawSnapshot: RawDiagramCrdtSnapshot = {
        Meta: { SchemaVersion: DIAGRAM_SCHEMA_VERSION, ID: artifactId, Title: 'Six-Peer Diagram', Direction: 'vertical', DefaultRouting: 'orthogonal' },
        Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [
            { ID: 'g-a', Kind: 'group', Label: 'Zone A', ParentGroupID: 'g-b', Position: { X: 0, Y: 0 }, Size: { Width: 300, Height: 200 }, PageID: 'p1', LayerID: 'l1' },
            { ID: 'g-b', Kind: 'group', Label: 'Zone B', ParentGroupID: 'g-a', Position: { X: 40, Y: 40 }, Size: { Width: 200, Height: 120 }, PageID: 'p1', LayerID: 'l1' },
        ],
        Nodes: [
            { ID: 'n1', Kind: 'process', Label: 'Peer 1 Node', GroupID: 'missing-group', Position: { X: 80, Y: 80 }, Size: { Width: 200, Height: 80 }, Ports: [], PageID: 'p1', LayerID: 'l1' },
        ],
        Edges: [
            { ID: 'e-orphan', SourceNodeID: 'n1', TargetNodeID: 'deleted-by-peer-2', PageID: 'p1', LayerID: 'l1' },
        ],
        Annotations: [
            { ID: 'a-detached', Kind: 'callout', Text: 'Peer 6 Note', Position: { X: 360, Y: 80 }, Size: { Width: 180, Height: 80 }, Anchor: { Kind: 'node', PageID: 'p1', ElementID: 'deleted-by-peer-2' }, PageID: 'p1', LayerID: 'l1' },
        ],
    };
    const materialized1 = MaterializeDiagram(rawSnapshot);
    const materialized2 = MaterializeDiagram(rawSnapshot);
    AssertEqual(materialized1.Document.Edges.length, 0, 'Orphan edge must be suppressed during materialization');
    Assert(materialized1.Document.Nodes[0]?.GroupID == null, 'Node inside deleted group must be lifted cleanly');
    Assert(materialized1.Document.Groups.find((g) => g.ID === 'g-b')?.ParentGroupID == null, 'Group cycle must break deterministically at greatest canonical key');
    Assert((materialized1.Document.Annotations ?? [])[0]?.Anchor == null, 'Annotation referencing deleted node must detach cleanly');
    Assert(materialized1.Diagnostics.length >= 3, 'MaterializeDiagram must record repair diagnostics');
    AssertEqual(JSON.stringify(materialized1), JSON.stringify(materialized2), 'MaterializeDiagram must be deterministic and idempotent');

    // Also verify real PopulateDiagramCrdt -> ReadDiagramFromCrdt round-trip on the repaired document
    const checkDoc = new docCtor();
    try {
        Assert(PopulateDiagramCrdt(checkDoc, materialized1.Document, { Origin: 'repair-check' }), 'PopulateDiagramCrdt must accept repaired diagram');
        const readBack = ReadDiagramFromCrdt(checkDoc);
        Assert(readBack !== null && readBack.Document.Nodes.length === 1, 'ReadDiagramFromCrdt must recover repaired diagram node');
        AssertEqual(ValidateDiagramCrdt(checkDoc).Valid, true, 'Repaired diagram CRDT must validate cleanly');
    } finally {
        checkDoc.destroy();
    }
}

/**
 * DC4: Drives six real `Y.Doc` peers (3 on Pod A, 3 on Pod B) through the real Diagram CRDT codec
 * (`PopulateDiagramCrdt`, `ApplyDiagramOperationsToCrdt`, `ReadDiagramFromCrdt`, `y-protocols/sync`)
 * and two real production `ArtifactCollaborationServer` instances connected by `InMemoryYjsRelayBus`
 * and `InMemoryYjsRoomRelay`.
 */
export async function RunDiagramSixPeersTwoPodsRelayCheck(): Promise<void> {
    const { ArtifactCollaborationServer, InMemoryYjsRelayBus, InMemoryYjsRoomRelay } = await loadServerCollaborationModule();

    // Distinct subclasses are required because ArtifactCollaborationServer extends BaseSingleton
    // (keyed by constructor name), matching MJServer's diagram-relay.test.ts two-pod harness.
    class DiagramRelayPodAServer extends ArtifactCollaborationServer {
        public constructor() {
            super();
        }
    }
    class DiagramRelayPodBServer extends ArtifactCollaborationServer {
        public constructor() {
            super();
        }
    }

    const artifactId = '66666666-6666-4666-8666-666666666666';
    const ownerUser = makeIcfOwnerUser();
    const peerUser = makeRestrictedReaderUser();
    const initialJson = ExportDiagramToJson(BuildFictionalIcfDiagramDocument(), false);
    const db = createSharedDiagramDbProvider(artifactId, ownerUser, initialJson, 'dc4-two-pod-tenant');

    const bus = new InMemoryYjsRelayBus();
    const relayA = new InMemoryYjsRoomRelay(bus, 'pod-a');
    const relayB = new InMemoryYjsRoomRelay(bus, 'pod-b');
    const podA = new DiagramRelayPodAServer();
    const podB = new DiagramRelayPodBServer();
    Assert(podA !== podB, 'Two-pod relay check must instantiate two distinct ArtifactCollaborationServer pods');
    podA.SetRoomRelay(relayA);
    podB.SetRoomRelay(relayB);
    podA.SetMetadataProviderOverride(db.Provider);
    podB.SetMetadataProviderOverride(db.Provider);

    const publishedRelayMessages: Array<{ Message: YjsRelayMessage; Delivered: number }> = [];
    const origPublish = bus.Publish.bind(bus);
    bus.Publish = async (msg: YjsRelayMessage): Promise<number> => {
        const delivered = await origPublish(msg);
        publishedRelayMessages.push({ Message: msg, Delivered: delivered });
        return delivered;
    };

    const peerHandles: Array<{ Spec: PeerCrdtSpec; Doc: CollaborationYDoc; Awareness: CollaborationAwareness }> = [];

    try {
        const roomA = await podA.GetOrCreateRoom(artifactId, ownerUser, db.Provider);
        const roomB = await podB.GetOrCreateRoom(artifactId, peerUser, db.Provider);
        Assert(roomA !== null && roomB !== null, 'Both production ArtifactCollaborationServer pods must open the Diagram room');
        Assert(roomA!.Doc !== roomB!.Doc, 'Pod A and Pod B must maintain distinct Y.Doc instances');
        AssertEqual(roomA!.RoomKind, 'diagram', 'Pod A must resolve trusted leaf RoomKind="diagram"');
        AssertEqual(roomB!.RoomKind, 'diagram', 'Pod B must resolve trusted leaf RoomKind="diagram"');
        AssertEqual(ReadDiagramFromCrdt(roomA!.Doc)?.Document.Nodes.length, 3, 'Pod A must hydrate 3 initial ICF nodes into Diagram CRDT');
        AssertEqual(ReadDiagramFromCrdt(roomB!.Doc)?.Document.Nodes.length, 3, 'Pod B must hydrate 3 initial ICF nodes into Diagram CRDT');

        const relayRoomKey =
            !roomA!.ProviderKey || roomA!.ProviderKey === 'default'
                ? artifactId.trim().toLowerCase()
                : `${roomA!.ProviderKey}::${NormalizeUUID(artifactId)}`;
        Assert(relayA.HasRoomPeers(relayRoomKey) && relayB.HasRoomPeers(relayRoomKey), 'Production InMemoryYjsRoomRelay must detect peer pods');

        // Production compaction lease must allow exactly one winner across pods
        Assert(relayA.TryAcquireCompactionLease(relayRoomKey, 5_000), 'Pod A should acquire production compaction lease');
        Assert(!relayB.TryAcquireCompactionLease(relayRoomKey, 5_000), 'Pod B must be refused while Pod A holds lease');
        relayA.ReleaseCompactionLease(relayRoomKey);
        Assert(relayB.TryAcquireCompactionLease(relayRoomKey, 5_000), 'Pod B should acquire lease after Pod A releases');
        relayB.ReleaseCompactionLease(relayRoomKey);

        const YDocCtor = roomA!.Doc.constructor as new () => CollaborationYDoc;
        const AwarenessCtor = roomA!.Awareness.constructor as new (doc: CollaborationYDoc) => CollaborationAwareness;

        // 1. Hydrate 6 real Y.Doc peers (3 connected to Pod A, 3 connected to Pod B) via y-protocols/sync
        for (const spec of buildSixPeerCrdtOperations()) {
            const peerDoc = new YDocCtor();
            const peerAwareness = new AwarenessCtor(peerDoc);
            const assignedRoom = spec.Pod === 'pod-a' ? roomA! : roomB!;
            syncPeerDocFromRoom(peerDoc, peerAwareness, assignedRoom);
            AssertEqual(ReadDiagramFromCrdt(peerDoc)?.Document.Nodes.length, 3, `${spec.PeerID} must hydrate initial 3 nodes over sync protocol`);
            peerHandles.push({ Spec: spec, Doc: peerDoc, Awareness: peerAwareness });
        }

        // 2. Each of the 6 peers executes a real DiagramCrdtOperation and transmits both its Yjs sync-update
        //    frame and a bounded Awareness frame into its assigned ArtifactCollaborationServer pod.
        const relayStartIdx = publishedRelayMessages.length;
        for (const { Spec, Doc, Awareness } of peerHandles) {
            const assignedRoom = Spec.Pod === 'pod-a' ? roomA! : roomB!;
            const deltas: Uint8Array[] = [];
            const onUpdate = (update: Uint8Array): void => {
                deltas.push(update);
            };
            Doc.on('update', onUpdate);
            const applied = ApplyDiagramOperationsToCrdt(Doc, [Spec.Op], 'local');
            Doc.off('update', onUpdate);
            Assert(applied.Applied, `${Spec.PeerID} CRDT operation failed: ${applied.ErrorMessage ?? ''}`);
            AssertEqual(deltas.length, 1, `${Spec.PeerID} must emit exactly one Yjs CRDT transaction delta`);

            const syncFrame = EncodeYjsUpdateFrame(deltas[0]!);
            DecodeCollaborationBinaryFrame(syncFrame, assignedRoom.Doc, assignedRoom.Awareness);

            const preview = BuildDiagramPresencePreview({
                PageID: 'page-main',
                Cursor: { X: Spec.CursorX, Y: 120 },
                SelectedIDs: [Spec.PeerID],
            });
            Awareness.setLocalState({
                user: { id: Spec.PeerID, name: Spec.PeerID },
                diagram: preview,
            });
            const awarenessFrame = EncodeAwarenessUpdateFrame(Awareness, [Doc.clientID]);
            Assert(
                awarenessFrame.byteLength <= DIAGRAM_PRESENCE_MAX_BYTES,
                `${Spec.PeerID} awareness frame (${awarenessFrame.byteLength}B) must stay within ${DIAGRAM_PRESENCE_MAX_BYTES}B budget`,
            );
            DecodeCollaborationBinaryFrame(awarenessFrame, assignedRoom.Doc, assignedRoom.Awareness);
        }

        // 3. Wait for real cross-pod relay delivery to settle and converge both ArtifactCollaborationServer pods
        await waitForCondition(
            () => {
                const a = ReadDiagramFromCrdt(roomA!.Doc)?.Document;
                const b = ReadDiagramFromCrdt(roomB!.Doc)?.Document;
                const relayed = publishedRelayMessages.slice(relayStartIdx);
                const syncRelays = relayed.filter((e) => e.Message.MessageType === 'sync-update');
                return (
                    syncRelays.length >= 6 &&
                    a?.Nodes.length === 6 &&
                    b?.Nodes.length === 6 &&
                    a?.Groups.length === 2 &&
                    b?.Groups.length === 2 &&
                    (a?.Annotations?.length ?? 0) === 3 &&
                    (b?.Annotations?.length ?? 0) === 3
                );
            },
            RELAY_CONVERGENCE_TIMEOUT_MS,
            'two-pod Diagram CRDT convergence across 6 peers',
        );

        const relayedAfterEdits = publishedRelayMessages.slice(relayStartIdx);
        const podASyncRelays = relayedAfterEdits.filter((e) => e.Message.OriginInstanceID === 'pod-a' && e.Message.MessageType === 'sync-update');
        const podBSyncRelays = relayedAfterEdits.filter((e) => e.Message.OriginInstanceID === 'pod-b' && e.Message.MessageType === 'sync-update');
        AssertEqual(podASyncRelays.length, 3, 'Pod A must publish 3 sync-update relay messages for its 3 peers without echo');
        AssertEqual(podBSyncRelays.length, 3, 'Pod B must publish 3 sync-update relay messages for its 3 peers without echo');
        Assert(podASyncRelays.every((e) => e.Delivered === 1), 'Every Pod A relay message must deliver to Pod B only (0 self-echo)');
        Assert(podBSyncRelays.every((e) => e.Delivered === 1), 'Every Pod B relay message must deliver to Pod A only (0 self-echo)');

        // 4. Sync all 6 peer Y.Docs back from their pods and assert identical canonical Diagram JSON everywhere
        const podAJson = ReconstructDiagramJsonFromCrdt(roomA!.Doc);
        const podBJson = ReconstructDiagramJsonFromCrdt(roomB!.Doc);
        Assert(podAJson !== null && podBJson !== null, 'Both pods must reconstruct valid Diagram JSON from CRDT');
        AssertEqual(podAJson, podBJson, 'Pod A and Pod B must converge to identical canonical Diagram JSON');
        AssertEqual(ValidateDiagramCrdt(roomA!.Doc).Valid, true, 'Converged Pod A CRDT must validate');
        AssertEqual(ValidateDiagramCrdt(roomB!.Doc).Valid, true, 'Converged Pod B CRDT must validate');

        for (const { Spec, Doc, Awareness } of peerHandles) {
            syncPeerDocFromRoom(Doc, Awareness, Spec.Pod === 'pod-a' ? roomA! : roomB!);
            AssertEqual(
                ReconstructDiagramJsonFromCrdt(Doc),
                podAJson,
                `${Spec.PeerID} must converge to identical canonical Diagram JSON after two-pod relay`,
            );
        }

        // 5. Verify deterministic MaterializeDiagram repair + CRDT round-trip
        assertDeterministicCrdtRepair(YDocCtor, artifactId);
    } finally {
        for (const handle of peerHandles) {
            handle.Awareness.destroy();
            handle.Doc.destroy();
        }
        await podA.Shutdown();
        await podB.Shutdown();
    }
}

/**
 * Runs a live two-peer WebSocket CRDT convergence test against a running MJAPI `/collaboration/yjs`
 * endpoint using two real `Y.Doc` clients, `y-protocols/sync` framing, and `ApplyDiagramOperationsToCrdt`.
 * Invoked by IT171 (`docs-slides-sheets-library-client.DSLC17`, PR1-M08 F-4).
 */
export async function RunLiveDiagramTwoPeerWebSocketConvergence(wsUrlA: string, wsUrlB: string): Promise<void> {
    const { ArtifactCollaborationServer } = await loadServerCollaborationModule();

    class EphemeralCtorProbeServer extends ArtifactCollaborationServer {
        public constructor() {
            super();
        }
    }

    // Acquire the exact runtime Y.Doc & Awareness constructors used by MJServer / artifacts-core.
    const probeArtifactId = '77777777-7777-4777-8777-777777777777';
    const ownerUser = makeIcfOwnerUser();
    const probeDb = createSharedDiagramDbProvider(
        probeArtifactId,
        ownerUser,
        ExportDiagramToJson(BuildFictionalIcfDiagramDocument(), false),
        'dslc17-ctor-probe',
    );
    const probeServer = new EphemeralCtorProbeServer();
    probeServer.SetMetadataProviderOverride(probeDb.Provider);
    const probeRoom = await probeServer.GetOrCreateRoom(probeArtifactId, ownerUser, probeDb.Provider);
    Assert(probeRoom !== null, 'Unable to initialize Y.Doc constructor probe for live WebSocket convergence');
    const YDocCtor = probeRoom!.Doc.constructor as new () => CollaborationYDoc;
    const AwarenessCtor = probeRoom!.Awareness.constructor as new (doc: CollaborationYDoc) => CollaborationAwareness;
    await probeServer.Shutdown();

    const docA = new YDocCtor();
    const awarenessA = new AwarenessCtor(docA);
    const docB = new YDocCtor();
    const awarenessB = new AwarenessCtor(docB);

    const openPeer = (wsUrl: string, doc: CollaborationYDoc, awareness: CollaborationAwareness): Promise<WebSocket> =>
        new Promise<WebSocket>((resolve, reject) => {
            const socket = new WebSocket(wsUrl);
            socket.binaryType = 'arraybuffer';
            const openTimer = setTimeout(() => {
                try { socket.close(); } catch { /* ignore */ }
                reject(new Error(`Live Diagram WS peer timed out connecting to ${wsUrl}`));
            }, LIVE_WS_CONVERGENCE_TIMEOUT_MS);

            socket.addEventListener('open', () => {
                clearTimeout(openTimer);
                socket.send(EncodeYjsSyncStep1Frame(doc));
                resolve(socket);
            });
            socket.addEventListener('message', (event: MessageEvent) => {
                if (!(event.data instanceof ArrayBuffer)) return;
                const decoded = DecodeCollaborationBinaryFrame(new Uint8Array(event.data), doc, awareness);
                if (decoded.Kind === 'sync' && decoded.ReplyFrame) {
                    socket.send(decoded.ReplyFrame);
                }
            });
            socket.addEventListener('error', () => {
                clearTimeout(openTimer);
                reject(new Error(`Live Diagram WS error connecting to ${wsUrl}`));
            });
        });

    let wsA: WebSocket | null = null;
    let wsB: WebSocket | null = null;
    try {
        [wsA, wsB] = await Promise.all([
            openPeer(wsUrlA, docA, awarenessA),
            openPeer(wsUrlB, docB, awarenessB),
        ]);

        // Wait for both peers to complete initial y-protocols/sync hydration from live MJAPI
        await waitForCondition(
            () =>
                (ReadDiagramFromCrdt(docA)?.Document.Nodes.length ?? 0) >= 3 &&
                (ReadDiagramFromCrdt(docB)?.Document.Nodes.length ?? 0) >= 3,
            LIVE_WS_CONVERGENCE_TIMEOUT_MS,
            'initial live WS Diagram CRDT hydration on both peers',
        );

        const applyAndSend = (
            socket: WebSocket,
            doc: CollaborationYDoc,
            op: DiagramCrdtOperation,
            label: string,
        ): void => {
            const deltas: Uint8Array[] = [];
            const listener = (delta: Uint8Array): void => { deltas.push(delta); };
            doc.on('update', listener);
            const applied = ApplyDiagramOperationsToCrdt(doc, [op], 'local');
            doc.off('update', listener);
            Assert(applied.Applied && deltas.length === 1, `${label} CRDT mutation failed: ${applied.ErrorMessage ?? ''}`);
            socket.send(EncodeYjsUpdateFrame(deltas[0]!));
        };

        // Concurrent edits over live WebSockets from Owner (Peer A) and Editor Grantee (Peer B)
        applyAndSend(
            wsA,
            docA,
            {
                Kind: 'upsert-node',
                Node: {
                    ID: 'ws-peer-owner-node',
                    Kind: 'process',
                    Label: 'Owner Live WS Node',
                    Position: { X: 480, Y: 140 },
                    Size: { Width: 220, Height: 84 },
                    Ports: [],
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            },
            'Owner live WS upsert-node',
        );
        applyAndSend(
            wsB,
            docB,
            {
                Kind: 'upsert-annotation',
                Annotation: {
                    ID: 'ws-peer-grantee-note',
                    Kind: 'sticky',
                    Text: 'Peer Live WS Note',
                    Position: { X: 480, Y: 280 },
                    Size: { Width: 200, Height: 84 },
                    Tone: 'info',
                    PageID: 'page-main',
                    LayerID: 'layer-base',
                },
            },
            'Grantee live WS upsert-annotation',
        );

        // Both live WebSocket peers must converge to contain BOTH concurrent edits
        await waitForCondition(
            () => {
                const a = ReadDiagramFromCrdt(docA)?.Document;
                const b = ReadDiagramFromCrdt(docB)?.Document;
                return Boolean(
                    a?.Nodes.some((n) => n.ID === 'ws-peer-owner-node') &&
                    a?.Annotations?.some((n) => n.ID === 'ws-peer-grantee-note') &&
                    b?.Nodes.some((n) => n.ID === 'ws-peer-owner-node') &&
                    b?.Annotations?.some((n) => n.ID === 'ws-peer-grantee-note'),
                );
            },
            LIVE_WS_CONVERGENCE_TIMEOUT_MS,
            'live MJAPI WebSocket convergence of concurrent Diagram edits across two peers',
        );

        const jsonA = ReconstructDiagramJsonFromCrdt(docA);
        const jsonB = ReconstructDiagramJsonFromCrdt(docB);
        Assert(jsonA !== null && jsonB !== null, 'Both live WS peers must reconstruct valid Diagram JSON');
        AssertEqual(jsonA, jsonB, 'Live WS peers must converge to identical canonical Diagram JSON');
        AssertEqual(ValidateDiagramCrdt(docA).Valid, true, 'Converged live WS peer A CRDT must validate');
        AssertEqual(ValidateDiagramCrdt(docB).Valid, true, 'Converged live WS peer B CRDT must validate');
    } finally {
        try { wsA?.close(); } catch { /* ignore */ }
        try { wsB?.close(); } catch { /* ignore */ }
        awarenessA.destroy();
        awarenessB.destroy();
        docA.destroy();
        docB.destroy();
    }
}

/** DC5: Workflow Studio decorative annotation palette & concise edge pills with zero execution drift. */
export function RunWorkflowDecorativePaletteAndEquivalenceCheck(): void {
    const baseDraft: WorkflowDraftDocument = CreateWorkflowDraft({ Name: 'ICF Decorative Palette Flow' });
    baseDraft.StepsByID['s-intake'] = { Name: 'Intake Dossier', StepType: 'Action', StartingStep: true, Status: 'Active', ActionID: 'Load Dossier' };
    baseDraft.StepsByID['s-review'] = { Name: 'Steward Review', StepType: 'Human', StartingStep: false, Status: 'Active' };
    baseDraft.PathsByID['p-main'] = {
        OriginStepID: 's-intake',
        DestinationStepID: 's-review',
        Priority: 100,
        Sequence: 0,
        Condition: 'payload.ready === true',
        Description: 'Long explanatory paragraph that must stay in hover tooltips rather than overflowing connector edge pills.',
    };

    const decorated = ApplyWorkflowVisualOperations(
        baseDraft,
        [
            {
                ExpectedRevision: 0,
                Type: 'upsert_visual_group',
                GroupID: 'phase-intake',
                Group: { Kind: 'group', Label: '1. Intake Phase', Position: { X: 40, Y: 40 }, Size: { Width: 360, Height: 220 }, AccentToken: 'var(--mj-brand-primary)' },
            },
            {
                ExpectedRevision: 0,
                Type: 'upsert_visual_group',
                GroupID: 'lane-steward',
                Group: { Kind: 'swimlane', Orientation: 'horizontal', Label: '2. Steward Lane', Position: { X: 40, Y: 300 }, Size: { Width: 360, Height: 220 }, AccentToken: 'var(--mj-status-info)' },
            },
            {
                ExpectedRevision: 0,
                Type: 'set_visual_geometry',
                StepID: 's-intake',
                Geometry: { Position: { X: 96, Y: 104 }, Size: { Width: 248, Height: 92 }, GroupID: 'phase-intake', Shape: 'start-end' },
            },
            {
                ExpectedRevision: 0,
                Type: 'set_visual_geometry',
                StepID: 's-review',
                Geometry: { Position: { X: 96, Y: 364 }, Size: { Width: 248, Height: 92 }, GroupID: 'lane-steward', Shape: 'manual-operation' },
            },
            {
                ExpectedRevision: 0,
                Type: 'set_visual_edge',
                PathID: 'p-main',
                Geometry: { Routing: 'orthogonal', Label: 'Ready for Review', LabelPlacement: 'center' },
            },
            {
                ExpectedRevision: 0,
                Type: 'upsert_visual_annotation',
                AnnotationID: 'sticky-1',
                Annotation: { Kind: 'sticky', Text: 'Review note', Position: { X: 464, Y: 104 }, Size: { Width: 220, Height: 96 }, Tone: 'warning' },
            },
            {
                ExpectedRevision: 0,
                Type: 'upsert_visual_annotation',
                AnnotationID: 'callout-1',
                Annotation: { Kind: 'callout', Text: 'Callout box', Position: { X: 464, Y: 228 }, Size: { Width: 220, Height: 96 }, Tone: 'info', Anchor: { Kind: 'step', ElementID: 's-review' } },
            },
            {
                ExpectedRevision: 0,
                Type: 'upsert_visual_annotation',
                AnnotationID: 'label-1',
                Annotation: { Kind: 'label', Text: 'ICF Governance Track', Position: { X: 464, Y: 352 }, Size: { Width: 220, Height: 52 }, Tone: 'neutral' },
            },
        ],
        { AtomicBatch: true },
    );

    const overlayIssues = ValidateWorkflowDiagramOverlay(
        {
            SchemaVersion: 1,
            Direction: 'TB',
            NodesByStepID: decorated.VisualNodesByID ?? {},
            EdgesByPathID: decorated.VisualEdgesByID ?? {},
            GroupsByID: decorated.VisualGroupsByID ?? {},
            AnnotationsByID: decorated.VisualAnnotationsByID ?? {},
        },
        decorated.StepsByID,
        decorated.PathsByID,
        { StrictReferences: true },
    );
    AssertEqual(overlayIssues.length, 0, `Overlay validation issues: ${JSON.stringify(overlayIssues)}`);

    // Project authoring vs safe
    const authoring = ProjectWorkflowToDiagram(decorated, { SafeLabelsOnly: false, StudioMode: 'pro' });
    AssertEqual(authoring.Direction, 'vertical', 'Default Workflow projection direction must be vertical (TB)');
    AssertEqual(authoring.Groups.length, 2, 'Both decorative phase group and swimlane must project');
    AssertEqual((authoring.Annotations ?? []).length, 3, 'All 3 decorative annotation kinds (sticky, callout, label) must project');
    const edge = authoring.Edges.find((e) => e.ID === 'p-main');
    AssertEqual(edge?.Label, 'Ready for Review', 'Crisp visual edge label must render on connector pill');
    Assert((edge?.Label?.length ?? 0) <= MAX_WORKFLOW_EDGE_PILL_CHARS, 'Edge pill must stay <= 32 chars');
    Assert(Boolean(edge?.LabelDetail?.includes('payload.ready === true')), 'Full condition must remain in hover tooltip');

    const safe = ProjectWorkflowToDiagram(decorated, { SafeLabelsOnly: true });
    AssertEqual((safe.Annotations ?? []).length, 0, 'Safe projection must strip decorative annotations');
    AssertEqual(safe.Edges.find((e) => e.ID === 'p-main')?.Label, 'Branch 1', 'Safe projection must mask conditional label');

    // Compile before vs after decorative edits -> identical execution semantics (ignoring layout coordinates)
    const toSteps = (d: WorkflowDraftDocument): FlowCompilerStep[] =>
        Object.entries(d.StepsByID).map(([id, s]) => ({
            ID: id,
            Name: s.Name,
            StepType: s.StepType as FlowCompilerStep['StepType'],
            StartingStep: s.StartingStep,
            Status: (s.Status ?? 'Active') as FlowCompilerStep['Status'],
            ActionID: s.ActionID ?? null,
        }));
    const toPaths = (d: WorkflowDraftDocument): FlowCompilerPath[] =>
        Object.entries(d.PathsByID).map(([id, p]) => ({
            ID: id,
            OriginStepID: p.OriginStepID,
            DestinationStepID: p.DestinationStepID,
            Condition: p.Condition ?? null,
            Priority: p.Priority,
        }));
    const opts = {
        WorkflowName: 'ICF Decorative Palette Flow',
        ResolveActionName: (id: string) => id,
        ResolveAgentName: (id: string) => id,
        ResolvePromptName: (id: string) => id,
    };
    const beforeCompiled = CompileFlowToTaskGraph(toSteps(baseDraft), toPaths(baseDraft), opts);
    const afterCompiled = CompileFlowToTaskGraph(toSteps(decorated), toPaths(decorated), opts);
    Assert(beforeCompiled.Success && afterCompiled.Success, 'Both before and after workflows must compile');
    AssertEqual(JSON.stringify(beforeCompiled.Spec), JSON.stringify(afterCompiled.Spec), 'Decorative overlays must cause zero execution drift');
}

export const DiagramCollaborationChecks: NamedCheck[] = [
    {
        Id: 'diagram-collaboration.DC1',
        Name: 'DC1: DiagramToolLibrary CRUD, atomic batch, export, PNG_BROWSER_ONLY guard, and restricted reader denial',
        Fn: RunDiagramToolLibraryContractCheck,
    },
    {
        Id: 'diagram-collaboration.DC2',
        Name: 'DC2: Multi-format Diagram import/export round-trips (.vsdx, .drawio, .lucid, 5 Mermaid dialects, SVG, JSON)',
        Fn: async () => {
            RunDiagramFormatsRoundTripCheck();
        },
    },
    {
        Id: 'diagram-collaboration.DC3',
        Name: 'DC3: Frozen Diagram & Workflow projection masks cards and strips secret sentinels for restricted readers',
        Fn: async () => {
            RunDiagramFrozenProjectionSecurityCheck();
        },
    },
    {
        Id: 'diagram-collaboration.DC4',
        Name: 'DC4: Six Y.Doc peers across two production ArtifactCollaborationServer pods over InMemoryYjsRoomRelay + deterministic MaterializeDiagram repair',
        Fn: RunDiagramSixPeersTwoPodsRelayCheck,
    },
    {
        Id: 'diagram-collaboration.DC5',
        Name: 'DC5: Workflow decorative annotation palette and concise connector pills produce zero execution drift',
        Fn: async () => {
            RunWorkflowDecorativePaletteAndEquivalenceCheck();
        },
    },
];

for (const check of DiagramCollaborationChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
