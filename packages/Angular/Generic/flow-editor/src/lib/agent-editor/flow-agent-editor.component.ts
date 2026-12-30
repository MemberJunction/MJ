import {
  ApplyWorkflowDraftHistoryTransition,
  ApplyWorkflowDraftOperation,
  WithNormalizedWorkflowVisualRoots,
  type WorkflowDiagramOverlay,
  type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import {
  ApplyWorkflowVisualOperation,
  LayoutDirectionToWorkflowDirection,
  ResolveWorkflowDirection,
} from '@memberjunction/workflow-studio-core/diagram';
import type {
  AfterDiagramDeleteEventArgs,
  AfterDiagramEdgeCreateEventArgs,
  AfterDiagramGroupAddEventArgs,
  AfterDiagramGroupMoveEventArgs,
  AfterDiagramNodeAddEventArgs,
  AfterDiagramNodeMoveEventArgs,
  AfterDiagramSelectionChangeEventArgs,
  BeforeDiagramDocumentMutationEventArgs,
  DiagramDocument,
  DiagramElementActivatedEventArgs,
  DiagramPoint,
} from '@memberjunction/diagram-core';
import type { DiagramCanvasEventMap, DiagramStencilDefinition, MJDiagramCanvasController } from '@memberjunction/diagram-core/dom';
import { AddDraftStep, ConnectDraft, DraftConnections, DraftNodes, MoveDraftNodes } from './draft-canvas';
import {
  AddDecorativeElementToDraft,
  ApplyCanvasGroupMovesToDraft,
  ApplyCanvasNodeMovesToDraft,
  ApplyCanvasPasteToDraft,
  BuildReadOnlyEntityCanvasDocument,
  BuildWorkflowCanvasDocument,
  BuildWorkflowCanvasStencils,
  DeleteCanvasSelectionFromDraft,
  ParseAgentDiagramOverlay,
  ResolveDraftLayoutDirection,
  TranslateDiagramOperationsToWorkflowDraft,
  WORKFLOW_DECOR_STENCIL_PREFIX,
  WORKFLOW_STEP_STENCIL_PREFIX,
  type WorkflowDecorativeStencilKind,
} from './workflow-diagram-binding';
import { DiagramCanvasComponent } from '../components/diagram-canvas.component';
import {
  Component, Input, Output, EventEmitter, ViewChild, OnInit, OnDestroy, AfterViewChecked,
  ChangeDetectorRef, ViewEncapsulation, HostListener, HostBinding,
  ElementRef, Renderer2
} from '@angular/core';
import { RunView, CompositeKey, TransactionGroupBase } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAIAgentStepEntity, MJAIAgentStepPathEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { FlowNode, FlowConnection, FlowNodeAddedEvent, FlowConnectionCreatedEvent, FlowConnectionReassignedEvent, FlowNodeTypeConfig, FlowLayoutDirection, FlowRoutingStyle, FlowToolbarVisibility, PromptOption } from '../interfaces/flow-types';
import { FlowEditorComponent } from '../components/flow-editor.component';
import { AgentFlowTransformerService, AGENT_STEP_TYPE_CONFIGS } from './agent-flow-transformer.service';
import { DefaultWaitingStepConfiguration, IsWaitingStepType } from './waiting-step-config';
import { UUIDsEqual } from '@memberjunction/global';
import { ReadDecisionStepKey } from './decision-step-config';
import { CheckFlowRun, type FlowRunProblem } from './flow-run-check';
import {
  ApplyFlowStepDomainPreset,
  FlowStepDomainPresetRegistry,
  PresetKeyFromNodeType,
  type FlowStepDomainPreset,
} from '../presets/flow-step-domain-preset';

/** View mode for the agent editor: Canvas ('diagram'), synchronized Split Playbook ('split'), or Playbook ('list'). */
export type AgentEditorViewMode = 'diagram' | 'split' | 'list';

interface DraftHistoryEntry {
  Before: WorkflowDraftDocument;
  After: WorkflowDraftDocument;
}

/**
 * Generates a unique Decision step key among existing flow steps.
 * Starts with 'decision', then 'decision_2', 'decision_3', etc.
 */
export function GenerateUniqueDecisionKey(steps: MJAIAgentStepEntity[]): string {
  const existingKeys = new Set<string>();
  for (const s of steps) {
    const key = s.StepType === 'Decision' ? ReadDecisionStepKey(s.Configuration)?.trim() : undefined;
    if (key) {
      existingKeys.add(key);
    }
  }

  if (!existingKeys.has('decision')) {
    return 'decision';
  }
  let counter = 2;
  while (existingKeys.has(`decision_${counter}`)) {
    counter++;
  }
  return `decision_${counter}`;
}

/**
 * Flow Agent Editor — wraps the generic FlowEditorComponent with
 * MJ agent-specific CRUD, properties panel, and data transformation.
 */
@Component({
  standalone: false,
  selector: 'mj-flow-agent-editor',
  templateUrl: './flow-agent-editor.component.html',
  styleUrls: ['./flow-agent-editor.component.css'],
  encapsulation: ViewEncapsulation.None,
  providers: [AgentFlowTransformerService]
})
export class FlowAgentEditorComponent extends BaseAngularComponent implements OnInit, OnDestroy, AfterViewChecked {
  // ── Host Bindings ─────────────────────────────────────────────
  @HostBinding('class.mj-flow-agent-editor--fullscreen') get HostFullScreen(): boolean { return this.FullScreen; }

  // ── Inputs ──────────────────────────────────────────────────
  private _agentID: string | null = null;
  private isInitialized = false;

  @Input()
  public set AgentID(value: string | null) {
    if (value !== this._agentID) {
      this._agentID = value;
      if (this.isInitialized && value && !this.DraftDocument) {
        void this.loadAll();
      }
    }
  }
  public get AgentID(): string | null {
    return this._agentID;
  }

  @Input() EditMode = true;
  @Input() FullScreen = false;
  /** When true, hides the secondary agent-editor toolbar (used by clean embedded Chat Artifact view). */
  @Input() CompactChrome = false;
  /** Optional host overrides for palette, minimap, routing style, and canvas toolbar visibility. */
  @Input() ShowPaletteOverride: boolean | null = null;
  @Input() ShowMinimapOverride: boolean | null = null;
  @Input() RoutingStyleOverride: FlowRoutingStyle | null = null;
  @Input() ToolbarVisibility: FlowToolbarVisibility = 'shown';
  /** Optional initial view lens ('diagram' | 'split' | 'list'). */
  @Input()
  public set DefaultViewMode(value: AgentEditorViewMode) {
    if (!this.isInitialized) {
      this.viewMode = value;
    }
  }

  /**
   * Whether this editor shows its own Save / Edit / Cancel controls.
   *
   * **Off by default, and that default is the safe one.** When a host form owns the record's save —
   * which is the normal case, since the flow is one part of an agent — a Save button here is a
   * second save button for the same record. The user then has two, they disagree about what "saved"
   * means, and the unsaved indicator on one says nothing about the other.
   *
   * A host that turns this ON is declaring that this editor owns its own persistence (the standalone
   * or fullscreen self-contained case). A host that leaves it off MUST call
   * {@link FlowAgentEditorComponent.QueueSaveInto} from its own save, or flow edits will have no way
   * to reach the database at all.
   */
  @Input() ShowSaveControls = false;

  /**
   * The title shown in the centre of the toolbar. `null` hides it.
   *
   * Hidden by hosts whose own page chrome already names the record — repeating it inside the canvas
   * is a second, smaller title competing with the real one.
   */
  @Input() CanvasTitle: string | null = 'Flow Configuration';

  // ── Outputs ─────────────────────────────────────────────────
  @Output() FlowSaved = new EventEmitter<void>();
  @Output() FlowChanged = new EventEmitter<boolean>();
  @Output() FullScreenToggled = new EventEmitter<boolean>();
  @Output() StepSelected = new EventEmitter<string | null>();
  @Output() PathSelected = new EventEmitter<string | null>();
  @Output() GroupSelected = new EventEmitter<string | null>();
  @Output() AnnotationSelected = new EventEmitter<string | null>();
  @Output() DraftDocumentChange = new EventEmitter<WorkflowDraftDocument>();
  @Output() RoutingStyleChanged = new EventEmitter<FlowRoutingStyle>();
  @Output() MinimapChanged = new EventEmitter<boolean>();

  private static readonly MAX_DRAFT_HISTORY_ENTRIES = 100; // Matches diagram-core history depth bound

  private readonly fallbackDraftSessionKey = 'draft:' + crypto.randomUUID();
  private draft: WorkflowDraftDocument | null = null;
  private _draftSessionKeyInput: string | null = null;
  private draftSessionKey: string | null = null;
  private draftUndoStack: DraftHistoryEntry[] = [];
  private draftRedoStack: DraftHistoryEntry[] = [];
  private pendingMixedNodePositions: Map<string, DiagramPoint> | null = null;
  private presence: string | null = null;
  private statuses: Record<string, string> | null = null;
  private studioMode: 'simple' | 'pro' = 'simple';

  /**
   * Optional artifact/session key isolating local draft undo/redo history across drafts
   * (especially unsaved new drafts whose `Base.AgentID` is undefined, §2.4.2).
   */
  @Input()
  public set DraftSessionKey(value: string | null) {
    const normalized = value?.trim() || null;
    if (normalized === this._draftSessionKeyInput) return;
    this._draftSessionKeyInput = normalized;
    const nextKey = this.resolveDraftSessionKey(this.draft);
    if (nextKey !== this.draftSessionKey) {
      this.draftSessionKey = nextKey;
      this.ClearDraftHistory();
    }
  }
  public get DraftSessionKey(): string | null {
    return this._draftSessionKeyInput;
  }

  private resolveDraftSessionKey(doc: WorkflowDraftDocument | null): string | null {
    if (!doc) return null;
    if (this._draftSessionKeyInput) return this._draftSessionKeyInput;
    if (doc.Base.AgentID) return `agent:${doc.Base.AgentID.toLowerCase()}`;
    return this.fallbackDraftSessionKey;
  }

  @Input() public set DraftDocument(doc: WorkflowDraftDocument | null) {
    if (doc === this.draft) return;
    const nextSessionKey = this.resolveDraftSessionKey(doc);
    const sessionChanged = nextSessionKey !== this.draftSessionKey;
    if (sessionChanged) {
      this.draftUndoStack = [];
      this.draftRedoStack = [];
      this.draftSessionKey = nextSessionKey;
    }
    // Never record parent-bound DraftDocument changes (remote room merges, refreshes, agent edits)
    // onto the local undo stack (§2.4.2). Local edits are recorded explicitly via emitDraft / RecordLocalDraftEdit.
    this.draft = doc;
    if (doc) {
      this.drawDraft();
      if (this.diagramDocument && this.diagramCanvas) {
        this.diagramCanvas.LayoutDirection = this.EffectiveLayoutDirection;
        if (sessionChanged) {
          this.diagramCanvas.ResetControlledHistory(this.diagramDocument);
        } else {
          this.diagramCanvas.ApplyControlledDocument(this.diagramDocument, 'none');
        }
      }
    } else {
      this.nodes = [];
      this.connections = [];
      this.diagramDocument = null;
      if (this.isInitialized && this.AgentID) void this.loadAll();
    }
  }
  public get DraftDocument(): WorkflowDraftDocument | null { return this.draft; }
  public get CanUndoDraft(): boolean { return this.draftUndoStack.length > 0; }
  public get CanRedoDraft(): boolean { return this.draftRedoStack.length > 0; }

  /**
   * Records a local user edit authored outside the canvas (e.g. Studio toolbar or inspector)
   * onto the selective local undo stack and keeps the controlled canvas toolbar synced (§2.4.2).
   */
  public RecordLocalDraftEdit(before: WorkflowDraftDocument, after: WorkflowDraftDocument): void {
    if (!this.EditMode || before === after) return;
    const nextKey = this.resolveDraftSessionKey(after);
    if (nextKey !== this.draftSessionKey) {
      this.draftSessionKey = nextKey;
      this.draftUndoStack = [];
      this.draftRedoStack = [];
    }
    this.recordDraftUndoSnapshot(before, after);
    this.draft = after;
    this.drawDraft();
    if (this.diagramDocument && this.diagramCanvas) {
      this.diagramCanvas.LayoutDirection = this.EffectiveLayoutDirection;
      this.diagramCanvas.ApplyControlledDocument(this.diagramDocument, 'record');
    }
    this.cdr.markForCheck();
  }

  /**
   * Applies an external/remote draft update (room merge, agent edit, suggestion accept) without
   * recording it onto local undo/redo history (§2.4.2).
   */
  public SyncExternalDraft(doc: WorkflowDraftDocument): void {
    const nextKey = this.resolveDraftSessionKey(doc);
    const sessionChanged = nextKey !== this.draftSessionKey;
    if (sessionChanged) {
      this.draftSessionKey = nextKey;
      this.draftUndoStack = [];
      this.draftRedoStack = [];
    }
    this.draft = doc;
    this.drawDraft();
    if (this.diagramDocument && this.diagramCanvas) {
      this.diagramCanvas.LayoutDirection = this.EffectiveLayoutDirection;
      if (sessionChanged) {
        this.diagramCanvas.ResetControlledHistory(this.diagramDocument);
      } else {
        this.diagramCanvas.ApplyControlledDocument(this.diagramDocument, 'none');
      }
    }
    this.cdr.markForCheck();
  }

  /** Clears local draft undo/redo stacks and resets canvas toolbar history on refresh, conflict resolution, rebase, publish, or session switch (§2.4.2). */
  public ClearDraftHistory(): void {
    this.draftUndoStack = [];
    this.draftRedoStack = [];
    if (this.diagramDocument && this.diagramCanvas) {
      this.diagramCanvas.ResetControlledHistory(this.diagramDocument);
    }
    this.cdr.markForCheck();
  }
  @Input() public set StudioMode(value: 'simple' | 'pro') { this.studioMode = value; this.drawDraft(); }
  public get StudioMode(): 'simple' | 'pro' { return this.studioMode; }
  @Input() public set ActivePresenceStepID(id: string | null) { this.presence = id; this.drawDraft(); }
  public get ActivePresenceStepID(): string | null { return this.presence; }
  @Input() public set PreviewStepStatuses(value: Record<string, string> | null) { this.statuses = value; this.drawDraft(); }
  public get PreviewStepStatuses(): Record<string, string> | null { return this.statuses; }

  private drawDraft(): void {
    if (!this.draft) return;
    this.isLoading = false;
    this.showPropertiesPanel = false;
    this.runProblems = [];
    const direction = ResolveDraftLayoutDirection(this.draft);
    const built = DraftNodes(this.draft, this.nodeTypes, this.presence, this.statuses, direction);
    if (!this.isEditingActive && this.readonlyDraftPositions.size > 0) {
      for (const node of built) {
        const localPos = this.readonlyDraftPositions.get(node.ID);
        if (localPos) node.Position = { ...localPos };
      }
    }
    this.nodes = built;
    this.connections = DraftConnections(this.draft, this.studioMode === 'pro');
    this.workflowStencils = BuildWorkflowCanvasStencils(this.nodeTypes);
    this.diagramDocument = BuildWorkflowCanvasDocument(this.draft, {
      StudioMode: this.studioMode,
      ActivePresenceStepID: this.presence,
      PreviewStepStatuses: this.statuses,
      NodeTypes: this.nodeTypes,
    });
  }

  private readonlyDraftPositions = new Map<string, FlowNode['Position']>();

  /** Programmatically re-fit the flow canvas (e.g., when a side drawer or Test Run opens). */
  public ZoomToFit(persist = false): void {
    if (this.UseDiagramCanvas) {
      this.diagramCanvas?.FitToView();
      return;
    }
    this.flowEditor?.ZoomToFit(persist);
  }

  /**
   * Whether the unified L1/L2 `<mj-diagram-canvas>` renders this flow.
   * Active for all Workflow Studio drafts and read-only overlay-bearing agent forms (§2.5.2, §5.3).
   */
  public get UseDiagramCanvas(): boolean {
    return this.draft !== null || (!this.IsEditingActive && this.agentDiagramOverlay !== null);
  }

  /**
   * Authoritative layout direction:
   * - Drafts ALWAYS use `VisualSettings.Direction ?? 'TB'`, ignoring `flow-editor/view-prefs.layoutDirection` (§5.3).
   * - Overlay-bearing entity views use `overlay.Direction ?? 'TB'`.
   * - Legacy non-overlay entity editors preserve user preference (`prefLayoutDirection`).
   */
  public get EffectiveLayoutDirection(): FlowLayoutDirection {
    if (this.draft) return ResolveDraftLayoutDirection(this.draft);
    if (this.agentDiagramOverlay) {
      return this.agentDiagramOverlay.Direction === 'LR' ? 'horizontal' : 'vertical';
    }
    return this.prefLayoutDirection;
  }

  /** Current draft direction badge (`'TB'` or `'LR'`). */
  public get EffectiveWorkflowDirection(): 'TB' | 'LR' {
    if (this.draft) return ResolveWorkflowDirection(this.draft);
    return this.EffectiveLayoutDirection === 'horizontal' ? 'LR' : 'TB';
  }

  /** Parsed `AIAgent.TypeConfiguration.diagram` overlay loaded for entity-backed hosts (§2.5.2). */
  public get AgentDiagramOverlay(): WorkflowDiagramOverlay | null {
    return this.agentDiagramOverlay;
  }

  /** Adds a decorative non-functional zone, swimlane, sticky note, callout, or text label (0 execution impact). */
  public AddDecorativeElement(kind: WorkflowDecorativeStencilKind): void {
    if (!this.draft || !this.IsEditingActive) return;
    const count =
      Object.keys(this.draft.VisualGroupsByID ?? {}).length +
      Object.keys(this.draft.VisualAnnotationsByID ?? {}).length;
    const position = { X: 80 + (count % 5) * 36, Y: 64 + (count % 5) * 32 };
    const added = AddDecorativeElementToDraft(this.draft, kind, position);
    this.emitDraft(added.Draft);
    if (added.ElementKind === 'group') {
      this.StepSelected.emit(null);
      this.PathSelected.emit(null);
      this.AnnotationSelected.emit(null);
      this.GroupSelected.emit(added.ElementID);
    } else {
      this.StepSelected.emit(null);
      this.PathSelected.emit(null);
      this.GroupSelected.emit(null);
      this.AnnotationSelected.emit(added.ElementID);
    }
  }

  /** Toggles draft layout direction between TB (vertical) and LR (horizontal) as one authorized operation (§5.3). */
  public ToggleDraftDirection(relayout: boolean = true): void {
    if (!this.draft || !this.IsEditingActive) return;
    const nextDir = ResolveWorkflowDirection(this.draft) === 'TB' ? 'LR' : 'TB';
    const updated = ApplyWorkflowVisualOperation(this.draft, {
      ExpectedRevision: this.draft.Revision,
      Type: 'set_visual_direction',
      Direction: nextDir,
      Relayout: relayout,
    });
    this.emitDraft(updated);
  }

  /** Runs generous TB/LR auto-layout as one compound expected-revision operation (§2.5.2, §5.3). */
  public AutoLayoutDraft(): void {
    if (!this.draft || !this.IsEditingActive) return;
    const updated = ApplyWorkflowVisualOperation(this.draft, {
      ExpectedRevision: this.draft.Revision,
      Type: 'layout_workflow',
      Direction: ResolveWorkflowDirection(this.draft),
    });
    this.emitDraft(updated);
  }

  protected onDiagramSelectionChanged(args: AfterDiagramSelectionChangeEventArgs<MJDiagramCanvasController>): void {
    const sel = args.Selection;
    if (sel.NodeIDs.length > 0) {
      this.PathSelected.emit(null);
      this.GroupSelected.emit(null);
      this.AnnotationSelected.emit(null);
      this.StepSelected.emit(sel.NodeIDs[0] ?? null);
    } else if (sel.EdgeIDs.length > 0) {
      this.StepSelected.emit(null);
      this.GroupSelected.emit(null);
      this.AnnotationSelected.emit(null);
      this.PathSelected.emit(sel.EdgeIDs[0] ?? null);
    } else if (sel.GroupIDs.length > 0) {
      this.StepSelected.emit(null);
      this.PathSelected.emit(null);
      this.AnnotationSelected.emit(null);
      this.GroupSelected.emit(sel.GroupIDs[0] ?? null);
    } else if (sel.AnnotationIDs && sel.AnnotationIDs.length > 0) {
      this.StepSelected.emit(null);
      this.PathSelected.emit(null);
      this.GroupSelected.emit(null);
      this.AnnotationSelected.emit(sel.AnnotationIDs[0] ?? null);
    } else {
      this.StepSelected.emit(null);
      this.PathSelected.emit(null);
      this.GroupSelected.emit(null);
      this.AnnotationSelected.emit(null);
    }
  }

  protected onDiagramElementActivated(args: DiagramElementActivatedEventArgs<MJDiagramCanvasController>): void {
    if (args.Kind === 'node') this.StepSelected.emit(args.ElementID);
    else if (args.Kind === 'edge') this.PathSelected.emit(args.ElementID);
    else if (args.Kind === 'group') this.GroupSelected.emit(args.ElementID);
  }

  protected onDiagramAnnotationActivated(args: DiagramCanvasEventMap['AnnotationActivated']): void {
    this.StepSelected.emit(null);
    this.PathSelected.emit(null);
    this.GroupSelected.emit(null);
    this.AnnotationSelected.emit(args.AnnotationID);
  }

  /** Selectively undoes the last local draft mutation while preserving concurrent collaborator/agent additions (§2.4.2). */
  public UndoDraft(): boolean {
    if (!this.draft || !this.IsEditingActive || this.draftUndoStack.length === 0) return false;
    const entry = this.draftUndoStack.pop()!;
    const restored = ApplyWorkflowDraftHistoryTransition(this.draft, entry.After, entry.Before);
    if (!restored) {
      if (this.draftUndoStack.length === 0 && this.draftRedoStack.length === 0) {
        this.diagramCanvas?.ResetControlledHistory(this.diagramDocument ?? undefined);
      }
      this.cdr.markForCheck();
      return false;
    }
    this.draftRedoStack.push(entry);
    this.emitDraft(restored, 'undo');
    return true;
  }

  /** Selectively redoes the last undone local draft mutation while preserving concurrent collaborator/agent additions (§2.4.2). */
  public RedoDraft(): boolean {
    if (!this.draft || !this.IsEditingActive || this.draftRedoStack.length === 0) return false;
    const entry = this.draftRedoStack.pop()!;
    const restored = ApplyWorkflowDraftHistoryTransition(this.draft, entry.Before, entry.After);
    if (!restored) {
      if (this.draftUndoStack.length === 0 && this.draftRedoStack.length === 0) {
        this.diagramCanvas?.ResetControlledHistory(this.diagramDocument ?? undefined);
      }
      this.cdr.markForCheck();
      return false;
    }
    this.draftUndoStack.push(entry);
    this.emitDraft(restored, 'redo');
    return true;
  }

  protected onDiagramNodeMoved(args: AfterDiagramNodeMoveEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    if (this.pendingMixedNodePositions) {
      const mixed = this.pendingMixedNodePositions;
      this.pendingMixedNodePositions = null;
      const alreadyApplied =
        args.Moves.length > 0 &&
        args.Moves.every((m) => {
          const applied = mixed.get(m.NodeID);
          return applied !== undefined && applied.X === Math.round(m.To.X) && applied.Y === Math.round(m.To.Y);
        });
      if (alreadyApplied) return;
    }
    const next = ApplyCanvasNodeMovesToDraft(this.draft, args.Moves);
    this.emitDraft(next);
  }

  protected onDiagramGroupMoved(args: AfterDiagramGroupMoveEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    const next = ApplyCanvasGroupMovesToDraft(this.draft, args.GroupMoves, args.MemberMoves);
    this.emitDraft(next);
  }

  protected onDiagramNodeAdded(args: AfterDiagramNodeAddEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    const node = args.Node;
    const stencilId = typeof node.Data?.['StencilID'] === 'string' ? node.Data['StencilID'] : '';
    if (stencilId.startsWith(WORKFLOW_DECOR_STENCIL_PREFIX)) {
      const decorKind = stencilId.slice(WORKFLOW_DECOR_STENCIL_PREFIX.length) as WorkflowDecorativeStencilKind;
      const added = AddDecorativeElementToDraft(this.draft, decorKind, node.Position, node.Label);
      this.emitDraft(added.Draft);
      if (added.ElementKind === 'group') this.GroupSelected.emit(added.ElementID);
      else this.AnnotationSelected.emit(added.ElementID);
      return;
    }
    if (node.Kind === 'sticky' || node.Kind === 'callout' || node.Kind === 'note') {
      const decorKind: WorkflowDecorativeStencilKind =
        node.Kind === 'callout' ? 'callout' : node.Kind === 'note' ? 'label' : 'sticky';
      const added = AddDecorativeElementToDraft(this.draft, decorKind, node.Position, node.Label);
      this.emitDraft(added.Draft);
      this.AnnotationSelected.emit(added.ElementID);
      return;
    }
    const stepType = stencilId.startsWith(WORKFLOW_STEP_STENCIL_PREFIX)
      ? stencilId.slice(WORKFLOW_STEP_STENCIL_PREFIX.length)
      : node.Type ?? (node.Kind === 'decision' ? 'Decision' : node.Kind === 'manual-operation' ? 'Human' : 'Action');
    this.addDraftNode(stepType, node.Label || stepType, node.Position);
  }

  protected onDiagramGroupAdded(args: AfterDiagramGroupAddEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    const kind: WorkflowDecorativeStencilKind = args.Group.Kind === 'swimlane' ? 'swimlane' : 'group';
    const added = AddDecorativeElementToDraft(this.draft, kind, args.Group.Position, args.Group.Label);
    this.emitDraft(added.Draft);
    this.GroupSelected.emit(added.ElementID);
  }

  protected onDiagramEdgeCreated(args: AfterDiagramEdgeCreateEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    this.emitDraft(ConnectDraft(this.draft, args.Edge.SourceNodeID, args.Edge.TargetNodeID));
  }

  protected onDiagramDeleted(args: AfterDiagramDeleteEventArgs<MJDiagramCanvasController>): void {
    if (!this.draft || !this.IsEditingActive) return;
    this.emitDraft(DeleteCanvasSelectionFromDraft(this.draft, args.Deleted));
  }

  protected onDiagramOperationsRequested(args: DiagramCanvasEventMap['OperationsRequested']): void {
    if (!this.draft || !this.IsEditingActive) return;
    let movedNodesMap: Map<string, DiagramPoint> | null = null;
    for (const op of args.Operations) {
      if (op.Type === 'move_elements' && op.NodePositions && Object.keys(op.NodePositions).length > 0) {
        movedNodesMap ??= new Map();
        for (const [nodeId, pos] of Object.entries(op.NodePositions)) {
          movedNodesMap.set(nodeId, { X: Math.round(pos.X), Y: Math.round(pos.Y) });
        }
      }
    }
    this.pendingMixedNodePositions = movedNodesMap;
    if (movedNodesMap) {
      queueMicrotask(() => {
        if (this.pendingMixedNodePositions === movedNodesMap) {
          this.pendingMixedNodePositions = null;
        }
      });
    }
    const next = TranslateDiagramOperationsToWorkflowDraft(this.draft, args.Operations);
    this.emitDraft(next);
  }

  protected onDiagramBeforeDocumentMutation(
    args: BeforeDiagramDocumentMutationEventArgs<MJDiagramCanvasController>,
  ): void {
    if (!this.draft || !this.IsEditingActive) return;
    switch (args.Reason) {
      case 'undo': {
        if (!this.UndoDraft()) {
          args.Cancel = true;
        }
        break;
      }
      case 'redo': {
        if (!this.RedoDraft()) {
          args.Cancel = true;
        }
        break;
      }
      case 'auto-layout': {
        const currentDir = ResolveWorkflowDirection(this.draft);
        const proposedDir = args.ProposedDocument.Direction
          ? LayoutDirectionToWorkflowDirection(args.ProposedDocument.Direction)
          : currentDir;
        const updated =
          proposedDir !== currentDir
            ? ApplyWorkflowVisualOperation(this.draft, {
                ExpectedRevision: this.draft.Revision,
                Type: 'set_visual_direction',
                Direction: proposedDir,
                Relayout: true,
              })
            : ApplyWorkflowVisualOperation(this.draft, {
                ExpectedRevision: this.draft.Revision,
                Type: 'layout_workflow',
                Direction: currentDir,
              });
        this.emitDraft(updated);
        break;
      }
      case 'paste': {
        const pasted = ApplyCanvasPasteToDraft(this.draft, args.ProposedDocument, args.ProposedSelection);
        if (pasted.Draft === this.draft) {
          args.Cancel = true;
          return;
        }
        this.emitDraft(pasted.Draft);
        this.diagramCanvas?.Select(pasted.Selection);
        break;
      }
      default:
        // align-* and distribute-* flow through AfterNodeMove; OperationsRequested handles single ops.
        break;
    }
  }

  private recordDraftUndoSnapshot(previous: WorkflowDraftDocument, next: WorkflowDraftDocument): void {
    if (previous === next || previous.Revision === next.Revision) return;
    this.draftUndoStack.push({
      Before: WithNormalizedWorkflowVisualRoots(structuredClone(previous)),
      After: WithNormalizedWorkflowVisualRoots(structuredClone(next)),
    });
    if (this.draftUndoStack.length > FlowAgentEditorComponent.MAX_DRAFT_HISTORY_ENTRIES) {
      this.draftUndoStack.shift();
    }
    this.draftRedoStack = [];
  }

  protected get effectiveShowPalette(): boolean {
    if (this.ShowPaletteOverride !== null) return this.ShowPaletteOverride;
    return this.isEditingActive;
  }

  protected get effectiveShowMinimap(): boolean {
    if (this.ShowMinimapOverride !== null) return this.ShowMinimapOverride;
    return this.prefShowMinimap;
  }

  protected get effectiveRoutingStyle(): FlowRoutingStyle {
    return this.RoutingStyleOverride ?? this.prefRoutingStyle;
  }

  private emitDraft(doc: WorkflowDraftDocument, historyAction: 'record' | 'undo' | 'redo' = 'record'): void {
    if (!this.EditMode || doc === this.draft) return;
    if (historyAction === 'record' && this.draft) {
      this.recordDraftUndoSnapshot(this.draft, doc);
    }
    this.draft = doc;
    this.drawDraft();
    if (this.diagramDocument && this.diagramCanvas) {
      this.diagramCanvas.LayoutDirection = this.EffectiveLayoutDirection;
      this.diagramCanvas.ApplyControlledDocument(this.diagramDocument, historyAction);
    }
    this.DraftDocumentChange.emit(doc);
    this.cdr.markForCheck();
  }

  private addDraftNode(type: string, name: string, position: FlowNode['Position'], from?: string): void {
    if (!this.draft || !this.EditMode) return;
    const added = AddDraftStep(this.draft, type, name, position, from);
    this.emitDraft(added.Document);
    this.StepSelected.emit(added.StepID);
  }

  // ── View Children ───────────────────────────────────────────
  @ViewChild('flowEditor') protected flowEditor: FlowEditorComponent | undefined;
  @ViewChild('diagramCanvas') protected diagramCanvas: DiagramCanvasComponent | undefined;

  // ── State ───────────────────────────────────────────────────
  protected nodes: FlowNode[] = [];
  protected connections: FlowConnection[] = [];
  protected nodeTypes: FlowNodeTypeConfig[] = AGENT_STEP_TYPE_CONFIGS;
  protected diagramDocument: DiagramDocument | null = null;
  protected workflowStencils: DiagramStencilDefinition[] = BuildWorkflowCanvasStencils(AGENT_STEP_TYPE_CONFIGS);
  protected agentDiagramOverlay: WorkflowDiagramOverlay | null = null;
  protected agentDisplayName = '';
  protected viewMode: AgentEditorViewMode = 'diagram';
  protected isLoading = true;
  protected isSaving = false;
  protected hasUnsavedChanges = false;
  protected lastSaved: Date | null = null;

  // Fullscreen self-contained edit mode
  protected fullscreenEditMode = false;
  protected showUnsavedDialog = false;

  // Entity data
  protected steps: MJAIAgentStepEntity[] = [];
  protected paths: MJAIAgentStepPathEntity[] = [];
  protected deletedStepIDs: string[] = [];
  protected deletedPathIDs: string[] = [];

  // Selected items
  protected selectedStep: MJAIAgentStepEntity | null = null;
  protected selectedConnection: FlowConnection | null = null;
  protected selectedPathEntity: MJAIAgentStepPathEntity | null = null;
  protected showPropertiesPanel = false;

  // Picker data (includes icon fields for node rendering)
  protected availableActions: Array<{ ID: string; Name: string; IconClass?: string | null }> = [];
  protected availablePrompts: PromptOption[] = [];
  protected availableAgents: Array<{ ID: string; Name: string; IconClass?: string | null; LogoURL?: string | null }> = [];
  protected decisionModelTypeID: string | null = null;

  // Permission state — cached once on init
  protected userCanUpdate = false;

  // User view preferences (persisted via UserInfoEngine; layoutDirection is ignored for Workflow drafts, §5.3)
  protected prefShowGrid = true;
  protected prefShowMinimap = true;
  protected prefShowLegend = false;
  protected prefLayoutDirection: FlowLayoutDirection = 'vertical';
  protected prefRoutingStyle: FlowRoutingStyle = 'orthogonal';

  private static readonly PREF_KEY = 'flow-editor/view-prefs';

  // Initial zoom state
  private needsInitialZoom = false;
  private resizeObserver: ResizeObserver | null = null;

  // Fullscreen DOM relocation state
  private originalParent: HTMLElement | null = null;
  private originalNextSibling: Node | null = null;
  private backdropElement: HTMLElement | null = null;

  constructor(
    private cdr: ChangeDetectorRef,
    private transformer: AgentFlowTransformerService,
    private elRef: ElementRef<HTMLElement>,
    private renderer: Renderer2
  ) {
    super();
  }

  // ── Lifecycle ───────────────────────────────────────────────

  ngOnInit(): void {
    this.isInitialized = true;
    // Built-in step types plus every registered domain step preset (FlowStepDomainPreset).
    this.nodeTypes = this.transformer.GetNodeTypeConfigs();
    this.loadViewPreferences();
    if (this.draft) {
      this.drawDraft();
      this.setupInitialZoomObserver();
      return;
    }
    this.checkUpdatePermission();
    if (this.AgentID) {
      this.loadAll();
    }
  }

  ngOnDestroy(): void {
    this.teardownResizeObserver();
    // Restore element to original parent if still in fullscreen
    if (this.FullScreen) {
      this.restoreFromFullscreen();
    }
  }

  ngAfterViewChecked(): void {
    this.syncAnnotationAccentTints();
  }

  /**
   * Mirrors `VisualAnnotationsByID[*].AccentToken` (or published overlay `AnnotationsByID[*].AccentToken`)
   * onto mounted `.mj-diagram-annotation` elements so semantic swatch tinting renders identically
   * in the Workflow canvas DOM without modifying `@memberjunction/diagram-core` (F-7).
   */
  private syncAnnotationAccentTints(): void {
    const hostEl = this.elRef?.nativeElement;
    if (!hostEl) return;
    const annotationEls = hostEl.querySelectorAll<HTMLElement>('.mj-diagram-annotation[data-annotation-id]');
    if (annotationEls.length === 0) return;
    const visualAnnotations = this.draft?.VisualAnnotationsByID ?? this.agentDiagramOverlay?.AnnotationsByID;
    for (const el of Array.from(annotationEls)) {
      const id = el.dataset['annotationId'];
      const accent = id ? visualAnnotations?.[id]?.AccentToken?.trim() : undefined;
      if (accent) {
        if (!el.classList.contains('mj-wf-annotation--tinted')) {
          el.classList.add('mj-wf-annotation--tinted');
        }
        if (el.style.getPropertyValue('--mj-diagram-annotation-accent') !== accent) {
          el.style.setProperty('--mj-diagram-annotation-accent', accent);
        }
      } else {
        if (el.classList.contains('mj-wf-annotation--tinted')) {
          el.classList.remove('mj-wf-annotation--tinted');
        }
        if (el.style.getPropertyValue('--mj-diagram-annotation-accent')) {
          el.style.removeProperty('--mj-diagram-annotation-accent');
        }
      }
    }
  }

  // ── Data Loading ────────────────────────────────────────────

  private async loadAll(): Promise<void> {
    this.isLoading = true;
    this.cdr.detectChanges();

    try {
      await Promise.all([
        this.loadStepsAndPaths(),
        this.loadPickerData()
      ]);
      if (!this.draft) this.rebuildFlowModel();
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();

      // Flag that we need an initial zoom; it will fire when the host element
      // first becomes visible (e.g. a collapsed accordion panel expands)
      this.setupInitialZoomObserver();
    }
  }

  private async loadStepsAndPaths(): Promise<void> {
    if (!this.AgentID) return;
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const [stepsResult, pathsResult, agentResult] = await rv.RunViews([
      {
        EntityName: 'MJ: AI Agent Steps',
        ExtraFilter: `AgentID='${this.AgentID}'`,
        OrderBy: 'Name ASC',
        ResultType: 'entity_object'
      },
      {
        EntityName: 'MJ: AI Agent Step Paths',
        ExtraFilter: `OriginStepID IN (SELECT ID FROM [__mj].[vwAIAgentSteps] WHERE AgentID='${this.AgentID}')`,
        OrderBy: 'Priority DESC',
        ResultType: 'entity_object'
      },
      {
        EntityName: 'MJ: AI Agents',
        ExtraFilter: `ID='${this.AgentID}'`,
        Fields: ['ID', 'Name', 'TypeConfiguration'],
        MaxRows: 1,
        ResultType: 'simple'
      }
    ]);

    this.steps = stepsResult.Success ? (stepsResult.Results as MJAIAgentStepEntity[]) : [];
    this.paths = pathsResult.Success ? (pathsResult.Results as MJAIAgentStepPathEntity[]) : [];
    const agentRow = agentResult?.Success && agentResult.Results?.length
      ? (agentResult.Results[0] as { Name?: string; TypeConfiguration?: string | null })
      : null;
    this.agentDisplayName = agentRow?.Name ?? '';
    this.agentDiagramOverlay = ParseAgentDiagramOverlay(agentRow?.TypeConfiguration);
    this.deletedStepIDs = [];
    this.deletedPathIDs = [];
  }

  private async loadPickerData(): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const [actionsResult, promptsResult, agentsResult, decisionModelTypeResult] = await rv.RunViews([
      {
        EntityName: 'MJ: Actions',
        Fields: ['ID', 'Name', 'IconClass'],
        ExtraFilter: `Status='Active'`,
        OrderBy: 'Name ASC',
        ResultType: 'simple'
      },
      {
        EntityName: 'MJ: AI Prompts',
        Fields: ['ID', 'Name', 'AIModelType', 'AIModelTypeID'],
        ExtraFilter: '',
        OrderBy: 'Name ASC',
        ResultType: 'simple'
      },
      {
        EntityName: 'MJ: AI Agents',
        Fields: ['ID', 'Name', 'IconClass', 'LogoURL'],
        ExtraFilter: this.AgentID ? `ID <> '${this.AgentID}'` : '',
        OrderBy: 'Name ASC',
        ResultType: 'simple'
      },
      {
        EntityName: 'MJ: AI Model Types',
        ExtraFilter: "Name='Decision'",
        Fields: ['ID'],
        ResultType: 'simple'
      }
    ]);

    this.availableActions = actionsResult.Success
      ? (actionsResult.Results as Array<{ ID: string; Name: string; IconClass?: string | null }>)
      : [];
    this.availablePrompts = promptsResult.Success
      ? (promptsResult.Results as PromptOption[])
      : [];
    this.availableAgents = agentsResult.Success
      ? (agentsResult.Results as Array<{ ID: string; Name: string; IconClass?: string | null; LogoURL?: string | null }>)
      : [];
    this.decisionModelTypeID = decisionModelTypeResult.Success && decisionModelTypeResult.Results && decisionModelTypeResult.Results.length > 0
      ? (decisionModelTypeResult.Results[0] as { ID: string }).ID
      : null;
  }

  private rebuildFlowModel(): void {
    this.refreshRunCheck();
    this.nodes = this.transformer.StepsToNodes(
      this.steps,
      this.availableActions,
      this.availableAgents,
      this.runProblems,
      this.agentDiagramOverlay
    );
    this.connections = this.transformer.PathsToConnections(this.paths, this.runProblems);
    this.drawnPathProblems = this.pathProblemSignature();
    if (!this.draft && this.agentDiagramOverlay && this.AgentID) {
      this.diagramDocument = BuildReadOnlyEntityCanvasDocument(
        this.AgentID,
        this.agentDisplayName,
        this.steps,
        this.paths,
        this.agentDiagramOverlay,
        this.nodeTypes
      );
    }
  }

  // ── Run check ───────────────────────────────────────────────

  /**
   * Why the flow would not run as it stands — the runtime compiler's and validator's refusals, placed on
   * the steps and paths they are about (see {@link CheckFlowRun}). Rechecked on every change and before
   * a save. A save is not blocked by it: an unfinished flow is still worth saving, and the dispatcher
   * refuses a flow that cannot run before any of it does.
   */
  public get RunProblems(): readonly FlowRunProblem[] {
    return this.runProblems;
  }

  /** The heading of the run-check banner. */
  public get RunProblemsTitle(): string {
    const count = this.runProblems.length;
    return `${count} ${count === 1 ? 'problem' : 'problems'} would stop this flow from running`;
  }

  private runProblems: FlowRunProblem[] = [];

  /** The path problems the canvas last drew, so connections are rebuilt only when they change. */
  private drawnPathProblems = '';

  private refreshRunCheck(): void {
    this.runProblems = CheckFlowRun(this.steps, this.paths);
  }

  /** Rechecks the flow and re-marks the canvas with the result. */
  private applyRunCheck(): void {
    this.refreshRunCheck();
    this.markRunProblems();
  }

  /**
   * Re-marks every node and path with the last run check. A change to one step — a renamed question, a
   * removed option — can break a path or a fork elsewhere in the flow. Only nodes whose warning changed
   * are pushed to the canvas, and connections are rebuilt only when a path's problems changed.
   */
  private markRunProblems(): void {
    for (const node of this.nodes) {
      const step = this.steps.find(s => UUIDsEqual(s.ID, node.ID));
      if (!step) continue;
      const message = this.transformer.BuildNodeWarning(step, this.runProblems) ?? undefined;
      const status = message ? 'warning' : this.transformer.MapStepStatus(step.Status);
      if (status === node.Status && message === node.StatusMessage) continue;
      node.Status = status;
      node.StatusMessage = message;
      this.flowEditor?.UpdateNode(node.ID, { Status: status, StatusMessage: message });
    }

    const pathProblems = this.pathProblemSignature();
    if (pathProblems !== this.drawnPathProblems) {
      this.drawnPathProblems = pathProblems;
      this.connections = this.transformer.PathsToConnections(this.paths, this.runProblems);
    }
  }

  /** The path problems of the last run check, as one comparable string. */
  private pathProblemSignature(): string {
    return JSON.stringify(this.runProblems.filter(p => p.PathID).map(p => [p.PathID, p.Message]));
  }

  /**
   * Observe the host element's size. When it transitions from zero to non-zero height
   * (i.e. the collapsed panel expands), trigger the initial auto-arrange or zoom-to-fit.
   */
  private setupInitialZoomObserver(): void {
    if (this.nodes.length === 0) return;

    this.needsInitialZoom = true;
    this.teardownResizeObserver();

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = entry.contentRect.height;
        if (height > 0 && this.needsInitialZoom) {
          this.needsInitialZoom = false;
          this.teardownResizeObserver();
          // Short delay for Foblex canvas to finish its own init after becoming visible
          setTimeout(() => this.applyInitialZoom(), 100);
        }
      }
    });

    this.resizeObserver.observe(this.elRef.nativeElement);
  }

  private applyInitialZoom(): void {
    if (!this.flowEditor || this.nodes.length === 0) return;
    const allAtOrigin = this.nodes.every(n => n.Position.X === 0 && n.Position.Y === 0);
    if (allAtOrigin) {
      this.flowEditor.AutoArrange();
    } else {
      this.flowEditor.ZoomToFit();
    }
  }

  private teardownResizeObserver(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  // ── Save ────────────────────────────────────────────────────

  /**
   * Saves the flow on its own — creates a transaction, queues everything into it, submits.
   *
   * Used when this editor owns the save (the standalone / fullscreen self-contained mode). A host
   * that owns the record's save should call {@link QueueSaveInto} instead so the flow lands in the
   * same transaction as the rest of the record.
   */
  async Save(): Promise<void> {
    if (this.draft) return;
    if (this.agentDiagramOverlay) {
      throw new Error('This Flow carries a diagram overlay and must be edited via Workflow Studio draft.');
    }
    if (this.isSaving || !this.AgentID) return;
    this.isSaving = true;
    this.cdr.detectChanges();

    try {
      const p = this.ProviderToUse;
      const tg = await p.CreateTransactionGroup();
      await this.QueueSaveInto(tg);

      if (!await tg.Submit()) {
        console.error('Failed to save flow — all changes have been rolled back');
        return;
      }

      this.MarkSaved();
      // Exit self-contained fullscreen edit mode after successful save
      if (this.fullscreenEditMode) {
        this.fullscreenEditMode = false;
      }
      this.FlowSaved.emit();
    } catch (err) {
      console.error('Error saving flow:', err);
    } finally {
      this.isSaving = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Queues every step and path change onto a transaction the CALLER owns and will submit.
   *
   * Split out of {@link Save} so a host form can make the flow part of the record's own atomic save
   * rather than a second, separate one. Two independent saves is how a record ends up looking saved
   * while the user's step edits are gone — the form succeeds, the flow fails, and nothing says so.
   *
   * Deliberately does NOT submit and does NOT clear dirty state: the caller decides whether the
   * transaction commits, and only the caller knows whether it did. Call {@link MarkSaved} after a
   * successful submit.
   */
  public async QueueSaveInto(tg: TransactionGroupBase): Promise<void> {
    if (this.draft) return;
    if (this.agentDiagramOverlay) {
      throw new Error('This Flow carries a diagram overlay and must be edited via Workflow Studio draft.');
    }
    // Positions live on the canvas until asked for, so pull them onto the entities first — otherwise
    // a drag made just before saving is the one change that does not persist.
    this.syncPositionsFromCanvas();
    // What is saved is what the run check last judged, so the banner never describes an older flow.
    this.applyRunCheck();

    await this.queueRemovedEntitiesForDelete(tg);

    for (const step of this.steps) {
      step.TransactionGroup = tg;
      await step.Save();
    }

    for (const path of this.paths) {
      path.TransactionGroup = tg;
      await path.Save();
    }
  }

  /** Clears dirty state after the owning transaction actually committed. */
  public MarkSaved(): void {
    this.deletedPathIDs = [];
    this.deletedStepIDs = [];
    this.hasUnsavedChanges = false;
    this.lastSaved = new Date();
    this.cdr.detectChanges();
  }

  /** Whether the flow holds edits that have not been written yet. Read by a host that owns the save. */
  public get HasUnsavedChanges(): boolean {
    return this.hasUnsavedChanges;
  }

  private syncPositionsFromCanvas(): void {
    this.syncPositionsToEntities();
  }

  /** Write current FlowNode positions back to the underlying step entities.
   *  Called on every node move so that rebuildFlowModel() never loses drag changes. */
  private syncPositionsToEntities(): void {
    for (const node of this.nodes) {
      const step = this.steps.find(s => UUIDsEqual(s.ID, node.ID));
      if (step) {
        this.transformer.ApplyNodePosition(step, node);
      }
    }
  }

  private async queueRemovedEntitiesForDelete(tg: TransactionGroupBase): Promise<void> {
    const p = this.ProviderToUse;

    for (const pathId of this.deletedPathIDs) {
      const pathEntity = await p.GetEntityObject<MJAIAgentStepPathEntity>('MJ: AI Agent Step Paths', p.CurrentUser);
      await pathEntity.InnerLoad(CompositeKey.FromID(pathId));
      pathEntity.TransactionGroup = tg;
      await pathEntity.Delete();
    }

    for (const stepId of this.deletedStepIDs) {
      const stepEntity = await p.GetEntityObject<MJAIAgentStepEntity>('MJ: AI Agent Steps', p.CurrentUser);
      await stepEntity.InnerLoad(CompositeKey.FromID(stepId));
      stepEntity.TransactionGroup = tg;
      await stepEntity.Delete();
    }
  }

  // ── Flow Editor Event Handlers ──────────────────────────────

  /**
   * A new, empty step entity from the editor's provider. The one place a step is created, so a host or
   * a spec can supply its own.
   */
  protected async CreateStepEntity(): Promise<MJAIAgentStepEntity> {
    const p = this.ProviderToUse;
    return p.GetEntityObject<MJAIAgentStepEntity>('MJ: AI Agent Steps', p.CurrentUser);
  }

  protected async onNodeAdded(event: FlowNodeAddedEvent): Promise<void> {
    if (this.draft) return this.addDraftNode(event.Node.Type, event.Node.Label, event.DropPosition);
    if (!this.AgentID) return;
    // A domain preset entry (`preset:<key>`) becomes a step of the preset's base type. A preset that
    // was unregistered between building the palette and the drop is refused rather than persisted
    // as an unknown step type the runtime could never run.
    const presetKey = PresetKeyFromNodeType(event.Node.Type);
    const preset = presetKey ? FlowStepDomainPresetRegistry.Instance.GetPreset(presetKey) : null;
    if (presetKey && !preset) {
      console.warn(`[FlowAgentEditor] Domain step preset '${presetKey}' is no longer registered; nothing was added.`);
      return;
    }

    const step = await this.CreateStepEntity();
    step.NewRecord(); // This generates a UUID immediately - available before Save()
    step.AgentID = this.AgentID;
    step.Name = event.Node.Label;
    step.StepType = preset ? preset.BaseStepType : event.Node.Type as MJAIAgentStepEntity['StepType'];
    step.Status = 'Active';
    step.StartingStep = this.steps.length === 0; // First step is starting step
    step.PositionX = Math.round(event.DropPosition.X);
    step.PositionY = Math.round(event.DropPosition.Y);
    step.OnErrorBehavior = 'fail';
    step.RetryCount = 0;
    step.TimeoutSeconds = 600;

    if (step.StepType === 'Decision') {
      step.PromptID = null;
      const key = GenerateUniqueDecisionKey(this.steps);
      step.Configuration = JSON.stringify({ key, state: 'payload', questions: {} }, null, 2);
    }
    if (IsWaitingStepType(step.StepType)) {
      // Each starts with a shape the runtime accepts, so a just-dropped step is not already red.
      step.Configuration = DefaultWaitingStepConfiguration(step.StepType);
    }
    if (preset) {
      this.ApplyDomainPreset(step, preset);
    }

    // Add the unsaved step to the array - it already has a UUID from NewRecord()
    // This allows connections to be drawn immediately without waiting for a database save
    this.steps.push(step);
    this.refreshRunCheck();

    // Build a FlowNode using the entity's pre-generated ID so Foblex can track it
    const newNode = this.transformer.StepToNode(step, this.availableActions, this.availableAgents, this.runProblems);
    this.nodes.push(newNode);
    this.markRunProblems();
    this.markDirty();

    // Select the new node
    setTimeout(() => {
      this.flowEditor?.SelectNode(step.ID);
      this.onNodeSelected(newNode);
    }, 100);

    this.cdr.detectChanges();
  }

  /**
   * Fills a just-created step from a domain step preset: its base type, its default name, and its
   * configuration layered over the base type's own starting configuration. A protected extension
   * point so a host editor can add domain-specific wiring (resolving an action by name, say).
   */
  protected ApplyDomainPreset(step: MJAIAgentStepEntity, preset: FlowStepDomainPreset): void {
    const applied = ApplyFlowStepDomainPreset(preset, step.Configuration);
    step.StepType = applied.StepType;
    step.Name = applied.Name;
    step.Configuration = applied.Configuration;
  }

  protected async onConnectionCreated(event: FlowConnectionCreatedEvent): Promise<void> {
    if (this.draft) return this.emitDraft(ConnectDraft(this.draft, event.SourceNodeID, event.TargetNodeID));
    if (!this.AgentID) return;

    // Prevent duplicate
    const exists = this.paths.some(
      p => UUIDsEqual(p.OriginStepID, event.SourceNodeID) && UUIDsEqual(p.DestinationStepID, event.TargetNodeID)
    );
    if (exists) return;

    const p = this.ProviderToUse;
    const path = await p.GetEntityObject<MJAIAgentStepPathEntity>('MJ: AI Agent Step Paths', p.CurrentUser);
    path.NewRecord(); // Generates UUID immediately - available before Save()
    path.OriginStepID = event.SourceNodeID;
    path.DestinationStepID = event.TargetNodeID;
    path.Priority = 0;

    // Add unsaved path to the array - save will happen on main Save() button
    this.paths.push(path);
    this.rebuildFlowModel();
    this.markDirty();
    this.cdr.detectChanges();
  }

  protected onNodeSelected(node: FlowNode | null): void {
    if (this.draft) return this.StepSelected.emit(node?.ID ?? null);
    if (node) {
      this.selectedStep = this.steps.find(s => UUIDsEqual(s.ID, node.ID)) ?? null;
      this.selectedConnection = null;
      this.selectedPathEntity = null;
      this.showPropertiesPanel = true;
      this.StepSelected.emit(this.selectedStep?.ID ?? null);
    } else {
      this.selectedStep = null;
      // Only hide the panel if no connection is currently selected.
      // When the user clicks a connection, Foblex fires NodeSelected(null) AND
      // ConnectionSelected(conn) — we must not let the null-node event hide
      // the panel that the connection event just opened.
      if (!this.selectedConnection) {
        this.showPropertiesPanel = false;
      }
      this.StepSelected.emit(null);
    }
    this.cdr.detectChanges();
  }

  protected onConnectionSelected(conn: FlowConnection | null): void {
    if (this.draft) return this.PathSelected.emit(conn?.ID ?? null);
    if (conn) {
      this.selectedConnection = conn;
      this.selectedPathEntity = this.paths.find(p => UUIDsEqual(p.ID, conn.ID)) ?? null;
      this.selectedStep = null;
      this.showPropertiesPanel = true;
    } else {
      this.selectedConnection = null;
      this.selectedPathEntity = null;
    }
    this.cdr.detectChanges();
  }

  protected onNodeRemoved(node: FlowNode): void {
    if (this.draft) {
      if (this.draft.StepsByID[node.ID]) this.emitDraft(ApplyWorkflowDraftOperation(this.draft,
        { Type: 'remove_step', StepID: node.ID, ExpectedRevision: this.draft.Revision }));
      return;
    }
    const step = this.steps.find(s => UUIDsEqual(s.ID, node.ID));
    if (step) {
      // Track for deletion on save (only if it was previously saved)
      if (step.IsSaved) {
        this.deletedStepIDs.push(step.ID);
        // Also mark paths connected to this step for deletion
        const connectedPaths = this.paths.filter(
          p => UUIDsEqual(p.OriginStepID, step.ID) || UUIDsEqual(p.DestinationStepID, step.ID)
        );
        for (const path of connectedPaths) {
          if (path.IsSaved) {
            this.deletedPathIDs.push(path.ID);
          }
        }
      }
      this.steps = this.steps.filter(s => !UUIDsEqual(s.ID, node.ID));
      this.paths = this.paths.filter(
        p => !UUIDsEqual(p.OriginStepID, node.ID) && !UUIDsEqual(p.DestinationStepID, node.ID)
      );
      this.applyRunCheck();
      this.markDirty();
    }
  }

  protected onConnectionRemoved(conn: FlowConnection): void {
    if (this.draft) {
      if (this.draft.PathsByID[conn.ID]) this.emitDraft(ApplyWorkflowDraftOperation(this.draft,
        { Type: 'remove_path', PathID: conn.ID, ExpectedRevision: this.draft.Revision }));
      return;
    }
    const path = this.paths.find(p => UUIDsEqual(p.ID, conn.ID));
    if (path) {
      if (path.IsSaved) {
        this.deletedPathIDs.push(path.ID);
      }
      this.paths = this.paths.filter(p => !UUIDsEqual(p.ID, conn.ID));
      this.applyRunCheck();
      this.markDirty();
    }
  }

  protected onConnectionReassigned(event: FlowConnectionReassignedEvent): void {
    if (this.draft) return this.emitDraft(ApplyWorkflowDraftOperation(this.draft,
      { Type: 'update_path', PathID: event.ConnectionID, ExpectedRevision: this.draft.Revision,
        Changes: { OriginStepID: event.NewSourceNodeID, DestinationStepID: event.NewTargetNodeID } }));
    const path = this.paths.find(p => UUIDsEqual(p.ID, event.ConnectionID));
    if (!path) return;

    // Update the entity's origin/destination to match the new visual endpoints
    path.OriginStepID = event.NewSourceNodeID;
    path.DestinationStepID = event.NewTargetNodeID;

    // Rebuild all connections so sibling-based visual logic recalculates
    // (e.g., Default vs Duplicate Default labels depend on sibling analysis)
    this.rebuildFlowModel();
    this.markDirty();
    this.cdr.detectChanges();
  }

  protected onNodesChanged(nodes: FlowNode[]): void {
    if (this.draft) {
      if (!this.isEditingActive) {
        this.readonlyDraftPositions.clear();
        for (const node of nodes) {
          this.readonlyDraftPositions.set(node.ID, { ...node.Position });
        }
        this.nodes = nodes;
        return;
      }
      return this.emitDraft(MoveDraftNodes(this.draft, nodes));
    }
    this.nodes = nodes;
    // Sync canvas positions back to entities immediately so that
    // any subsequent rebuildFlowModel() preserves drag changes.
    this.syncPositionsToEntities();
    this.markDirty(); 
  }

  protected onConnectionsChanged(connections: FlowConnection[]): void {
    if (this.draft) return;
    this.connections = connections;
    this.markDirty();
  }

  // ── Properties Panel Events ─────────────────────────────────

  protected onStepChanged(step: MJAIAgentStepEntity): void {
    this.refreshRunCheck();
    // Update the corresponding flow node in-place and push to generic editor
    const node = this.nodes.find(n => UUIDsEqual(n.ID, step.ID));
    if (node) {
      const newLabel = step.Name;
      const newSubtitle = this.transformer.BuildStepSubtitle(step);
      const baseStatus = this.transformer.MapStepStatus(step.Status);
      const warningMessage = this.transformer.BuildNodeWarning(step, this.runProblems);
      const newStatus = warningMessage ? 'warning' : baseStatus;
      const newIsStart = step.StartingStep === true;

      node.Label = newLabel;
      node.Subtitle = newSubtitle;
      node.Status = newStatus;
      node.StatusMessage = warningMessage ?? undefined;
      node.IsStartNode = newIsStart;

      // Update input port disabled state for starting steps
      const inputPort = node.Ports.find(p => p.Direction === 'input');
      if (inputPort) {
        inputPort.Disabled = newIsStart;
      }

      // Re-resolve icon from picker data (handles action/agent assignment changes)
      const resolved = this.transformer.ResolveStepIcon(step, this.availableActions, this.availableAgents);
      node.Icon = resolved.Icon;
      if (!node.Data) node.Data = {};
      node.Data['LogoURL'] = resolved.LogoURL ?? null;

      // For loop nodes, rebuild the loop-specific Data properties so the
      // inner body card updates immediately when the user changes body type / config
      if (step.StepType === 'ForEach' || step.StepType === 'While') {
        this.updateLoopNodeData(step, node);
      }

      // Push visual update to the generic flow editor (creates new object ref for OnPush)
      this.flowEditor?.UpdateNode(step.ID, {
        Label: newLabel,
        Subtitle: newSubtitle,
        Status: newStatus,
        StatusMessage: warningMessage ?? undefined,
        IsStartNode: newIsStart,
        Icon: resolved.Icon,
        Data: node.Data
      });
    }
    this.markRunProblems();
    this.markDirty();
    this.cdr.detectChanges();
  }

  /** Update loop-specific data fields on a FlowNode from the step entity */
  private updateLoopNodeData(step: MJAIAgentStepEntity, node: FlowNode): void {
    if (!node.Data) node.Data = {};
    // Delegate to the transformer's public methods for consistency
    const bodyType = step.LoopBodyType;
    node.Data['LoopBodyType'] = bodyType ?? null;
    node.Data['LoopBodyName'] = this.resolveLoopBodyNameFromStep(step);
    node.Data['LoopBodyIcon'] = this.getBodyTypeIcon(bodyType);
    node.Data['LoopBodyColor'] = this.getBodyTypeColor(bodyType);
    node.Data['LoopIterationSummary'] = this.transformer.BuildLoopIterationSummary(step);
  }

  private resolveLoopBodyNameFromStep(step: MJAIAgentStepEntity): string | null {
    switch (step.LoopBodyType) {
      case 'Action': return step.Action ?? null;
      case 'Prompt': return step.Prompt ?? null;
      case 'Sub-Agent': return step.SubAgent ?? null;
      default: return null;
    }
  }

  private getBodyTypeIcon(bodyType: string | null): string {
    switch (bodyType) {
      case 'Action': return 'fa-bolt';
      case 'Prompt': return 'fa-comment-dots';
      case 'Sub-Agent': return 'fa-robot';
      default: return 'fa-circle-nodes';
    }
  }

  private getBodyTypeColor(bodyType: string | null): string {
    switch (bodyType) {
      case 'Action': return '#3B82F6';
      case 'Prompt': return '#8B5CF6';
      case 'Sub-Agent': return '#10B981';
      default: return '#6B7280';
    }
  }

  protected onPathChanged(path: MJAIAgentStepPathEntity): void {
    // Rebuild all connections from the same origin since always/conditional logic
    // depends on sibling paths (e.g., "Default" label only appears when siblings exist)
    this.rebuildFlowModel();
    this.markDirty();
    this.cdr.detectChanges();
  }

  protected onDeleteStepRequested(step: MJAIAgentStepEntity): void {
    const node = this.nodes.find(n => UUIDsEqual(n.ID, step.ID));
    if (node) {
      this.flowEditor?.SelectNode(step.ID);
      this.flowEditor?.DeleteSelected();
    }
    this.showPropertiesPanel = false;
    this.selectedStep = null;
    this.cdr.detectChanges();
  }

  protected onDeletePathRequested(path: MJAIAgentStepPathEntity): void {
    const conn = this.connections.find(c => UUIDsEqual(c.ID, path.ID));
    if (conn) {
      if (path.IsSaved) {
        this.deletedPathIDs.push(path.ID);
      }
      this.paths = this.paths.filter(p => !UUIDsEqual(p.ID, path.ID));
      this.rebuildFlowModel();
      this.markDirty();
    }
    this.showPropertiesPanel = false;
    this.selectedConnection = null;
    this.selectedPathEntity = null;
    this.cdr.detectChanges();
  }

  protected onCloseProperties(): void {
    this.showPropertiesPanel = false;
    this.flowEditor?.ClearSelection();
  }

  // ── View & UI Controls ──────────────────────────────────────

  protected toggleViewMode(): void {
    this.viewMode = this.viewMode === 'diagram' ? 'list' : 'diagram';
    this.cdr.detectChanges();
  }

  /** Whether editing is currently allowed — combines parent EditMode + fullscreen self-contained edit */
  get IsEditingActive(): boolean {
    return this.EditMode || this.fullscreenEditMode;
  }

  /** @deprecated Use {@link IsEditingActive}. */
  get isEditingActive(): boolean {
    return this.IsEditingActive;
  }

  protected toggleFullscreenEditMode(): void {
    this.fullscreenEditMode = !this.fullscreenEditMode;
    this.cdr.detectChanges();
  }

  protected cancelFullscreenEdit(): void {
    if (this.hasUnsavedChanges) {
      // Reload to discard changes
      this.fullscreenEditMode = false;
      this.hasUnsavedChanges = false;
      this.loadAll();
    } else {
      this.fullscreenEditMode = false;
      this.cdr.detectChanges();
    }
  }

  protected toggleFullScreen(): void {
    if (this.FullScreen && this.hasUnsavedChanges) {
      this.showUnsavedDialog = true;
      this.cdr.detectChanges();
      return;
    }
    this.performFullscreenToggle();
  }

  protected onUnsavedDialogSave(): void {
    this.showUnsavedDialog = false;
    this.Save().then(() => this.performFullscreenToggle());
  }

  protected onUnsavedDialogDiscard(): void {
    this.showUnsavedDialog = false;
    this.hasUnsavedChanges = false;
    this.fullscreenEditMode = false;
    this.performFullscreenToggle();
    // Reload original data
    this.loadAll();
  }

  protected onUnsavedDialogCancel(): void {
    this.showUnsavedDialog = false;
    this.cdr.detectChanges();
  }

  private performFullscreenToggle(): void {
    this.FullScreen = !this.FullScreen;

    if (this.FullScreen) {
      this.moveToBodyForFullscreen();
    } else {
      this.fullscreenEditMode = false;
      this.restoreFromFullscreen();
    }

    this.FullScreenToggled.emit(this.FullScreen);
    this.cdr.detectChanges();
    // Re-fit after layout change
    setTimeout(() => this.flowEditor?.ZoomToFit(), 200);
  }

  private moveToBodyForFullscreen(): void {
    const hostEl = this.elRef.nativeElement;
    this.originalParent = hostEl.parentElement;
    this.originalNextSibling = hostEl.nextSibling;

    // Create backdrop as a separate body-level element so it covers everything
    this.backdropElement = this.renderer.createElement('div');
    this.renderer.addClass(this.backdropElement, 'mj-agent-editor-backdrop');
    this.renderer.listen(this.backdropElement, 'click', () => this.toggleFullScreen());
    this.renderer.appendChild(document.body, this.backdropElement);

    // Move the host element to body — @HostBinding applies the fixed-position class
    this.renderer.appendChild(document.body, hostEl);
  }

  private restoreFromFullscreen(): void {
    // Remove backdrop
    if (this.backdropElement) {
      this.renderer.removeChild(document.body, this.backdropElement);
      this.backdropElement = null;
    }

    // Restore host element to original position
    if (!this.originalParent) return;
    const hostEl = this.elRef.nativeElement;
    if (this.originalNextSibling) {
      this.renderer.insertBefore(this.originalParent, hostEl, this.originalNextSibling);
    } else {
      this.renderer.appendChild(this.originalParent, hostEl);
    }
    this.originalParent = null;
    this.originalNextSibling = null;
  }

  protected onStepClickedInList(step: MJAIAgentStepEntity): void {
    this.selectedStep = step;
    this.selectedConnection = null;
    this.selectedPathEntity = null;
    this.showPropertiesPanel = true;
    if (this.viewMode === 'split') {
      this.flowEditor?.SelectNode(step.ID);
      this.flowEditor?.CenterOnNode(step.ID);
    }
    this.StepSelected.emit(step.ID);
    this.cdr.detectChanges();
  }

  /** Clicking `+` on a node's output port adds a connected Action step immediately downstream. */
  protected async onNodeQuickAddClicked(sourceNode: FlowNode): Promise<void> {
    if (this.draft) return this.addDraftNode('Action', 'New action',
      { X: sourceNode.Position.X + 280, Y: sourceNode.Position.Y }, sourceNode.ID);
    if (!this.AgentID || !this.IsEditingActive) return;
    const offsetX = this.prefLayoutDirection === 'horizontal' ? 280 : 0;
    const offsetY = this.prefLayoutDirection === 'horizontal' ? 0 : 160;
    const pos = { X: Math.round(sourceNode.Position.X + offsetX), Y: Math.round(sourceNode.Position.Y + offsetY) };
    const step = await this.CreateStepEntity();
    step.NewRecord();
    step.AgentID = this.AgentID;
    step.Name = `Step ${this.steps.length + 1}`;
    step.StepType = 'Action';
    step.Status = 'Active';
    step.StartingStep = this.steps.length === 0;
    step.PositionX = pos.X;
    step.PositionY = pos.Y;
    step.OnErrorBehavior = 'fail';
    step.RetryCount = 0;
    step.TimeoutSeconds = 600;
    this.steps.push(step);

    const p = this.ProviderToUse;
    const path = await p.GetEntityObject<MJAIAgentStepPathEntity>('MJ: AI Agent Step Paths', p.CurrentUser);
    path.NewRecord();
    path.OriginStepID = sourceNode.ID;
    path.DestinationStepID = step.ID;
    path.Priority = 0;
    this.paths.push(path);

    this.rebuildFlowModel();
    this.markDirty();
    this.selectedStep = step;
    this.selectedConnection = null;
    this.selectedPathEntity = null;
    this.showPropertiesPanel = true;
    this.StepSelected.emit(step.ID);
    this.cdr.detectChanges();
    setTimeout(() => this.flowEditor?.SelectNode(step.ID), 80);
  }

  // ── Keyboard Shortcuts ─────────────────────────────────────

  @HostListener('document:keydown.escape')
  protected onEscapeKey(): void {
    if (this.showUnsavedDialog) {
      this.onUnsavedDialogCancel();
    } else if (this.FullScreen) {
      this.toggleFullScreen();
    }
  }

  // ── Permission Check ────────────────────────────────────────

  private checkUpdatePermission(): void {
    const p = this.ProviderToUse;
    const entity = p.EntityByName('MJ: AI Agents');
    if (entity) {
      const perms = entity.GetUserPermisions(p.CurrentUser);
      this.userCanUpdate = perms?.CanUpdate === true;
    }
  }

  // ── View Preference Persistence ─────────────────────────────

  /** Re-reads `flow-editor/view-prefs` from UserInfoEngine. Draft layout direction is isolated and never overwritten (§5.3). */
  public ReloadViewPreferences(): void {
    this.loadViewPreferences();
  }

  private readStoredLayoutDirection(): FlowLayoutDirection | null {
    let raw: string | undefined;
    try {
      raw = UserInfoEngine.Instance.GetSetting(FlowAgentEditorComponent.PREF_KEY);
    } catch {
      return null;
    }
    if (!raw) return null;
    try {
      const prefs = JSON.parse(raw) as { layoutDirection?: FlowLayoutDirection };
      return prefs.layoutDirection === 'horizontal' || prefs.layoutDirection === 'vertical'
        ? prefs.layoutDirection
        : null;
    } catch {
      return null;
    }
  }

  private loadViewPreferences(): void {
    let raw: string | undefined;
    try {
      raw = UserInfoEngine.Instance.GetSetting(FlowAgentEditorComponent.PREF_KEY);
    } catch {
      return;
    }
    if (raw) {
      try {
        const prefs = JSON.parse(raw) as {
          grid?: boolean;
          minimap?: boolean;
          legend?: boolean;
          layoutDirection?: FlowLayoutDirection;
          routingStyle?: FlowRoutingStyle;
        };
        if (prefs.grid != null) this.prefShowGrid = prefs.grid;
        if (prefs.minimap != null) this.prefShowMinimap = prefs.minimap;
        if (prefs.legend != null) this.prefShowLegend = prefs.legend;
        // Always load stored layoutDirection so toggling other view prefs while a draft is open
        // never clobbers the user's saved classic preference; EffectiveLayoutDirection already ignores it for drafts (§5.3).
        if (prefs.layoutDirection === 'horizontal' || prefs.layoutDirection === 'vertical') {
          this.prefLayoutDirection = prefs.layoutDirection;
        }
        if (prefs.routingStyle === 'orthogonal' || prefs.routingStyle === 'curved') {
          this.prefRoutingStyle = prefs.routingStyle;
        }
      } catch {
        // Ignore malformed preference data
      }
    }
  }

  private saveViewPreferences(): void {
    // Carry any stored classic layoutDirection through unchanged while a Workflow draft is open (§5.3).
    const layoutDirection = this.draft
      ? (this.readStoredLayoutDirection() ?? this.prefLayoutDirection)
      : this.prefLayoutDirection;
    const prefs = JSON.stringify({
      grid: this.prefShowGrid,
      minimap: this.prefShowMinimap,
      legend: this.prefShowLegend,
      layoutDirection,
      routingStyle: this.prefRoutingStyle
    });
    // Fire-and-forget — preference save errors are non-critical
    try {
      UserInfoEngine.Instance.SetSettingDebounced(FlowAgentEditorComponent.PREF_KEY, prefs);
    } catch {
      // Engine not bootstrapped in isolated DOM tests
    }
  }

  protected onLayoutDirectionPrefChanged(direction: FlowLayoutDirection): void {
    if (this.draft) {
      // Drafts own direction inside VisualSettings.Direction and never write flow-editor/view-prefs.layoutDirection (§5.3).
      if (!this.IsEditingActive) return;
      const nextDir = LayoutDirectionToWorkflowDirection(direction);
      const updated = ApplyWorkflowVisualOperation(this.draft, {
        ExpectedRevision: this.draft.Revision,
        Type: 'set_visual_direction',
        Direction: nextDir,
        Relayout: true,
      });
      this.emitDraft(updated);
      return;
    }
    this.prefLayoutDirection = direction;
    this.saveViewPreferences();
  }

  protected onRoutingStylePrefChanged(style: FlowRoutingStyle): void {
    this.prefRoutingStyle = style;
    this.RoutingStyleChanged.emit(style);
    this.saveViewPreferences();
  }

  protected onGridPrefChanged(show: boolean): void {
    this.prefShowGrid = show;
    this.saveViewPreferences();
  }

  protected onMinimapPrefChanged(show: boolean): void {
    this.prefShowMinimap = show;
    this.MinimapChanged.emit(show);
    this.saveViewPreferences();
  }

  protected onLegendPrefChanged(show: boolean): void {
    this.prefShowLegend = show;
    this.saveViewPreferences();
  }

  // ── Helpers ─────────────────────────────────────────────────

  private markDirty(): void {
    if (!this.hasUnsavedChanges) {
      this.hasUnsavedChanges = true;
      this.FlowChanged.emit(true);
    }
  }
}
