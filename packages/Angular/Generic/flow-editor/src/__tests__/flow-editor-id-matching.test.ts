/**
 * Pins how the flow canvas matches node/connection IDs against a list of IDs — which ones it
 * picks, in which order, and that the match is case-insensitive (SQL Server returns upper-case
 * UUIDs, PostgreSQL lower-case; see guides/UUID_COMPARISON_GUIDE.md).
 *
 * `HighlightPath` and `DeleteSelected` used to run a nested `UUIDsEqual` scan (items × IDs), which
 * grows with both the graph and the selection/path. They now build a normalized Set/Map once;
 * these specs hold the observable behaviour steady across that change.
 *
 * Constructed directly rather than through TestBed, like flow-editor-context-menu.test.ts: the
 * constructor takes a change detector and two stateless services.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { FlowEditorComponent } from '../lib/components/flow-editor.component';
import { FlowStateService } from '../lib/services/flow-state.service';
import { FlowLayoutService } from '../lib/services/flow-layout.service';
import type { FlowConnection, FlowNode } from '../lib/interfaces/flow-types';

const cdrStub = {
    detectChanges: () => undefined,
    markForCheck: () => undefined,
    detach: () => undefined,
    reattach: () => undefined,
    checkNoChanges: () => undefined,
};

/** The selection a user's click/marquee would set. */
type SelectionDriver = { selectedNodeIDs: string[]; selectedConnectionIDs: string[] };

const A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const D = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

const node = (id: string): FlowNode => ({
    ID: id,
    Type: 'Action',
    Label: `Step ${id}`,
    Status: 'default',
    Position: { X: 0, Y: 0 },
    Ports: [],
});

const connection = (id: string, source: string, target: string): FlowConnection => ({
    ID: id,
    SourceNodeID: source,
    SourcePortID: `${source}-out`,
    TargetNodeID: target,
    TargetPortID: `${target}-in`,
});

describe('FlowEditorComponent ID matching', () => {
    let component: FlowEditorComponent;

    beforeEach(() => {
        component = new FlowEditorComponent(cdrStub as unknown as never, new FlowStateService(), new FlowLayoutService());
        component.Nodes = [node(A), node(B), node(C), node(D)];
        component.Connections = [connection('ab', A, B), connection('bc', B, C), connection('ac', A, C), connection('cb', C, B)];
    });

    describe('HighlightPath', () => {
        it('marks exactly the path nodes running, matching IDs case-insensitively', () => {
            component.HighlightPath([A.toUpperCase(), B]);
            expect(component.Nodes.map((n) => n.Status)).toEqual(['running', 'running', 'default', 'default']);
        });

        it('animates only connections between CONSECUTIVE path steps, in path direction', () => {
            component.HighlightPath([A, B.toUpperCase(), C]);
            const animated = component.Connections.filter((c) => c.Animated).map((c) => c.ID);
            // ab (A→B) and bc (B→C) are consecutive; ac skips a step; cb runs backwards.
            expect(animated).toEqual(['ab', 'bc']);
        });

        it('uses the FIRST occurrence of an ID that appears twice in the path', () => {
            // A is at 0 and 2; B at 1. A→B is consecutive from A's first index; B→A would need A at 2.
            component.Connections = [connection('ab', A, B), connection('ba', B, A)];
            component.HighlightPath([A, B, A]);
            expect(component.Connections.filter((c) => c.Animated).map((c) => c.ID)).toEqual(['ab']);
        });

        it('changes nothing for an empty path', () => {
            component.HighlightPath([]);
            expect(component.Nodes.every((n) => n.Status === 'default')).toBe(true);
            expect(component.Connections.some((c) => c.Animated)).toBe(false);
        });
    });

    describe('onNodesMoved', () => {
        it('moves each dragged node, matching IDs case-insensitively, and emits one NodeMoved per node', () => {
            const moves: Array<[string, number, number]> = [];
            component.NodeMoved.subscribe((e) => moves.push([e.NodeID, e.NewPosition.X, e.NewPosition.Y]));
            (component as unknown as { onNodesMoved(e: unknown): void }).onNodesMoved({
                fNodes: [
                    { id: C.toUpperCase(), position: { x: 30, y: 31 } },
                    { id: A, position: { x: 10, y: 11 } },
                    { id: 'not-a-node', position: { x: 99, y: 99 } },
                ],
            });
            expect(moves).toEqual([[C, 30, 31], [A, 10, 11]]);
            expect(component.Nodes.map((n) => [n.ID, n.Position.X, n.Position.Y])).toEqual([[A, 10, 11], [B, 0, 0], [C, 30, 31], [D, 0, 0]]);
        });
    });

    describe('DeleteSelected', () => {
        it('removes selected connections (case-insensitive), emitting each, and keeps the rest in order', () => {
            const removed: string[] = [];
            component.ConnectionRemoved.subscribe((c) => removed.push(c.ID));
            component.Connections = [connection(B, A, B), connection(C, B, C), connection(D, C, D)];
            (component as unknown as SelectionDriver).selectedConnectionIDs = [D.toUpperCase(), B];

            component.DeleteSelected();

            expect(removed).toEqual([B, D]);
            expect(component.Connections.map((c) => c.ID)).toEqual([C]);
            expect(component.Nodes).toHaveLength(4);
        });

        it('removes selected nodes and every connection attached to them', () => {
            const removedNodes: string[] = [];
            const removedEdges: string[] = [];
            component.NodeRemoved.subscribe((n) => removedNodes.push(n.ID));
            component.ConnectionRemoved.subscribe((c) => removedEdges.push(c.ID));
            (component as unknown as SelectionDriver).selectedNodeIDs = [B.toUpperCase()];

            component.DeleteSelected();

            expect(removedNodes).toEqual([B]);
            expect(component.Nodes.map((n) => n.ID)).toEqual([A, C, D]);
            expect(removedEdges).toEqual(['ab', 'bc', 'cb']);
            expect(component.Connections.map((c) => c.ID)).toEqual(['ac']);
        });
    });

    describe('routing adapter opaque-ID & omitted-side fidelity (M7, M9)', () => {
        it('keeps case-sensitive opaque node IDs distinct and honors FlowNodeComponent omitted port side defaults', () => {
            const registry = (component as unknown as { obstacleRegistry?: { GetRouteCache(): { GetOrCompute: (...args: unknown[]) => unknown } } }).obstacleRegistry;
            // Attach a real obstacle registry and spy on route cache endpoints
            const capturedRequests: Array<{ Source: { X: number; Y: number }; SourceSide: string }> = [];
            const realRegistry = new (class {
                private obs: Array<{ ID: string; X: number; Y: number; Width: number; Height: number }> = [];
                SetObstacles(r: typeof this.obs) { this.obs = r; }
                GetObstacles() { return this.obs; }
                GetRouteCache() {
                    return {
                        SetObstacles: () => undefined,
                        PruneEdges: () => undefined,
                        GetOrCompute: (_id: string, _s: string, _t: string, req: { Source: { X: number; Y: number }; SourceSide: string }) => {
                            capturedRequests.push(req);
                            return { LabelPosition: 0.5, LabelRect: { X: 0, Y: 0, Width: 40, Height: 20 } };
                        },
                    };
                }
            })();
            if (!registry) {
                (component as unknown as { obstacleRegistry: unknown }).obstacleRegistry = realRegistry;
            }
            component.RoutingStyle = 'orthogonal';
            component.AutoLayoutDirection = 'horizontal';
            component.Nodes = [
                {
                    ID: 'StepA',
                    Type: 'action',
                    Label: 'Upper',
                    Position: { X: 0, Y: 0 },
                    Ports: [{ ID: 'StepA-out', Direction: 'output' }], // Omitted side -> FlowNodeComponent defaults to bottom
                },
                {
                    ID: 'stepa',
                    Type: 'action',
                    Label: 'Lower',
                    Position: { X: 1000, Y: 0 },
                    Ports: [{ ID: 'stepa-out', Direction: 'output' }],
                },
                {
                    ID: 'TargetNode',
                    Type: 'action',
                    Label: 'Target',
                    Position: { X: 500, Y: 300 },
                    Ports: [{ ID: 'TargetNode-in', Direction: 'input' }],
                },
            ];
            component.Connections = [
                {
                    ID: 'conn-opaque',
                    SourceNodeID: 'StepA',
                    SourcePortID: 'StepA-out',
                    TargetNodeID: 'TargetNode',
                    TargetPortID: 'TargetNode-in',
                    Label: 'Opaque edge',
                },
            ];

            expect(capturedRequests.length).toBeGreaterThan(0);
            const last = capturedRequests[capturedRequests.length - 1]!;
            // Must originate from StepA (X=0, W=232 -> center X=116), NOT stepa (X=1000 -> 1116),
            // and omitted output side must default to bottom (Y=96), matching FlowNodeComponent!
            expect(last.Source).toEqual({ X: 116, Y: 96 });
            expect(last.SourceSide).toBe('bottom');
        });
    });

    describe('opaque-ID editing safety & locked-node AutoArrange (H4, M4)', () => {
        it('deletes and moves only the exact opaque-ID node when StepA and stepa coexist (H4)', () => {
            component.Nodes = [node('StepA'), node('stepa')];
            component.Connections = [connection('c-lower', 'stepa', 'StepA')];
            (component as unknown as { onNodesMoved(e: unknown): void }).onNodesMoved({
                fNodes: [{ id: 'stepa', position: { x: 240, y: 120 } }],
            });
            expect(component.Nodes.find((n) => n.ID === 'StepA')!.Position).toEqual({ X: 0, Y: 0 });
            expect(component.Nodes.find((n) => n.ID === 'stepa')!.Position).toEqual({ X: 240, Y: 120 });

            (component as unknown as SelectionDriver).selectedNodeIDs = ['StepA'];
            component.DeleteSelected();
            expect(component.Nodes.map((n) => n.ID)).toEqual(['stepa']);
        });

        it('preserves locked node position and port sides during AutoArrange (M4)', () => {
            const lockedNode: FlowNode = {
                ID: 'locked-1',
                Type: 'Action',
                Label: 'Pinned',
                Status: 'default',
                Locked: true,
                Position: { X: 500, Y: 300 },
                Ports: [{ ID: 'locked-1-out', Direction: 'output', Side: 'right' }],
            };
            const freeNode: FlowNode = {
                ID: 'free-1',
                Type: 'Action',
                Label: 'Free',
                Status: 'default',
                Position: { X: 800, Y: 800 },
                Ports: [{ ID: 'free-1-in', Direction: 'input', Side: 'left' }],
            };
            component.Nodes = [lockedNode, freeNode];
            component.Connections = [];
            component.AutoArrange('vertical');

            const afterLocked = component.Nodes.find((n) => n.ID === 'locked-1')!;
            const afterFree = component.Nodes.find((n) => n.ID === 'free-1')!;
            expect(afterLocked.Position).toEqual({ X: 500, Y: 300 });
            expect(afterLocked.Ports[0]!.Side).toBe('right');
            expect(afterFree.Ports[0]!.Side).toBe('top');
        });

        it('skips redundant label-position routing when connections have no labels (R3-M4)', () => {
            let routeCalls = 0;
            const spyRegistry = {
                SetObstacles: () => undefined,
                GetObstacles: () => [],
                GetRouteCache: () => ({
                    SetObstacles: () => undefined,
                    PruneEdges: () => undefined,
                    GetOrCompute: () => {
                        routeCalls++;
                        return { LabelPosition: 0.5, LabelRect: { X: 0, Y: 0, Width: 20, Height: 20 } };
                    },
                }),
            };
            (component as unknown as { obstacleRegistry: unknown }).obstacleRegistry = spyRegistry;
            component.RoutingStyle = 'orthogonal';
            const manyNodes = Array.from({ length: 50 }, (_, i) => node(`n-${i}`));
            const unlabeledConns = Array.from({ length: 150 }, (_, i) =>
                connection(`c-${i}`, `n-${i % 49}`, `n-${(i % 49) + 1}`),
            );
            component.Nodes = manyNodes;
            component.Connections = unlabeledConns;
            expect(routeCalls).toBe(0);
        });
    });
});
