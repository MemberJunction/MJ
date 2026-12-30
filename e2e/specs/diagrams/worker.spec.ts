import { expect, test } from './fixture';

interface ExplorerLayoutPoint {
    readonly X: number;
    readonly Y: number;
}

interface ExplorerLayoutJobResult {
    readonly Revision: number;
    readonly NodePositions: Record<string, ExplorerLayoutPoint>;
    readonly Metrics: { readonly ExecutionMode: string };
}

interface ExplorerLayoutWorkerClient {
    RunJob(request: unknown): Promise<ExplorerLayoutJobResult>;
    Dispose(): void;
}

interface ExplorerSceneNode {
    readonly Bounds: { readonly X: number; readonly Y: number; readonly Width: number; readonly Height: number };
}

interface ExplorerDiagramScene {
    readonly ViewBox: { readonly X: number; readonly Y: number; readonly Width: number; readonly Height: number };
    readonly Nodes: readonly ExplorerSceneNode[];
}

interface ExplorerDiagramHostRuntimeBridge {
    readonly SchemaVersion: number;
    GetRegisteredWorkerFactory(): (() => Worker) | null;
    CreateWorkerClient(options?: {
        WorkerFactory?: (() => Worker) | null;
        IdleTerminateMs?: number;
        MaxSyncFallbackNodes?: number;
    }): ExplorerLayoutWorkerClient;
    BuildLayoutJobRequest(
        document: unknown,
        options: { JobID: string; Revision: number; Kind: 'layout' | 'route' | 'layout-and-route'; PageID: string; Direction: 'vertical' | 'horizontal' },
    ): unknown;
    BuildScene(document: unknown, pageId: string, theme: unknown): ExplorerDiagramScene;
    ResolveExportTheme(options?: { Appearance?: 'light' | 'dark' | 'system'; EnforceContrast?: boolean }): unknown;
    ExportPng(scene: ExplorerDiagramScene, options?: { Scale?: number }): Promise<{ readonly Bytes: Uint8Array; readonly Width: number; readonly Height: number }>;
}

/**
 * PR1-S35 Explorer layout worker & @2x PNG host verification (§5.2, §6.9, F-8).
 *
 * Exercises the actual statically bundled MJExplorer module Worker via the registered
 * `RegisterDiagramLayoutWorker()` factory on the running authenticated host:
 * 1. Real worker execution (`Metrics.ExecutionMode === 'worker'`)
 * 2. Revision supersession & cancellation (`CANCELLED` on superseded job, fresh revision completes)
 * 3. Deterministic fallback (`sync-fallback` parity + `LARGE_SYNC_FALLBACK_REQUIRED` guard)
 * 4. Real `BuildDiagramScene` + `ExportDiagramPng` (@2x) decoding & labeled pixel verification
 */
test('Explorer host runs bundled diagram layout worker, cancels superseded jobs, and verifies @2x PNG output', async ({ owner }) => {
    const library = await owner.openLibrary();
    await expect(library).toBeVisible();

    const probe = await owner.page.evaluate(async () => {
        const runtime = (globalThis as typeof globalThis & { __mjDiagramHostRuntime?: ExplorerDiagramHostRuntimeBridge }).__mjDiagramHostRuntime;
        if (!runtime) {
            throw new Error('Explorer host did not publish __mjDiagramHostRuntime from diagram-worker-bootstrap.ts.');
        }
        const factory = runtime.GetRegisteredWorkerFactory();
        if (!factory) {
            throw new Error('Explorer host did not register a bundled diagram layout Worker factory.');
        }

        const makeIcfDoc = (nodeCount: number) => ({
            SchemaVersion: runtime.SchemaVersion,
            ID: `icf-worker-e2e-${nodeCount}`,
            Title: 'ICF Artisan Cup Judging',
            Direction: 'vertical' as const,
            DefaultRouting: 'orthogonal' as const,
            Pages: [{ ID: 'page-1', Name: 'Judging', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: Array.from({ length: nodeCount }, (_, idx) => ({
                ID: `n-${idx + 1}`,
                Kind: (idx === 0 ? 'start-end' : 'process') as 'start-end' | 'process',
                Label: idx === 0 ? 'ICF Flight Intake' : `Blind Judging Step ${idx + 1}`,
                Position: { X: 0, Y: 0 },
                Size: { Width: 200, Height: 72 },
                Ports: [
                    { ID: `in-${idx + 1}`, Direction: 'input' as const, Side: 'top' as const },
                    { ID: `out-${idx + 1}`, Direction: 'output' as const, Side: 'bottom' as const },
                ],
                PageID: 'page-1',
                LayerID: 'layer-1',
            })),
            Edges: Array.from({ length: Math.max(0, nodeCount - 1) }, (_, idx) => ({
                ID: `e-${idx + 1}`,
                SourceNodeID: `n-${idx + 1}`,
                SourcePortID: `out-${idx + 1}`,
                TargetNodeID: `n-${idx + 2}`,
                TargetPortID: `in-${idx + 2}`,
                Label: idx === 0 ? 'Approved' : `Next ${idx + 1}`,
                PageID: 'page-1',
                LayerID: 'layer-1',
            })),
        });

        // 1. Real bundled Web Worker execution
        const smallDoc = makeIcfDoc(3);
        const workerClient = runtime.CreateWorkerClient({ WorkerFactory: factory, IdleTerminateMs: 0 });
        const req1 = runtime.BuildLayoutJobRequest(smallDoc, { JobID: 'e2e-worker-1', Revision: 1, Kind: 'layout-and-route', PageID: 'page-1', Direction: 'vertical' });
        const workerResult = await workerClient.RunJob(req1);

        // 2. Real supersession / cancellation across two sequential revisions
        const reqOld = runtime.BuildLayoutJobRequest(smallDoc, { JobID: 'e2e-sup-old', Revision: 2, Kind: 'layout-and-route', PageID: 'page-1', Direction: 'vertical' });
        const reqNew = runtime.BuildLayoutJobRequest(smallDoc, { JobID: 'e2e-sup-new', Revision: 3, Kind: 'layout-and-route', PageID: 'page-1', Direction: 'horizontal' });
        const pOld = workerClient.RunJob(reqOld).then(
            () => ({ cancelled: false, code: '' }),
            (err: { Code?: string }) => ({ cancelled: true, code: err?.Code ?? 'ERR' }),
        );
        const pNew = workerClient.RunJob(reqNew);
        const [supersededOutcome, freshResult] = await Promise.all([pOld, pNew]);
        workerClient.Dispose();

        // 3. Deterministic fallback (small graph parity + large graph guard)
        const fallbackClient = runtime.CreateWorkerClient({ WorkerFactory: null, MaxSyncFallbackNodes: 4 });
        const fbSmall = await fallbackClient.RunJob(
            runtime.BuildLayoutJobRequest(smallDoc, { JobID: 'e2e-fb-small', Revision: 1, Kind: 'layout-and-route', PageID: 'page-1', Direction: 'vertical' }),
        );
        const largeGuardCode = await fallbackClient
            .RunJob(
                runtime.BuildLayoutJobRequest(makeIcfDoc(6), { JobID: 'e2e-fb-large', Revision: 2, Kind: 'layout', PageID: 'page-1', Direction: 'vertical' }),
            )
            .then(
                () => '',
                (err: { Code?: string }) => err?.Code ?? 'ERR',
            );
        fallbackClient.Dispose();

        // 4. Real ExportDiagramPng(@2x) + decoded pixel verification inside labeled node bounds
        const positionedDoc = {
            ...smallDoc,
            Nodes: smallDoc.Nodes.map((n) => ({
                ...n,
                Position: workerResult.NodePositions[n.ID] ?? n.Position,
            })),
        };
        const theme = runtime.ResolveExportTheme({ Appearance: 'light', EnforceContrast: true });
        const scene = runtime.BuildScene(positionedDoc, 'page-1', theme);
        const png = await runtime.ExportPng(scene, { Scale: 2 });
        const bytes = png.Bytes;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const hasPngSig = bytes.length > 24 && view.getUint32(0, false) === 0x89504e47;
        const pngWidth = view.getUint32(16, false);
        const pngHeight = view.getUint32(20, false);

        // Decode actual PNG Blob and sample distinct colors inside the first labeled node box
        const blob = new Blob([bytes.slice()], { type: 'image/png' });
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();

        const firstNode = scene.Nodes[0]!;
        const sx = Math.max(0, Math.floor((firstNode.Bounds.X - scene.ViewBox.X) * 2));
        const sy = Math.max(0, Math.floor((firstNode.Bounds.Y - scene.ViewBox.Y) * 2));
        const sw = Math.min(canvas.width - sx, Math.max(4, Math.floor(firstNode.Bounds.Width * 2)));
        const sh = Math.min(canvas.height - sy, Math.max(4, Math.floor(firstNode.Bounds.Height * 2)));
        const region = ctx.getImageData(sx, sy, sw, sh).data;
        const distinctRgb = new Set<number>();
        for (let i = 0; i < region.length; i += 4) {
            distinctRgb.add((region[i] << 16) | (region[i + 1] << 8) | region[i + 2]);
        }

        return {
            dpr: window.devicePixelRatio,
            workerMode: workerResult.Metrics.ExecutionMode,
            workerNodeCount: Object.keys(workerResult.NodePositions).length,
            workerDistinctYs: new Set(Object.values(workerResult.NodePositions).map((p) => Math.round(p.Y))).size,
            supersededCancelled: supersededOutcome.cancelled,
            supersededCode: supersededOutcome.code,
            freshMode: freshResult.Metrics.ExecutionMode,
            freshRevision: freshResult.Revision,
            fallbackMode: fbSmall.Metrics.ExecutionMode,
            fallbackMatchesWorker: JSON.stringify(fbSmall.NodePositions) === JSON.stringify(workerResult.NodePositions),
            largeGuardCode,
            hasPngSig,
            pngWidth,
            pngHeight,
            expectedWidth: Math.max(1, Math.ceil(scene.ViewBox.Width * 2)),
            expectedHeight: Math.max(1, Math.ceil(scene.ViewBox.Height * 2)),
            labelBoxDistinctColors: distinctRgb.size,
        };
    });

    expect(probe.dpr).toBe(2);
    expect(probe.workerMode).toBe('worker');
    expect(probe.workerNodeCount).toBe(3);
    expect(probe.workerDistinctYs).toBe(3);
    expect(probe.supersededCancelled).toBe(true);
    expect(probe.supersededCode).toBe('CANCELLED');
    expect(probe.freshMode).toBe('worker');
    expect(probe.freshRevision).toBe(3);
    expect(probe.fallbackMode).toBe('sync-fallback');
    expect(probe.fallbackMatchesWorker).toBe(true);
    expect(probe.largeGuardCode).toBe('LARGE_SYNC_FALLBACK_REQUIRED');
    expect(probe.hasPngSig).toBe(true);
    expect(probe.pngWidth).toBe(probe.expectedWidth);
    expect(probe.pngHeight).toBe(probe.expectedHeight);
    expect(probe.labelBoxDistinctColors).toBeGreaterThan(2);

    await owner.capture('diagram-worker-host', library);
});
