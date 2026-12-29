import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import * as Y from 'yjs';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { MJArtifactTypeEntity, MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { ImportDiagram } from '@memberjunction/diagram-core/formats';
import { CreateDiagramArchiveAdapter, PopulateDiagramCrdt, type CollaboratorPresence } from '@memberjunction/artifacts-core';
import { BaseArtifactViewerPluginComponent, type NavigationRequest } from '../base-artifact-viewer.component';
import { ArtifactTypePluginViewerComponent } from '../artifact-type-plugin-viewer.component';
import { DiagramDiffComponent } from '../diagram/diagram-diff.component';
import { DiagramReviewComponent } from '../diagram/diagram-review.component';
import {
    BuildDiagramCrdtOpsFromDiff,
    ComputeDiagramSuggestionTargetHash,
    EncodeDiagramAnchor,
    type StoredDiagramSuggestionRecord,
} from '../diagram/diagram-review-utils';
import { DiagramImportComponent } from '../diagram/diagram-import.component';
import { DiagramStudioComponent } from '@memberjunction/ng-diagram-studio/component';
import { DiagramCardService } from '../../services/diagram-card.service';
import { DocumentCollaborationService } from '../../services/document-collaboration.service';
import { DiagramArtifactViewerComponent } from './diagram-artifact-viewer.component';

function createIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'icf-viewer-doc',
        Title: 'ICF Certification Review Flow',
        Direction: 'vertical',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: 'page-1', Name: 'Main', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
        Groups: [],
        Nodes: [
            {
                ID: 'node-intake',
                Kind: 'start-end',
                Label: 'Evidence Intake',
                Position: { X: 80, Y: 60 },
                Size: { Width: 180, Height: 64 },
                Ports: [{ ID: 'out-1', Direction: 'output', Side: 'bottom' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
            {
                ID: 'node-review',
                Kind: 'process',
                Label: 'Claire Review',
                Position: { X: 80, Y: 180 },
                Size: { Width: 180, Height: 72 },
                Ports: [{ ID: 'in-1', Direction: 'input', Side: 'top' }],
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
        Edges: [
            {
                ID: 'edge-1',
                SourceNodeID: 'node-intake',
                SourcePortID: 'out-1',
                TargetNodeID: 'node-review',
                TargetPortID: 'in-1',
                Label: 'Verified',
                PageID: 'page-1',
                LayerID: 'layer-1',
            },
        ],
    };
}

describe('DiagramArtifactViewerComponent & fallback precedence (PR1-S37 / §2.2, §5.1)', () => {
    it('registers DiagramArtifactViewerPlugin via @RegisterClass and supports historical read-only mode without opening a session', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseArtifactViewerPluginComponent,
            'DiagramArtifactViewerPlugin',
        );
        expect(reg?.SubClass).toBe(DiagramArtifactViewerComponent);

        const createSessionSpy = vi.fn();

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                {
                    provide: DocumentCollaborationService,
                    useValue: { CreateSession: createSessionSpy },
                },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.IsHistoricalVersion = true;
        comp.readonly = false;
        comp.artifactVersion = {
            ID: 'ver-hist-1',
            ArtifactID: 'art-icf-1',
            VersionNumber: 1,
            Name: 'ICF Certification Review v1',
            Content: ExportDiagramToJson(createIcfDiagram(), false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        // Historical version MUST NOT acquire a live collaboration session
        expect(createSessionSpy).not.toHaveBeenCalled();
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.hasDisplayContent).toBe(true);
        expect(comp.SupportsVersionDiff).toBe(true);
        expect(comp.GetVersionDiffComponentType()).toBe(DiagramDiffComponent);
        const snap = comp.GetCurrentStateSnapshot();
        expect(snap?.title).toBe('ICF Certification Review Flow');

        fixture.destroy();
    });

    it('exports SVG, PDF, .vsdx, .lucid, .drawio, Mermaid, and native JSON cleanly and emits navigation requests', async () => {
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.IsHistoricalVersion = true;
        comp.artifactVersion = {
            ID: 'ver-exp-1',
            ArtifactID: 'art-icf-2',
            VersionNumber: 2,
            Name: 'ICF Certification Review',
            Content: ExportDiagramToJson(createIcfDiagram(), false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        const options = comp.GetExportOptions();
        expect(options.map((o) => o.Key)).toEqual(['png', 'svg', 'pdf', 'vsdx', 'lucid', 'drawio', 'mermaid', 'json']);

        for (const fmt of ['svg', 'pdf', 'vsdx', 'lucid', 'drawio', 'mermaid', 'json'] as const) {
            const out = await comp.ExportToFormat(fmt);
            expect(out.Bytes.byteLength).toBeGreaterThan(20);
        }

        const navs: NavigationRequest[] = [];
        comp.navigationRequest.subscribe((n) => navs.push(n));
        comp.OnStudioNavigation({ Kind: 'artifact', ArtifactID: 'art-linked-1' });
        expect(navs).toHaveLength(1);
        expect(navs[0].ArtifactID).toBe('art-linked-1');

        fixture.destroy();
    });

    it('resolves literal Diagram fallback and enforces Workflow precedence over Diagram/JSON parents', async () => {
        const viewer = Object.create(ArtifactTypePluginViewerComponent.prototype) as ArtifactTypePluginViewerComponent;
        const resolveFallback = Reflect.get(viewer, 'resolveBuiltinFallbackDriverClass') as (name: string) => string | null;
        const resolveDriver = Reflect.get(viewer, 'resolveDriverClass') as (type: MJArtifactTypeEntity) => Promise<string | null>;

        expect(resolveFallback.call(viewer, 'Diagram')).toBe('DiagramArtifactViewerPlugin');
        expect(resolveFallback.call(viewer, 'Workflow')).toBe('WorkflowArtifactViewerPlugin');

        // Workflow with missing DriverClass or misconfigured Diagram driver MUST still resolve to WorkflowArtifactViewerPlugin
        const diagramParent = {
            ID: '22222222-2222-2222-2222-222222222222',
            Name: 'Diagram',
            DriverClass: 'DiagramArtifactViewerPlugin',
        } as MJArtifactTypeEntity;
        Reflect.set(viewer, 'getArtifactTypeById', vi.fn().mockResolvedValue(diagramParent));

        const wfMissingDriver = {
            ID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232',
            Name: 'Workflow',
            ParentID: diagramParent.ID,
            DriverClass: null,
        } as unknown as MJArtifactTypeEntity;
        expect(await resolveDriver.call(viewer, wfMissingDriver)).toBe('WorkflowArtifactViewerPlugin');

        const wfMisconfigured = {
            ID: 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232',
            Name: 'Workflow',
            ParentID: diagramParent.ID,
            DriverClass: 'DiagramArtifactViewerPlugin',
        } as unknown as MJArtifactTypeEntity;
        expect(await resolveDriver.call(viewer, wfMisconfigured)).toBe('WorkflowArtifactViewerPlugin');
    });

    it('loads suggestions from Configuration and live session, enforces staleness/double-review, and applies accepted edits via ReviewArtifactSuggestion (F-2)', async () => {
        const baseDoc = createIcfDiagram();
        const renamedDoc: DiagramDocument = {
            ...baseDoc,
            Nodes: baseDoc.Nodes.map((n) => (n.ID === 'node-intake' ? { ...n, Label: 'Flight Intake (Updated)' } : n)),
        };
        const ops = BuildDiagramCrdtOpsFromDiff(baseDoc, renamedDoc);
        const sugConfig: StoredDiagramSuggestionRecord = {
            SuggestionID: 'sug-accept-1',
            Domain: 'diagram',
            Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'node-intake' },
            OriginalSlice: 'Evidence Intake',
            ProposedReplacement: JSON.stringify(ops),
            Operations: ops,
            Rationale: 'Clarify intake step',
            AuthorName: 'Diagram Builder',
            Status: 'Pending',
        };
        sugConfig.ExpectedRevisionHash = ComputeDiagramSuggestionTargetHash(baseDoc, sugConfig);

        const sugStale: StoredDiagramSuggestionRecord = {
            ...sugConfig,
            SuggestionID: 'sug-stale-1',
            ExpectedRevisionHash: '0'.repeat(64),
        };
        const sugReject: StoredDiagramSuggestionRecord = {
            ...sugConfig,
            SuggestionID: 'sug-reject-1',
        };

        const ydoc = new Y.Doc();
        PopulateDiagramCrdt(ydoc, baseDoc);
        const suggestionsChanged$ = new Subject<void>();
        const sharedMap = ydoc.getMap<string>('suggestions');
        sharedMap.set(sugReject.SuggestionID, JSON.stringify(sugReject));

        const reviewSpy = vi.fn(async (_artId: string, _sugId: string, decision: 'accept' | 'reject') => ({
            HandledByServer: true,
            Success: true,
            Status: decision === 'accept' ? ('Accepted' as const) : ('Rejected' as const),
        }));

        const mockSession = {
            ArtifactID: 'art-rev-1',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'local-only' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            SuggestionsChanged$: suggestionsChanged$,
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map(Array.from(sharedMap.entries())),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn((next: DiagramDocument) => PopulateDiagramCrdt(ydoc, next)),
            Destroy: vi.fn(),
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                {
                    provide: DocumentCollaborationService,
                    useValue: {
                        CreateSession: () => mockSession,
                        ReviewArtifactSuggestion: reviewSpy,
                    },
                },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.readonly = false;
        comp.artifactVersion = {
            ID: 'ver-rev-1',
            ArtifactID: 'art-rev-1',
            VersionNumber: 1,
            Name: 'Review Test',
            Content: ExportDiagramToJson(baseDoc, false),
            Configuration: JSON.stringify({ suggestions: [sugConfig, sugStale] }),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();
        await Promise.resolve();

        // Loaded from BOTH Configuration.suggestions and live Yjs map
        expect(comp.Suggestions.map((s) => s.SuggestionID).sort()).toEqual(['sug-accept-1', 'sug-reject-1', 'sug-stale-1']);
        expect(comp.Suggestions.find((s) => s.SuggestionID === 'sug-stale-1')?.IsStale).toBe(true);
        expect(comp.Suggestions.find((s) => s.SuggestionID === 'sug-accept-1')?.IsStale).toBe(false);

        // Stale accept is blocked without calling server
        await comp.OnReviewAction({ SuggestionID: 'sug-stale-1', Decision: 'accept' });
        expect(reviewSpy).not.toHaveBeenCalled();
        expect(comp.ReviewError).toContain('stale');

        // Reject leaves document untouched and commits status via server
        await comp.OnReviewAction({ SuggestionID: 'sug-reject-1', Decision: 'reject' });
        expect(reviewSpy).toHaveBeenCalledTimes(1);
        expect(comp.ActiveDocument?.Nodes[0].Label).toBe('Evidence Intake');
        expect(comp.Suggestions.find((s) => s.SuggestionID === 'sug-reject-1')?.Status).toBe('Rejected');

        // Accept applies the edit via server and mutates ActiveDocument + emits ContentCommitted
        const committed: string[] = [];
        comp.ContentCommitted.subscribe((c) => committed.push(c));
        await comp.OnReviewAction({ SuggestionID: 'sug-accept-1', Decision: 'accept' });
        expect(reviewSpy).toHaveBeenCalledTimes(2);
        expect(comp.ActiveDocument?.Nodes[0].Label).toBe('Flight Intake (Updated)');
        expect(comp.Suggestions.find((s) => s.SuggestionID === 'sug-accept-1')?.Status).toBe('Accepted');
        expect(committed).toHaveLength(1);

        // Double review is ignored
        await comp.OnReviewAction({ SuggestionID: 'sug-accept-1', Decision: 'accept' });
        expect(reviewSpy).toHaveBeenCalledTimes(2);

        fixture.destroy();
        ydoc.destroy();
    });

    it('persists anchored comments, replies, resolves, dispatches @Agent mentions, and refetches on invalidation (F-3)', async () => {
        const user = { ID: 'user-claire', Name: 'Claire Dubois' } as UserInfo;
        const savedConvs: Array<Record<string, unknown>> = [];
        const savedDetails: Array<Record<string, unknown>> = [];
        const commentsInvalidated$ = new Subject<{ ThreadKey: string; Revision: string }>();
        const invokeAgentSpy = vi.fn().mockResolvedValue({
            HandledByServer: true,
            Success: true,
            ConversationID: 'conv-persisted-1',
            Status: 'Started',
        });

        const provider = {
            CurrentUser: user,
            EntityByName: (name: string) => (name === 'MJ: Artifacts' ? { ID: 'ent-artifacts-uuid' } : undefined),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    const obj: Record<string, unknown> = {
                        ID: 'conv-persisted-1',
                        NewRecord: vi.fn(),
                        Load: vi.fn().mockResolvedValue(true),
                        Save: vi.fn(async () => {
                            savedConvs.push({ ...obj });
                            return true;
                        }),
                        Delete: vi.fn().mockResolvedValue(true),
                    };
                    return obj;
                }
                const det: Record<string, unknown> = {
                    ID: `det-${savedDetails.length + 1}`,
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedDetails.push({ ...det });
                        return true;
                    }),
                };
                return det;
            }),
        } as unknown as IMetadataProvider;

        const rvRunView = vi.fn().mockResolvedValue({ Success: true, Results: [] });
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: rvRunView } as unknown as RunView);

        const ydoc = new Y.Doc();
        const mockSession = {
            ArtifactID: 'art-comm-1',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'local-only' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: commentsInvalidated$,
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn(() => true),
            Destroy: vi.fn(),
        };

        try {
            TestBed.configureTestingModule({
                declarations: [DiagramArtifactViewerComponent],
                imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
                providers: [
                    {
                        provide: DocumentCollaborationService,
                        useValue: { CreateSession: () => mockSession, InvokeAgentInCommentThread: invokeAgentSpy },
                    },
                ],
            });

            const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
            const comp = fixture.componentInstance;
            comp.Provider = provider;
            comp.readonly = false;
            comp.artifactVersion = {
                ID: 'ver-comm-1',
                ArtifactID: 'art-comm-1',
                VersionNumber: 1,
                Name: 'Comment Test',
                Content: ExportDiagramToJson(createIcfDiagram(), false),
            } as MJArtifactVersionEntity;
            fixture.detectChanges();
            await Promise.resolve();

            const anchor = EncodeDiagramAnchor({ Domain: 'diagram', PageID: 'page-1', ElementKind: 'node', ElementID: 'node-intake' });
            await comp.OnCommentSubmitted({
                AnchorKey: anchor.AnchorKey,
                AnchorMetadata: anchor.AnchorMetadata,
                AnchorLabel: 'Evidence Intake',
                Body: '@DiagramBuilder align phases',
                Mentions: ['DiagramBuilder'],
                AgentMode: 'suggest',
            });

            expect(savedConvs).toHaveLength(1);
            expect(savedConvs[0]['AnchorType']).toBe('DocBlock');
            expect(savedDetails).toHaveLength(1);
            expect(comp.Threads[0].ConversationID).toBe('conv-persisted-1'); // Persisted ID, never local-thread-*
            expect(invokeAgentSpy).toHaveBeenCalledTimes(1);

            // Reply to existing thread persists detail
            await comp.OnCommentSubmitted({
                ConversationID: 'conv-persisted-1',
                AnchorKey: anchor.AnchorKey,
                AnchorLabel: 'Evidence Intake',
                Body: 'Thanks, also keep Claire note.',
                Mentions: [],
                AgentMode: 'suggest',
            });
            expect(savedDetails).toHaveLength(2);
            expect(comp.Threads[0].Messages).toHaveLength(2);

            // Resolve persists to MJ: Conversations
            await comp.OnThreadResolveToggled({ ConversationID: 'conv-persisted-1', Resolved: true });
            expect(savedConvs).toHaveLength(2);
            expect(comp.Threads[0].Status).toBe('Resolved');

            // Comment invalidation signal refetches threads from server
            const callsBefore = rvRunView.mock.calls.length;
            commentsInvalidated$.next({ ThreadKey: 'conv-persisted-1', Revision: '2' });
            await Promise.resolve();
            expect(rvRunView.mock.calls.length).toBeGreaterThan(callsBefore);

            fixture.destroy();
        } finally {
            rvSpy.mockRestore();
            ydoc.destroy();
        }
    });

    it('keeps document & revision unchanged in Suggest mode while persisting a pending suggestion (F-4)', async () => {
        const user = { ID: 'user-reviewer', Name: 'ICF Reviewer' } as UserInfo;
        let savedConfig: string | null = null;
        const provider = {
            CurrentUser: user,
            EntityByName: () => undefined,
            GetEntityObject: vi.fn(async () => ({
                Configuration: null as string | null,
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn(async function (this: { Configuration: string | null }) {
                    savedConfig = this.Configuration;
                    return true;
                }),
            })),
        } as unknown as IMetadataProvider;

        const commitSpy = vi.fn(() => true);
        const ydoc = new Y.Doc();
        const mockSession = {
            ArtifactID: 'art-sug-1',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'local-only' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: commitSpy,
            Destroy: vi.fn(),
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [{ provide: DocumentCollaborationService, useValue: { CreateSession: () => mockSession } }],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = provider;
        comp.readonly = false;
        const initialDoc = createIcfDiagram();
        comp.artifactVersion = {
            ID: 'ver-sug-1',
            ArtifactID: 'art-sug-1',
            VersionNumber: 1,
            Name: 'Suggest Mode Test',
            Content: ExportDiagramToJson(initialDoc, false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();
        await Promise.resolve();

        const revBefore = comp.CurrentRevisionHash;
        const committed: string[] = [];
        comp.ContentCommitted.subscribe((c) => committed.push(c));

        comp.StudioViewMode = 'suggest';
        const movedDoc: DiagramDocument = {
            ...initialDoc,
            Nodes: initialDoc.Nodes.map((n) => (n.ID === 'node-intake' ? { ...n, Position: { X: 260, Y: 120 } } : n)),
        };
        comp.OnOperationsRequested({
            Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 260, Y: 120 } } }],
            ProposedDocument: movedDoc,
            ExpectedRevision: revBefore,
            Reason: 'move-nodes',
            ViewMode: 'suggest',
        });
        await new Promise((r) => setTimeout(r, 0));

        // Document, revision, CRDT, and ContentCommitted MUST NOT change in suggest mode
        expect(comp.CurrentRevisionHash).toBe(revBefore);
        expect(comp.ActiveDocument?.Nodes[0].Position).toEqual({ X: 80, Y: 60 });
        expect(commitSpy).not.toHaveBeenCalled();
        expect(committed).toHaveLength(0);
        // Pending structured suggestion WAS created and persisted
        expect(comp.Suggestions).toHaveLength(1);
        expect(comp.Suggestions[0].Status).toBe('Pending');
        expect(savedConfig).toContain('suggestions');

        fixture.destroy();
        ydoc.destroy();
    });

    it('appends colliding Mermaid pages cleanly with and without a live session and keeps panel open on commit failure (F-5)', async () => {
        const mermaid = ImportDiagram('flowchart TD\n  A[ICF Flight] --> B[Blind Jury]', {
            FileName: 'flow.mmd',
            Archive: CreateDiagramArchiveAdapter(),
        });

        // 1. Without a session
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const f1 = TestBed.createComponent(DiagramArtifactViewerComponent);
        const c1 = f1.componentInstance;
        c1.readonly = false;
        c1.artifactVersion = {
            ID: 'ver-imp-1',
            ArtifactID: 'art-imp-1',
            VersionNumber: 1,
            Name: 'Blank',
            Content: '',
        } as MJArtifactVersionEntity;
        f1.detectChanges();
        c1.ShowImportPanel = true;
        c1.OnImportConfirmed({ Document: mermaid.Document, Format: 'mermaid', Mode: 'append-page', Warnings: [], Losses: [], LossyAccepted: false });
        expect(c1.ShowImportPanel).toBe(false);
        expect(c1.ImportError).toBeNull();
        expect(c1.ActiveDocument?.Pages).toHaveLength(2);
        expect(c1.ActiveDocument?.Nodes).toHaveLength(2);
        f1.destroy();

        // 2. With a live session (both success and rejected CommitGesture keeping panel open with error)
        TestBed.resetTestingModule();
        let allowCommit = true;
        const ydoc = new Y.Doc();
        const mockSession = {
            ArtifactID: 'art-imp-2',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'local-only' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn((next: DiagramDocument) => (allowCommit ? PopulateDiagramCrdt(ydoc, next) : false)),
            Destroy: vi.fn(),
        };
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [{ provide: DocumentCollaborationService, useValue: { CreateSession: () => mockSession } }],
        });
        const f2 = TestBed.createComponent(DiagramArtifactViewerComponent);
        const c2 = f2.componentInstance;
        c2.readonly = false;
        c2.artifactVersion = {
            ID: 'ver-imp-2',
            ArtifactID: 'art-imp-2',
            VersionNumber: 1,
            Name: 'Blank Live',
            Content: '',
        } as MJArtifactVersionEntity;
        f2.detectChanges();
        c2.ShowImportPanel = true;
        c2.OnImportConfirmed({ Document: mermaid.Document, Format: 'mermaid', Mode: 'append-page', Warnings: [], Losses: [], LossyAccepted: false });
        expect(c2.ShowImportPanel).toBe(false);
        expect(c2.ActiveDocument?.Pages).toHaveLength(2);

        // When session rejects commit, panel stays open with error and ActiveDocument stays intact
        allowCommit = false;
        c2.ShowImportPanel = true;
        c2.OnImportConfirmed({ Document: mermaid.Document, Format: 'mermaid', Mode: 'append-page', Warnings: [], Losses: [], LossyAccepted: false });
        expect(c2.ShowImportPanel).toBe(true);
        expect(c2.ImportError).toBeTruthy();
        expect(c2.ActiveDocument?.Pages).toHaveLength(2);

        f2.destroy();
        ydoc.destroy();
    });

    it('wires ShareRequested (F-9), dark system export (F-12), out-of-order card guard (F-13), and presence publishing (F-14)', async () => {
        let resolveFirstCards!: (v: Record<string, { OwnerID: string; Title: string; Status: 'ready' }>) => void;
        let resolveSecondCards!: (v: Record<string, { OwnerID: string; Title: string; Status: 'ready' }>) => void;
        let callNum = 0;
        const cardServiceStub = {
            ResolveCards: vi.fn(() => {
                callNum++;
                return new Promise((resolve) => {
                    if (callNum === 1) resolveFirstCards = resolve as typeof resolveFirstCards;
                    else resolveSecondCards = resolve as typeof resolveSecondCards;
                });
            }),
            ClearCacheForProvider: vi.fn(),
        };

        const awarenessSetSpy = vi.fn();
        const collabs$ = new Subject<CollaboratorPresence[]>();
        const ydoc = new Y.Doc();
        const connectSpy = vi.fn(async () => undefined);
        const mockSession = {
            ArtifactID: 'art-wire-1',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: awarenessSetSpy },
            CanMutateDocument: true,
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'local-only' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: collabs$,
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn(() => true),
            Connect: connectSpy,
            Destroy: vi.fn(),
        };

        const createSessionSpy = vi.fn(() => mockSession);
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                { provide: DiagramCardService, useValue: cardServiceStub },
                {
                    provide: DocumentCollaborationService,
                    useValue: {
                        HasCollaborationBackend: () => true,
                        CreateSession: createSessionSpy,
                    },
                },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = { CurrentUser: { ID: 'u1', Name: 'Claire' } } as unknown as IMetadataProvider;
        comp.readonly = false;
        comp.CanShare = true;

        const docWithCard = createIcfDiagram();
        docWithCard.Nodes[0].Card = { Kind: 'SavedQuery', QueryID: 'q-1', Display: 'kpi' };
        comp.artifactVersion = {
            ID: 'ver-card-1',
            ArtifactID: 'art-wire-1',
            VersionNumber: 1,
            Name: 'V1',
            Content: ExportDiagramToJson(docWithCard, false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();
        expect(createSessionSpy).toHaveBeenCalledWith(
            'art-wire-1',
            expect.any(String),
            expect.any(Object),
            true,
            true,
            'diagram',
        );
        expect(connectSpy).toHaveBeenCalledTimes(1);

        // Trigger v2 before v1 card resolution finishes (F-13)
        comp.artifactVersion = {
            ID: 'ver-card-2',
            ArtifactID: 'art-wire-1',
            VersionNumber: 2,
            Name: 'V2',
            Content: ExportDiagramToJson(docWithCard, false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        resolveSecondCards({ 'node-intake': { OwnerID: 'node-intake', Title: 'V2 Fresh Card', Status: 'ready' } });
        await Promise.resolve();
        resolveFirstCards({ 'node-intake': { OwnerID: 'node-intake', Title: 'V1 Stale Card', Status: 'ready' } });
        await Promise.resolve();
        expect(comp.CardDisplays['node-intake']?.Title).toBe('V2 Fresh Card');

        // F-9: Share button renders and emits ShareRequested(artifactId)
        const shares: string[] = [];
        comp.ShareRequested.subscribe((id) => shares.push(id));
        const shareBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="studio-share-btn"]');
        expect(shareBtn).not.toBeNull();
        shareBtn!.click();
        expect(shares).toEqual(['art-wire-1']);

        // F-12: dark system theme flows into ExportToFormat('svg')
        comp.Appearance = 'system';
        document.documentElement.setAttribute('data-theme', 'light');
        const lightSvg = new TextDecoder().decode((await comp.ExportToFormat('svg')).Bytes);
        document.documentElement.setAttribute('data-theme', 'dark');
        const darkSvg = new TextDecoder().decode((await comp.ExportToFormat('svg')).Bytes);
        document.documentElement.removeAttribute('data-theme');
        expect(darkSvg).not.toBe(lightSvg);

        // F-14: Studio presence activity publishes to Awareness & incoming collaborators project to viewport
        comp.OnStudioPresenceActivity({ PageID: 'page-1', SelectedIDs: ['node-intake'], Cursor: { X: 120, Y: 90 } });
        expect(awarenessSetSpy).toHaveBeenCalledWith('diagramPreview', expect.objectContaining({ PageID: 'page-1', SelectedIDs: ['node-intake'] }));

        collabs$.next([
            {
                ClientID: ydoc.clientID,
                UserID: 'u1',
                Name: 'Claire Dubois',
                Color: '#0076B6',
                CanEdit: true,
                DiagramPreview: { PageID: 'page-1', SelectedIDs: ['node-intake'], Cursor: { X: 100, Y: 60 }, TimestampMs: Date.now() },
            },
            {
                ClientID: 77,
                UserID: 'u-peer',
                Name: 'Marc Laurent',
                Color: '#264FAF',
                CanEdit: true,
                DiagramPreview: { PageID: 'page-1', SelectedIDs: ['node-intake'], Cursor: { X: 140, Y: 80 }, TimestampMs: Date.now() },
            },
        ]);
        expect(comp.Collaborators).toHaveLength(1);
        expect(comp.Collaborators[0].Name).toBe('Marc Laurent');
        expect(comp.Collaborators[0].ViewportPoint).toBeDefined();

        fixture.destroy();
        ydoc.destroy();
    });
});
