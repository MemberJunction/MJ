import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { Subject } from 'rxjs';
import * as Y from 'yjs';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { UserInfoEngine, type MJArtifactTypeEntity, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
    BuildBindingKey,
    BuildDiagramScene,
    ComputeDiagramRevision,
    ComputeErdFieldSignatureHash,
    ComputeErdRefreshHashes,
    CreateBoundRecordHandleId,
    DIAGRAM_SCHEMA_VERSION,
    ExportDiagramToJson,
    ResolveDiagramExportTheme,
    type DiagramDocument,
} from '@memberjunction/diagram-core';
import { ImportDiagram } from '@memberjunction/diagram-core/formats';
import { ApplyDiagramOperationsToCrdt, CreateDiagramArchiveAdapter, PopulateDiagramCrdt, type CollaboratorPresence } from '@memberjunction/artifacts-core';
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
import {
    AfterAddSchemaEntitiesEventArgs,
    AfterApplySchemaRefreshEventArgs,
    DiagramStudioOperationEventArgs,
} from '@memberjunction/ng-diagram-studio';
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
        Reflect.set(panel, 'isSavingPluginContent', false);
        Reflect.set(panel, 'pluginContentSavePromise', null);
        Reflect.set(panel, 'pendingPluginContentSaves', []);
        Reflect.set(panel, 'applyVersionScope', vi.fn());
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

            // Astra H3 regression: if a concurrent version with different content exists in DB, panel surfaces conflict instead of silently discarding
            const conflictingV3 = {
                ID: 'ver-conflict-3',
                ArtifactID: 'art-p2-local',
                VersionNumber: 3,
                Name: 'Concurrent Remote Edit',
                Content: ExportDiagramToJson({ ...twoPageDoc, Title: 'Different Remote Title' }, false),
            } as MJArtifactVersionEntity;
            Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [conflictingV3, initialVer], visibleVersions: [conflictingV3, initialVer] })));
            Reflect.set(panel, 'loadVersionContent', vi.fn(async () => conflictingV3));
            const savedCountBeforeConflict = savedVersions.length;
            await panel.OnPluginContentCommitted(ExportDiagramToJson(twoPageDoc, false));
            expect(panel.VersionConflictMessage).toBeTruthy();
            expect(savedVersions).toHaveLength(savedCountBeforeConflict);

            // Astra Round 2 H3 regression: failed version discovery (empty allVersions when DB max is v3, or discoveryFailed=true) aborts save instead of writing v4
            rvSpy.mockReturnValue({
                RunView: vi.fn(async () => ({
                    Success: true,
                    Results: [{ ID: conflictingV3.ID, VersionNumber: 3 }],
                })),
            } as unknown as RunView);
            Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [], visibleVersions: [] })));
            await panel.OnPluginContentCommitted(ExportDiagramToJson(twoPageDoc, false));
            expect(savedVersions).toHaveLength(savedCountBeforeConflict);
            Reflect.set(panel, 'loadScopedVersionSnapshot', vi.fn(async () => ({ allVersions: [], visibleVersions: [], discoveryFailed: true, discoveryError: 'Simulated DB timeout' })));
            await panel.OnPluginContentCommitted(ExportDiagramToJson(twoPageDoc, false));
            expect(savedVersions).toHaveLength(savedCountBeforeConflict);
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

        // 3a. Solo LiveSyncUnavailable (no remote collaborators) -> gracefully degrades to local editable + solo status pill + palette open (Smoke Fix #4 + Astra H1 & H2)
        unavailable$.next(true);
        fixture.detectChanges();
        expect(comp.IsSoloLocalFallback).toBe(true);
        expect(comp.IsMultiUserConflictPause).toBe(false);
        expect(comp.EffectiveReadOnly).toBe(false);
        expect(comp.LiveSyncStatusBanner).toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-collab-status-banner"]')).toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-solo-status-pill"]')).not.toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="diagram-stencil-palette"]')).not.toBeNull();

        // Astra H1 regression: consecutive stencil clicks in solo mode rebuild StudioDocument projection & keep both nodes
        const stencil = (fixture.nativeElement as HTMLElement).querySelector('[data-stencil-kind="process"]') as HTMLButtonElement;
        const initialCount = comp.ActiveDocument!.Nodes.length;
        stencil.click();
        fixture.detectChanges();
        stencil.click();
        fixture.detectChanges();
        expect(comp.StudioDocument!.Nodes).toHaveLength(initialCount + 2);
        expect(comp.ActiveDocument!.Nodes).toHaveLength(initialCount + 2);

        // Local move + Astra Round 2 M1 regression: stale ExpectedRevision MUST be rejected and never overwrite newer position
        const staleRevBeforeMove = comp.CurrentRevisionHash;
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 160, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(true);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(160);
        // Astra Round 2 M1 + Round 3 M7 regression: stale ExpectedRevision MUST be rejected for BOTH standard ops and controlled Operation events
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 90, Y: 60 } } }],
                ExpectedRevision: staleRevBeforeMove,
                Reason: 'stale-move',
            }),
        ).toBe(false);
        expect(
            comp.OnOperationsRequested({
                Operations: [],
                ExpectedRevision: staleRevBeforeMove,
                Reason: 'stale-live-record',
                Operation: {
                    Kind: 'InsertLiveEntityRecord',
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                    NodeID: 'stale-live-node',
                    Position: { X: 100, Y: 100 },
                    Label: 'Stale Card',
                },
            } as unknown as Parameters<typeof comp.OnOperationsRequested>[0]),
        ).toBe(false);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(160);

        // Astra Round 2 H2 repro A + Round 3 H5 regression: peer adds 'remote-add' while disconnected; reconnecting & moving preserves BOTH solo nodes AND peer's 'remote-add' (5 nodes total!)
        const peerNode = { ...initialDoc.Nodes[0], ID: 'remote-add', Label: 'Peer Added Node' };
        PopulateDiagramCrdt(ydoc, {
            ...initialDoc,
            Nodes: [...initialDoc.Nodes, peerNode],
        });
        wsSession.CommitDiagramDocument.mockImplementation(
            (next: DiagramDocument, baseline?: DiagramDocument | null) =>
                PopulateDiagramCrdt(ydoc, next, {
                    BaselineDocument: baseline,
                    PreserveConcurrentAdditions: true,
                }),
        );
        unavailable$.next(false);
        contentChanged$.next(ExportDiagramToJson(initialDoc, false));
        expect(comp.ActiveDocument?.Nodes).toHaveLength(initialCount + 2);
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 170, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'post-reconnect-move',
            }),
        ).toBe(true);
        expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('remote-add');
        expect(comp.ActiveDocument?.Nodes).toHaveLength(initialCount + 3);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(170);

        // Astra Round 2 H2 repro B + Round 3 M8 regression: solo move -> flush -> stale ContentChanged$ keeps X=160, while a genuinely newer live Y.Doc remote edit updates title immediately
        unavailable$.next(true);
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 160, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'solo-move-before-flush',
            }),
        ).toBe(true);
        unavailable$.next(false);
        comp.FlushPendingLocalCommit();
        contentChanged$.next(ExportDiagramToJson(initialDoc, false));
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(160);
        expect(committed.length).toBeGreaterThan(0);

        const remoteRenamedDoc: DiagramDocument = {
            ...comp.ActiveDocument!,
            Title: 'Remote Peer Updated Title',
        };
        PopulateDiagramCrdt(ydoc, remoteRenamedDoc);
        contentChanged$.next(ExportDiagramToJson(remoteRenamedDoc, false));
        expect(comp.ActiveDocument?.Title).toBe('Remote Peer Updated Title');

        // Astra M1 regression: toggling readonly true -> false via ngOnChanges re-enables session editability cleanly
        comp.readonly = true;
        comp.ngOnChanges({ readonly: { currentValue: true, previousValue: false, firstChange: false, isFirstChange: () => false } });
        expect(comp.EffectiveReadOnly).toBe(true);
        comp.readonly = false;
        comp.ngOnChanges({ readonly: { currentValue: false, previousValue: true, firstChange: false, isFirstChange: () => false } });
        expect(wsSession.SetCanEdit).toHaveBeenLastCalledWith(true);

        // 3b. Active multi-user room drops LiveSyncUnavailable OR ordinary WebSocket disconnect ('local') -> conflict pause (Astra H4)
        wsSession.CollaboratorsChanged$.next([
            {
                ClientID: ydoc.clientID + 99,
                UserID: 'u2',
                Name: 'Henri Moreau',
                Color: '#2563eb',
                CanEdit: true,
            },
        ]);
        status$.next('local');
        fixture.detectChanges();
        expect(comp.IsMultiUserConflictPause).toBe(true);
        expect(comp.EffectiveReadOnly).toBe(true);
        expect(comp.LiveSyncStatusBanner).toContain('unavailable');
        expect(
            comp.OnOperationsRequested({
                Operations: [{ Type: 'move_elements', NodePositions: { 'node-intake': { X: 220, Y: 60 } } }],
                ExpectedRevision: comp.CurrentRevisionHash,
                Reason: 'move-nodes',
            }),
        ).toBe(false);
        expect(comp.ActiveDocument?.Nodes[0].Position.X).toBe(160);

        // Astra Round 3 H6 regression: same-artifact refresh during multi-user disconnect MUST NOT call SetCanEdit(false) or permanently latch conflict pause
        wsSession.SetCanEdit.mockClear();
        comp.artifactVersion = Object.assign(Object.create(comp.artifactVersion), {
            ID: 'v2-refresh-during-disconnect',
            VersionNumber: 2,
        });
        await Promise.resolve();
        expect(wsSession.SetCanEdit).not.toHaveBeenCalledWith(false);

        // Astra Round 2 H4 regression: WebSocket open ('connecting' -> 'connected') BEFORE sync-step-2 completes MUST keep conflict pause latched!
        status$.next('connecting');
        status$.next('connected');
        fixture.detectChanges();
        expect(comp.IsMultiUserConflictPause).toBe(true);
        expect(comp.EffectiveReadOnly).toBe(true);

        // Once current-connection resync completes, conflict pause releases cleanly and departed collaborator restores solo eligibility (Astra M3)
        (wsSession as { IsCurrentConnectionSynced?: boolean }).IsCurrentConnectionSynced = true;
        status$.next('connected');
        wsSession.CollaboratorsChanged$.next([]);
        fixture.detectChanges();
        expect(comp.IsMultiUserConflictPause).toBe(false);
        expect(comp.EffectiveReadOnly).toBe(false);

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
        Reflect.set(panel, 'isSavingPluginContent', false);
        Reflect.set(panel, 'pluginContentSavePromise', null);
        Reflect.set(panel, 'pendingPluginContentSaves', []);
        Reflect.set(panel, 'applyVersionScope', vi.fn());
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
            // Wire PluginViewer so panel detects server-saved VersionSaved$ sync (Astra Round 2 M2)
            Reflect.set(panel, 'PluginViewer', { pluginInstance: comp });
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

            // 1. Start accept review; server compacts room as v2, and a post-compaction live edit lands in YDoc
            // before VersionSaved$(2) arrives — panel MUST adopt v2 cleanly with ZERO false conflict (Astra M2)
            const reviewPromise = comp.OnReviewAction({
                SuggestionID: 'sug-live-race-1',
                Decision: 'accept',
                ExpectedTargetHash: pendingSug.ExpectedRevisionHash,
            });
            const postCompactionLiveDoc: DiagramDocument = {
                ...acceptedDoc,
                Nodes: acceptedDoc.Nodes.map((n) => (n.ID === 'node-intake' ? { ...n, Position: { X: 145, Y: 60 } } : n)),
            };
            PopulateDiagramCrdt(ydoc, postCompactionLiveDoc);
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

            // Must emit only ONCE, NEVER surface a false conflict, and NEVER insert a duplicate client-side v3 row
            expect(emitCount).toBe(1);
            expect(panel.VersionConflictMessage).toBeNull();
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
        Reflect.set(panel, 'isSavingPluginContent', false);
        Reflect.set(panel, 'pluginContentSavePromise', null);
        Reflect.set(panel, 'pendingPluginContentSaves', []);
        Reflect.set(panel, 'applyVersionScope', vi.fn());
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

// Editable Custom ERD & Live Data-Bound Diagram Viewer Tests (#8457)
function makeMockArtifactVersion(doc: DiagramDocument): MJArtifactVersionEntity {
  return {
    ID: 'ver-11111111-1111-1111-1111-111111111111',
    ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
    VersionNumber: 1,
    Name: doc.Title,
    Content: JSON.stringify(doc),
  } as unknown as MJArtifactVersionEntity;
}

describe('DiagramArtifactViewerComponent (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(false);
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders an Editable ERD artifact, detects schema drift, and exposes PNG/SVG/Draw.io/Mermaid/JSON exports', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    const baselineFields = [
      { FieldID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
      { FieldID: 'f-name', Name: 'DisplayName', Type: 'nvarchar(150)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    const erdDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'erd-icf-core',
      Title: 'ICF Core Domain ERD',
      Preset: 'erd',
      Direction: 'horizontal',
      Pages: [{ ID: 'page_1', Name: 'Core', Order: 0 }],
      Layers: [{ ID: 'layer_main', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [],
      Annotations: [],
      Edges: [],
      Nodes: [
        {
          ID: 'n-members',
          Kind: 'table',
          Label: 'ICF: Members',
          Subtitle: 'icf',
          PageID: 'page_1',
          LayerID: 'layer_main',
          Position: { X: 40, Y: 40 },
          Size: { Width: 260, Height: 180 },
          Ports: [],
          ErdBinding: {
            EntityID: '11111111-1111-1111-1111-111111111111',
            EntityName: 'ICF: Members',
            SchemaName: 'icf',
            CapturedAt: '2026-12-29T00:00:00Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(baselineFields),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID', 'DisplayName'],
            FieldOverrides: {},
            Fields: baselineFields,
          },
        },
      ],
    };

    const liveFields = [
      ...baselineFields,
      { FieldID: 'f-tier', Name: 'TierCode', Type: 'nvarchar(40)', Ordinal: 3, Nullable: true, PrimaryKey: false },
    ];
    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Claire' },
      Entities: [],
      ExecuteGQL: vi.fn().mockResolvedValue({
        ResolveDiagramErdMetadata: {
          Success: true,
          SnapshotJson: JSON.stringify({
            ComparableEntityIDs: ['11111111-1111-1111-1111-111111111111'],
            Entities: [
              {
                EntityID: '11111111-1111-1111-1111-111111111111',
                EntityName: 'ICF: Members',
                SchemaName: 'icf',
                CapturedAt: '2026-12-29T01:00:00Z',
                FieldSignatureHash: ComputeErdFieldSignatureHash(liveFields),
                Fields: liveFields,
              },
            ],
            ForeignKeys: [],
          }),
        },
      }),
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(erdDoc),
        Provider: mockProvider,
        readonly: false,
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    expect(comp.ParseError).toBeNull();
    expect(comp.hasDisplayContent).toBe(true);
    expect(comp.SchemaDrift?.Columns.length).toBe(1);

    const exportKeys = comp.GetExportOptions().map((o) => o.Key);
    expect(exportKeys).toEqual(['png', 'svg', 'pdf', 'vsdx', 'lucid', 'drawio', 'mermaid', 'json']);
  });

  it('H2/H6 regression: blocks locked-layer adds, avoids cross-page FKs, rejects stale revision refresh, and supports atomic host Undo', async () => {
    const P1 = 'page_1';
    const P2 = 'page_2';
    const ORG_ID = '11111111-1111-4111-8111-111111111111';
    const PEOPLE_ID = '22222222-2222-4222-8222-222222222222';
    const orgFields = [{ FieldID: 'o-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true }];
    const peopleFields = [
      { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
      { FieldID: 'p-org', Name: 'OrgID', Type: 'uniqueidentifier', Ordinal: 2, Nullable: true, PrimaryKey: false },
    ];
    const erdDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'erd-h2-h6',
      Title: 'Multi-Page ERD',
      Preset: 'erd',
      Direction: 'horizontal',
      Pages: [
        { ID: P1, Name: 'Page 1', Order: 0 },
        { ID: P2, Name: 'Page 2', Order: 1 },
      ],
      Layers: [
        { ID: 'layer_p1_locked', PageID: P1, Name: 'Locked P1', Order: 0, Visible: true, Locked: true },
        { ID: 'layer_p2', PageID: P2, Name: 'P2 Main', Order: 0, Visible: true, Locked: false },
      ],
      Groups: [],
      Annotations: [],
      Edges: [],
      Nodes: [
        {
          ID: 'node_org_p2',
          Kind: 'table',
          Label: 'Organizations',
          Subtitle: 'dbo',
          PageID: P2,
          LayerID: 'layer_p2',
          Position: { X: 40, Y: 40 },
          Size: { Width: 240, Height: 140 },
          Ports: [],
          ErdBinding: {
            EntityID: ORG_ID,
            EntityName: 'Organizations',
            SchemaName: 'dbo',
            CapturedAt: '2026-12-29T00:00:00Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(orgFields),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID'],
            FieldOverrides: {},
            Fields: orgFields,
          },
        },
      ],
    };

    const snapshot = {
      ComparableEntityIDs: [ORG_ID, PEOPLE_ID],
      Entities: [
        { EntityID: ORG_ID, EntityName: 'Organizations', SchemaName: 'dbo', CapturedAt: '2026-12-29T01:00:00Z', FieldSignatureHash: ComputeErdFieldSignatureHash(orgFields), Fields: orgFields },
        { EntityID: PEOPLE_ID, EntityName: 'People', SchemaName: 'dbo', CapturedAt: '2026-12-29T01:00:00Z', FieldSignatureHash: ComputeErdFieldSignatureHash(peopleFields), Fields: peopleFields },
      ],
      ForeignKeys: [
        {
          RelationshipID: 'fk_people_org',
          Name: 'OrgID',
          ChildEntityID: PEOPLE_ID,
          ParentEntityID: ORG_ID,
          Pairs: [{ ChildFieldID: 'p-org', ParentFieldID: 'o-id' }],
          Optional: true,
          Unique: false,
        },
      ],
    };

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(erdDoc),
        Provider: { CurrentUser: { ID: 'u-1', Name: 'Claire' }, Entities: [] } as unknown as IMetadataProvider,
        readonly: false,
      },
    });
    const comp = fixture.componentInstance;
    comp.LiveMetadataSnapshot = snapshot;

    // H2a: Locked layer refuses addition cleanly
    comp.OnAfterAddSchemaEntities(new AfterAddSchemaEntitiesEventArgs(P1, [PEOPLE_ID]));
    expect(comp.StatusError).toContain('locked');
    expect(comp.PersistedDocument.Nodes).toHaveLength(1);

    // H2b: Unlock P1 and add People -> MUST NOT create cross-page FK edge targeting node_org_p2!
    comp.PersistedDocument.Layers![0]!.Locked = false;
    comp.OnAfterAddSchemaEntities(new AfterAddSchemaEntitiesEventArgs(P1, [PEOPLE_ID]));
    expect(comp.StatusError).toBeNull();
    expect(comp.PersistedDocument.Nodes).toHaveLength(2);
    expect(comp.PersistedDocument.Edges).toHaveLength(0); // zero cross-page edges!

    // H6: Stale revision rejected visibly; valid revision succeeds and host Undo restores original state
    const addedFields = [...peopleFields, { FieldID: 'p-email', Name: 'Email', Type: 'nvarchar(100)', Ordinal: 3, Nullable: true, PrimaryKey: false }];
    const driftedSnap = {
      ...snapshot,
      Entities: [
        snapshot.Entities[0]!,
        { ...snapshot.Entities[1]!, Fields: addedFields, FieldSignatureHash: ComputeErdFieldSignatureHash(addedFields) },
      ],
    };
    comp.LiveMetadataSnapshot = driftedSnap;
    const hashes = ComputeErdRefreshHashes(comp.PersistedDocument, P1, driftedSnap, [PEOPLE_ID])!;

    comp.OnAfterApplySchemaRefresh(
      new AfterApplySchemaRefreshEventArgs({
        Kind: 'ApplyErdSchemaRefresh',
        BaseRevision: 'stale-v0',
        PageID: P1,
        EntityIDs: [PEOPLE_ID],
        ExpectedBaselineHash: hashes.ExpectedBaselineHash,
        ExpectedMetadataHash: hashes.ExpectedMetadataHash,
      }),
    );
    expect(comp.StatusError).toContain('Stale diagram revision');

    const beforeRefreshNodes = JSON.stringify(comp.PersistedDocument.Nodes);
    comp.OnAfterApplySchemaRefresh(
      new AfterApplySchemaRefreshEventArgs({
        Kind: 'ApplyErdSchemaRefresh',
        BaseRevision: comp.BaseRevision,
        PageID: P1,
        EntityIDs: [PEOPLE_ID],
        ExpectedBaselineHash: hashes.ExpectedBaselineHash,
        ExpectedMetadataHash: hashes.ExpectedMetadataHash,
      }),
    );
    expect(comp.StatusError).toBeNull();
    expect(comp.PersistedDocument.Nodes.find((n) => n.ErdBinding?.EntityID === PEOPLE_ID)?.ErdBinding?.Fields).toHaveLength(3);
    expect(comp.CanHostUndo).toBe(true);

    // H6 self-save preserves CanHostUndo when parent assigns back newly saved version with same ArtifactID & committed content!
    const committedContent = JSON.stringify(comp.PersistedDocument, null, 2);
    comp.artifactVersion = {
      ID: 'ver-22222222-2222-2222-2222-222222222222',
      ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
      VersionNumber: 2,
      Name: comp.PersistedDocument.Title,
      Content: committedContent,
    } as unknown as MJArtifactVersionEntity;
    expect(comp.CanHostUndo).toBe(true);

    comp.OnHostUndoRequested();
    expect(JSON.stringify(comp.PersistedDocument.Nodes)).toBe(beforeRefreshNodes);
  });

  it('H8/H9/H10/H12/H14 regression: preserves hidden annotations on edits, pins scoped group B without blanking live cards, excludes parked annotations, inserts live bindings, and renders frozen scene envelopes', async () => {
    const recKey = BuildBindingKey('MJ_BizApps_Common: People', '11111111-1111-4111-8111-111111111111');
    const goneKey = BuildBindingKey('MJ_BizApps_Common: People', '99999999-9999-4999-8999-999999999999');
    const liveDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'live-h8-h14',
      Title: 'Dual Group Live Org',
      Direction: 'vertical',
      Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
      Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [
        {
          ID: 'grp_a',
          Kind: 'group',
          Label: 'Group A',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 20, Y: 20 },
          Size: { Width: 320, Height: 260 },
          Binding: {
            Kind: 'DynamicDataGroup',
            Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
            RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
            LayoutMode: 'org-tree',
            TemplateSpec: { TitleField: 'DisplayName' },
            RefreshMode: { Kind: 'on-open' },
          },
        },
        {
          ID: 'grp_b',
          Kind: 'group',
          Label: 'Group B',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 400, Y: 20 },
          Size: { Width: 320, Height: 260 },
          Binding: {
            Kind: 'DynamicDataGroup',
            Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
            RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
            LayoutMode: 'org-tree',
            TemplateSpec: { TitleField: 'DisplayName' },
            RefreshMode: { Kind: 'on-open' },
          },
        },
      ],
      Nodes: [
        {
          ID: 'static_box',
          Kind: 'process',
          Label: 'Static',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 800, Y: 20 },
          Size: { Width: 160, Height: 70 },
          Ports: [],
        },
      ],
      Edges: [],
      Annotations: [
        {
          ID: 'ann_visible',
          Kind: 'sticky',
          Text: 'Keep me safe',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 800, Y: 140 },
          Size: { Width: 180, Height: 80 },
        },
        {
          ID: 'ann_parked',
          Kind: 'sticky',
          Text: 'Orphaned',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 20, Y: 320 },
          Size: { Width: 180, Height: 80 },
          Anchor: { Kind: 'bound-record', PageID: 'page_1', OwnerID: 'grp_a', BindingKey: goneKey },
        },
      ],
    };

    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Claire' },
      Entities: [],
      ExecuteGQL: vi.fn().mockResolvedValue({
        ResolveDiagramLiveBinding: {
          Success: true,
          Status: 'ok',
          FrameJson: JSON.stringify({
            Status: 'ok',
            FlsGuardActive: true,
            ResolvedAt: '2026-12-29T12:00:00Z',
            Members: [
              {
                Key: recKey,
                Cells: { TitleField: { Kind: 'value', Text: 'Elena Rodriguez' } },
                Order: 0,
                Size: { Width: 252, Height: 158 },
              },
            ],
          }),
        },
      }),
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(liveDoc),
        Provider: mockProvider,
        readonly: false,
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    const comp = fixture.componentInstance;

    // H10: Both groups rendered (2 live records) AND ann_parked is in ParkedDecorationIDs but NOT in RenderDocument.Annotations!
    expect(comp.LiveRecordCount).toBe(2);
    expect(comp.ParkedDecorationIDs).toContain('ann_parked');
    expect(comp.RenderDocument.Annotations?.some((a) => a.ID === 'ann_parked')).toBe(false);

    // H8: Hide annotations, move static_box -> PersistedDocument keeps BOTH annotations!
    comp.OnVisibilityChanged({ ShowZones: true, ShowManualLinks: true, ShowAnnotations: false });
    expect(comp.RenderDocument.Annotations).toHaveLength(0);
    const edited = JSON.parse(JSON.stringify(comp.RenderDocument)) as DiagramDocument;
    edited.Nodes.find((n) => n.ID === 'static_box')!.Position = { X: 860, Y: 40 };
    comp.OnStudioDocumentChanged(edited);
    expect(comp.PersistedDocument.Annotations).toHaveLength(2);
    expect(comp.PersistedDocument.Nodes.find((n) => n.ID === 'static_box')?.Position).toEqual({ X: 860, Y: 40 });

    // H9: Pin strictly Group B's occurrence -> creates handle for grp_b (NOT grp_a) AND LiveRecordCount stays 2 (never blanks!)
    comp.OnTogglePin({ PageID: 'page_1', OwnerID: 'grp_b', BindingKey: recKey });
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === CreateBoundRecordHandleId('page_1', 'grp_b', recKey))).toBe(true);
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === CreateBoundRecordHandleId('page_1', 'grp_a', recKey))).toBe(false);
    expect(comp.LiveRecordCount).toBe(2);

    // H12: Insert standalone LiveEntityRecord via controlled operation
    comp.OnStudioOperationRequested(
      new DiagramStudioOperationEventArgs({
        Kind: 'InsertLiveEntityRecord',
        PageID: 'page_1',
        LayerID: 'layer_1',
        NodeID: 'live_card_new',
        Position: { X: 820, Y: 260 },
        Label: 'Sponsor Card',
        Binding: {
          Kind: 'LiveEntityRecord',
          EntityName: 'MJ_BizApps_Common: Organizations',
          RecordID: '44444444-4444-4444-8444-444444444444',
          TemplateSpec: { TitleField: 'Name' },
          RefreshMode: { Kind: 'on-open' },
        },
      }),
    );
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === 'live_card_new' && n.Card?.Kind === 'LiveEntityRecord')).toBe(true);

    // H14: Frozen mode renders dedicated masked frozen scene, keeps HasLiveBindings=true so user can switch back to Live, and does NOT falsely claim FrozenSnapshotVerified!
    comp.OnFrozenModeChanged(true);
    expect(comp.FrozenMode).toBe(true);
    expect(comp.HasLiveBindings).toBe(true);
    expect(comp.FrozenSnapshotVerified).toBe(false);
    expect(comp.RenderDocument.Metadata?.['FrozenSceneRender']).toBe(true);
    comp.OnFrozenModeChanged(false);
    expect(comp.FrozenMode).toBe(false);

  });

  it('H14b regression: hydrates a structural frozen DiagramScene envelope via dedicated frozen renderer without crashing', async () => {
    const mockProvider = { CurrentUser: { ID: 'u-1', Name: 'Claire' }, Entities: [] } as unknown as IMetadataProvider;
    const liveDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'live-frozen-src',
      Title: 'Frozen Source',
      Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
      Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [],
      Nodes: [{ ID: 'n1', Kind: 'card', Label: 'Secret', PageID: 'page_1', LayerID: 'layer_1', Position: { X: 40, Y: 40 }, Size: { Width: 220, Height: 120 }, Ports: [], Card: { Kind: 'LiveEntityRecord', EntityName: 'Common: People', RecordID: '11111111-1111-4111-8111-111111111111', TemplateSpec: { TitleField: 'Name' }, RefreshMode: { Kind: 'on-open' } } }],
      Edges: [],
    };
    const scene = BuildDiagramScene(liveDoc, 'page_1', ResolveDiagramExportTheme('light'), { MaskLiveCards: true, AnonymizeIds: true });
    const frozenEnvelope = {
      SceneSchema: 1,
      SourceType: 'Diagram',
      SourceArtifactID: 'art-11111111-1111-1111-1111-111111111111',
      SourceVersionID: 'ver-11111111-1111-1111-1111-111111111111',
      PageID: 'page_1',
      Scene: scene,
    };
    const frozenFixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: {
          ID: 'ver-frozen',
          ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
          VersionNumber: 2,
          Name: 'Frozen Snapshot',
          Content: JSON.stringify(frozenEnvelope),
        } as unknown as MJArtifactVersionEntity,
        Provider: mockProvider,
        readonly: true,
      },
    });
    expect(frozenFixture.componentInstance.ParseError).toBeNull();
    expect(frozenFixture.componentInstance.FrozenMode).toBe(true);
    expect(frozenFixture.componentInstance.FrozenSnapshotVerified).toBe(true);
  });

  it.each(['card', 'erd'] as const)('preserves %s metadata and newly inserted live cards through repeated grid toggles in local-only sessions (Round 2 H1/H2)', (kind) => {
    const collabSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(false);
    try {
      const doc = createIcfDiagram();
      if (kind === 'erd') {
        doc.Preset = 'erd';
        doc.InitialViewport = {
          PageID: 'page-1',
          Center: { X: 100, Y: 100 },
          Zoom: 1,
        };
      }

      const artifactVersionStub: Partial<MJArtifactVersionEntity> = {
        ID: `ver-grid-${kind}`,
        ArtifactID: `art-grid-${kind}`,
        VersionNumber: 1,
        Name: `Grid ${kind} test`,
        Content: ExportDiagramToJson(doc, false),
      };
      const providerStub: Pick<IMetadataProvider, 'CurrentUser' | 'Entities'> = {
        CurrentUser: { ID: 'u-1', Name: 'Claire' } as UserInfo,
        Entities: [],
      };
      const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
        imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        declarations: [DiagramArtifactViewerComponent],
        inputs: {
          artifactVersion: artifactVersionStub as MJArtifactVersionEntity,
          readonly: false,
          Provider: providerStub as IMetadataProvider,
        },
      });

      const comp = fixture.componentInstance;
      if (kind === 'card') {
        comp.OnStudioOperationRequested(
          new DiagramStudioOperationEventArgs({
            Kind: 'InsertLiveEntityRecord',
            PageID: 'page-1',
            LayerID: 'layer-1',
            NodeID: 'live-card',
            Position: { X: 450, Y: 100 },
            Label: 'Sponsor',
            Binding: {
              Kind: 'LiveEntityRecord',
              EntityName: 'Sales Deals',
              RecordID: '99999999-9999-4999-8999-999999999999',
              TemplateSpec: { TitleField: 'DealName' },
              RefreshMode: { Kind: 'manual' },
            },
          }),
        );
      }

      const saves: DiagramDocument[] = [];
      comp.ContentCommitted.subscribe((content) => saves.push(JSON.parse(content) as DiagramDocument));

      for (let i = 0; i < 2; i++) {
        fixture.detectChanges();
        const gridBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="studio-grid-toggle"]')!;
        expect(gridBtn).not.toBeNull();
        gridBtn.click();
        comp.FlushPendingLocalCommit();
      }

      const saved = saves.at(-1)!;
      expect(saved.ShowGrid).toBe(true);
      if (kind === 'card') {
        expect(saved.Nodes.map((n) => n.ID)).toContain('live-card');
      } else {
        expect(saved.Preset).toBe('erd');
        expect(saved.InitialViewport).toEqual(doc.InitialViewport);
      }
      fixture.destroy();
    } finally {
      collabSpy.mockRestore();
    }
  });

  it('protects live card insertion from stale debounced and in-flight grid saves and undoes in chronological order (Round 3 H1/M1 + Round 4 H1)', () => {
    const collabSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(false);
    try {
      const doc = createIcfDiagram();
      const initialVersion: Partial<MJArtifactVersionEntity> = {
        ID: 'ver-r3-h1-m1',
        ArtifactID: 'art-r3-h1-m1',
        VersionNumber: 1,
        Name: 'Round 3 H1/M1',
        Content: ExportDiagramToJson(doc, false),
      };
      const providerStub: Pick<IMetadataProvider, 'CurrentUser' | 'Entities'> = {
        CurrentUser: { ID: 'u-1', Name: 'Claire' } as UserInfo,
        Entities: [],
      };
      const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
        imports: [CommonModule, DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
        declarations: [DiagramArtifactViewerComponent],
        inputs: {
          artifactVersion: initialVersion as MJArtifactVersionEntity,
          readonly: false,
          Provider: providerStub as IMetadataProvider,
        },
      });
      const comp = fixture.componentInstance;
      const saves: DiagramDocument[] = [];
      comp.ContentCommitted.subscribe((content) => saves.push(JSON.parse(content) as DiagramDocument));

      // Round 4 H1: Flush first grid toggle (in-flight save), then insert live card, then replay BOTH parent acknowledgements in order -> live card MUST survive!
      fixture.detectChanges();
      const gridBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="studio-grid-toggle"]')!;
      gridBtn.click(); // ShowGrid: false
      comp.FlushPendingLocalCommit(); // emits saves[0] (in-flight)

      comp.OnStudioOperationRequested(
        new DiagramStudioOperationEventArgs({
          Kind: 'InsertLiveEntityRecord',
          PageID: 'page-1',
          LayerID: 'layer-1',
          NodeID: 'live-card-h1',
          Position: { X: 450, Y: 100 },
          Label: 'Sponsor',
          Binding: {
            Kind: 'LiveEntityRecord',
            EntityName: 'Sales Deals',
            RecordID: '99999999-9999-4999-8999-999999999999',
            TemplateSpec: { TitleField: 'DealName' },
            RefreshMode: { Kind: 'manual' },
          },
        }),
      );
      expect(saves).toHaveLength(2);
      // Replay in reversed (out-of-order) arrival: v3 (live card) first, then stale v2 (grid-only) -> live card MUST survive!
      for (const idx of [1, 0]) {
        const savedDoc = saves[idx]!;
        const ackVersion: Partial<MJArtifactVersionEntity> = {
          ...initialVersion,
          ID: `ver-ack-${idx + 2}`,
          VersionNumber: idx + 2,
          Content: JSON.stringify(savedDoc, null, idx ? 2 : 0),
        };
        comp.artifactVersion = ackVersion as MJArtifactVersionEntity;
      }
      expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('live-card-h1');

      // Round 3 H1: Pending debounced grid save is canceled when a newer host commit occurs before flush
      fixture.detectChanges();
      gridBtn.click(); // ShowGrid: true (debounced, not flushed)
      comp.OnStudioOperationRequested(
        new DiagramStudioOperationEventArgs({
          Kind: 'InsertLiveEntityRecord',
          PageID: 'page-1',
          LayerID: 'layer-1',
          NodeID: 'live-card-h1-second',
          Position: { X: 450, Y: 280 },
          Label: 'Second Sponsor',
          Binding: {
            Kind: 'LiveEntityRecord',
            EntityName: 'Sales Deals',
            RecordID: '88888888-8888-4888-8888-888888888888',
            TemplateSpec: { TitleField: 'DealName' },
            RefreshMode: { Kind: 'manual' },
          },
        }),
      );
      const saveCountAfterSecondCard = saves.length;
      comp.FlushPendingLocalCommit();
      expect(saves).toHaveLength(saveCountAfterSecondCard);
      expect(saves.at(-1)!.Nodes.map((n) => n.ID)).toContain('live-card-h1-second');

      // M1: Toggle grid AFTER inserting live card, then press Undo once -> reverts ONLY the grid toggle, preserving live-card-h1-second!
      fixture.detectChanges();
      gridBtn.click(); // ShowGrid: false
      expect(comp.ActiveDocument?.ShowGrid).toBe(false);
      expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('live-card-h1-second');

      comp.OnUndo();
      expect(comp.ActiveDocument?.ShowGrid).toBe(true);
      expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('live-card-h1-second');

      // Second Undo reverts the second live card insertion itself!
      comp.OnUndo();
      expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).not.toContain('live-card-h1-second');

      // Redo restores second live card first, then second Redo restores ShowGrid: false!
      comp.OnRedo();
      expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('live-card-h1-second');
      expect(comp.ActiveDocument?.ShowGrid).toBe(true);
      comp.OnRedo();
      expect(comp.ActiveDocument?.ShowGrid).toBe(false);

      fixture.destroy();
    } finally {
      collabSpy.mockRestore();
    }
  });

  it('auto-reconciles offline solo live cards on reconnect and preserves peer nodes across Undo (Round 3 H2 + Round 4 H2/M1)', () => {
    const ydoc = new Y.Doc();
    const initialDoc = createIcfDiagram();
    PopulateDiagramCrdt(ydoc, initialDoc);
    const undoManager = new Y.UndoManager(
      [ydoc.getMap('nodes'), ydoc.getMap('edges'), ydoc.getMap('groups'), ydoc.getMap('annotations'), ydoc.getMap('diagramMeta')],
      { trackedOrigins: new Set(['local']) },
    );
    const unavailable$ = new Subject<boolean>();
    const status$ = new Subject<string>();
    const contentChanged$ = new Subject<string>();

    const wsSession = {
      ArtifactID: 'art-r3-h2',
      YDoc: ydoc,
      Awareness: { getLocalState: () => ({}), setLocalStateField: vi.fn() },
      CanMutateDocument: true,
      HasCompletedInitialSync: true,
      IsCurrentConnectionSynced: true,
      LiveSyncUnavailable: false,
      Status: 'connected',
      get CanUndo() {
        return undoManager.undoStack.length > 0;
      },
      get CanRedo() {
        return undoManager.redoStack.length > 0;
      },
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
      StopUndoCapture: () => undoManager.stopCapturing(),
      Undo: () => Boolean(undoManager.undo()),
      Redo: () => Boolean(undoManager.redo()),
      CommitDiagramDocument: vi.fn((next: DiagramDocument, baseline?: DiagramDocument | null) => {
        if (!baseline) return PopulateDiagramCrdt(ydoc, next, { Origin: 'local' });
        const ops = BuildDiagramCrdtOpsFromDiff(baseline, next);
        ApplyDiagramOperationsToCrdt(ydoc, ops, 'local');
        return true;
      }),
      Connect: vi.fn(async () => undefined),
      Destroy: vi.fn(),
    };

    TestBed.configureTestingModule({
      declarations: [DiagramArtifactViewerComponent],
      imports: [DiagramStudioComponent, DiagramReviewComponent, DiagramImportComponent],
      providers: [
        { provide: DiagramCardService, useValue: { ResolveCards: vi.fn(async () => ({})), ClearCacheForProvider: vi.fn() } },
        { provide: DocumentCollaborationService, useValue: { HasCollaborationBackend: () => true, CreateSession: () => wsSession } },
      ],
    });

    const fixture = TestBed.createComponent(DiagramArtifactViewerComponent);
    const comp = fixture.componentInstance;
    const providerStub: Pick<IMetadataProvider, 'CurrentUser'> = {
      CurrentUser: { ID: 'u1', Name: 'Claire' } as UserInfo,
    };
    comp.Provider = providerStub as IMetadataProvider;
    comp.readonly = false;
    comp.artifactVersion = {
      ID: 'ver-r3-h2',
      ArtifactID: 'art-r3-h2',
      VersionNumber: 1,
      Name: 'Solo Fallback Live Card',
      Content: ExportDiagramToJson(initialDoc, false),
    } as MJArtifactVersionEntity;
    fixture.detectChanges();

    // Round 5 H2: Live card inserted while connected -> peer adds node -> solo fallback -> undo -> reconnect MUST preserve peer node!
    comp.OnStudioOperationRequested(
      new DiagramStudioOperationEventArgs({
        Kind: 'InsertLiveEntityRecord',
        PageID: 'page-1',
        LayerID: 'layer-1',
        NodeID: 'live-card-connected',
        Position: { X: 300, Y: 100 },
        Label: 'Connected Sponsor',
        Binding: {
          Kind: 'LiveEntityRecord',
          EntityName: 'Sales Deals',
          RecordID: '77777777-7777-4777-8777-777777777777',
          TemplateSpec: { TitleField: 'DealName' },
          RefreshMode: { Kind: 'manual' },
        },
      }),
    );
    ApplyDiagramOperationsToCrdt(
      ydoc,
      [
        {
          Kind: 'upsert-node',
          Node: { ...initialDoc.Nodes[0]!, ID: 'peer-before-drop', Label: 'Peer Before Drop', Ports: [] },
        },
      ],
      'peer',
    );
    contentChanged$.next(ExportDiagramToJson({ ...comp.ActiveDocument!, Nodes: [...comp.ActiveDocument!.Nodes, { ...initialDoc.Nodes[0]!, ID: 'peer-before-drop', Label: 'Peer Before Drop', Ports: [] }] }, false));

    // Drop into solo fallback (no remote collaborators)
    wsSession.LiveSyncUnavailable = true;
    wsSession.IsCurrentConnectionSynced = false;
    unavailable$.next(true);
    fixture.detectChanges();
    expect(comp.IsSoloLocalFallback).toBe(true);
    comp.OnUndo(); // must not replay stale snapshot deleting peer-before-drop
    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('peer-before-drop');

    // 1. Insert live card + toggle grid during solo fallback, and flush debounce offline
    comp.OnStudioOperationRequested(
      new DiagramStudioOperationEventArgs({
        Kind: 'InsertLiveEntityRecord',
        PageID: 'page-1',
        LayerID: 'layer-1',
        NodeID: 'live-card-solo',
        Position: { X: 450, Y: 100 },
        Label: 'Offline Sponsor',
        Binding: {
          Kind: 'LiveEntityRecord',
          EntityName: 'Sales Deals',
          RecordID: '99999999-9999-4999-8999-999999999999',
          TemplateSpec: { TitleField: 'DealName' },
          RefreshMode: { Kind: 'manual' },
        },
      }),
    );
    fixture.detectChanges();
    const gridBtn = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="studio-grid-toggle"]')!;
    gridBtn.click(); // ShowGrid: false
    comp.FlushPendingLocalCommit(); // debounce already fired offline

    // Peer adds a node in the room while we were offline
    ApplyDiagramOperationsToCrdt(
      ydoc,
      [
        {
          Kind: 'upsert-node',
          Node: { ...initialDoc.Nodes[0]!, ID: 'peer', Label: 'Peer Node', Ports: [] },
        },
      ],
      'peer',
    );

    // 2. Round 4 M1: Reconnect IMMEDIATELY reconciles offline edits + peer node WITHOUT needing another local edit!
    wsSession.LiveSyncUnavailable = false;
    wsSession.IsCurrentConnectionSynced = true;
    wsSession.Status = 'connected';
    unavailable$.next(false);
    status$.next('connected');
    fixture.detectChanges();

    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('live-card-solo');
    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('peer');
    expect(comp.ActiveDocument?.ShowGrid).toBe(false);

    // 3. Round 4 H2: Subsequent grid click + two Undos MUST preserve 'peer'!
    gridBtn.click(); // ShowGrid: true
    expect(comp.ActiveDocument?.ShowGrid).toBe(true);
    comp.OnUndo();
    expect(comp.ActiveDocument?.ShowGrid).toBe(false);
    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('peer');
    comp.OnUndo();
    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('peer-before-drop');
    expect(comp.ActiveDocument?.Nodes.map((n) => n.ID)).toContain('peer');
    expect(comp.CanHostUndo).toBe(false);
    fixture.destroy();
  });
});
