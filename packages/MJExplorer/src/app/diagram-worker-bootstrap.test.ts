import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DiagramLayoutWorkerClient,
    GetRegisteredDiagramLayoutWorkerFactory,
} from '@memberjunction/diagram-core/dom';
import {
    BuildDiagramLayoutJobRequest,
    ExecuteDiagramLayoutJob,
    type DiagramLayoutWorkerMessage,
    type DiagramLayoutWorkerResponse,
} from '@memberjunction/diagram-core/layout-job';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    RegisterDiagramLayoutWorker,
    ResetDiagramLayoutWorkerRegistrationForTest,
} from './diagram-worker-bootstrap';

function createFixtureDoc(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-worker-doc',
        Title: 'ICF Worker Layout Check',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'n1',
                Kind: 'start-end',
                Label: 'Intake',
                Position: { X: 0, Y: 0 },
                Size: { Width: 160, Height: 60 },
                Ports: [{ ID: 'p1', Direction: 'output', Side: 'bottom' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'n2',
                Kind: 'process',
                Label: 'Score',
                Position: { X: 0, Y: 0 },
                Size: { Width: 160, Height: 60 },
                Ports: [{ ID: 'p2', Direction: 'input', Side: 'top' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [
            {
                ID: 'e1',
                SourceNodeID: 'n1',
                SourcePortID: 'p1',
                TargetNodeID: 'n2',
                TargetPortID: 'p2',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
    };
}

describe('MJExplorer diagram-worker-bootstrap (PR1-S35 / §5.2)', () => {
    afterEach(() => {
        ResetDiagramLayoutWorkerRegistrationForTest();
        vi.unstubAllGlobals();
    });

    it('falls back cleanly when Worker API is unavailable without throwing', async () => {
        vi.stubGlobal('Worker', undefined);
        expect(RegisterDiagramLayoutWorker()).toBe(false);
        expect(GetRegisteredDiagramLayoutWorkerFactory()).toBeNull();

        const client = new DiagramLayoutWorkerClient();
        const req = BuildDiagramLayoutJobRequest(createFixtureDoc(), {
            JobID: 'job-fallback-1',
            Revision: 1,
            Kind: 'layout-and-route',
        });
        const res = await client.RunJob(req);
        expect(res.Metrics.ExecutionMode).toBe('sync-fallback');
        expect(Object.keys(res.NodePositions)).toHaveLength(2);
        client.Dispose();
    });

    it('registers a static worker factory when Worker is available and handles run + supersession', async () => {
        const messageListeners = new Set<(event: MessageEvent<DiagramLayoutWorkerResponse>) => void>();
        const posted: DiagramLayoutWorkerMessage[] = [];
        class MockWorker {
            public constructor(public readonly url: URL, public readonly options: WorkerOptions) {}
            public postMessage(msg: DiagramLayoutWorkerMessage): void {
                posted.push(msg);
                if (msg.Type === 'run') {
                    const result = ExecuteDiagramLayoutJob(msg.Request, 'worker');
                    setTimeout(() => {
                        for (const fn of messageListeners) {
                            fn({ data: { Type: 'result', Result: result } } as MessageEvent<DiagramLayoutWorkerResponse>);
                        }
                    }, 0);
                }
            }
            public terminate(): void {}
            public addEventListener(type: string, fn: (event: MessageEvent<DiagramLayoutWorkerResponse>) => void): void {
                if (type === 'message') messageListeners.add(fn);
            }
            public removeEventListener(type: string, fn: (event: MessageEvent<DiagramLayoutWorkerResponse>) => void): void {
                if (type === 'message') messageListeners.delete(fn);
            }
        }
        vi.stubGlobal('Worker', MockWorker);

        expect(RegisterDiagramLayoutWorker()).toBe(true);
        expect(GetRegisteredDiagramLayoutWorkerFactory()).not.toBeNull();

        const client = new DiagramLayoutWorkerClient();
        const doc = createFixtureDoc();
        const req1 = BuildDiagramLayoutJobRequest(doc, { JobID: 'job-1', Revision: 1, Kind: 'layout-and-route' });
        const req2 = BuildDiagramLayoutJobRequest(doc, { JobID: 'job-2', Revision: 2, Kind: 'layout-and-route' });

        const firstPromise = client.RunJob(req1);
        const secondPromise = client.RunJob(req2);

        await expect(firstPromise).rejects.toThrow();
        const secondResult = await secondPromise;
        expect(secondResult.Metrics.ExecutionMode).toBe('worker');
        expect(secondResult.JobID).toBe('job-2');
        expect(posted.some((m) => m.Type === 'cancel' && m.JobID === 'job-1')).toBe(true);
        client.Dispose();
    });
});
