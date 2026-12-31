import { Component, EventEmitter, inject, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { DataSnapshot, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
  ArtifactNavigationAnchor,
  BaseArtifactViewerPluginComponent,
  DocumentCollaborationService,
  type NavigationRequest,
  PrintHtmlInSandboxedIframe,
  SerializeSvgToDataUrl,
} from '@memberjunction/ng-artifacts';
import {
  BuildWhiteboardExportHtml,
  BuildWhiteboardExportSvg,
  ParseBoardStateJson,
  RealtimeWhiteboardHostComponent,
  WhiteboardSnapshotComponent,
  WhiteboardState,
  type WhiteboardNativeWidgetIntentEvent,
} from '@memberjunction/ng-whiteboard';
import {
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  type WhiteboardArtifactExportVisual,
  type WhiteboardArtifactItem,
} from '@memberjunction/whiteboard-core';
import {
  WhiteboardArtifactSessionService,
  type WhiteboardArtifactLiveLoader,
} from './native/whiteboard-artifact-session.service';
import { WhiteboardDiagramWidgetComponent } from './native/whiteboard-diagram-widget.component';

/**
 * ARTIFACT VIEWER PLUGIN for saved and inline OLE whiteboards (§ 3.4.1 / D12).
 *
 * Supports two modes controlled by `[readonly]`:
 * 1. **Read-Only Mode (`[readonly]="true"`, default)**: Renders `<mj-whiteboard-snapshot>`
 *    with export controls (Download HTML / Download SVG / Print).
 * 2. **Inline OLE Canvas Mode (`[readonly]="false"`)**: Renders the full interactive
 *    `<mj-realtime-whiteboard-host [State]="EditableBoardState" [ShowFocusToggle]="false">`
 *    canvas (pen, sticky notes, shapes, connectors, text, undo/redo, zoom/pan, pages) and
 *    emits `ContentCommitted` with `state.ToJSON()` when the user commits edits.
 *
 * Resolved dynamically by the artifact plugin host via the MJ ClassFactory (keyed by the
 * artifact type's DriverClass), which instantiates the class ONCE with a bare `new` to
 * discover the component type — so this class must stay constructible outside an Angular
 * injection context (no `inject()` field initializers, no constructor DI).
 */
@Component({
  standalone: true,
  selector: 'mj-whiteboard-artifact-viewer',
  imports: [WhiteboardSnapshotComponent, RealtimeWhiteboardHostComponent, WhiteboardDiagramWidgetComponent],
  template: `
    <ng-template #nativeWidgetSlot let-item let-readOnly="ReadOnly" let-visible="Visible" let-register="RegisterNativeHandler" let-emitIntent="EmitIntent">
      <mj-whiteboard-diagram-widget
        [Item]="item"
        [HostArtifactID]="HostWhiteboardArtifactID"
        [ReadOnly]="readOnly"
        [Visible]="visible"
        [Provider]="NativeWidgetProvider"
        [CurrentUser]="EffectiveCurrentUser"
        [PreVerifiedFrozenSnapshots]="PreVerifiedFrozenSnapshots"
        [LiveLoader]="NativeWidgetLiveLoader"
        [CollaborationService]="EffectiveCollaborationService"
        [SessionService]="EffectiveSessionService"
        [RegisterNativeHandler]="register"
        (Intent)="emitIntent($event)"
      />
    </ng-template>
    <div [class]="'wb-artifact-viewer ' + (cssClass || '')" [style.height]="height || null">
      <div class="wb-artifact-toolbar">
        <div class="wb-toolbar-mode-badge">
          @if (!readonly) {
            <span class="wb-mode-pill wb-mode-pill--live">
              <i class="fa-solid fa-pen-ruler" aria-hidden="true"></i> Interactive Canvas
            </span>
          } @else {
            <span class="wb-mode-pill">
              <i class="fa-solid fa-chalkboard" aria-hidden="true"></i> Whiteboard Snapshot
            </span>
          }
        </div>
        <div class="wb-toolbar-actions">
          @if (!readonly) {
            <button
              type="button"
              class="wb-tool-btn wb-tool-btn--primary"
              [disabled]="!IsDirty"
              title="Save and commit whiteboard changes to artifact version"
              (click)="OnCommitInlineChanges()"
            >
              <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Save / Commit Changes
            </button>
          }
          <button type="button" class="wb-tool-btn" title="Download as HTML" [disabled]="!HasBoard && readonly" (click)="OnDownloadHtml()">
            <i class="fa-solid fa-file-code" aria-hidden="true"></i> HTML
          </button>
          <button type="button" class="wb-tool-btn" title="Download as SVG" [disabled]="!HasBoard && readonly" (click)="OnDownloadSvg()">
            <i class="fa-solid fa-bezier-curve" aria-hidden="true"></i> SVG
          </button>
          <button type="button" class="wb-tool-btn" title="Print board" [disabled]="!HasBoard && readonly" (click)="OnPrint()">
            <i class="fa-solid fa-print" aria-hidden="true"></i> Print
          </button>
        </div>
      </div>
      @if (!readonly && EditableBoardState) {
        <mj-realtime-whiteboard-host
          class="wb-artifact-board wb-artifact-board--interactive"
          [State]="EditableBoardState"
          [ShowFocusToggle]="false"
          [NativeWidgetTemplate]="nativeWidgetSlot"
          (NativeWidgetIntent)="OnNativeWidgetIntent($event)"
        />
      } @else {
        <mj-whiteboard-snapshot
          class="wb-artifact-board"
          [StateJson]="ContentJson"
          [NativeWidgetTemplate]="nativeWidgetSlot"
          (NativeWidgetIntent)="OnNativeWidgetIntent($event)"
        />
      }
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      height: 100%;
      min-height: 0;
    }
    .wb-artifact-viewer {
      display: flex;
      flex-direction: column;
      flex: 1;
      height: 100%;
      min-height: 0;
    }
    .wb-artifact-toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      flex-shrink: 0;
      background: var(--mj-bg-surface);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .wb-toolbar-mode-badge {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .wb-mode-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 600;
      padding: 3px 9px;
      border-radius: var(--mj-radius-sm, 4px);
      color: var(--mj-text-secondary);
      background: var(--mj-bg-surface-sunken);
    }
    .wb-mode-pill--live {
      color: var(--mj-brand-primary);
      background: var(--mj-bg-surface-hover);
      border: 1px solid var(--mj-brand-primary);
    }
    .wb-toolbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .wb-tool-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      font-size: 12px;
      cursor: pointer;
      color: var(--mj-text-secondary);
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-sm, 4px);
    }
    .wb-tool-btn:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-strong);
      color: var(--mj-text-primary);
    }
    .wb-tool-btn--primary {
      color: var(--mj-text-inverse);
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .wb-tool-btn--primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
      border-color: var(--mj-brand-primary-hover);
      color: var(--mj-text-inverse);
    }
    .wb-tool-btn:disabled {
      color: var(--mj-text-disabled);
      cursor: default;
    }
    .wb-artifact-board {
      flex: 1;
      min-height: 0;
    }
    .wb-artifact-board--interactive {
      min-height: 420px;
    }
  `]
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'WhiteboardArtifactViewerPlugin')
export class WhiteboardArtifactViewerComponent
  extends BaseArtifactViewerPluginComponent
  implements OnInit, OnDestroy
{
  /** Optional injected or externally supplied scoped session service for native Diagram/Workflow embeds. */
  @Input() SessionService: WhiteboardArtifactSessionService | null = null;
  /** Optional live transport loader for embedded Diagram/Workflow cards inside this Whiteboard. */
  @Input() NativeWidgetLiveLoader: WhiteboardArtifactLiveLoader | null = null;
  /** Optional `@memberjunction/ng-artifacts` collaboration service for live Diagram/Workflow card updates. */
  @Input() CollaborationService: DocumentCollaborationService | null = null;
  /** Optional authenticated viewer identity scoped to this viewer instance. */
  @Input() CurrentUser: UserInfo | null = null;
  /** Emitted when a user invokes Open / Open in Studio from an embedded Diagram or Workflow card. */
  @Output() public override navigationRequest = new EventEmitter<NavigationRequest>();

  /** Optional DI-injected collaboration service (safely null outside an Angular injection context). */
  private readonly injectedCollaborationService: DocumentCollaborationService | null = (() => {
    try {
      return inject(DocumentCollaborationService, { optional: true });
    }
    catch {
      return null;
    }
  })();

  /** Memoized parse — keyed by the raw content string so version switches re-parse. */
  private parsedForJson: string | null = null;
  private parsedState: WhiteboardState | null = null;
  private editableState: WhiteboardState | null = null;
  private stateChangeSub: { unsubscribe(): void } | null = null;
  private selectionChangeSub: { unsubscribe(): void } | null = null;
  private ownedSessionService: WhiteboardArtifactSessionService | null = null;
  private hasUncommittedChanges = false;
  private suppressStateChangeTracking = false;
  private suppressSelectionEmit = false;

  /** Effective metadata provider for native widgets and exports; strictly null in guest snapshot mode (H1). */
  public get NativeWidgetProvider(): IMetadataProvider | null {
    return this.isGuestSnapshotMode ? null : (this.ProviderToUse ?? null);
  }

  /** Effective viewer identity for native widgets and exports; strictly null in guest snapshot mode. */
  public get EffectiveCurrentUser(): UserInfo | null {
    if (this.isGuestSnapshotMode) {
      return null;
    }
    return this.CurrentUser ?? this.NativeWidgetProvider?.CurrentUser ?? null;
  }

  /** Effective collaboration service for live updates and server frozen-snapshot verification (H2). */
  public get EffectiveCollaborationService(): DocumentCollaborationService | null {
    return this.CollaborationService ?? this.injectedCollaborationService;
  }

  /** Host Whiteboard artifact ID bound into frozen snapshot verification & live subscriptions. */
  public get HostWhiteboardArtifactID(): string {
    return this.artifactVersion?.ArtifactID ?? '';
  }

  /** Component-scoped or host-provided {@link WhiteboardArtifactSessionService} (safe outside Angular DI). */
  public get EffectiveSessionService(): WhiteboardArtifactSessionService {
    if (this.SessionService) {
      return this.SessionService;
    }
    if (!this.ownedSessionService) {
      this.ownedSessionService = new WhiteboardArtifactSessionService(this.EffectiveCollaborationService);
    }
    return this.ownedSessionService;
  }

  /** Handles host-level intents emitted by mounted native Diagram/Workflow cards (e.g. Open in Studio). */
  public OnNativeWidgetIntent(intent: WhiteboardNativeWidgetIntentEvent): void {
    if (intent.Action === 'open' || intent.Action === 'requestEdit') {
      const queryParams: Record<string, string> = {};
      if (intent.PageID) {
        queryParams['pageId'] = intent.PageID;
      }
      if (intent.ElementID) {
        queryParams['elementId'] = intent.ElementID;
      }
      this.navigationRequest?.emit({
        navItemName: intent.ArtifactType === 'Workflow' ? 'Workflows' : 'Library',
        ArtifactID: intent.ArtifactID,
        queryParams: Object.keys(queryParams).length > 0 ? queryParams : undefined,
      });
    }
  }

  public ngOnInit(): void {
    void this.BoardState;
    if (this.NavigationAnchor) {
      this.onNavigationAnchorChanged(this.NavigationAnchor);
    }
  }

  /**
   * Selects the target element when host {@link NavigationAnchor} provides `ElementID` (`NW-6`).
   */
  protected override onNavigationAnchorChanged(anchor: ArtifactNavigationAnchor): void {
    if (!anchor.ElementID) {
      return;
    }
    const state = !this.readonly && this.editableState ? this.editableState : this.BoardState;
    if (!state) {
      return;
    }
    this.suppressSelectionEmit = true;
    try {
      state.Select(anchor.ElementID);
    } finally {
      this.suppressSelectionEmit = false;
    }
  }

  /** Whether the inline editable board has unsaved changes waiting to be committed. */
  public get IsDirty(): boolean {
    return this.hasUncommittedChanges;
  }

  /** Declares that WhiteboardArtifactViewerComponent supports inline OLE canvas editing when `[readonly]="false"`. */
  public override get SupportsInlineEdit(): boolean {
    return true;
  }

  public override async CaptureRenderedThumbnail(): Promise<string | null> {
    const state = this.editableState ?? this.BoardState;
    if (!state || state.Items.length === 0) {
      return null;
    }
    return SerializeSvgToDataUrl(BuildWhiteboardExportSvg(state));
  }

  /** Raw board payload fed to the snapshot component (setter-driven re-parse there). */
  public get ContentJson(): string {
    return this.getRawContent() ?? '';
  }

  /** Rehydrated board engine for export/snapshot duty (null when content is malformed). */
  public get BoardState(): WhiteboardState | null {
    const json = this.getRawContent();
    if (json !== this.parsedForJson) {
      this.parsedForJson = json;
      this.parsedState = ParseBoardStateJson(json);
      this.syncEditableState(this.parsedState);
    }
    return this.parsedState;
  }

  /**
   * Always-non-null {@link WhiteboardState} used when `[readonly]="false"` so even a brand-new
   * inline Whiteboard can be drawn on immediately.
   */
  public get EditableBoardState(): WhiteboardState {
    const current = this.BoardState;
    if (!this.editableState) {
      this.syncEditableState(current);
    }
    return this.editableState!;
  }

  public get HasBoard(): boolean {
    return this.BoardState !== null;
  }

  public override get hasDisplayContent(): boolean {
    return this.HasBoard || !this.readonly;
  }

  public ngOnDestroy(): void {
    this.teardownStateSub();
    if (this.ownedSessionService) {
      this.ownedSessionService.Dispose();
      this.ownedSessionService = null;
    }
  }

  /**
   * Emits the current serialized `WhiteboardState.ToJSON()` payload on `ContentCommitted`
   * so the host (OLE block host or artifact viewer panel) persists a new `MJ: Artifact Versions` record.
   * Keeps `parsedForJson` synchronized with the committed JSON so the host's updated version input
   * does not recreate `editableState` mid-session.
   */
  public CommitCurrentState(): void {
    const state = this.editableState ?? this.BoardState;
    if (!state) {
      return;
    }
    this.hasUncommittedChanges = false;
    const serialized = state.ToJSON();
    this.parsedForJson = serialized;
    this.parsedState = state;
    this.ContentCommitted.emit(serialized);
  }

  /**
   * Emits the current serialized `WhiteboardState.ToJSON()` payload on `ContentCommitted`
   * so the host (OLE block host or artifact viewer panel) persists a new `MJ: Artifact Versions` record.
   */
  public OnCommitInlineChanges(): void {
    this.CommitCurrentState();
  }

  public override GetCurrentStateSnapshot(): DataSnapshot | null {
    const state = !this.readonly && this.editableState ? this.editableState : this.BoardState;
    if (!state) {
      return null;
    }
    const scene = state.BuildSceneSummary();
    const snap = new DataSnapshot();
    snap.title = this.getDisplayTitle() ?? 'Whiteboard';
    snap.interpretation = scene.summary;
    snap.custom = { elementCounts: scene.counts };
    return snap;
  }

  // ────────────────────────────────────────────── export actions (live-board parity)

  /** Download the board as one self-contained HTML document. */
  public async OnDownloadHtml(): Promise<void> {
    const state = !this.readonly && this.editableState ? this.editableState : this.BoardState;
    if (!state) {
      return;
    }
    const html = await this.buildExportHtmlAsync(state);
    this.downloadBlob(html, 'text/html', `whiteboard-${WhiteboardArtifactViewerComponent.exportDateStamp()}.html`);
  }

  /** Download the board as a standalone SVG document. */
  public async OnDownloadSvg(): Promise<void> {
    const state = !this.readonly && this.editableState ? this.editableState : this.BoardState;
    if (!state) {
      return;
    }
    const visuals = await this.resolveAuthorizedExportVisualsAsync(state);
    this.downloadBlob(
      BuildWhiteboardExportSvg(state, { ArtifactVisuals: visuals }),
      'image/svg+xml',
      `whiteboard-${WhiteboardArtifactViewerComponent.exportDateStamp()}.svg`,
    );
  }

  /**
   * Print the board: open a blank window, write the self-contained export document and
   * invoke the print dialog (same precedent as the live board host's print path). When
   * the popup is blocked this is a logged no-op — nothing breaks, the user can retry.
   */
  public async OnPrint(): Promise<void> {
    const state = !this.readonly && this.editableState ? this.editableState : this.BoardState;
    if (!state) {
      return;
    }
    const exportHtml = await this.buildExportHtmlAsync(state);
    const styleMatch = exportHtml.match(/<style>([\s\S]*?)<\/style>/i);
    const trustedCss = styleMatch ? styleMatch[1] : undefined;
    PrintHtmlInSandboxedIframe(exportHtml, {
      Title: 'Print Whiteboard',
      TrustedPrintCss: trustedCss,
    });
  }

  private syncEditableState(parsed: WhiteboardState | null): void {
    this.teardownStateSub();
    this.suppressStateChangeTracking = true;
    this.editableState = parsed ?? new WhiteboardState();
    this.hasUncommittedChanges = false;
    this.stateChangeSub = this.editableState.Changed$.subscribe(() => {
      if (this.suppressStateChangeTracking || this.readonly) {
        return;
      }
      this.hasUncommittedChanges = true;
    });
    this.selectionChangeSub = this.editableState.SelectionChanged$.subscribe((evt) => {
      if (this.suppressSelectionEmit || !evt.SelectedID) {
        return;
      }
      this.SelectionChanged.emit({
        domain: 'whiteboard',
        elementId: evt.SelectedID,
      });
    });
    this.suppressStateChangeTracking = false;
  }

  private teardownStateSub(): void {
    if (this.stateChangeSub) {
      this.stateChangeSub.unsubscribe();
      this.stateChangeSub = null;
    }
    if (this.selectionChangeSub) {
      this.selectionChangeSub.unsubscribe();
      this.selectionChangeSub = null;
    }
  }

  private async buildExportHtmlAsync(state: WhiteboardState): Promise<string> {
    const visuals = await this.resolveAuthorizedExportVisualsAsync(state);
    return BuildWhiteboardExportHtml(state, {
      Title: this.getDisplayTitle() ?? 'Whiteboard',
      AgentName: 'Agent',
      GeneratedAt: new Date().toLocaleString(),
      ArtifactVisuals: visuals,
    });
  }

  private async resolveAuthorizedExportVisualsAsync(
    state: WhiteboardState,
  ): Promise<Record<string, WhiteboardArtifactExportVisual>> {
    const artifactItems = state.Items.filter((item): item is WhiteboardArtifactItem => item.Kind === 'artifact');
    if (artifactItems.length === 0) {
      return {};
    }
    try {
      return await this.EffectiveSessionService.BuildAuthorizedExportVisualsAsync(artifactItems, {
        HostArtifactID: this.HostWhiteboardArtifactID,
        Provider: this.NativeWidgetProvider,
        CurrentUser: this.EffectiveCurrentUser,
        PreVerifiedFrozenSnapshots: this.PreVerifiedFrozenSnapshots,
        LiveLoader: this.NativeWidgetLiveLoader,
        CollaborationService: this.EffectiveCollaborationService,
      });
    }
    catch {
      const masked: Record<string, WhiteboardArtifactExportVisual> = {};
      for (const item of artifactItems) {
        masked[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
      }
      return masked;
    }
  }

  private downloadBlob(content: string, mimeType: string, fileName: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  private static exportDateStamp(): string {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Tree-shaking prevention: the plugin is resolved dynamically through the MJ ClassFactory
 * (keyed by the artifact type's DriverClass), so this static call keeps the @RegisterClass
 * side effect from being eliminated by the bundler.
 */
export function LoadWhiteboardArtifactViewer(): void {
  // intentional no-op — the import side effect performs the registration
}
