/**
 * Native embedded Diagram & Workflow widget component mounted inside Whiteboard artifact slots (§5.7).
 *
 * - Acquires viewer-scoped refcounted subscriptions from {@link WhiteboardArtifactSessionService}
 *   ONLY while visible (`Visible === true`) and releases immediately on hide or destroy.
 * - Renders sanitized structural SVG projections (live Diagram, read-only Workflow visual preview,
 *   or verified slot-bound signed frozen snapshot). Never mounts an executable Workflow editor or
 *   raw untrusted HTML iframe.
 * - Exposes strictly allowlisted broker actions (`fit`, `focusElement`, `goToPage`, `open`,
 *   `refresh`, `requestFreeze`, `requestEdit`) and local viewport/page state only.
 */

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import type { Subscription } from 'rxjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { SanitizeSvgForSandboxedFrame } from '@memberjunction/artifacts-core/dom';
import { DocumentCollaborationService, type PreVerifiedFrozenSnapshotMap } from '@memberjunction/ng-artifacts';
import {
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  type WhiteboardArtifactItem,
  type WhiteboardArtifactType,
  type WhiteboardNativeWidgetActionName,
  type WhiteboardNativeWidgetBrokerCallbacks,
  type WhiteboardNativeWidgetHandler,
  type WhiteboardNativeWidgetState,
  type WhiteboardToolJSONValue,
} from '@memberjunction/whiteboard-core';
import {
  WhiteboardArtifactSessionService,
  type WhiteboardArtifactLiveLoader,
  type WhiteboardArtifactSubscriptionHandle,
  type WhiteboardArtifactWidgetViewState,
} from './whiteboard-artifact-session.service';

/** Host intent emitted by {@link WhiteboardDiagramWidgetComponent} (mirrors board slot contract). */
export interface WhiteboardDiagramWidgetIntent {
  ItemID: string;
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  Action: WhiteboardNativeWidgetActionName;
  PageID?: string | null;
  ElementID?: string | null;
}

function computeWidgetBrokerIdentityKey(item: WhiteboardArtifactItem): string {
  return JSON.stringify([
    item.ID.trim(),
    NormalizeUUID(item.ArtifactID) || item.ArtifactID.trim().toLowerCase(),
    item.ArtifactType,
  ]);
}

function computeWidgetSubscriptionIdentityKey(item: WhiteboardArtifactItem): string {
  return JSON.stringify({
    ID: item.ID.trim(),
    ArtifactID: NormalizeUUID(item.ArtifactID) || item.ArtifactID.trim().toLowerCase(),
    ArtifactType: item.ArtifactType,
    Mode: item.Mode,
    VersionID: item.VersionID ? (NormalizeUUID(item.VersionID) || item.VersionID.trim().toLowerCase()) : null,
    PageID: typeof item.PageID === 'string' ? item.PageID.trim().toLowerCase() : null,
    BlockRef: item.BlockRef ?? null,
  });
}

@Component({
  standalone: true,
  selector: 'mj-whiteboard-diagram-widget',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="wb-native-widget" [attr.data-status]="ViewState?.Status || 'loading'" [attr.data-leaf]="Item.ArtifactType">
      @if (ViewState?.ControlsEnabled) {
        <div class="wb-native-widget__bar">
          @if (ViewState && ViewState.Pages.length > 1) {
            <div class="wb-native-widget__pages" role="tablist" aria-label="Diagram pages">
              @for (page of ViewState.Pages; track page.ID) {
                <button type="button"
                        class="wb-native-widget__page-btn"
                        role="tab"
                        [attr.aria-selected]="IsActivePage(page.ID)"
                        [class.wb-native-widget__page-btn--active]="IsActivePage(page.ID)"
                        (click)="OnSelectPage(page.ID)">{{ page.Name }}</button>
              }
            </div>
          } @else {
            <span class="wb-native-widget__meta">
              @if (ViewState?.Status === 'frozen' || ViewState?.Status === 'fallback') {
                <i class="fa-solid fa-snowflake" aria-hidden="true"></i> Signed snapshot
              } @else if (Item.ArtifactType === 'Workflow') {
                <i class="fa-solid fa-diagram-project" aria-hidden="true"></i> Read-only preview
              } @else {
                <i class="fa-solid fa-circle-dot" aria-hidden="true"></i> Live
              }
            </span>
          }
          <div class="wb-native-widget__actions">
            <button type="button" class="wb-native-widget__btn" title="Fit view" aria-label="Fit view" (click)="OnFit()">
              <i class="fa-solid fa-expand" aria-hidden="true"></i>
            </button>
            @if (ViewState?.Status === 'live') {
              <button type="button" class="wb-native-widget__btn" title="Refresh" aria-label="Refresh" (click)="OnRefresh()">
                <i class="fa-solid fa-rotate" aria-hidden="true"></i>
              </button>
            }
            <button type="button" class="wb-native-widget__btn wb-native-widget__btn--open"
                    [title]="Item.ArtifactType === 'Workflow' ? 'Open in Studio' : 'Open Diagram'"
                    (click)="OnOpen()">
              <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
              <span>{{ Item.ArtifactType === 'Workflow' ? 'Open in Studio' : 'Open' }}</span>
            </button>
          </div>
        </div>
      }

      <div class="wb-native-widget__viewport" [style.transform]="ViewportCssTransform">
        @if (SanitizedSvg) {
          <div class="wb-native-widget__svg" [innerHTML]="SanitizedSvg"></div>
        } @else if (ViewState?.Status === 'loading') {
          <div class="wb-native-widget__state">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <span>Loading {{ Item.ArtifactType }}…</span>
          </div>
        } @else {
          <div class="wb-native-widget__state wb-native-widget__state--restricted" role="status">
            <i class="fa-solid fa-lock" aria-hidden="true"></i>
            <span>{{ ViewState?.Message || RestrictedLabel }}</span>
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      width: 100%;
      height: 100%;
    }
    .wb-native-widget {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }
    .wb-native-widget__bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 8px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      font-size: 11px;
      flex-shrink: 0;
    }
    .wb-native-widget__meta {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: var(--mj-text-secondary);
      font-weight: 500;
    }
    .wb-native-widget__pages {
      display: flex;
      align-items: center;
      gap: 4px;
      overflow-x: auto;
      min-width: 0;
    }
    .wb-native-widget__page-btn {
      padding: 2px 7px;
      border-radius: var(--mj-radius-sm, 4px);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 10.5px;
      cursor: pointer;
      white-space: nowrap;
    }
    .wb-native-widget__page-btn--active {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .wb-native-widget__actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .wb-native-widget__btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: var(--mj-radius-sm, 4px);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 10.5px;
      cursor: pointer;
    }
    .wb-native-widget__btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .wb-native-widget__btn--open {
      color: var(--mj-brand-primary);
      border-color: color-mix(in srgb, var(--mj-brand-primary) 40%, var(--mj-border-default));
    }
    .wb-native-widget__viewport {
      flex: 1;
      min-height: 0;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      transform-origin: center center;
    }
    .wb-native-widget__svg {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
    }
    .wb-native-widget__svg :where(svg) {
      width: 100%;
      height: 100%;
      max-width: 100%;
      max-height: 100%;
      display: block;
    }
    .wb-native-widget__state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 16px;
      text-align: center;
      color: var(--mj-text-muted);
      font-size: 12px;
    }
    .wb-native-widget__state--restricted {
      color: var(--mj-status-warning-text, var(--mj-text-secondary));
    }
  `],
})
export class WhiteboardDiagramWidgetComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly defaultSessionService = inject(WhiteboardArtifactSessionService);
  private readonly defaultCollaborationService = inject(DocumentCollaborationService, { optional: true });

  private _item!: WhiteboardArtifactItem;
  private savedBrokerIdentityKey: string | null = null;
  private savedSubscriptionIdentityKey: string | null = null;
  private _visible = true;
  private _hostArtifactId = '';
  private _hostAccessAllowed = true;
  private _provider: IMetadataProvider | null = null;
  private _currentUser: UserInfo | null = null;
  private _preVerifiedFrozenSnapshots: PreVerifiedFrozenSnapshotMap | null = null;
  private _liveLoader: WhiteboardArtifactLiveLoader | null = null;
  private _collaborationService: DocumentCollaborationService | null = null;
  private initialized = false;
  private subscriptionHandle: WhiteboardArtifactSubscriptionHandle | null = null;
  private stateSub: Subscription | null = null;
  private unregisterBroker: (() => void) | null = null;
  private brokerCallbacks: WhiteboardNativeWidgetBrokerCallbacks | null = null;
  private localZoom = 1;
  private localPanX = 0;
  private localPanY = 0;
  private focusedElementId: string | null = null;

  public readonly RestrictedLabel = WHITEBOARD_RESTRICTED_CARD_LABEL;
  public ViewState: WhiteboardArtifactWidgetViewState | null = null;
  public SanitizedSvg: SafeHtml | null = null;

  @Input({ required: true })
  set Item(value: WhiteboardArtifactItem) {
    const nextBrokerKey = computeWidgetBrokerIdentityKey(value);
    const nextSubKey = computeWidgetSubscriptionIdentityKey(value);
    const identityChanged = this.savedBrokerIdentityKey !== nextBrokerKey;
    const changed = identityChanged || this.savedSubscriptionIdentityKey !== nextSubKey;
    this._item = value;
    this.savedBrokerIdentityKey = nextBrokerKey;
    this.savedSubscriptionIdentityKey = nextSubKey;
    if (this.initialized && changed) {
      this.rebindSubscription();
      if (identityChanged) {
        this.reregisterWithBroker();
      }
    }
  }
  get Item(): WhiteboardArtifactItem {
    return this._item;
  }

  @Input()
  set HostArtifactID(value: string) {
    if (value !== this._hostArtifactId) {
      this._hostArtifactId = value ?? '';
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get HostArtifactID(): string {
    return this._hostArtifactId;
  }

  @Input()
  set Visible(value: boolean) {
    const next = value !== false;
    if (next !== this._visible) {
      this._visible = next;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get Visible(): boolean {
    return this._visible;
  }

  @Input()
  set HostAccessAllowed(value: boolean) {
    const next = value !== false;
    if (next !== this._hostAccessAllowed) {
      this._hostAccessAllowed = next;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get HostAccessAllowed(): boolean {
    return this._hostAccessAllowed;
  }

  @Input() ReadOnly = false;

  @Input()
  set Provider(value: IMetadataProvider | null) {
    if (value !== this._provider) {
      this._provider = value ?? null;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get Provider(): IMetadataProvider | null {
    return this._provider;
  }

  @Input()
  set CurrentUser(value: UserInfo | null) {
    if (value !== this._currentUser) {
      this._currentUser = value ?? null;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get CurrentUser(): UserInfo | null {
    return this._currentUser;
  }

  @Input()
  set PreVerifiedFrozenSnapshots(value: PreVerifiedFrozenSnapshotMap | null) {
    if (value !== this._preVerifiedFrozenSnapshots) {
      this._preVerifiedFrozenSnapshots = value ?? null;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get PreVerifiedFrozenSnapshots(): PreVerifiedFrozenSnapshotMap | null {
    return this._preVerifiedFrozenSnapshots;
  }

  @Input() SigningSecret?: string;

  @Input()
  set LiveLoader(value: WhiteboardArtifactLiveLoader | null) {
    if (value !== this._liveLoader) {
      this._liveLoader = value ?? null;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get LiveLoader(): WhiteboardArtifactLiveLoader | null {
    return this._liveLoader;
  }

  @Input()
  set CollaborationService(value: DocumentCollaborationService | null) {
    if (value !== this._collaborationService) {
      this._collaborationService = value ?? null;
      if (this.initialized) {
        this.rebindSubscription();
      }
    }
  }
  get CollaborationService(): DocumentCollaborationService | null {
    return this._collaborationService;
  }

  @Input() SessionService: WhiteboardArtifactSessionService | null = null;
  @Input() RegisterNativeHandler: ((handler: WhiteboardNativeWidgetHandler) => () => void) | null = null;

  @Output() Intent = new EventEmitter<WhiteboardDiagramWidgetIntent>();

  public get ViewportCssTransform(): string {
    if (this.localZoom === 1 && this.localPanX === 0 && this.localPanY === 0) {
      return '';
    }
    return `translate(${this.localPanX}px, ${this.localPanY}px) scale(${this.localZoom})`;
  }

  public ngOnInit(): void {
    this.initialized = true;
    this.rebindSubscription();
    this.registerWithBroker();
  }

  public ngOnDestroy(): void {
    this.teardownSubscription();
    this.unregisterBroker?.();
    this.unregisterBroker = null;
  }

  public OnFit(): void {
    this.localZoom = 1;
    this.localPanX = 0;
    this.localPanY = 0;
    this.persistLocalViewportState();
    this.cdr.markForCheck();
  }

  public OnRefresh(): void {
    void this.subscriptionHandle?.Refresh();
    this.emitIntent('refresh');
  }

  public OnOpen(): void {
    this.emitIntent('open');
  }

  public OnSelectPage(pageId: string): void {
    void this.subscriptionHandle?.SetPage(pageId).then(() => {
      this.persistLocalViewportState();
    });
  }

  public IsActivePage(pageId: string): boolean {
    return UUIDsEqual(this.ViewState?.PageID, pageId);
  }

  private get effectiveSessionService(): WhiteboardArtifactSessionService {
    return this.SessionService ?? this.defaultSessionService;
  }

  private rebindSubscription(): void {
    this.teardownSubscription();
    if (!this._visible || !this._item) {
      this.ViewState = null;
      this.SanitizedSvg = null;
      this.cdr.markForCheck();
      return;
    }
    this.subscriptionHandle = this.effectiveSessionService.AcquireSubscription({
      HostArtifactID: this._hostArtifactId,
      Item: this._item,
      Provider: this._provider,
      CurrentUser: this._currentUser,
      HostAccessAllowed: this._hostAccessAllowed,
      PreVerifiedFrozenSnapshots: this._preVerifiedFrozenSnapshots,
      SigningSecret: this.SigningSecret,
      LiveLoader: this._liveLoader,
      CollaborationService: this._collaborationService ?? this.defaultCollaborationService,
    });
    this.stateSub = this.subscriptionHandle.State$.subscribe((state) => {
      this.ViewState = state;
      if (state.SvgMarkup && state.ControlsEnabled) {
        const safeSvg = SanitizeSvgForSandboxedFrame(state.SvgMarkup);
        this.SanitizedSvg = this.sanitizer.bypassSecurityTrustHtml(safeSvg);
      }
      else {
        this.SanitizedSvg = null;
      }
      this.brokerCallbacks?.EmitActionsChanged();
      this.cdr.markForCheck();
    });
  }

  private teardownSubscription(): void {
    this.stateSub?.unsubscribe();
    this.stateSub = null;
    this.subscriptionHandle?.Release();
    this.subscriptionHandle = null;
  }

  private reregisterWithBroker(): void {
    this.unregisterBroker?.();
    this.unregisterBroker = null;
    this.brokerCallbacks = null;
    this.registerWithBroker();
  }

  private registerWithBroker(): void {
    if (!this.RegisterNativeHandler || !this._item) {
      return;
    }
    const item = this._item;
    const handler: WhiteboardNativeWidgetHandler = {
      LeafType: item.ArtifactType,
      ItemID: item.ID,
      DocumentToken: `native-${item.ID}-${item.ArtifactID.slice(0, 8)}`,
      GetAllowedActions: () => this.computeAllowedActions(),
      Inspect: () => this.buildInspectSnapshot(),
      InvokeAction: (action, payload) => this.handleBrokerAction(action, payload),
      RestoreState: (state) => this.restoreLocalState(state),
      AttachBrokerCallbacks: (callbacks) => {
        this.brokerCallbacks = callbacks;
      },
    };
    this.unregisterBroker = this.RegisterNativeHandler(handler);
  }

  private persistLocalViewportState(): void {
    if (!this.brokerCallbacks || !this.ViewState?.ControlsEnabled) {
      return;
    }
    this.brokerCallbacks.EmitState({
      PageID: this.ViewState.PageID ?? null,
      Zoom: this.localZoom,
      PanX: this.localPanX,
      PanY: this.localPanY,
      SelectedElementID: this.focusedElementId,
    });
  }

  private computeAllowedActions(): WhiteboardNativeWidgetActionName[] {
    if (!this.ViewState?.ControlsEnabled) {
      return [];
    }
    const actions: WhiteboardNativeWidgetActionName[] = ['fit', 'focusElement', 'open'];
    if (this.ViewState.Status === 'live') {
      actions.push('refresh');
      if (this._item.ArtifactType === 'Diagram') {
        actions.push('goToPage');
      }
      if (!this.ReadOnly) {
        actions.push('requestFreeze', 'requestEdit');
      }
    }
    return actions;
  }

  private buildInspectSnapshot(): {
    Outline: string;
    Actions: WhiteboardNativeWidgetActionName[];
    State: WhiteboardNativeWidgetState;
  } {
    const state = this.ViewState;
    const title = state?.Title || this._item.Title || this._item.ArtifactType;
    const status = state?.Status ?? 'loading';
    const page = state?.PageID ?? this._item.PageID ?? 'default';
    const summary = state?.ControlsEnabled
      ? `widget "${title}"\ntype: ${this._item.ArtifactType}\nstatus: ${status}\npage: ${page}\nnodes: ${state.NodeCount}, edges: ${state.EdgeCount}`
      : `widget "${title}"\ntype: ${this._item.ArtifactType}\nstatus: ${status}\n${WHITEBOARD_RESTRICTED_CARD_LABEL}`;
    return {
      Outline: summary,
      Actions: this.computeAllowedActions(),
      State: {
        PageID: state?.PageID ?? null,
        Zoom: this.localZoom,
        PanX: this.localPanX,
        PanY: this.localPanY,
        SelectedElementID: this.focusedElementId,
      },
    };
  }

  private async handleBrokerAction(
    action: WhiteboardNativeWidgetActionName,
    payload: WhiteboardToolJSONValue,
  ): Promise<WhiteboardToolJSONValue> {
    const rec = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, WhiteboardToolJSONValue>)
      : null;
    switch (action) {
      case 'fit':
        this.OnFit();
        return { fitted: true };
      case 'focusElement': {
        const elementId = typeof rec?.['elementId'] === 'string' ? rec['elementId'].trim() : null;
        this.focusedElementId = elementId;
        this.persistLocalViewportState();
        this.emitIntent('focusElement', elementId);
        return { focused: elementId };
      }
      case 'goToPage': {
        const pageId = typeof rec?.['pageId'] === 'string' ? rec['pageId'].trim() : '';
        if (pageId) {
          await this.subscriptionHandle?.SetPage(pageId);
          this.persistLocalViewportState();
        }
        return { pageId: this.ViewState?.PageID ?? null };
      }
      case 'refresh':
        await this.subscriptionHandle?.Refresh();
        this.emitIntent('refresh');
        return { refreshed: true };
      case 'open':
      case 'requestFreeze':
      case 'requestEdit':
        this.emitIntent(action);
        return { requested: action };
    }
  }

  private restoreLocalState(state: WhiteboardNativeWidgetState): void {
    if (typeof state.Zoom === 'number' && Number.isFinite(state.Zoom) && state.Zoom > 0) {
      this.localZoom = state.Zoom;
    }
    if (typeof state.PanX === 'number' && Number.isFinite(state.PanX)) {
      this.localPanX = state.PanX;
    }
    if (typeof state.PanY === 'number' && Number.isFinite(state.PanY)) {
      this.localPanY = state.PanY;
    }
    if (state.SelectedElementID !== undefined) {
      this.focusedElementId = state.SelectedElementID;
    }
    if (typeof state.PageID === 'string' && state.PageID.length > 0 && this.ViewState?.Status === 'live') {
      void this.subscriptionHandle?.SetPage(state.PageID);
    }
    this.cdr.markForCheck();
  }

  private emitIntent(action: WhiteboardNativeWidgetActionName, elementId?: string | null): void {
    this.Intent.emit({
      ItemID: this._item.ID,
      ArtifactID: this._item.ArtifactID,
      ArtifactType: this._item.ArtifactType,
      Action: action,
      PageID: this.ViewState?.PageID ?? this._item.PageID ?? null,
      ElementID: elementId ?? this.focusedElementId,
    });
  }
}
