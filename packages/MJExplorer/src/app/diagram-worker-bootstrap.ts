import {
    BuildDiagramScene,
    DIAGRAM_SCHEMA_VERSION,
    ResolveDiagramExportTheme,
} from '@memberjunction/diagram-core';
import { BuildDiagramLayoutJobRequest } from '@memberjunction/diagram-core/layout-job';
import {
    DiagramLayoutWorkerClient,
    ExportDiagramPng,
    GetRegisteredDiagramLayoutWorkerFactory,
    RegisterDiagramLayoutWorkerFactory,
    type DiagramLayoutWorkerFactory,
    type DiagramLayoutWorkerLike,
    type DiagramWorkerClientOptions,
} from '@memberjunction/diagram-core/dom';

/** Browser runtime surface exposed by Explorer bootstrap for live-host worker & PNG verification (§5.2). */
export interface MJDiagramHostRuntimeBridge {
    readonly SchemaVersion: number;
    readonly GetRegisteredWorkerFactory: typeof GetRegisteredDiagramLayoutWorkerFactory;
    readonly CreateWorkerClient: (options?: DiagramWorkerClientOptions) => DiagramLayoutWorkerClient;
    readonly BuildLayoutJobRequest: typeof BuildDiagramLayoutJobRequest;
    readonly BuildScene: typeof BuildDiagramScene;
    readonly ResolveExportTheme: typeof ResolveDiagramExportTheme;
    readonly ExportPng: typeof ExportDiagramPng;
}

let diagramWorkerRegistered = false;

function publishBrowserRuntimeBridge(): void {
    if (typeof window === 'undefined') return;
    const bridge: MJDiagramHostRuntimeBridge = {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        GetRegisteredWorkerFactory: GetRegisteredDiagramLayoutWorkerFactory,
        CreateWorkerClient: (options?: DiagramWorkerClientOptions) => new DiagramLayoutWorkerClient(options),
        BuildLayoutJobRequest: BuildDiagramLayoutJobRequest,
        BuildScene: BuildDiagramScene,
        ResolveExportTheme: ResolveDiagramExportTheme,
        ExportPng: ExportDiagramPng,
    };
    (globalThis as typeof globalThis & { __mjDiagramHostRuntime?: MJDiagramHostRuntimeBridge }).__mjDiagramHostRuntime = bridge;
}

/**
 * Registers the statically bundled browser module Worker factory for diagram layout & routing
 * jobs on `@memberjunction/diagram-core/dom` at Explorer bootstrap (§5.2).
 *
 * Follows `shared-tab-kernel-bootstrap.ts`: uses literal `new URL('./diagram-layout.worker', import.meta.url)`
 * so `@angular/build` emits the isolated ES module worker chunk automatically, and never
 * instantiates a Worker on module import or in SSR/Node environments.
 */
export function RegisterDiagramLayoutWorker(): boolean {
    publishBrowserRuntimeBridge();
    if (diagramWorkerRegistered) {
        return GetRegisteredDiagramLayoutWorkerFactory() !== null;
    }
    diagramWorkerRegistered = true;

    if (typeof Worker === 'undefined') {
        RegisterDiagramLayoutWorkerFactory(null);
        return false;
    }

    const factory: DiagramLayoutWorkerFactory = () => {
        if (typeof Worker === 'undefined') {
            throw new Error('Web Worker API is unavailable in this environment.');
        }
        // Angular bundler-required static worker URL form: emits isolated ES module worker chunk.
        const worker = new Worker(new URL('./diagram-layout.worker', import.meta.url), {
            type: 'module',
            name: 'mj-diagram-layout',
        });
        return worker as unknown as DiagramLayoutWorkerLike;
    };

    RegisterDiagramLayoutWorkerFactory(factory);
    return true;
}

/** Resets registration state (intended strictly for unit tests exercising fallback/re-registration). */
export function ResetDiagramLayoutWorkerRegistrationForTest(): void {
    diagramWorkerRegistered = false;
    RegisterDiagramLayoutWorkerFactory(null);
}
