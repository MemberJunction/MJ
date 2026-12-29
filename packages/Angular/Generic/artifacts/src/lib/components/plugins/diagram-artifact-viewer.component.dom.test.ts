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
import { ArtifactViewerPanelComponent } from '../artifact-viewer-panel.component';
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
import {
    DocumentCollaborationService,
    PROPOSE_ARTIFACT_SUGGESTION_MUTATION,
    REVIEW_ARTIFACT_SUGGESTION_MUTATION,
} from '../../services/document-collaboration.service';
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

    it('routes Suggest-mode proposals through REAL DocumentCollaborationService.ProposeArtifactSuggestion (only ExecuteGQL stubbed) and accepts via ReviewArtifactSuggestion (F-1, F-4)', async () => {
        const user = { ID: 'user-reviewer', Name: 'ICF Reviewer' } as UserInfo;
        const versionSaveSpy = vi.fn(async function (this: { IsSaved: boolean; LatestResult?: { CompleteMessage: string } }) {
            if (this.IsSaved) {
                this.LatestResult = { CompleteMessage: 'Permission denied: saved artifact versions are immutable; create a new version instead.' };
                return false;
            }
            return true;
        });

        const initialDoc = createIcfDiagram();
        const serverStore = new Map<string, StoredDiagramSuggestionRecord>();
        const gqlCalls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
        const executeGqlSpy = vi.fn(async (query: string, variables?: Record<string, unknown>) => {
            gqlCalls.push({ query, variables });
            if (query === PROPOSE_ARTIFACT_SUGGESTION_MUTATION) {
                const sid = String(variables?.['suggestionId'] || 'srv-sug-1');
                const stored: StoredDiagramSuggestionRecord = {
                    SuggestionID: sid,
                    Domain: 'diagram',
                    ArtifactID: String(variables?.['artifactId'] || ''),
                    Anchor: variables?.['anchorJson']
                        ? (JSON.parse(String(variables['anchorJson'])) as Record<string, unknown>)
                        : {},
                    OriginalSlice: String(variables?.['originalSlice'] || ''),
                    ProposedReplacement: String(variables?.['proposedReplacement'] || ''),
                    Rationale: String(variables?.['rationale'] || ''),
                    ExpectedRevisionHash:
                        typeof variables?.['expectedRevisionHash'] === 'string'
                            ? variables['expectedRevisionHash']
                            : undefined,
                    AuthorName: user.Name,
                    Status: 'Pending',
                };
                serverStore.set(sid, stored);
                return {
                    ProposeArtifactSuggestion: {
                        Success: true,
                        SuggestionID: sid,
                        VersionID: 'ver-sug-1',
                        VersionNumber: 1,
                    },
                };
            }
            if (query === REVIEW_ARTIFACT_SUGGESTION_MUTATION) {
                const sid = String(variables?.['suggestionId'] || '');
                const decision = String(variables?.['decision'] || 'reject') as 'accept' | 'reject';
                const existing = serverStore.get(sid);
                if (!existing) {
                    return { ReviewArtifactSuggestion: { Success: false, ErrorMessage: 'Suggestion not found' } };
                }
                const status = decision === 'accept' ? 'Accepted' : 'Rejected';
                serverStore.set(sid, { ...existing, Status: status });
                return {
                    ReviewArtifactSuggestion: {
                        Success: true,
                        Status: status,
                        VersionSaved: true,
                        VersionID: 'ver-sug-2',
                        VersionNumber: 2,
                    },
                };
            }
            return {};
        });

        // Provider with ONLY ExecuteGQL stubbed; real DocumentCollaborationService executes end-to-end!
        const provider = {
            CurrentUser: user,
            EntityByName: () => undefined,
            ExecuteGQL: executeGqlSpy,
            GetEntityObject: vi.fn(async () => ({
                IsSaved: true,
                Configuration: null as string | null,
                Load: vi.fn().mockResolvedValue(true),
                Save: versionSaveSpy,
            })),
        } as unknown as IMetadataProvider;

        const realCollabService = new DocumentCollaborationService();
        // Force local-only session creation (no real WebSocket connection in jsdom) while exercising real Propose/Review GraphQL methods
        vi.spyOn(realCollabService, 'HasCollaborationBackend').mockReturnValue(false);

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [{ provide: DocumentCollaborationService, useValue: realCollabService }],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = provider;
        comp.readonly = false;
        comp.artifactVersion = {
            ID: 'ver-sug-1',
            ArtifactID: 'art-sug-1',
            VersionNumber: 1,
            Name: 'Suggest Mode Real Service Test',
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

        // Immutability check: saved version entity Save() MUST NEVER be called by the client
        expect(versionSaveSpy).not.toHaveBeenCalled();
        expect(gqlCalls.filter((c) => c.query === PROPOSE_ARTIFACT_SUGGESTION_MUTATION)).toHaveLength(1);
        expect(comp.ReviewError).toBeNull();
        // Document, revision, and ContentCommitted MUST NOT change in suggest mode
        expect(comp.CurrentRevisionHash).toBe(revBefore);
        expect(comp.ActiveDocument?.Nodes[0].Position).toEqual({ X: 80, Y: 60 });
        expect(committed).toHaveLength(0);
        // Pending suggestion has readable before/after summary (F-5) and was sent through real GraphQL mutation
        expect(comp.Suggestions).toHaveLength(1);
        expect(comp.Suggestions[0].Status).toBe('Pending');
        expect(comp.Suggestions[0].OriginalSummary).toContain('(80, 60)');
        expect(comp.Suggestions[0].ProposedSummary).toContain('(260, 120)');
        expect(serverStore.size).toBe(1);

        // Now accept the server-stored suggestion through real ReviewArtifactSuggestion
        await comp.OnReviewAction({
            SuggestionID: comp.Suggestions[0].SuggestionID,
            Decision: 'accept',
            ExpectedTargetHash: revBefore,
        });
        expect(gqlCalls.filter((c) => c.query === REVIEW_ARTIFACT_SUGGESTION_MUTATION)).toHaveLength(1);
        expect(comp.ActiveDocument?.Nodes[0].Position).toEqual({ X: 260, Y: 120 });
        expect(comp.Suggestions[0].Status).toBe('Accepted');

        fixture.destroy();
        realCollabService.ngOnDestroy();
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

    it('preserves active page 2 and coalesces saves in a panel-hosted two-page edit loop (F-2, F-9)', async () => {
        const twoPageDoc: DiagramDocument = {
            ...createIcfDiagram(),
            Pages: [
                { ID: 'page-1', Name: 'Page 1', Order: 0 },
                { ID: 'page-2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'layer-1', PageID: 'page-1', Name: 'Base 1', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-2', PageID: 'page-2', Name: 'Base 2', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                ...createIcfDiagram().Nodes,
                {
                    ID: 'node-p2',
                    Kind: 'process',
                    Label: 'Page 2 Review',
                    Position: { X: 100, Y: 100 },
                    Size: { Width: 180, Height: 70 },
                    Ports: [],
                    PageID: 'page-2',
                    LayerID: 'layer-2',
                },
            ],
        };

        // 1. Live WebSocket session: edits commit to Yjs room without emitting ContentCommitted per gesture
        const ydoc = new Y.Doc();
        PopulateDiagramCrdt(ydoc, twoPageDoc);
        const versionSaved$ = new Subject<{ versionNumber: number }>();
        const wsSession = {
            ArtifactID: 'art-p2-live',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            HasCompletedInitialSync: true,
            LiveSyncUnavailable: false,
            Status: 'connected',
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'websocket' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            OnLiveSyncUnavailable$: new Subject<boolean>(),
            StatusChanged$: new Subject<string>(),
            VersionSaved$: versionSaved$,
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn((next: DiagramDocument) => PopulateDiagramCrdt(ydoc, next)),
            Connect: vi.fn(async () => undefined),
            Destroy: vi.fn(),
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                {
                    provide: DocumentCollaborationService,
                    useValue: { HasCollaborationBackend: () => true, CreateSession: () => wsSession },
                },
            ],
        });

        const liveFixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const liveComp = liveFixture.componentInstance;
        liveComp.readonly = false;
        liveComp.artifactVersion = {
            ID: 'ver-p2-1',
            ArtifactID: 'art-p2-live',
            VersionNumber: 1,
            Name: 'Two Page Live',
            Content: ExportDiagramToJson(twoPageDoc, false),
        } as MJArtifactVersionEntity;
        liveFixture.detectChanges();

        const liveCommits: string[] = [];
        liveComp.ContentCommitted.subscribe((c) => liveCommits.push(c));
        liveComp.OnActivePageChanged('page-2');

        liveComp.OnOperationsRequested({
            Operations: [{ Type: 'move_elements', NodePositions: { 'node-p2': { X: 140, Y: 100 } } }],
            ExpectedRevision: liveComp.CurrentRevisionHash,
            Reason: 'move-nodes',
        });
        liveComp.OnOperationsRequested({
            Operations: [{ Type: 'move_elements', NodePositions: { 'node-p2': { X: 180, Y: 100 } } }],
            ExpectedRevision: liveComp.CurrentRevisionHash,
            Reason: 'move-nodes',
        });

        expect(liveCommits).toHaveLength(0); // Live room persists; zero per-gesture version spam
        expect(liveComp.ActivePageID).toBe('page-2');
        expect(liveComp.ActiveDocument?.Nodes.find((n) => n.ID === 'node-p2')?.Position.X).toBe(180);

        // Appearance change commits Theme.Appearance through the normal edit path (F-9)
        liveComp.OnAppearanceChanged('dark');
        expect(liveComp.ActiveDocument?.Theme?.Appearance).toBe('dark');
        liveFixture.destroy();
        ydoc.destroy();

        // 2. Panel-hosted local-only mode: two rapid edits on page 2 coalesce into 1 saved version and keep page 2 + appearance
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const localFixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const localComp = localFixture.componentInstance;
        localComp.readonly = false;
        const initialVer = {
            ID: 'ver-local-1',
            ArtifactID: 'art-p2-local',
            VersionNumber: 1,
            Name: 'Two Page Local',
            Content: ExportDiagramToJson(twoPageDoc, false),
        } as MJArtifactVersionEntity;
        localComp.artifactVersion = initialVer;
        localFixture.detectChanges();

        // Host through real ArtifactViewerPanelComponent.OnPluginContentCommitted
        const savedVersions: Array<{ VersionNumber: number; Content: string }> = [];
        const panel = Object.create(ArtifactViewerPanelComponent.prototype) as ArtifactViewerPanelComponent;
        Reflect.set(panel, 'Artifact', { ID: 'art-p2-local', Name: 'Two Page Local', Type: 'Diagram' });
        Reflect.set(panel, 'CurrentUser', { ID: 'user-claire', Name: 'Claire Dubois' });
        Reflect.set(panel, 'canEdit', true);
        Reflect.set(panel, 'IsHistoricalVersion', false);
        Reflect.set(panel, 'AllVersions', [initialVer]);
        Reflect.set(panel, 'artifactVersionIds', [initialVer.ID]);
        Reflect.set(panel, 'artifactVersion', initialVer);
        Reflect.set(panel, 'fullVersionCache', new Map());
        Reflect.set(panel, 'activeScope', 'all');
        Reflect.set(panel, 'cdr', { detectChanges: vi.fn(), markForCheck: vi.fn() });
        Reflect.set(panel, 'notificationService', { CreateSimpleNotification: vi.fn() });
        Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [initialVer], visibleVersions: [initialVer] })));
        Reflect.set(panel, 'resolveCurrentThumbnailPolicy', vi.fn(() => ({ TypeEntity: null, AllTypes: [], Policy: { Enabled: false, Mode: 'Structural', MaskLiveDataBlocks: true } })));
        Reflect.set(panel, 'emitVersionSavedEvent', vi.fn());
        Reflect.set(panel, 'formatJSON', (s: string) => s);
        Reflect.set(panel, 'isCommittingPluginContent', false);
        Reflect.set(panel, 'pendingPluginCommits', []);
        const panelProvider = {
            GetEntityObject: vi.fn(async () => {
                const ver: Record<string, unknown> = {
                    ID: `ver-local-${savedVersions.length + 2}`,
                    VersionNumber: 0,
                    Content: '',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedVersions.push({ VersionNumber: Number(ver['VersionNumber']), Content: String(ver['Content']) });
                        return true;
                    }),
                };
                return ver;
            }),
        };
        Object.defineProperty(panel, 'ProviderToUse', { value: panelProvider, configurable: true });
        Reflect.set(panel, 'Provider', panelProvider);
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ ID: 'ver-max', VersionNumber: savedVersions.length + 1 }],
            })),
        } as unknown as RunView);

        try {
            const panelCommits: Promise<void>[] = [];
            localComp.ContentCommitted.subscribe((serialized) => {
                panelCommits.push(
                    panel.OnPluginContentCommitted(serialized).then(() => {
                        // Mirror panel passing the newly saved version back into the reused plugin component
                        const latest = Reflect.get(panel, 'artifactVersion') as MJArtifactVersionEntity;
                        localComp.artifactVersion = latest;
                    }),
                );
            });

            localComp.OnActivePageChanged('page-2');
            localComp.OnAppearanceChanged('dark');
            localComp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-p2': { X: 140, Y: 100 } } }],
                ExpectedRevision: localComp.CurrentRevisionHash,
                Reason: 'move-nodes',
            });
            localComp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-p2': { X: 220, Y: 100 } } }],
                ExpectedRevision: localComp.CurrentRevisionHash,
                Reason: 'move-nodes',
            });

            // Flush debounced save once: both page-2 edits + appearance coalesce into ONE new version
            localComp.FlushPendingLocalCommit();
            await Promise.all(panelCommits);
            await Promise.resolve();

            expect(savedVersions).toHaveLength(1);
            expect(savedVersions[0].VersionNumber).toBe(2);
            expect(localComp.ActivePageID).toBe('page-2');
            expect(localComp.Appearance).toBe('dark');
            expect(localComp.ActiveDocument?.Theme?.Appearance).toBe('dark');
            expect(localComp.ActiveDocument?.Nodes.find((n) => n.ID === 'node-p2')?.Position.X).toBe(220);
        } finally {
            rvSpy.mockRestore();
            localFixture.destroy();
        }
    });

    it('keeps Studio read-only with visible status while syncing, unavailable, or revoked without falling back to local edits (F-6)', async () => {
        const ydoc = new Y.Doc();
        const initialDoc = createIcfDiagram();
        PopulateDiagramCrdt(ydoc, initialDoc);
        const unavailable$ = new Subject<boolean>();
        const status$ = new Subject<string>();
        const contentChanged$ = new Subject<string>();
        const clearCacheSpy = vi.fn();

        const wsSession = {
            ArtifactID: 'art-sync-1',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: false,
            HasCompletedInitialSync: false,
            LiveSyncUnavailable: false,
            Status: 'connecting',
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'websocket' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: contentChanged$,
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            OnLiveSyncUnavailable$: unavailable$,
            StatusChanged$: status$,
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn((next: DiagramDocument) => PopulateDiagramCrdt(ydoc, next)),
            Connect: vi.fn(async () => undefined),
            Destroy: vi.fn(),
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                { provide: DiagramCardService, useValue: { ResolveCards: vi.fn(async () => ({})), ClearCacheForProvider: clearCacheSpy } },
                { provide: DocumentCollaborationService, useValue: { HasCollaborationBackend: () => true, CreateSession: () => wsSession } },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = { CurrentUser: { ID: 'u1', Name: 'Claire' } } as unknown as IMetadataProvider;
        comp.readonly = false;
        comp.artifactVersion = {
            ID: 'ver-sync-1',
            ArtifactID: 'art-sync-1',
            VersionNumber: 1,
            Name: 'Sync Guard Test',
            Content: ExportDiagramToJson(initialDoc, false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        const committed: string[] = [];
        comp.ContentCommitted.subscribe((c) => committed.push(c));

        // 1. Before initial sync completes: Studio is read-only with visible status banner; edits do NOT fall back to local stack
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.LiveSyncStatusBanner).toContain('Syncing');
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-collab-status-banner"]')).not.toBeNull();
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 200, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(false);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(80);
        expect(committed).toHaveLength(0);

        // 2. Initial sync completes -> editing unlocks
        wsSession.HasCompletedInitialSync = true;
        wsSession.CanMutateDocument = true;
        status$.next('connected');
        fixture.detectChanges();
        expect(comp.EffectiveReadOnly).toBe(false);
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 120, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(true);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(120);

        // 3. LiveSyncUnavailable -> read-only with banner, edits refused
        unavailable$.next(true);
        fixture.detectChanges();
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.LiveSyncStatusBanner).toContain('unavailable');
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 220, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(false);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(120);

        // 4. Revoke -> AccessRevoked=true, read-only banner, card cache cleared, import panel closed, edits refused
        unavailable$.next(false);
        wsSession.CanMutateDocument = false;
        comp.ShowImportPanel = true;
        status$.next('revoked');
        fixture.detectChanges();
        expect(comp.AccessRevoked).toBe(true);
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.ShowImportPanel).toBe(false);
        expect(clearCacheSpy).toHaveBeenCalled();
        expect(comp.LiveSyncStatusBanner).toContain('revoked');
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 260, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(false);

        fixture.destroy();
        ydoc.destroy();
    });

    it('does not save a duplicate client artifact version when VersionSaved$ arrives before ReviewArtifactSuggestion resolves (Cycle 4 F-2)', async () => {
        const baseDoc = createIcfDiagram();
        const acceptedDoc: DiagramDocument = {
            ...baseDoc,
            Nodes: baseDoc.Nodes.map((n) => (n.ID === 'node-intake' ? { ...n, Label: 'Server Compacted Intake' } : n)),
        };
        const acceptedJson = ExportDiagramToJson(acceptedDoc, false);
        const ops = BuildDiagramCrdtOpsFromDiff(baseDoc, acceptedDoc);
        const pendingSug: StoredDiagramSuggestionRecord = {
            SuggestionID: 'sug-live-race-1',
            Domain: 'diagram',
            Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'node-intake' },
            OriginalSlice: 'Evidence Intake',
            ProposedReplacement: JSON.stringify(ops),
            Operations: ops,
            Rationale: 'Server compaction race check',
            AuthorName: 'Claire Dubois',
            Status: 'Pending',
        };
        pendingSug.ExpectedRevisionHash = ComputeDiagramSuggestionTargetHash(baseDoc, pendingSug);

        const ydoc = new Y.Doc();
        PopulateDiagramCrdt(ydoc, baseDoc);
        const versionSaved$ = new Subject<{ versionId: string; versionNumber: number }>();
        let resolveReview!: (value: {
            HandledByServer: boolean;
            Success: boolean;
            Status: 'Accepted';
            VersionSaved: boolean;
            VersionID: string;
            VersionNumber: number;
        }) => void;
        const reviewSpy = vi.fn(
            () =>
                new Promise<{
                    HandledByServer: boolean;
                    Success: boolean;
                    Status: 'Accepted';
                    VersionSaved: boolean;
                    VersionID: string;
                    VersionNumber: number;
                }>((resolve) => {
                    resolveReview = resolve;
                }),
        );

        const wsSession = {
            ArtifactID: 'art-f2-race',
            YDoc: ydoc,
            Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
            CanMutateDocument: true,
            HasCompletedInitialSync: true,
            LiveSyncUnavailable: false,
            Status: 'connected',
            CanUndo: false,
            CanRedo: false,
            IsDestroyed: false,
            Transport: 'websocket' as const,
            RoomKind: 'diagram' as const,
            ContentChanged$: new Subject<string>(),
            CollaboratorsChanged$: new Subject<CollaboratorPresence[]>(),
            CanUndo$: new Subject<boolean>(),
            CanRedo$: new Subject<boolean>(),
            OnLiveSyncUnavailable$: new Subject<boolean>(),
            StatusChanged$: new Subject<string>(),
            VersionSaved$: versionSaved$,
            SuggestionsChanged$: new Subject<void>(),
            CommentsInvalidated$: new Subject<unknown>(),
            GetSharedSuggestionsRaw: () => new Map<string, string>(),
            SetCanEdit: vi.fn(),
            StopUndoCapture: vi.fn(),
            Undo: () => false,
            Redo: () => false,
            CommitDiagramDocument: vi.fn((next: DiagramDocument) => PopulateDiagramCrdt(ydoc, next)),
            Connect: vi.fn(async () => undefined),
            Destroy: vi.fn(),
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
            providers: [
                {
                    provide: DocumentCollaborationService,
                    useValue: {
                        HasCollaborationBackend: () => true,
                        CreateSession: () => wsSession,
                        ReviewArtifactSuggestion: reviewSpy,
                    },
                },
            ],
        });

        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.readonly = false;
        const v1 = {
            ID: 'ver-f2-1',
            ArtifactID: 'art-f2-race',
            VersionNumber: 1,
            Name: 'Live Race Diagram',
            Content: ExportDiagramToJson(baseDoc, false),
            Configuration: JSON.stringify({ suggestions: [pendingSug] }),
        } as MJArtifactVersionEntity;
        const v2FromServer = {
            ID: 'ver-f2-2',
            ArtifactID: 'art-f2-race',
            VersionNumber: 2,
            Name: 'Live Race Diagram',
            Content: acceptedJson,
            Configuration: JSON.stringify({ suggestions: [{ ...pendingSug, Status: 'Accepted' }] }),
        } as MJArtifactVersionEntity;
        comp.artifactVersion = v1;
        fixture.detectChanges();

        // Host through real ArtifactViewerPanelComponent.OnPluginContentCommitted
        const clientSavedVersions: Array<{ VersionNumber: number; Content: string }> = [];
        const panel = Object.create(ArtifactViewerPanelComponent.prototype) as ArtifactViewerPanelComponent;
        Reflect.set(panel, 'Artifact', { ID: 'art-f2-race', Name: 'Live Race Diagram', Type: 'Diagram' });
        Reflect.set(panel, 'CurrentUser', { ID: 'user-claire', Name: 'Claire Dubois' });
        Reflect.set(panel, 'canEdit', true);
        Reflect.set(panel, 'IsHistoricalVersion', false);
        Reflect.set(panel, 'AllVersions', [v1]);
        Reflect.set(panel, 'artifactVersionIds', [v1.ID]);
        Reflect.set(panel, 'artifactVersion', v1);
        Reflect.set(panel, 'fullVersionCache', new Map());
        Reflect.set(panel, 'activeScope', null);
        Reflect.set(panel, 'cdr', { detectChanges: vi.fn(), markForCheck: vi.fn() });
        Reflect.set(panel, 'notificationService', { CreateSimpleNotification: vi.fn() });
        Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [v2FromServer, v1], visibleVersions: [v2FromServer, v1] })));
        Reflect.set(panel, 'loadVersionContent', vi.fn(async (id: string) => (id === v2FromServer.ID ? v2FromServer : v1)));
        Reflect.set(panel, 'loadVersionAttributes', vi.fn(async () => undefined));
        Reflect.set(panel, 'resolveCurrentThumbnailPolicy', vi.fn(() => ({ TypeEntity: null, AllTypes: [], Policy: { Enabled: false, Mode: 'Structural', MaskLiveDataBlocks: true } })));
        Reflect.set(panel, 'emitVersionSavedEvent', vi.fn());
        Reflect.set(panel, 'formatJSON', (s: string) => s);
        Reflect.set(panel, 'isCommittingPluginContent', false);
        Reflect.set(panel, 'pendingPluginCommits', []);
        const panelProvider = {
            GetEntityObject: vi.fn(async () => {
                const ver: Record<string, unknown> = {
                    ID: `ver-client-${clientSavedVersions.length + 3}`,
                    VersionNumber: 0,
                    Content: '',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        clientSavedVersions.push({ VersionNumber: Number(ver['VersionNumber']), Content: String(ver['Content']) });
                        return true;
                    }),
                };
                return ver;
            }),
        };
        Object.defineProperty(panel, 'ProviderToUse', { value: panelProvider, configurable: true });
        Reflect.set(panel, 'Provider', panelProvider);
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [{ ID: v2FromServer.ID, VersionNumber: 2 }],
            })),
        } as unknown as RunView);

        try {
            let emitCount = 0;
            const panelCommits: Promise<void>[] = [];
            comp.ContentCommitted.subscribe((serialized) => {
                emitCount++;
                panelCommits.push(
                    panel.OnPluginContentCommitted(serialized).then(() => {
                        const latest = Reflect.get(panel, 'artifactVersion') as MJArtifactVersionEntity;
                        comp.artifactVersion = latest;
                    }),
                );
            });

            // 1. Start accept review; server compacts room and broadcasts VersionSaved$(2) BEFORE HTTP response returns
            const reviewPromise = comp.OnReviewAction({
                SuggestionID: 'sug-live-race-1',
                Decision: 'accept',
                ExpectedTargetHash: pendingSug.ExpectedRevisionHash,
            });
            PopulateDiagramCrdt(ydoc, acceptedDoc);
            versionSaved$.next({ versionId: v2FromServer.ID, versionNumber: 2 });
            await Promise.all(panelCommits);

            // 2. Now the ReviewArtifactSuggestion HTTP promise resolves with VersionNumber: 2
            resolveReview({
                HandledByServer: true,
                Success: true,
                Status: 'Accepted',
                VersionSaved: true,
                VersionID: v2FromServer.ID,
                VersionNumber: 2,
            });
            await reviewPromise;
            await Promise.all(panelCommits);

            // Must emit only ONCE and NEVER insert a duplicate client-side v3 row
            expect(emitCount).toBe(1);
            expect(clientSavedVersions).toHaveLength(0);
            expect(Reflect.get(panel, 'SelectedVersionNumber')).toBe(2);
            expect(comp.ActiveDocument?.Nodes[0].Label).toBe('Server Compacted Intake');
        } finally {
            rvSpy.mockRestore();
            fixture.destroy();
            ydoc.destroy();
        }
    });

    it('exports the active Page 2 to SVG and surfaces SVG_PAGE_OMITTED loss in the viewer banner (Cycle 4 F-3)', async () => {
        const twoPageDoc: DiagramDocument = {
            ...createIcfDiagram(),
            Pages: [
                { ID: 'page-1', Name: 'Intake Page', Order: 0 },
                { ID: 'page-2', Name: 'Jury Sign-Off Page', Order: 1 },
            ],
            Layers: [
                { ID: 'layer-1', PageID: 'page-1', Name: 'Base 1', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-2', PageID: 'page-2', Name: 'Base 2', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                ...createIcfDiagram().Nodes,
                {
                    ID: 'node-p2-jury',
                    Kind: 'process',
                    Label: 'Page 2 Blind Jury Sign-Off',
                    Position: { X: 120, Y: 100 },
                    Size: { Width: 220, Height: 72 },
                    Ports: [],
                    PageID: 'page-2',
                    LayerID: 'layer-2',
                },
            ],
        };

        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const comp = fixture.componentInstance;
        comp.IsHistoricalVersion = true;
        comp.artifactVersion = {
            ID: 'ver-svg-p2',
            ArtifactID: 'art-svg-p2',
            VersionNumber: 1,
            Name: 'Two Page SVG Test',
            Content: ExportDiagramToJson(twoPageDoc, false),
        } as MJArtifactVersionEntity;
        fixture.detectChanges();

        comp.OnActivePageChanged('page-2');
        const exported = await comp.ExportToFormat('svg');
        fixture.detectChanges();

        const svgText = new TextDecoder().decode(exported.Bytes);
        expect(svgText).toContain('Page 2 Blind Jury Sign-Off');
        expect(svgText).not.toContain('Evidence Intake');
        expect(exported.Losses.some((l) => l.Code === 'SVG_PAGE_OMITTED' && l.PageID === 'page-1')).toBe(true);
        expect(comp.ExportDiagnostics.some((d) => d.Severity === 'loss' && d.Code === 'SVG_PAGE_OMITTED')).toBe(true);

        const banner = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-export-diagnostics-banner"]');
        expect(banner).not.toBeNull();
        expect(banner!.textContent).toContain('SVG_PAGE_OMITTED');
        expect(banner!.textContent).toContain('Intake Page');

        // Dismiss clears banner
        const dismissBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="diagram-export-diagnostics-dismiss"]');
        dismissBtn?.click();
        fixture.detectChanges();
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-export-diagnostics-banner"]')).toBeNull();

        fixture.destroy();
    });

    it('flushes debounced local-only edits on destroy and artifact switch against the outgoing artifact with host still subscribed (Cycle 4 F-4)', async () => {
        const docA = createIcfDiagram();
        docA.ID = 'doc-a';
        docA.Title = 'Diagram A';
        const docB = createIcfDiagram();
        docB.ID = 'doc-b';
        docB.Title = 'Diagram B';
        docB.Nodes[0].Label = 'Diagram B Intake';

        // 1. Edit-then-destroy through real ArtifactTypePluginViewerComponent (verifies host subscription stays active during destroy)
        TestBed.configureTestingModule({
            declarations: [ArtifactTypePluginViewerComponent, DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const hostFixture = TestBed.createComponent(ArtifactTypePluginViewerComponent);
        const host = hostFixture.componentInstance;
        host.DriverClass = 'DiagramArtifactViewerPlugin';
        host.ArtifactTypeName = 'Diagram';
        host.readonly = false;
        host.IsHistoricalVersion = false;
        host.artifactVersion = {
            ID: 'ver-destroy-a1',
            ArtifactID: 'art-destroy-a',
            VersionNumber: 1,
            Name: 'Diagram A',
            Content: ExportDiagramToJson(docA, false),
        } as MJArtifactVersionEntity;
        hostFixture.detectChanges();
        await new Promise((r) => setTimeout(r, 0));
        hostFixture.detectChanges();

        const destroyCommits: string[] = [];
        host.ContentCommitted.subscribe((c) => destroyCommits.push(c));
        const pluginInstance = host.PluginInstance as DiagramArtifactViewerComponent;
        expect(pluginInstance).toBeInstanceOf(DiagramArtifactViewerComponent);

        // Make a local edit within the 600ms debounce, then immediately destroy WITHOUT waiting for the timer
        pluginInstance.OnOperationsRequested({
            Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 310, Y: 95 } } }],
            ExpectedRevision: pluginInstance.CurrentRevisionHash,
            Reason: 'move-nodes',
        });
        expect(destroyCommits).toHaveLength(0);
        hostFixture.destroy();

        expect(destroyCommits).toHaveLength(1);
        expect((JSON.parse(destroyCommits[0]) as DiagramDocument).Nodes[0].Position).toEqual({ X: 310, Y: 95 });

        // 2. Edit-then-switch: direct component switch commits against OUTGOING artifact A, not incoming artifact B
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            declarations: [DiagramArtifactViewerComponent],
            imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        });
        const switchFixture = TestBed.createComponent(DiagramArtifactViewerComponent);
        const switchComp = switchFixture.componentInstance;
        switchComp.readonly = false;
        const verA = {
            ID: 'ver-switch-a1',
            ArtifactID: 'art-switch-a',
            VersionNumber: 1,
            Name: 'Diagram A',
            Content: ExportDiagramToJson(docA, false),
        } as MJArtifactVersionEntity;
        const verB = {
            ID: 'ver-switch-b1',
            ArtifactID: 'art-switch-b',
            VersionNumber: 1,
            Name: 'Diagram B',
            Content: ExportDiagramToJson(docB, false),
        } as MJArtifactVersionEntity;
        switchComp.artifactVersion = verA;
        switchFixture.detectChanges();

        const switchCommits: Array<{ artifactId: string; content: string }> = [];
        switchComp.ContentCommitted.subscribe((content) => {
            switchCommits.push({ artifactId: switchComp.artifactVersion.ArtifactID, content });
        });

        switchComp.OnOperationsRequested({
            Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 420, Y: 145 } } }],
            ExpectedRevision: switchComp.CurrentRevisionHash,
            Reason: 'move-nodes',
        });
        expect(switchCommits).toHaveLength(0);

        // Immediately switch to Artifact B within 600ms debounce
        switchComp.artifactVersion = verB;
        switchFixture.detectChanges();

        expect(switchCommits).toHaveLength(1);
        expect(switchCommits[0].artifactId).toBe('art-switch-a');
        expect((JSON.parse(switchCommits[0].content) as DiagramDocument).ID).toBe('doc-a');
        expect((JSON.parse(switchCommits[0].content) as DiagramDocument).Nodes[0].Position).toEqual({ X: 420, Y: 145 });
        expect(switchComp.ActiveDocument?.ID).toBe('doc-b');

        // 3. Panel-hosted edit-then-switch commits to Artifact A in DB even after panel switches active Artifact to B
        const savedByArtifact: Array<{ artifactId: string; content: string }> = [];
        const panel = Object.create(ArtifactViewerPanelComponent.prototype) as ArtifactViewerPanelComponent;
        Reflect.set(panel, 'initialized', true);
        Reflect.set(panel, '_artifactId', 'art-switch-a');
        Reflect.set(panel, 'Artifact', { ID: 'art-switch-a', Name: 'Diagram A', Type: 'Diagram' });
        Reflect.set(panel, 'CurrentUser', { ID: 'user-claire', Name: 'Claire Dubois' });
        Reflect.set(panel, 'canEdit', true);
        Reflect.set(panel, 'IsHistoricalVersion', false);
        Reflect.set(panel, 'AllVersions', [verA]);
        Reflect.set(panel, 'artifactVersionIds', [verA.ID]);
        Reflect.set(panel, 'artifactVersion', verA);
        Reflect.set(panel, 'fullVersionCache', new Map());
        Reflect.set(panel, 'activeScope', null);
        Reflect.set(panel, 'cdr', { detectChanges: vi.fn(), markForCheck: vi.fn() });
        Reflect.set(panel, 'notificationService', { CreateSimpleNotification: vi.fn() });
        Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [verA], visibleVersions: [verA] })));
        Reflect.set(panel, 'resolveCurrentThumbnailPolicy', vi.fn(() => ({ TypeEntity: null, AllTypes: [], Policy: { Enabled: false, Mode: 'Structural', MaskLiveDataBlocks: true } })));
        Reflect.set(panel, 'emitVersionSavedEvent', vi.fn());
        Reflect.set(panel, 'formatJSON', (s: string) => s);
        Reflect.set(panel, 'isCommittingPluginContent', false);
        Reflect.set(panel, 'pendingPluginCommits', []);
        const panelProvider = {
            GetEntityObject: vi.fn(async () => {
                const ver: Record<string, unknown> = {
                    ID: 'ver-saved-a2',
                    ArtifactID: '',
                    VersionNumber: 0,
                    Content: '',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedByArtifact.push({ artifactId: String(ver['ArtifactID']), content: String(ver['Content']) });
                        return true;
                    }),
                };
                return ver;
            }),
        };
        Object.defineProperty(panel, 'ProviderToUse', { value: panelProvider, configurable: true });
        Reflect.set(panel, 'Provider', panelProvider);
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async () => ({ Success: true, Results: [{ ID: verA.ID, VersionNumber: 1 }] })),
        } as unknown as RunView);

        try {
            // Re-open A on switchComp, connect to panel, edit A, then flush while panel immediately transitions to B
            switchComp.artifactVersion = verA;
            switchFixture.detectChanges();
            let pendingPanelCommit: Promise<void> | null = null;
            const panelSub = switchComp.ContentCommitted.subscribe((serialized) => {
                pendingPanelCommit = panel.OnPluginContentCommitted(serialized);
            });
            Reflect.set(panel, 'PluginViewer', {
                FlushActivePluginPendingCommit: () => switchComp.FlushPendingLocalCommit(),
            });
            Reflect.set(panel, 'scheduleInputSync', vi.fn());

            switchComp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 515, Y: 185 } } }],
                ExpectedRevision: switchComp.CurrentRevisionHash,
                Reason: 'move-nodes',
            });
            // Trigger panel switch to Artifact B and immediately swap panel.Artifact to B before async save completes
            panel.artifactId = 'art-switch-b';
            Reflect.set(panel, 'Artifact', { ID: 'art-switch-b', Name: 'Diagram B', Type: 'Diagram' });
            Reflect.set(panel, 'artifactVersion', verB);
            await pendingPanelCommit;
            panelSub.unsubscribe();

            expect(savedByArtifact).toHaveLength(1);
            expect(savedByArtifact[0].artifactId).toBe('art-switch-a');
            expect((JSON.parse(savedByArtifact[0].content) as DiagramDocument).Nodes[0].Position).toEqual({ X: 515, Y: 185 });
            // Artifact B's UI state on the panel MUST NOT be overwritten by Artifact A's completed save
            expect((Reflect.get(panel, 'artifactVersion') as MJArtifactVersionEntity).ID).toBe('ver-switch-b1');
        } finally {
            rvSpy.mockRestore();
            switchFixture.destroy();
        }
    });
});
