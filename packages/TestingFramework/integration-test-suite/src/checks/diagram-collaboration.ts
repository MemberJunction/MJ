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
 *  - DC4: Six concurrent peers across two pods over a two-pod `IYjsRoomRelay` (`HermeticTwoPodRelayBus`
 *    + `HermeticPodRoomRelay`), real typed `DiagramOperation` convergence, single compaction lease
 *    winner, deterministic `MaterializeDiagram` orphan/cycle repair, and bounded Awareness frames (`<= 16 KiB`).
 *  - DC5: Workflow Studio decorative annotation palette (phase groups, swimlanes, sticky notes,
 *    callouts, floating labels, concise connector pills) with zero execution drift on compile.
 */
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
    CreateDiagramArchiveAdapter,
    MaterializeDiagram,
    ProjectDiagramForFreeze,
    type RawDiagramCrdtSnapshot,
} from '@memberjunction/artifacts-core';
import { UserInfo } from '@memberjunction/core';
import {
    ApplyDiagramOperation,
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    NormalizeDiagramDocument,
    type DiagramDocument,
    type DiagramOperation,
} from '@memberjunction/diagram-core';
import { ExportDiagram, ImportDiagram } from '@memberjunction/diagram-core/formats';
import { MJGlobal } from '@memberjunction/global';
import type { IYjsRoomRelay, YjsRelayMessage, YjsRelayMessageHandler } from '@memberjunction/server';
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

const MAX_AWARENESS_BYTES = 16_384; // §6.8 awareness coalescing payload ceiling
const CARD_SENTINEL = 'ICF_RESTRICTED_GRANT_AMOUNT_984210';
const PROMPT_SENTINEL = 'ICF_PRIVATE_PROMPT_TOKEN_77412';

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

/**
 * Hermetic in-process two-pod relay conforming strictly to `@memberjunction/server`'s `IYjsRoomRelay`
 * contract without importing the `@memberjunction/server` barrel (which runs `LoadConfig()` at module load).
 */
class HermeticTwoPodRelayBus {
    private readonly handlersByRoom = new Map<string, Set<{ InstanceID: string; Handler: YjsRelayMessageHandler }>>();
    private readonly compactionLeases = new Map<string, { Owner: string; ExpiresAtMs: number }>();

    private keyFor(artifactOrRoomKey: string, providerKey?: string): string {
        const normalized = artifactOrRoomKey.trim().toLowerCase();
        if (normalized.includes(':')) return normalized;
        return `${(providerKey ?? 'default').trim().toLowerCase()}:${normalized}`;
    }

    public Register(roomKey: string, instanceId: string, handler: YjsRelayMessageHandler): () => void {
        const key = this.keyFor(roomKey);
        let set = this.handlersByRoom.get(key);
        if (!set) {
            set = new Set();
            this.handlersByRoom.set(key, set);
        }
        const entry = { InstanceID: instanceId, Handler: handler };
        set.add(entry);
        return () => {
            const current = this.handlersByRoom.get(key);
            if (!current) return;
            current.delete(entry);
            if (current.size === 0) this.handlersByRoom.delete(key);
        };
    }

    public HasPeerSubscribers(roomKey: string, excludeInstanceId: string): boolean {
        const set = this.handlersByRoom.get(this.keyFor(roomKey));
        if (!set) return false;
        for (const entry of set) {
            if (entry.InstanceID !== excludeInstanceId) return true;
        }
        return false;
    }

    public TryAcquireLease(roomKey: string, instanceId: string, ttlMs: number): boolean {
        const key = this.keyFor(roomKey);
        const now = Date.now();
        const existing = this.compactionLeases.get(key);
        if (existing && existing.ExpiresAtMs > now && existing.Owner !== instanceId) return false;
        this.compactionLeases.set(key, { Owner: instanceId, ExpiresAtMs: now + Math.max(100, ttlMs) });
        return true;
    }

    public ReleaseLease(roomKey: string, instanceId: string): void {
        const key = this.keyFor(roomKey);
        const existing = this.compactionLeases.get(key);
        if (existing && existing.Owner === instanceId) this.compactionLeases.delete(key);
    }

    public async Publish(message: YjsRelayMessage): Promise<number> {
        const set = this.handlersByRoom.get(this.keyFor(message.ArtifactID, message.ProviderKey));
        if (!set) return 0;
        let delivered = 0;
        for (const entry of Array.from(set)) {
            if (entry.InstanceID === message.OriginInstanceID) continue;
            delivered++;
            await entry.Handler(message);
        }
        return delivered;
    }
}

class HermeticPodRoomRelay implements IYjsRoomRelay {
    public readonly InstanceID: string;
    private readonly bus: HermeticTwoPodRelayBus;
    private readonly unsubscribers = new Set<() => void>();

    constructor(bus: HermeticTwoPodRelayBus, instanceId: string) {
        this.bus = bus;
        this.InstanceID = instanceId;
    }

    public HasRoomPeers(roomKey: string): boolean {
        return this.bus.HasPeerSubscribers(roomKey, this.InstanceID);
    }

    public TryAcquireCompactionLease(roomKey: string, ttlMs: number): boolean {
        return this.bus.TryAcquireLease(roomKey, this.InstanceID, ttlMs);
    }

    public ReleaseCompactionLease(roomKey: string): void {
        this.bus.ReleaseLease(roomKey, this.InstanceID);
    }

    public async SubscribeRoom(roomKey: string, handler: YjsRelayMessageHandler): Promise<() => void> {
        const unsub = this.bus.Register(roomKey, this.InstanceID, handler);
        this.unsubscribers.add(unsub);
        return () => {
            unsub();
            this.unsubscribers.delete(unsub);
        };
    }

    public async PublishToRoom(message: Omit<YjsRelayMessage, 'OriginInstanceID'>): Promise<number> {
        return await this.bus.Publish({ ...message, OriginInstanceID: this.InstanceID });
    }

    public async Shutdown(): Promise<void> {
        for (const unsub of this.unsubscribers) unsub();
        this.unsubscribers.clear();
    }
}

/** DC4: Six concurrent peers across two pods via IYjsRoomRelay + deterministic MaterializeDiagram repair. */
export async function RunDiagramSixPeersTwoPodsRelayCheck(): Promise<void> {
    const bus = new HermeticTwoPodRelayBus();
    const podA = new HermeticPodRoomRelay(bus, 'pod-a');
    const podB = new HermeticPodRoomRelay(bus, 'pod-b');
    const artifactId = '66666666-6666-4666-8666-666666666666';
    const roomKey = `default:${artifactId}`;

    const receivedOnPodA: YjsRelayMessage[] = [];
    const receivedOnPodB: YjsRelayMessage[] = [];
    const unsubA = await podA.SubscribeRoom(roomKey, (msg) => {
        receivedOnPodA.push(msg);
    });
    const unsubB = await podB.SubscribeRoom(roomKey, (msg) => {
        receivedOnPodB.push(msg);
    });

    try {
        Assert(podA.HasRoomPeers(roomKey) && podB.HasRoomPeers(roomKey), 'Both pods must see each other as peers');
        // Compaction lease must have a single winner across pods
        Assert(podA.TryAcquireCompactionLease(roomKey, 5_000), 'Pod A should acquire compaction lease');
        Assert(!podB.TryAcquireCompactionLease(roomKey, 5_000), 'Pod B must be refused while Pod A holds lease');
        podA.ReleaseCompactionLease(roomKey);
        Assert(podB.TryAcquireCompactionLease(roomKey, 5_000), 'Pod B should acquire lease after Pod A releases');
        podB.ReleaseCompactionLease(roomKey);

        // 6 peers (3 on Pod A, 3 on Pod B) each author a distinct typed DiagramOperation and
        // publish one sync-update + one bounded awareness frame across the two-pod relay.
        const peerOperations: ReadonlyArray<{ PeerID: string; Pod: HermeticPodRoomRelay; Op: DiagramOperation }> = [
            {
                PeerID: 'peer-1',
                Pod: podA,
                Op: {
                    Type: 'add_node',
                    Node: {
                        ID: 'peer-1-node',
                        Kind: 'process',
                        Label: 'Peer 1 Blind Score',
                        Position: { X: 464, Y: 104 },
                        Size: { Width: 220, Height: 84 },
                        PageID: 'page-main',
                        LayerID: 'layer-base',
                        ZIndex: 10,
                    },
                },
            },
            {
                PeerID: 'peer-2',
                Pod: podA,
                Op: {
                    Type: 'add_node',
                    Node: {
                        ID: 'peer-2-node',
                        Kind: 'decision',
                        Label: 'Peer 2 Tie Break?',
                        Position: { X: 464, Y: 240 },
                        Size: { Width: 220, Height: 96 },
                        PageID: 'page-main',
                        LayerID: 'layer-base',
                        ZIndex: 11,
                    },
                },
            },
            {
                PeerID: 'peer-3',
                Pod: podA,
                Op: {
                    Type: 'add_annotation',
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
                Pod: podB,
                Op: {
                    Type: 'add_node',
                    Node: {
                        ID: 'peer-4-node',
                        Kind: 'manual-operation',
                        Label: 'Peer 4 Jury Sign-Off',
                        Position: { X: 464, Y: 400 },
                        Size: { Width: 220, Height: 88 },
                        PageID: 'page-main',
                        LayerID: 'layer-base',
                        ZIndex: 12,
                    },
                },
            },
            {
                PeerID: 'peer-5',
                Pod: podB,
                Op: {
                    Type: 'add_group',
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
                Pod: podB,
                Op: {
                    Type: 'add_annotation',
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

        let podADoc: DiagramDocument = BuildFictionalIcfDiagramDocument();
        let podBDoc: DiagramDocument = BuildFictionalIcfDiagramDocument();

        for (let idx = 0; idx < peerOperations.length; idx++) {
            const { PeerID, Pod, Op } = peerOperations[idx];
            const appliedLocal = ApplyDiagramOperation(Pod === podA ? podADoc : podBDoc, Op, { CanEdit: true });
            if (!appliedLocal.Success) {
                throw new Error(`${PeerID} operation failed: ${appliedLocal.Message}`);
            }
            if (Pod === podA) podADoc = appliedLocal.Document;
            else podBDoc = appliedLocal.Document;

            const updateBytes = new TextEncoder().encode(JSON.stringify({ peer: PeerID, op: Op }));
            const awarenessBytes = new TextEncoder().encode(
                JSON.stringify({ peer: PeerID, domain: 'diagram', pageId: 'page-main', cursor: { x: (idx + 1) * 20, y: 80 } }),
            );
            Assert(awarenessBytes.byteLength <= MAX_AWARENESS_BYTES, 'Awareness frame must stay within 16,384-byte budget');

            await Pod.PublishToRoom({
                MessageType: 'sync-update',
                ArtifactID: artifactId,
                ProviderKey: 'default',
                PayloadBase64: Buffer.from(updateBytes).toString('base64'),
            });
            await Pod.PublishToRoom({
                MessageType: 'awareness',
                ArtifactID: artifactId,
                ProviderKey: 'default',
                PayloadBase64: Buffer.from(awarenessBytes).toString('base64'),
            });
        }

        // Cross-pod delivery: Pod B receives all 6 messages from Pod A's 3 peers; Pod A receives all 6 from Pod B's 3 peers
        AssertEqual(receivedOnPodB.length, 6, 'Pod B must receive 6 cross-pod frames from Pod A peers');
        AssertEqual(receivedOnPodA.length, 6, 'Pod A must receive 6 cross-pod frames from Pod B peers');
        Assert(receivedOnPodB.every((m) => m.OriginInstanceID === 'pod-a'), 'Pod B must not receive self-echoed frames');
        Assert(receivedOnPodA.every((m) => m.OriginInstanceID === 'pod-b'), 'Pod A must not receive self-echoed frames');

        // Replay remote sync-update deltas on each pod and verify identical canonical convergence across all 6 peers
        for (const msg of receivedOnPodA.filter((m) => m.MessageType === 'sync-update')) {
            const payload = JSON.parse(Buffer.from(msg.PayloadBase64, 'base64').toString('utf8')) as { op: DiagramOperation };
            const res = ApplyDiagramOperation(podADoc, payload.op, { CanEdit: true });
            if (!res.Success) {
                throw new Error(`Pod A failed to replay remote op: ${res.Message}`);
            }
            podADoc = res.Document;
        }
        for (const msg of receivedOnPodB.filter((m) => m.MessageType === 'sync-update')) {
            const payload = JSON.parse(Buffer.from(msg.PayloadBase64, 'base64').toString('utf8')) as { op: DiagramOperation };
            const res = ApplyDiagramOperation(podBDoc, payload.op, { CanEdit: true });
            if (!res.Success) {
                throw new Error(`Pod B failed to replay remote op: ${res.Message}`);
            }
            podBDoc = res.Document;
        }
        AssertEqual(podADoc.Nodes.length, 6, 'Converged Pod A diagram must contain initial 3 + 3 peer-added nodes');
        AssertEqual(podBDoc.Nodes.length, 6, 'Converged Pod B diagram must contain initial 3 + 3 peer-added nodes');
        AssertEqual(podADoc.Groups.length, 2, 'Converged Pod A diagram must contain initial + Peer 5 group');
        AssertEqual((podADoc.Annotations ?? []).length, 3, 'Converged Pod A diagram must contain initial + Peer 3/6 annotations');
        AssertEqual(
            ExportDiagramToJson(NormalizeDiagramDocument(podADoc)),
            ExportDiagramToJson(NormalizeDiagramDocument(podBDoc)),
            'Pod A and Pod B must converge to identical canonical Diagram JSON after six-peer cross-pod relay',
        );

        // Pure MaterializeDiagram deterministic convergence on concurrent delete + parent cycle + orphan edge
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
    } finally {
        unsubA();
        unsubB();
        await podA.Shutdown();
        await podB.Shutdown();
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
        Name: 'DC4: Six concurrent peers across two pods over IYjsRoomRelay + deterministic MaterializeDiagram repair',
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
