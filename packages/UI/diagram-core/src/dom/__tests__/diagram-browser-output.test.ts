// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import * as RootDiagramCore from '../../index.js';
import {
    BuildDiagramScene,
    ComputeDiagramRoutes,
    DARK_DIAGRAM_THEME,
    DiagramDocumentStore,
    EstimateDiagramEdgeLabelSize,
    LIGHT_DIAGRAM_THEME,
    type DiagramDocument,
} from '../../index.js';
import {
    ApplyDiagramLayoutJobResult,
    BuildDiagramLayoutJobRequest,
    DiagramLayoutJobStaleError,
    ExecuteDiagramLayoutJob,
    type DiagramLayoutWorkerMessage,
    type DiagramLayoutWorkerResponse,
} from '../../layout-job.js';
import {
    DiagramPngBrowserOnlyError,
    ExportDiagramPng,
    type DiagramCanvas2DContextLike,
    type DiagramCanvasLike,
} from '../diagram-png.js';
import {
    DiagramLayoutFallbackRequiredError,
    DiagramLayoutJobCancelledError,
    DiagramLayoutWorkerClient,
    GetRegisteredDiagramLayoutWorkerFactory,
    RegisterDiagramLayoutWorkerFactory,
    type DiagramLayoutWorkerLike,
} from '../diagram-worker-client.js';

function createIcfSampleDoc(nodeCount = 4): DiagramDocument {
    const nodes = Array.from({ length: nodeCount }, (_, idx) => ({
        ID: `icf-n-${idx}`,
        PageID: 'p1',
        LayerID: idx === nodeCount - 1 ? 'l-locked' : 'l-main',
        Kind: (idx === 0 ? 'start-end' : 'process') as 'start-end' | 'process',
        Label: idx === 0 ? 'Café Crème — Côte d’Or' : `Claire Step ${idx}`,
        Position: { X: 40, Y: 40 + idx * 10 },
        Size: { Width: 180, Height: 76 },
        Ports: [],
        Data: { SensitiveInternalNote: `must-not-cross-worker-${idx}` },
        Card:
            idx === 1
                ? { Kind: 'EntityView' as const, ViewID: 'icf-view-42', EntityName: 'ICF: Awards', Display: 'kpi' as const }
                : undefined,
    }));
    const edges = Array.from({ length: Math.max(0, nodeCount - 1) }, (_, idx) => ({
        ID: `icf-e-${idx}`,
        PageID: 'p1',
        LayerID: 'l-main',
        SourceNodeID: `icf-n-${idx}`,
        TargetNodeID: `icf-n-${idx + 1}`,
        Label: `Étape ${idx + 1}`,
        Data: { InternalEdgeMeta: 'do-not-transfer' },
    }));
    return {
        ID: 'icf-browser-output-doc',
        Title: 'ICF Évaluation — Claire Dubois',
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'p1', Name: 'Main', Order: 0, Size: { Width: 640, Height: 360 } }],
        Layers: [
            { ID: 'l-main', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false },
            { ID: 'l-locked', PageID: 'p1', Name: 'Locked', Order: 1, Visible: true, Locked: true },
        ],
        Groups: [],
        Nodes: nodes,
        Edges: edges,
    };
}

interface RecordedCanvasOp {
    Op: string;
    Args: unknown[];
}

function createRecordingCanvas(): { Canvas: DiagramCanvasLike; Ops: RecordedCanvasOp[]; Texts: string[]; FillRects: number } {
    const ops: RecordedCanvasOp[] = [];
    const texts: string[] = [];
    let fillRects = 0;

    const ctx: DiagramCanvas2DContextLike = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        globalAlpha: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save: () => ops.push({ Op: 'save', Args: [] }),
        restore: () => ops.push({ Op: 'restore', Args: [] }),
        scale: (x, y) => ops.push({ Op: 'scale', Args: [x, y] }),
        translate: (x, y) => ops.push({ Op: 'translate', Args: [x, y] }),
        beginPath: () => ops.push({ Op: 'beginPath', Args: [] }),
        closePath: () => ops.push({ Op: 'closePath', Args: [] }),
        moveTo: (x, y) => ops.push({ Op: 'moveTo', Args: [x, y] }),
        lineTo: (x, y) => ops.push({ Op: 'lineTo', Args: [x, y] }),
        bezierCurveTo: (...args) => ops.push({ Op: 'bezierCurveTo', Args: args }),
        quadraticCurveTo: (...args) => ops.push({ Op: 'quadraticCurveTo', Args: args }),
        rect: (...args) => ops.push({ Op: 'rect', Args: args }),
        clip: () => ops.push({ Op: 'clip', Args: [] }),
        fill: () => ops.push({ Op: 'fill', Args: [ctx.fillStyle, ctx.globalAlpha] }),
        stroke: () => ops.push({ Op: 'stroke', Args: [ctx.strokeStyle, ctx.lineWidth] }),
        fillRect: (...args) => {
            fillRects++;
            ops.push({ Op: 'fillRect', Args: [...args, ctx.fillStyle] });
        },
        fillText: (text, x, y) => {
            texts.push(text);
            ops.push({ Op: 'fillText', Args: [text, x, y, ctx.fillStyle, ctx.font] });
        },
        setLineDash: (segs) => ops.push({ Op: 'setLineDash', Args: [segs] }),
    };

    // Valid 8-byte PNG signature bytes so callers can verify PNG stream output cleanly
    const pngStubBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const canvas: DiagramCanvasLike = {
        width: 0,
        height: 0,
        getContext: (id) => (id === '2d' ? ctx : null),
        convertToBlob: async () => new Blob([pngStubBytes], { type: 'image/png' }),
    };

    return {
        Canvas: canvas,
        Ops: ops,
        Texts: texts,
        get FillRects() {
            return fillRects;
        },
    };
}

class MockLayoutWorker implements DiagramLayoutWorkerLike {
    public readonly Posted: DiagramLayoutWorkerMessage[] = [];
    public Terminated = false;
    private messageListeners = new Set<(event: MessageEvent<DiagramLayoutWorkerResponse>) => void>();
    private errorListeners = new Set<(event: ErrorEvent | Event) => void>();

    public postMessage(message: DiagramLayoutWorkerMessage): void {
        this.Posted.push(message);
    }

    public terminate(): void {
        this.Terminated = true;
    }

    public addEventListener(
        type: 'message' | 'error',
        listener: ((event: MessageEvent<DiagramLayoutWorkerResponse>) => void) | ((event: ErrorEvent | Event) => void),
    ): void {
        if (type === 'message') {
            this.messageListeners.add(listener as (event: MessageEvent<DiagramLayoutWorkerResponse>) => void);
        } else {
            this.errorListeners.add(listener as (event: ErrorEvent | Event) => void);
        }
    }

    public removeEventListener(
        type: 'message' | 'error',
        listener: ((event: MessageEvent<DiagramLayoutWorkerResponse>) => void) | ((event: ErrorEvent | Event) => void),
    ): void {
        if (type === 'message') {
            this.messageListeners.delete(listener as (event: MessageEvent<DiagramLayoutWorkerResponse>) => void);
        } else {
            this.errorListeners.delete(listener as (event: ErrorEvent | Event) => void);
        }
    }

    public EmitMessage(data: DiagramLayoutWorkerResponse): void {
        const event = { data } as MessageEvent<DiagramLayoutWorkerResponse>;
        for (const fn of [...this.messageListeners]) fn(event);
    }

    public EmitError(): void {
        const event = new Event('error');
        for (const fn of [...this.errorListeners]) fn(event);
    }
}

describe('PR1-S08: pure L0 layout-job, browser-only Canvas 2D PNG, and cancellable worker client', () => {
    it('strips opaque Data/Card payloads in BuildDiagramLayoutJobRequest and matches DiagramDocumentStore.PreviewAutoLayout geometry', () => {
        const doc = createIcfSampleDoc(4);
        const req = BuildDiagramLayoutJobRequest(doc, {
            JobID: 'job-1',
            Revision: 1,
            Kind: 'layout-and-route',
            PageID: 'p1',
        });

        const serialized = JSON.stringify(req);
        expect(serialized).not.toContain('must-not-cross-worker');
        expect(serialized).not.toContain('icf-view-42');
        expect(serialized).not.toContain('do-not-transfer');

        const jobResult = ExecuteDiagramLayoutJob(req, 'worker');
        const applied = ApplyDiagramLayoutJobResult(doc, jobResult);
        const syncExpected = new DiagramDocumentStore(doc).PreviewAutoLayout({ Direction: 'horizontal' });

        expect(applied.Direction).toBe(syncExpected.Direction);
        for (const expectedNode of syncExpected.Nodes) {
            const actualNode = applied.Nodes.find((n) => n.ID === expectedNode.ID)!;
            expect(actualNode.Position).toEqual(expectedNode.Position);
            expect(actualNode.Ports).toEqual(expectedNode.Ports);
        }
        expect(applied.Nodes[3]!.Position).toEqual(doc.Nodes[3]!.Position); // locked layer untouched
        expect(Object.keys(jobResult.Routes)).toHaveLength(3);
    });

    it('F-1 parity: matches PreviewAutoLayout for locked nodes, locked layers, groups, and both layout directions without overlaps', () => {
        // Exact F-1 scenario: locked node b at (300, 60) with movable a, c, d, plus locked-layer node & nested groups
        const buildScenarioDoc = (lockedViaLayer: boolean): DiagramDocument => ({
            ID: 'icf-f1-parity-doc',
            Title: 'ICF Parity Check',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [
                { ID: 'l-main', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false },
                { ID: 'l-locked', PageID: 'p1', Name: 'Locked', Order: 1, Visible: true, Locked: true },
            ],
            Groups: [
                {
                    ID: 'g-outer',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'swimlane',
                    Label: 'Outer Phase',
                    Position: { X: 0, Y: 0 },
                    Size: { Width: 300, Height: 200 },
                },
                {
                    ID: 'g-inner',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'group',
                    Label: 'Inner Group',
                    ParentGroupID: 'g-outer',
                    Position: { X: 10, Y: 40 },
                    Size: { Width: 260, Height: 140 },
                },
                {
                    ID: 'g-collapsed',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'group',
                    Label: 'Collapsed Group',
                    Collapsed: true,
                    Position: { X: 700, Y: 500 },
                    Size: { Width: 240, Height: 160 },
                },
            ],
            Nodes: [
                {
                    ID: 'a',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'start-end',
                    Label: 'Intake',
                    Position: { X: 20, Y: 20 },
                    Size: { Width: 160, Height: 80 },
                    GroupID: 'g-inner',
                    Ports: [
                        { ID: 'a-in', Direction: 'input', Side: 'left', Multiple: true },
                        { ID: 'a-out', Direction: 'output', Side: 'right', Multiple: true },
                    ],
                },
                {
                    ID: 'b',
                    PageID: 'p1',
                    LayerID: lockedViaLayer ? 'l-locked' : 'l-main',
                    Kind: 'database',
                    Label: 'Locked Reference',
                    Locked: !lockedViaLayer,
                    Position: { X: 300, Y: 60 },
                    Size: { Width: 180, Height: 80 },
                    Ports: [
                        { ID: 'b-in', Direction: 'input', Side: 'left', Multiple: true },
                        { ID: 'b-out', Direction: 'output', Side: 'right', Multiple: true },
                    ],
                },
                {
                    ID: 'c',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'process',
                    Label: 'Claire Review',
                    Position: { X: 40, Y: 40 },
                    Size: { Width: 160, Height: 80 },
                    GroupID: 'g-inner',
                    Ports: [
                        { ID: 'c-in', Direction: 'input', Side: 'left', Multiple: true },
                        { ID: 'c-out', Direction: 'output', Side: 'right', Multiple: true },
                    ],
                },
                {
                    ID: 'd',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    Kind: 'process',
                    Label: 'Board Tally',
                    Position: { X: 60, Y: 60 },
                    Size: { Width: 160, Height: 80 },
                    GroupID: 'g-outer',
                    Ports: [
                        { ID: 'd-in', Direction: 'input', Side: 'left', Multiple: true },
                        { ID: 'd-out', Direction: 'output', Side: 'right', Multiple: true },
                    ],
                },
            ],
            Edges: [
                {
                    ID: 'e-ac',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    SourceNodeID: 'a',
                    SourcePortID: 'a-out',
                    SourceSide: 'right',
                    TargetNodeID: 'c',
                    TargetPortID: 'c-in',
                    TargetSide: 'left',
                    Label: 'Submit',
                },
                {
                    ID: 'e-cd',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    SourceNodeID: 'c',
                    SourceSide: 'right',
                    TargetNodeID: 'd',
                    TargetSide: 'left',
                    Label: 'Approve',
                },
                {
                    ID: 'e-ab',
                    PageID: 'p1',
                    LayerID: 'l-main',
                    SourceNodeID: 'a',
                    SourcePortID: 'a-out',
                    TargetNodeID: 'b',
                    TargetPortID: 'b-in',
                },
            ],
        });

        for (const lockedViaLayer of [false, true]) {
            for (const dir of ['horizontal', 'vertical'] as const) {
                const doc = buildScenarioDoc(lockedViaLayer);
                const syncDoc = new DiagramDocumentStore(doc).PreviewAutoLayout({ Direction: dir });

                const req = BuildDiagramLayoutJobRequest(doc, {
                    JobID: `parity-${lockedViaLayer ? 'layer' : 'node'}-${dir}`,
                    Revision: 1,
                    Kind: 'layout-and-route',
                    PageID: 'p1',
                    Direction: dir,
                });
                const jobResult = ExecuteDiagramLayoutJob(req, 'worker');
                const appliedDoc = ApplyDiagramLayoutJobResult(doc, jobResult);

                expect(appliedDoc.Direction).toBe(dir);
                expect(appliedDoc.Direction).toBe(syncDoc.Direction);

                // Every node's position and ports must match PreviewAutoLayout exactly
                for (const syncNode of syncDoc.Nodes) {
                    const actualNode = appliedDoc.Nodes.find((n) => n.ID === syncNode.ID)!;
                    expect(actualNode.Position).toEqual(syncNode.Position);
                    expect(actualNode.Ports).toEqual(syncNode.Ports);
                }

                // Locked obstacle b must not overlap any movable node
                const bNode = appliedDoc.Nodes.find((n) => n.ID === 'b')!;
                expect(bNode.Position).toEqual({ X: 300, Y: 60 });
                for (const mID of ['a', 'c', 'd']) {
                    const m = appliedDoc.Nodes.find((n) => n.ID === mID)!;
                    const overlaps =
                        m.Position.X < bNode.Position.X + bNode.Size.Width &&
                        m.Position.X + m.Size.Width > bNode.Position.X &&
                        m.Position.Y < bNode.Position.Y + bNode.Size.Height &&
                        m.Position.Y + m.Size.Height > bNode.Position.Y;
                    expect(overlaps, `${mID} overlapped locked b (${dir}, layer=${lockedViaLayer})`).toBe(false);
                }

                // Every edge's normalized sides must match PreviewAutoLayout
                for (const syncEdge of syncDoc.Edges) {
                    const actualEdge = appliedDoc.Edges.find((e) => e.ID === syncEdge.ID)!;
                    expect(actualEdge.SourceSide).toBe(syncEdge.SourceSide);
                    expect(actualEdge.TargetSide).toBe(syncEdge.TargetSide);
                }

                // Every group's bounds (including nested & collapsed preservation) must match PreviewAutoLayout
                for (const syncGroup of syncDoc.Groups) {
                    const actualGroup = appliedDoc.Groups.find((g) => g.ID === syncGroup.ID)!;
                    expect(actualGroup.Position).toEqual(syncGroup.Position);
                    expect(actualGroup.Size).toEqual(syncGroup.Size);
                }

                // Vertical ports specifically flip to top/bottom on unlocked nodes while locked b stays left/right
                if (dir === 'vertical') {
                    const cNode = appliedDoc.Nodes.find((n) => n.ID === 'c')!;
                    expect(cNode.Ports.map((p) => p.Side)).toEqual(['top', 'bottom']);
                    expect(bNode.Ports.map((p) => p.Side)).toEqual(['left', 'right']);
                }

                // Layout-and-route output routes match ComputeDiagramRoutes on the post-layout document
                const syncRoutes = ComputeDiagramRoutes(syncDoc, {
                    DefaultDirection: dir,
                    DefaultRouting: syncDoc.DefaultRouting,
                    EstimateLabelSize: EstimateDiagramEdgeLabelSize,
                });
                for (const e of syncDoc.Edges) {
                    expect(jobResult.Routes[e.ID]?.PathD).toBe(syncRoutes.Get(e.ID)?.PathD);
                }
            }
        }
    });

    it('exports @2x browser PNG with accented labels, contrasting light/dark themes, transparent mode, and buffer release', async () => {
        const doc = createIcfSampleDoc(3);
        const lightScene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);
        const darkScene = BuildDiagramScene(doc, 'p1', DARK_DIAGRAM_THEME);

        let fontsAwaited = false;
        const lightRec = createRecordingCanvas();
        const lightPng = await ExportDiagramPng(lightScene, {
            CreateCanvas: () => lightRec.Canvas,
            FontsReady: async () => {
                fontsAwaited = true;
            },
        });

        expect(fontsAwaited).toBe(true);
        expect(lightPng.MimeType).toBe('image/png');
        expect(lightPng.Scale).toBe(2);
        expect(lightPng.Width).toBe(1280);
        expect(lightPng.Height).toBe(720);
        expect(lightPng.Bytes.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
        // Canvas backing buffers released immediately after export
        expect(lightRec.Canvas.width).toBe(0);
        expect(lightRec.Canvas.height).toBe(0);
        expect(lightRec.Ops.some((o) => o.Op === 'scale' && o.Args[0] === 2 && o.Args[1] === 2)).toBe(true);
        // Accented French label text runs replayed completely
        expect(lightRec.Texts.join(' ')).toContain('Café Crème');
        expect(lightRec.Texts.join(' ')).toContain('Côte');

        // Dark theme draws contrasting dark background fillRect
        const darkRec = createRecordingCanvas();
        await ExportDiagramPng(darkScene, { CreateCanvas: () => darkRec.Canvas });
        const lightBgOp = lightRec.Ops.find((o) => o.Op === 'fillRect')!;
        const darkBgOp = darkRec.Ops.find((o) => o.Op === 'fillRect')!;
        expect(lightBgOp.Args[4]).toBe(LIGHT_DIAGRAM_THEME.Background);
        expect(darkBgOp.Args[4]).toBe(DARK_DIAGRAM_THEME.Background);

        // Transparent background skips opaque background fillRect
        const transRec = createRecordingCanvas();
        await ExportDiagramPng(lightScene, { TransparentBackground: true, CreateCanvas: () => transRec.Canvas });
        expect(transRec.FillRects).toBe(0);
    });

    it('checks 32 MP pixel ceiling before allocating canvas and proves no Node raster path exists', async () => {
        const doc = createIcfSampleDoc(2);
        const scene = BuildDiagramScene(doc, 'p1', LIGHT_DIAGRAM_THEME);
        const allocSpy = vi.fn(() => createRecordingCanvas().Canvas);

        await expect(
            ExportDiagramPng(scene, { MaxPixels: 1000, CreateCanvas: allocSpy }),
        ).rejects.toThrow(/rendering limit/i);
        expect(allocSpy).not.toHaveBeenCalled();

        // Simulate pure Node environment without document or injected canvas
        const originalDocument = globalThis.document;
        vi.stubGlobal('document', undefined);
        try {
            let caught: unknown;
            try {
                await ExportDiagramPng(scene);
            } catch (err) {
                caught = err;
            }
            expect(caught).toBeInstanceOf(DiagramPngBrowserOnlyError);
            expect((caught as DiagramPngBrowserOnlyError).Code).toBe('PNG_BROWSER_ONLY');
        } finally {
            vi.stubGlobal('document', originalDocument);
        }

        // Assert root L0 entry point exports zero PNG/rasterizer symbols
        const exportedKeys = Object.keys(RootDiagramCore);
        expect(exportedKeys).not.toContain('ExportDiagramPng');
        expect(exportedKeys).not.toContain('DiagramPngBrowserOnlyError');
        expect(exportedKeys.some((k) => k.toLowerCase().includes('png') || k.toLowerCase().includes('raster'))).toBe(false);
    });

    it('supersedes in-flight worker jobs, discards stale responses, and terminates worker on dispose', async () => {
        const mockWorker = new MockLayoutWorker();
        const factorySpy = vi.fn(() => mockWorker);
        RegisterDiagramLayoutWorkerFactory(factorySpy);
        expect(GetRegisteredDiagramLayoutWorkerFactory()).toBe(factorySpy);

        // Creating the client does NOT instantiate the worker eagerly
        const client = new DiagramLayoutWorkerClient({ IdleTerminateMs: 0 });
        expect(factorySpy).not.toHaveBeenCalled();

        const doc = createIcfSampleDoc(4);
        const req1 = BuildDiagramLayoutJobRequest(doc, { JobID: 'job-r1', Revision: 1, Kind: 'layout' });
        const req2 = BuildDiagramLayoutJobRequest(doc, { JobID: 'job-r2', Revision: 2, Kind: 'layout' });

        const p1 = client.RunJob(req1);
        expect(factorySpy).toHaveBeenCalledTimes(1);

        // Superseding with revision 2 cancels job-r1 immediately
        const p2 = client.RunJob(req2);
        await expect(p1).rejects.toMatchObject({ Code: 'CANCELLED', JobID: 'job-r1' });
        expect(mockWorker.Posted.some((m) => m.Type === 'cancel' && m.JobID === 'job-r1')).toBe(true);

        // Rejects an older revision submission outright
        const staleReq = BuildDiagramLayoutJobRequest(doc, { JobID: 'job-r0', Revision: 1, Kind: 'layout' });
        await expect(client.RunJob(staleReq)).rejects.toBeInstanceOf(DiagramLayoutJobCancelledError);

        // Late stale worker response for job-r1 is silently disposed (does NOT resolve p2!)
        const staleResult = ExecuteDiagramLayoutJob(req1, 'worker');
        mockWorker.EmitMessage({ Type: 'result', Result: staleResult });

        // Current revision 2 response resolves p2 cleanly
        const freshResult = ExecuteDiagramLayoutJob(req2, 'worker');
        mockWorker.EmitMessage({ Type: 'result', Result: freshResult });
        const resolved = await p2;
        expect(resolved.JobID).toBe('job-r2');
        expect(resolved.Revision).toBe(2);
        expect(resolved.Metrics.ExecutionMode).toBe('worker');

        client.Dispose();
        expect(mockWorker.Terminated).toBe(true);
        RegisterDiagramLayoutWorkerFactory(null);
    });

    it('falls back honestly to bounded sync layout or progressive chunked routing when worker is unavailable or fails', async () => {
        RegisterDiagramLayoutWorkerFactory(null);
        const progressEvents: Array<{ Completed: number; Total: number }> = [];
        const client = new DiagramLayoutWorkerClient({
            WorkerFactory: null,
            MaxSyncFallbackNodes: 5,
            RouteBatchSize: 2,
            OnProgress: (p) => progressEvents.push({ Completed: p.Completed, Total: p.Total }),
        });

        // 1. Small sync layout fallback reports 'sync-fallback', never 'worker'
        const smallDoc = createIcfSampleDoc(4);
        const smallReq = BuildDiagramLayoutJobRequest(smallDoc, { JobID: 'fb-small', Revision: 1, Kind: 'layout' });
        const smallRes = await client.RunJob(smallReq);
        expect(smallRes.Metrics.ExecutionMode).toBe('sync-fallback');

        // 2. Large layout without explicit opt-in asks for confirmation via DiagramLayoutFallbackRequiredError
        const largeDoc = createIcfSampleDoc(8);
        const largeReq = BuildDiagramLayoutJobRequest(largeDoc, { JobID: 'fb-large', Revision: 2, Kind: 'layout' });
        await expect(client.RunJob(largeReq)).rejects.toBeInstanceOf(DiagramLayoutFallbackRequiredError);

        const largeAllowed = await client.RunJob(largeReq, { AllowLargeSyncFallback: true });
        expect(largeAllowed.Metrics.ExecutionMode).toBe('sync-fallback');
        expect(largeAllowed.Metrics.NodeCount).toBe(8);

        // 3. Route-only job runs progressive chunked batches with progress notifications
        const routeReq = BuildDiagramLayoutJobRequest(largeDoc, { JobID: 'fb-route', Revision: 3, Kind: 'route' });
        const routeRes = await client.RunJob(routeReq);
        expect(routeRes.Metrics.ExecutionMode).toBe('progressive-fallback');
        expect(Object.keys(routeRes.Routes)).toHaveLength(7);
        expect(progressEvents.length).toBeGreaterThanOrEqual(4);
        expect(progressEvents[progressEvents.length - 1]).toEqual({ Completed: 7, Total: 7 });

        // 4. Worker crash recovers via honest fallback
        const crashWorker = new MockLayoutWorker();
        const crashClient = new DiagramLayoutWorkerClient({ WorkerFactory: () => crashWorker, MaxSyncFallbackNodes: 10 });
        const crashReq = BuildDiagramLayoutJobRequest(smallDoc, { JobID: 'crash-1', Revision: 1, Kind: 'layout' });
        const crashPromise = crashClient.RunJob(crashReq);
        crashWorker.EmitError();
        const recovered = await crashPromise;
        expect(recovered.Metrics.ExecutionMode).toBe('sync-fallback');
        expect(crashWorker.Terminated).toBe(true);

        client.Dispose();
        crashClient.Dispose();
    });

    it('F-8: honors AbortSignal after a worker crash falls back to progressive local routing', async () => {
        // Build a 100-edge route job spanning multiple progressive batches
        const nodes = [
            { ID: 'n-src', PageID: 'p1', LayerID: 'l1', Kind: 'process' as const, Label: 'Intake', Position: { X: 40, Y: 100 }, Size: { Width: 180, Height: 80 }, Ports: [] },
            { ID: 'n-tgt', PageID: 'p1', LayerID: 'l1', Kind: 'process' as const, Label: 'Archive', Position: { X: 460, Y: 100 }, Size: { Width: 180, Height: 80 }, Ports: [] },
        ];
        const edges = Array.from({ length: 100 }, (_, i) => ({
            ID: `e-${i}`,
            PageID: 'p1',
            LayerID: 'l1',
            SourceNodeID: 'n-src',
            TargetNodeID: 'n-tgt',
            Label: `Route ${i}`,
        }));
        const doc: DiagramDocument = {
            ID: 'icf-crash-abort-doc',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: nodes,
            Edges: edges,
        };
        const req = BuildDiagramLayoutJobRequest(doc, { JobID: 'crash-abort-100', Revision: 1, Kind: 'route' });
        const crashWorker = new MockLayoutWorker();
        const abortController = new AbortController();
        const client = new DiagramLayoutWorkerClient({
            WorkerFactory: () => crashWorker,
            RouteBatchSize: 32,
        });

        const promise = client.RunJob(req, { Signal: abortController.signal });
        // Worker crashes mid-job -> falls back to progressive local routing; abort immediately after crash
        crashWorker.EmitError();
        abortController.abort();

        await expect(promise).rejects.toMatchObject({
            name: 'DiagramLayoutJobCancelledError',
            Code: 'CANCELLED',
            JobID: 'crash-abort-100',
        });
        client.Dispose();
    });

    it('F-9: progressive route fallback carries occupied label rectangles across batches identically to single-pass routing', async () => {
        // 40 labelled parallel edges with default batch size of 32 (2 batches: 32 + 8)
        const doc: DiagramDocument = {
            ID: 'icf-parallel-labels-doc',
            Direction: 'horizontal',
            DefaultRouting: 'orthogonal',
            Pages: [{ ID: 'p1', Name: 'Main', Order: 0 }],
            Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                { ID: 'n-a', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'ICF Intake', Position: { X: 40, Y: 120 }, Size: { Width: 180, Height: 90 }, Ports: [] },
                { ID: 'n-b', PageID: 'p1', LayerID: 'l1', Kind: 'process', Label: 'ICF Jury', Position: { X: 520, Y: 120 }, Size: { Width: 180, Height: 90 }, Ports: [] },
            ],
            Edges: Array.from({ length: 40 }, (_, i) => ({
                ID: `pe-${i}`,
                PageID: 'p1',
                LayerID: 'l1',
                SourceNodeID: 'n-a',
                TargetNodeID: 'n-b',
                Label: `Batch Label ${i + 1}`,
            })),
        };
        const req = BuildDiagramLayoutJobRequest(doc, { JobID: 'batch-parity-40', Revision: 1, Kind: 'route' });
        const singlePass = ExecuteDiagramLayoutJob(req, 'worker');

        const client = new DiagramLayoutWorkerClient({
            WorkerFactory: null,
            RouteBatchSize: 32,
        });
        const progressive = await client.RunJob(req);

        expect(progressive.Metrics.ExecutionMode).toBe('progressive-fallback');
        expect(Object.keys(progressive.Routes)).toHaveLength(40);
        for (let i = 0; i < 40; i++) {
            const id = `pe-${i}`;
            expect(progressive.Routes[id], `route ${id} diverged across batch boundary`).toEqual(singlePass.Routes[id]);
        }
        client.Dispose();
    });

    it('F-6: rejects stale layout/route results with DiagramLayoutJobStaleError when the document is edited while a job is in flight', async () => {
        const originalDoc = createIcfSampleDoc(4);
        const mockWorker = new MockLayoutWorker();
        const client = new DiagramLayoutWorkerClient({ WorkerFactory: () => mockWorker, IdleTerminateMs: 0 });

        // 1. Submit layout-and-route job at revision 1
        const req = BuildDiagramLayoutJobRequest(originalDoc, {
            JobID: 'inflight-drag-1',
            Revision: 1,
            Kind: 'layout-and-route',
            PageID: 'p1',
        });
        expect(req.DocumentRevision).toBeTruthy();
        const jobPromise = client.RunJob(req);

        // 2. While the worker job is in flight, the user drags node icf-n-0 (no newer job submitted, no CancelAll called)
        const draggedDoc: DiagramDocument = {
            ...originalDoc,
            Nodes: originalDoc.Nodes.map((n) =>
                n.ID === 'icf-n-0' ? { ...n, Position: { X: 512, Y: 284 } } : n,
            ),
        };

        // 3. Worker finishes and returns result for the pre-drag snapshot
        const computed = ExecuteDiagramLayoutJob(req, 'worker');
        mockWorker.EmitMessage({ Type: 'result', Result: computed });
        const finished = await jobPromise;

        // Applying the stale result to draggedDoc MUST throw DiagramLayoutJobStaleError instead of overwriting the drag
        let caught: unknown;
        try {
            ApplyDiagramLayoutJobResult(draggedDoc, finished);
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(DiagramLayoutJobStaleError);
        expect((caught as DiagramLayoutJobStaleError).Code).toBe('STALE_REVISION');
        expect((caught as DiagramLayoutJobStaleError).JobID).toBe('inflight-drag-1');
        expect(draggedDoc.Nodes[0]!.Position).toEqual({ X: 512, Y: 284 });

        // 4. Explicit ExpectedRevision mismatch also throws DiagramLayoutJobStaleError even without DocumentRevision
        const withoutDocRev = { ...finished };
        delete withoutDocRev.DocumentRevision;
        expect(() => ApplyDiagramLayoutJobResult(originalDoc, withoutDocRev, { ExpectedRevision: 2 })).toThrow(
            DiagramLayoutJobStaleError,
        );

        // 5. Route-only stale result is also rejected when the document changed in flight
        const routeReq = BuildDiagramLayoutJobRequest(originalDoc, {
            JobID: 'inflight-route-2',
            Revision: 2,
            Kind: 'route',
            PageID: 'p1',
        });
        const routeResult = ExecuteDiagramLayoutJob(routeReq, 'worker');
        expect(() => ApplyDiagramLayoutJobResult(draggedDoc, routeResult)).toThrow(DiagramLayoutJobStaleError);

        // 6. Matching unchanged document & ExpectedRevision applies cleanly
        const applied = ApplyDiagramLayoutJobResult(originalDoc, finished, { ExpectedRevision: 1 });
        expect(applied.ID).toBe(originalDoc.ID);

        client.Dispose();
    });
});
