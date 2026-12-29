// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import * as RootDiagramCore from '../../index.js';
import {
    BuildDiagramScene,
    ComputeHierarchicalLayout,
    DARK_DIAGRAM_THEME,
    LIGHT_DIAGRAM_THEME,
    type DiagramDocument,
} from '../../index.js';
import {
    ApplyDiagramLayoutJobResult,
    BuildDiagramLayoutJobRequest,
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
    it('strips opaque Data/Card payloads in BuildDiagramLayoutJobRequest and matches synchronous layout geometry', () => {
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
        const syncLayout = ComputeHierarchicalLayout(
            req.Nodes.map((n) => ({ ID: n.ID, Size: n.Size })),
            req.Edges.map((e) => ({ SourceNodeID: e.SourceNodeID, TargetNodeID: e.TargetNodeID, Label: e.Label })),
            { Direction: req.Direction },
        );

        // Unlocked nodes match synchronous hierarchical layout identically; locked node stays fixed
        for (const n of req.Nodes) {
            if (n.Locked) {
                expect(jobResult.NodePositions[n.ID]).toEqual(n.Position);
            } else {
                expect(jobResult.NodePositions[n.ID]).toEqual(syncLayout.Positions.get(n.ID));
            }
        }
        expect(Object.keys(jobResult.Routes)).toHaveLength(3);

        const applied = ApplyDiagramLayoutJobResult(doc, jobResult);
        expect(applied.Nodes[3]!.Position).toEqual(doc.Nodes[3]!.Position); // locked layer untouched
        expect(applied.Nodes[1]!.Position).toEqual(jobResult.NodePositions['icf-n-1']);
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
});
