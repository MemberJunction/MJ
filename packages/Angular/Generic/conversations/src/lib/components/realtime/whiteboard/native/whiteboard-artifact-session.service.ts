/**
 * Viewer-scoped, refcounted live subscription & slot-bound signed frozen fallback service for
 * native Diagram and Workflow cards embedded inside Whiteboards (§5.7, §2.7).
 *
 * Composes existing public `@memberjunction/artifacts-core`, `@memberjunction/ng-artifacts`,
 * `@memberjunction/diagram-core`, and `@memberjunction/workflow-studio-core/diagram` APIs.
 * Does NOT import `RealtimeWhiteboardBoardComponent` (keeps session service decoupled from board slots).
 */

import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, type Observable } from 'rxjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
  BuildDiagramScene,
  ImportDiagramFromJson,
  RenderDiagramSceneToSvg,
  ResolveDiagramExportTheme,
  type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
  RenderProjectedFrozenSceneToSvg,
  ValidateProjectedFrozenDiagramScene,
  VerifyProtectedDiagramFrozenBlock,
  WORKFLOW_CANONICAL_PAGE_ID,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
  type ProjectedFrozenDiagramScene,
} from '@memberjunction/artifacts-core';
import {
  ResolvePreVerifiedFrozenSnapshotState,
  type DocumentCollaborationService,
  type PreVerifiedFrozenSnapshotMap,
} from '@memberjunction/ng-artifacts';
import {
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  type WhiteboardArtifactExportVisual,
  type WhiteboardArtifactItem,
  type WhiteboardArtifactMode,
  type WhiteboardArtifactType,
} from '@memberjunction/whiteboard-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { ProjectWorkflowToDiagram } from '@memberjunction/workflow-studio-core/diagram';

/** Lifecycle status of a subscribed native whiteboard artifact card. */
export type WhiteboardArtifactWidgetStatus = 'loading' | 'live' | 'frozen' | 'fallback' | 'denied' | 'error';

/** Page descriptor surfaced by a live Diagram card for page switching. */
export interface WhiteboardArtifactPageOption {
  ID: string;
  Name: string;
}

/** Reactive viewer-scoped state delivered to one mounted native whiteboard widget card. */
export interface WhiteboardArtifactWidgetViewState {
  Status: WhiteboardArtifactWidgetStatus;
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  Mode: WhiteboardArtifactMode;
  VersionID: string | null;
  PageID: string | null;
  Title: string;
  /** Safe standalone SVG markup (live projected or verified frozen scene); null when denied/loading. */
  SvgMarkup: string | null;
  /** Available pages when viewing a live Diagram (empty for Workflow or denied/frozen cards). */
  Pages: WhiteboardArtifactPageOption[];
  /** Element count summary for structural inspect (zero live KPI values). */
  NodeCount: number;
  EdgeCount: number;
  /** True when interactive controls (fit/focus/page/open/refresh) are authorized. */
  ControlsEnabled: boolean;
  /** Optional safe user-facing status/denial message. */
  Message?: string;
}

/** Input parameters for acquiring a deduplicated viewer-scoped subscription. */
export interface WhiteboardArtifactSubscriptionRequest {
  HostArtifactID: string;
  Item: WhiteboardArtifactItem;
  Provider?: IMetadataProvider | null;
  CurrentUser?: UserInfo | null;
  /** Whether the viewer is currently authorized to read the host Whiteboard artifact. */
  HostAccessAllowed?: boolean;
  /** Optional server-verified map (e.g. pre-verified frozen snapshots). */
  PreVerifiedFrozenSnapshots?: PreVerifiedFrozenSnapshotMap | null;
  /** Optional explicit signing secret (primarily server-side or hermetic verification tests). */
  SigningSecret?: string;
  /** Optional live transport adapter for fetching/subscribing to authorized artifact updates. */
  LiveLoader?: WhiteboardArtifactLiveLoader | null;
  /** Optional collaboration service from `@memberjunction/ng-artifacts` for live room updates. */
  CollaborationService?: DocumentCollaborationService | null;
}

/** Live payload returned by an authorized live loader. */
export interface WhiteboardArtifactLiveLoadResult {
  Authorized: boolean;
  AccessDenied?: boolean;
  HostAccessDenied?: boolean;
  VersionID?: string | null;
  Title?: string;
  /** Either a validated server-projected scene, raw Diagram JSON, or Workflow draft for safe projection. */
  ProjectedScene?: ProjectedFrozenDiagramScene | null;
  DiagramJson?: string | null;
  WorkflowDraft?: WorkflowDraftDocument | null;
  ErrorMessage?: string;
}

/** Pluggable live transport adapter invoked by {@link WhiteboardArtifactSessionService}. */
export interface WhiteboardArtifactLiveLoader {
  Load(request: {
    HostArtifactID: string;
    ItemID: string;
    ArtifactID: string;
    ArtifactType: WhiteboardArtifactType;
    VersionID: string | null;
    PageID: string | null;
    Provider: IMetadataProvider | null;
    CurrentUser: UserInfo | null;
  }): Promise<WhiteboardArtifactLiveLoadResult>;
  Subscribe?(
    request: {
      HostArtifactID: string;
      ArtifactID: string;
      ArtifactType: WhiteboardArtifactType;
      VersionID: string | null;
      PageID: string | null;
      Provider: IMetadataProvider | null;
      CurrentUser: UserInfo | null;
    },
    onUpdate: (update: WhiteboardArtifactLiveLoadResult) => void,
    onRevoked: (reason?: string) => void,
  ): () => void;
}

/** Active refcounted handle returned by {@link WhiteboardArtifactSessionService.AcquireSubscription}. */
export interface WhiteboardArtifactSubscriptionHandle {
  readonly Key: string;
  readonly State$: Observable<WhiteboardArtifactWidgetViewState>;
  readonly Snapshot: WhiteboardArtifactWidgetViewState;
  Refresh(): Promise<void>;
  SetPage(pageId: string): Promise<void>;
  Release(): void;
}

/** Result of slot-bound signed frozen snapshot verification (§2.7.2–2.7.3, §5.7). */
export interface WhiteboardSlotFrozenVerificationResult {
  Verified: boolean;
  Scene?: ProjectedFrozenDiagramScene;
  SvgMarkup?: string;
  ErrorMessage?: string;
}

interface ScopedSubscriptionEntry {
  Key: string;
  RefCount: number;
  ProviderKey: string;
  ViewerKey: string;
  HostArtifactID: string;
  Item: WhiteboardArtifactItem;
  Provider: IMetadataProvider | null;
  CurrentUser: UserInfo | null;
  HostAccessAllowed: boolean;
  PreVerifiedFrozenSnapshots: PreVerifiedFrozenSnapshotMap | null;
  SigningSecret?: string;
  LiveLoader: WhiteboardArtifactLiveLoader | null;
  Subject: BehaviorSubject<WhiteboardArtifactWidgetViewState>;
  UnsubscribeLive: (() => void) | null;
  LoadSeq: number;
  CachedDocument: DiagramDocument | null;
  ActivePageID: string | null;
  Revoked: boolean;
}

const providerIdentityMap = new WeakMap<object, number>();
let nextProviderSeq = 1;

function resolveProviderScopeKey(provider: IMetadataProvider | null | undefined): string {
  if (!provider || typeof provider !== 'object') {
    return 'provider:default';
  }
  let id = providerIdentityMap.get(provider);
  if (id === undefined) {
    id = nextProviderSeq++;
    providerIdentityMap.set(provider, id);
  }
  return `provider:${id}`;
}

function resolveViewerScopeKey(user: UserInfo | null | undefined): string {
  const id = user?.ID ? NormalizeUUID(user.ID) : '';
  return id ? `viewer:${id}` : 'viewer:anonymous';
}

function resolveEffectivePageId(artifactType: WhiteboardArtifactType, pageId?: string | null): string {
  if (artifactType === 'Workflow') {
    return WORKFLOW_CANONICAL_PAGE_ID;
  }
  const trimmed = typeof pageId === 'string' ? pageId.trim() : '';
  return trimmed || 'default';
}

/**
 * Builds the strict deduplication key scoped by provider, viewer, host whiteboard,
 * artifact, version, page, and leaf type (§5.7).
 */
export function BuildWhiteboardArtifactSubscriptionKey(request: {
  Provider?: IMetadataProvider | null;
  CurrentUser?: UserInfo | null;
  HostArtifactID: string;
  ItemID?: string;
  ArtifactID: string;
  ArtifactType: WhiteboardArtifactType;
  VersionID?: string | null;
  PageID?: string | null;
  Mode?: WhiteboardArtifactMode;
}): string {
  const providerKey = resolveProviderScopeKey(request.Provider);
  const viewerKey = resolveViewerScopeKey(request.CurrentUser);
  const hostKey = NormalizeUUID(request.HostArtifactID) || request.HostArtifactID.trim().toLowerCase();
  const artifactKey = NormalizeUUID(request.ArtifactID) || request.ArtifactID.trim().toLowerCase();
  const versionKey = request.VersionID ? NormalizeUUID(request.VersionID) || request.VersionID.trim().toLowerCase() : 'latest';
  const pageKey = resolveEffectivePageId(request.ArtifactType, request.PageID);
  const modeKey = request.Mode ?? 'Live';
  // Frozen or slot-bound fallback cards include Block/Item scope so two slots never share unverified bindings.
  const slotPart = modeKey === 'Frozen' && request.ItemID ? `|slot:${request.ItemID}` : '';
  return `${providerKey}|${viewerKey}|host:${hostKey}|art:${artifactKey}|type:${request.ArtifactType}|ver:${versionKey}|page:${pageKey}|mode:${modeKey}${slotPart}`;
}

/**
 * Verifies a slot-bound signed frozen snapshot strictly bound to the Whiteboard host artifact ID
 * and Whiteboard slot/block ID (§2.7.2–2.7.3, §5.7). Fails closed on any mismatch or host denial.
 */
export function VerifyWhiteboardSlotFrozenSnapshot(params: {
  HostArtifactID: string;
  Item: WhiteboardArtifactItem;
  HostAccessAllowed?: boolean;
  SigningSecret?: string;
  PreVerifiedFrozenSnapshots?: PreVerifiedFrozenSnapshotMap | null;
}): WhiteboardSlotFrozenVerificationResult {
  if (params.HostAccessAllowed === false) {
    return { Verified: false, ErrorMessage: 'Host Whiteboard access denied.' };
  }
  const hostId = (params.HostArtifactID ?? '').trim();
  if (!hostId) {
    return { Verified: false, ErrorMessage: 'Host Whiteboard artifact ID is required for frozen verification.' };
  }
  const blockRef = params.Item.BlockRef;
  const rawSnap = blockRef?.FrozenSnapshot;
  if (!blockRef || !rawSnap) {
    return { Verified: false, ErrorMessage: 'No signed frozen snapshot is attached to this Whiteboard card.' };
  }
  const slotBlockId = (blockRef.BlockID || params.Item.ID || '').trim();
  const expectedVersionId = (blockRef.VersionID ?? params.Item.VersionID ?? '').trim();
  const expectedPageId = params.Item.ArtifactType === 'Workflow'
    ? WORKFLOW_CANONICAL_PAGE_ID
    : (blockRef.PageID ?? params.Item.PageID ?? '').trim();

  if (!slotBlockId || !expectedVersionId || !expectedPageId) {
    return { Verified: false, ErrorMessage: 'Frozen Whiteboard card requires pinned BlockID, VersionID, and PageID.' };
  }

  const frozenSnapshot: FrozenBlockSnapshot = {
    FrozenAt: rawSnap.FrozenAt ?? '',
    FrozenByUserID: rawSnap.FrozenByUserID ?? '',
    FrozenByUserName: rawSnap.FrozenByUserName ?? '',
    Columns: [],
    Rows: [],
    TotalRowCount: 0,
    ArtifactContentSnapshot: rawSnap.ArtifactContentSnapshot,
    ArtifactTypeSnapshot: rawSnap.ArtifactTypeSnapshot,
    SnapshotContentHash: rawSnap.SnapshotContentHash,
    Binding: rawSnap.Binding
      ? {
          ArtifactID: rawSnap.Binding.ArtifactID,
          BlockID: rawSnap.Binding.BlockID ?? slotBlockId,
          Kind: rawSnap.Binding.Kind ?? 'Artifact',
          SourceTargetID: rawSnap.Binding.SourceTargetID ?? params.Item.ArtifactID,
        }
      : undefined,
    SecurityWarningAcknowledged: rawSnap.SecurityWarningAcknowledged === true,
  };

  const blockSpec: DocumentBlockSpec = {
    BlockID: slotBlockId,
    Kind: 'Artifact',
    ArtifactID: params.Item.ArtifactID,
    ArtifactType: params.Item.ArtifactType,
    VersionID: expectedVersionId,
    PageID: expectedPageId,
    Mode: 'Frozen',
    FrozenSnapshot: frozenSnapshot,
  };

  // Check explicit server-supplied PreVerified map first (fail closed if explicitly false).
  const preVerified = ResolvePreVerifiedFrozenSnapshotState(params.PreVerifiedFrozenSnapshots, [
    slotBlockId,
    `${hostId}:${slotBlockId}`,
    params.Item.ID,
  ]);
  if (preVerified && preVerified.Verified === false) {
    return { Verified: false, ErrorMessage: 'Server pre-verification rejected frozen Whiteboard snapshot.' };
  }
  if (preVerified && preVerified.Verified === true) {
    const sceneCheck = ValidateProjectedFrozenDiagramScene(rawSnap.ArtifactContentSnapshot, {
      SourceType: params.Item.ArtifactType,
      SourceArtifactID: params.Item.ArtifactID,
      SourceVersionID: expectedVersionId,
      PageID: expectedPageId,
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
      return { Verified: false, ErrorMessage: sceneCheck.ErrorMessage ?? 'Frozen scene validation failed.' };
    }
    return {
      Verified: true,
      Scene: sceneCheck.Scene,
      SvgMarkup: RenderProjectedFrozenSceneToSvg(sceneCheck.Scene, { IncludeDimensions: false }),
    };
  }

  // Standard HMAC-SHA256 + host-bound identity + closed scene verification via artifacts-core.
  const verified = VerifyProtectedDiagramFrozenBlock(blockSpec, hostId, params.SigningSecret);
  if (!verified.Valid || !verified.SnapshotVerified || !verified.Scene) {
    return {
      Verified: false,
      ErrorMessage: verified.ErrorMessage ?? 'Frozen Whiteboard snapshot failed HMAC verification.',
    };
  }

  return {
    Verified: true,
    Scene: verified.Scene,
    SvgMarkup: RenderProjectedFrozenSceneToSvg(verified.Scene, { IncludeDimensions: false }),
  };
}

function buildDeniedState(item: WhiteboardArtifactItem, message: string): WhiteboardArtifactWidgetViewState {
  return {
    Status: 'denied',
    ArtifactID: item.ArtifactID,
    ArtifactType: item.ArtifactType,
    Mode: item.Mode,
    VersionID: item.VersionID ?? null,
    PageID: item.ArtifactType === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (item.PageID ?? null),
    Title: item.Title || item.ArtifactType,
    SvgMarkup: null,
    Pages: [],
    NodeCount: 0,
    EdgeCount: 0,
    ControlsEnabled: false,
    Message: message,
  };
}

function buildLoadingState(item: WhiteboardArtifactItem): WhiteboardArtifactWidgetViewState {
  return {
    Status: 'loading',
    ArtifactID: item.ArtifactID,
    ArtifactType: item.ArtifactType,
    Mode: item.Mode,
    VersionID: item.VersionID ?? null,
    PageID: item.ArtifactType === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (item.PageID ?? null),
    Title: item.Title || item.ArtifactType,
    SvgMarkup: null,
    Pages: [],
    NodeCount: 0,
    EdgeCount: 0,
    ControlsEnabled: false,
  };
}

function renderDiagramDocumentToSvg(
  doc: DiagramDocument,
  requestedPageId: string | null,
): { PageID: string; Pages: WhiteboardArtifactPageOption[]; SvgMarkup: string; NodeCount: number; EdgeCount: number } {
  const pages = (doc.Pages ?? []).length > 0
    ? [...doc.Pages!].sort((a, b) => a.Order - b.Order || a.ID.localeCompare(b.ID))
    : [{ ID: 'page_default', Name: 'Page 1', Order: 0 }];
  const matched = requestedPageId
    ? pages.find((p) => p.ID.toLowerCase() === requestedPageId.toLowerCase())
    : undefined;
  const activePage = matched ?? pages[0]!;
  const theme = ResolveDiagramExportTheme('light', doc.Theme?.Tokens);
  // Embedded cards mask live KPI cards in structural SVG projection to avoid unauthorized data leaks.
  const scene = BuildDiagramScene(doc, activePage.ID, theme, { MaskLiveCards: true });
  return {
    PageID: activePage.ID,
    Pages: pages.map((p) => ({ ID: p.ID, Name: p.Name })),
    SvgMarkup: RenderDiagramSceneToSvg(scene),
    NodeCount: scene.Nodes.length,
    EdgeCount: scene.Edges.length,
  };
}

/**
 * Viewer-scoped, refcounted subscription manager for native Diagram & Workflow cards
 * embedded inside Whiteboards (§5.7, §2.7).
 */
@Injectable({ providedIn: 'root' })
export class WhiteboardArtifactSessionService implements OnDestroy {
  private readonly entries = new Map<string, ScopedSubscriptionEntry>();

  /** Active deduplicated subscription count (useful for lifecycle assertions and leak checks). */
  public get ActiveSubscriptionCount(): number {
    return this.entries.size;
  }

  /** Current refcount for a specific scoped key (0 when absent). */
  public GetRefCount(key: string): number {
    return this.entries.get(key)?.RefCount ?? 0;
  }

  /**
   * Acquires (or increments refcount on) a viewer-scoped subscription for one Whiteboard
   * artifact card. Releases underlying transport subscriptions automatically when the last
   * caller invokes `Release()`.
   */
  public AcquireSubscription(request: WhiteboardArtifactSubscriptionRequest): WhiteboardArtifactSubscriptionHandle {
    const key = BuildWhiteboardArtifactSubscriptionKey({
      Provider: request.Provider,
      CurrentUser: request.CurrentUser,
      HostArtifactID: request.HostArtifactID,
      ItemID: request.Item.ID,
      ArtifactID: request.Item.ArtifactID,
      ArtifactType: request.Item.ArtifactType,
      VersionID: request.Item.VersionID,
      PageID: request.Item.PageID,
      Mode: request.Item.Mode,
    });

    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        Key: key,
        RefCount: 0,
        ProviderKey: resolveProviderScopeKey(request.Provider),
        ViewerKey: resolveViewerScopeKey(request.CurrentUser),
        HostArtifactID: request.HostArtifactID,
        Item: request.Item,
        Provider: request.Provider ?? null,
        CurrentUser: request.CurrentUser ?? null,
        HostAccessAllowed: request.HostAccessAllowed !== false,
        PreVerifiedFrozenSnapshots: request.PreVerifiedFrozenSnapshots ?? null,
        SigningSecret: request.SigningSecret,
        LiveLoader: request.LiveLoader ?? null,
        Subject: new BehaviorSubject<WhiteboardArtifactWidgetViewState>(buildLoadingState(request.Item)),
        UnsubscribeLive: null,
        LoadSeq: 0,
        CachedDocument: null,
        ActivePageID: request.Item.ArtifactType === 'Workflow'
          ? WORKFLOW_CANONICAL_PAGE_ID
          : (request.Item.PageID ?? null),
        Revoked: false,
      };
      this.entries.set(key, entry);
      this.startEntry(entry);
    }

    entry.RefCount++;
    let released = false;
    const boundEntry = entry;
    return {
      Key: key,
      State$: boundEntry.Subject.asObservable(),
      get Snapshot(): WhiteboardArtifactWidgetViewState {
        return boundEntry.Subject.value;
      },
      Refresh: () => this.refreshEntry(boundEntry),
      SetPage: (pageId: string) => this.setEntryPage(boundEntry, pageId),
      Release: () => {
        if (released) {
          return;
        }
        released = true;
        this.releaseEntry(boundEntry);
      },
    };
  }

  /**
   * Revokes access for a viewer (optionally scoped to one artifact ID), immediately tearing down
   * live subscriptions, clearing live content/controls, and falling back to a verified slot-bound
   * signed snapshot ONLY when host access remains authorized and fallback is explicitly enabled (§5.7, §2.7.3).
   */
  public NotifyPermissionLost(
    viewerUserId: string,
    artifactId?: string,
    options?: { HostAccessAllowed?: boolean; Reason?: string },
  ): void {
    const targetViewerKey = `viewer:${NormalizeUUID(viewerUserId)}`;
    for (const entry of Array.from(this.entries.values())) {
      if (entry.ViewerKey !== targetViewerKey) {
        continue;
      }
      if (artifactId && !UUIDsEqual(entry.Item.ArtifactID, artifactId)) {
        continue;
      }
      if (options?.HostAccessAllowed === false) {
        entry.HostAccessAllowed = false;
      }
      this.applyPermissionLoss(entry, options?.Reason ?? 'Access to this artifact was revoked.');
    }
  }

  /**
   * Re-checks authorization right before Whiteboard HTML/SVG export (§5.7).
   * Returns verified safe SVG visuals for authorized live/frozen cards and masked placeholders
   * (`Restricted card`) for revoked, denied, offline, or unverified cards.
   */
  public BuildAuthorizedExportVisuals(
    items: readonly WhiteboardArtifactItem[],
    context: {
      HostArtifactID: string;
      Provider?: IMetadataProvider | null;
      CurrentUser?: UserInfo | null;
      HostAccessAllowed?: boolean;
      PreVerifiedFrozenSnapshots?: PreVerifiedFrozenSnapshotMap | null;
      SigningSecret?: string;
    },
  ): Record<string, WhiteboardArtifactExportVisual> {
    const visuals: Record<string, WhiteboardArtifactExportVisual> = {};
    for (const item of items) {
      if (context.HostAccessAllowed === false) {
        visuals[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
        continue;
      }
      if (item.Mode === 'Frozen') {
        const check = VerifyWhiteboardSlotFrozenSnapshot({
          HostArtifactID: context.HostArtifactID,
          Item: item,
          HostAccessAllowed: context.HostAccessAllowed,
          PreVerifiedFrozenSnapshots: context.PreVerifiedFrozenSnapshots,
          SigningSecret: context.SigningSecret,
        });
        visuals[item.ID] = check.Verified && check.SvgMarkup
          ? { Masked: false, SvgMarkup: check.SvgMarkup }
          : { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
        continue;
      }
      const key = BuildWhiteboardArtifactSubscriptionKey({
        Provider: context.Provider,
        CurrentUser: context.CurrentUser,
        HostArtifactID: context.HostArtifactID,
        ItemID: item.ID,
        ArtifactID: item.ArtifactID,
        ArtifactType: item.ArtifactType,
        VersionID: item.VersionID,
        PageID: item.PageID,
        Mode: item.Mode,
      });
      const active = this.entries.get(key);
      if (active && !active.Revoked && active.HostAccessAllowed && active.Subject.value.Status === 'live' && active.Subject.value.SvgMarkup) {
        visuals[item.ID] = { Masked: false, SvgMarkup: active.Subject.value.SvgMarkup };
      }
      else if (item.BlockRef?.AllowSignedFallback) {
        const fallback = VerifyWhiteboardSlotFrozenSnapshot({
          HostArtifactID: context.HostArtifactID,
          Item: item,
          HostAccessAllowed: context.HostAccessAllowed,
          PreVerifiedFrozenSnapshots: context.PreVerifiedFrozenSnapshots,
          SigningSecret: context.SigningSecret,
        });
        visuals[item.ID] = fallback.Verified && fallback.SvgMarkup
          ? { Masked: false, SvgMarkup: fallback.SvgMarkup }
          : { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
      }
      else {
        visuals[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
      }
    }
    return visuals;
  }

  /** Teardown all active subscriptions on service destruction. */
  public Dispose(): void {
    for (const entry of Array.from(this.entries.values())) {
      this.teardownEntry(entry);
    }
    this.entries.clear();
  }

  public ngOnDestroy(): void {
    this.Dispose();
  }

  private startEntry(entry: ScopedSubscriptionEntry): void {
    if (!entry.HostAccessAllowed) {
      entry.Subject.next(buildDeniedState(entry.Item, 'Host Whiteboard access denied.'));
      return;
    }
    if (entry.Item.Mode === 'Frozen') {
      this.emitFrozenState(entry, 'frozen');
      return;
    }
    void this.refreshEntry(entry);
    if (entry.LiveLoader?.Subscribe) {
      entry.UnsubscribeLive = entry.LiveLoader.Subscribe(
        {
          HostArtifactID: entry.HostArtifactID,
          ArtifactID: entry.Item.ArtifactID,
          ArtifactType: entry.Item.ArtifactType,
          VersionID: entry.Item.VersionID ?? null,
          PageID: entry.ActivePageID,
          Provider: entry.Provider,
          CurrentUser: entry.CurrentUser,
        },
        (update) => this.applyLiveResult(entry, entry.LoadSeq, update),
        (reason) => this.applyPermissionLoss(entry, reason ?? 'Live access revoked.'),
      );
    }
  }

  private async refreshEntry(entry: ScopedSubscriptionEntry): Promise<void> {
    if (!entry.HostAccessAllowed) {
      entry.Subject.next(buildDeniedState(entry.Item, 'Host Whiteboard access denied.'));
      return;
    }
    if (entry.Item.Mode === 'Frozen') {
      this.emitFrozenState(entry, 'frozen');
      return;
    }
    if (!entry.LiveLoader) {
      // Offline / no live transport configured: allow verified signed fallback only if explicitly enabled.
      if (entry.Item.BlockRef?.AllowSignedFallback) {
        this.emitFrozenState(entry, 'fallback');
      }
      else {
        entry.Subject.next(buildDeniedState(entry.Item, WHITEBOARD_RESTRICTED_CARD_LABEL));
      }
      return;
    }
    const seq = ++entry.LoadSeq;
    try {
      const result = await entry.LiveLoader.Load({
        HostArtifactID: entry.HostArtifactID,
        ItemID: entry.Item.ID,
        ArtifactID: entry.Item.ArtifactID,
        ArtifactType: entry.Item.ArtifactType,
        VersionID: entry.Item.VersionID ?? null,
        PageID: entry.ActivePageID,
        Provider: entry.Provider,
        CurrentUser: entry.CurrentUser,
      });
      this.applyLiveResult(entry, seq, result);
    }
    catch (err) {
      if (seq !== entry.LoadSeq || !this.entries.has(entry.Key)) {
        return;
      }
      if (entry.Item.BlockRef?.AllowSignedFallback) {
        this.emitFrozenState(entry, 'fallback');
        return;
      }
      entry.Subject.next({
        ...buildDeniedState(entry.Item, err instanceof Error ? err.message : 'Unable to load embedded artifact.'),
        Status: 'error',
      });
    }
  }

  private async setEntryPage(entry: ScopedSubscriptionEntry, pageId: string): Promise<void> {
    if (entry.Item.ArtifactType === 'Workflow' || entry.Item.Mode === 'Frozen' || entry.Revoked) {
      return;
    }
    const trimmed = pageId.trim();
    if (!trimmed) {
      return;
    }
    entry.ActivePageID = trimmed;
    if (entry.CachedDocument) {
      const rendered = renderDiagramDocumentToSvg(entry.CachedDocument, trimmed);
      entry.Subject.next({
        ...entry.Subject.value,
        PageID: rendered.PageID,
        Pages: rendered.Pages,
        SvgMarkup: rendered.SvgMarkup,
        NodeCount: rendered.NodeCount,
        EdgeCount: rendered.EdgeCount,
      });
      return;
    }
    await this.refreshEntry(entry);
  }

  private applyLiveResult(entry: ScopedSubscriptionEntry, seq: number, result: WhiteboardArtifactLiveLoadResult): void {
    if (seq !== entry.LoadSeq || !this.entries.has(entry.Key)) {
      return;
    }
    if (result.HostAccessDenied) {
      entry.HostAccessAllowed = false;
      this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Host Whiteboard access denied.');
      return;
    }
    if (!result.Authorized || result.AccessDenied) {
      this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Access to embedded artifact denied.');
      return;
    }

    entry.Revoked = false;
    if (result.ProjectedScene) {
      const check = ValidateProjectedFrozenDiagramScene(result.ProjectedScene, {
        SourceType: entry.Item.ArtifactType,
        SourceArtifactID: entry.Item.ArtifactID,
      });
      if (check.Valid && check.Scene) {
        entry.CachedDocument = null;
        entry.Subject.next({
          Status: 'live',
          ArtifactID: entry.Item.ArtifactID,
          ArtifactType: entry.Item.ArtifactType,
          Mode: entry.Item.Mode,
          VersionID: result.VersionID ?? check.Scene.SourceVersionID,
          PageID: check.Scene.PageID,
          Title: result.Title || check.Scene.Title || entry.Item.Title || entry.Item.ArtifactType,
          SvgMarkup: RenderProjectedFrozenSceneToSvg(check.Scene, { IncludeDimensions: false }),
          Pages: [],
          NodeCount: check.Scene.Nodes.length,
          EdgeCount: check.Scene.Edges.length,
          ControlsEnabled: true,
        });
        return;
      }
    }

    if (entry.Item.ArtifactType === 'Workflow' && result.WorkflowDraft) {
      // Workflow embeds ALWAYS render through safe read-only visual projection (never executable editor, §2.7.1).
      const projectedDoc = ProjectWorkflowToDiagram(result.WorkflowDraft, { SafeLabelsOnly: true });
      entry.CachedDocument = null;
      const rendered = renderDiagramDocumentToSvg(projectedDoc, WORKFLOW_CANONICAL_PAGE_ID);
      entry.Subject.next({
        Status: 'live',
        ArtifactID: entry.Item.ArtifactID,
        ArtifactType: 'Workflow',
        Mode: entry.Item.Mode,
        VersionID: result.VersionID ?? entry.Item.VersionID ?? null,
        PageID: WORKFLOW_CANONICAL_PAGE_ID,
        Title: result.Title || result.WorkflowDraft.Agent?.Name || entry.Item.Title || 'Workflow',
        SvgMarkup: rendered.SvgMarkup,
        Pages: [],
        NodeCount: rendered.NodeCount,
        EdgeCount: rendered.EdgeCount,
        ControlsEnabled: true,
      });
      return;
    }

    if (entry.Item.ArtifactType === 'Diagram' && result.DiagramJson) {
      try {
        const doc = ImportDiagramFromJson(result.DiagramJson);
        entry.CachedDocument = doc;
        const rendered = renderDiagramDocumentToSvg(doc, entry.ActivePageID);
        entry.Subject.next({
          Status: 'live',
          ArtifactID: entry.Item.ArtifactID,
          ArtifactType: 'Diagram',
          Mode: entry.Item.Mode,
          VersionID: result.VersionID ?? entry.Item.VersionID ?? null,
          PageID: rendered.PageID,
          Title: result.Title || doc.Title || entry.Item.Title || 'Diagram',
          SvgMarkup: rendered.SvgMarkup,
          Pages: rendered.Pages,
          NodeCount: rendered.NodeCount,
          EdgeCount: rendered.EdgeCount,
          ControlsEnabled: true,
        });
        return;
      }
      catch {
        // Fall through to error state below
      }
    }

    entry.Subject.next({
      ...buildDeniedState(entry.Item, result.ErrorMessage ?? 'Unsupported or invalid artifact projection.'),
      Status: 'error',
    });
  }

  private applyPermissionLoss(entry: ScopedSubscriptionEntry, reason: string): void {
    entry.Revoked = true;
    entry.LoadSeq++;
    entry.CachedDocument = null;
    if (entry.UnsubscribeLive) {
      entry.UnsubscribeLive();
      entry.UnsubscribeLive = null;
    }
    // Host denial ALWAYS suppresses signed fallback (§2.7.3).
    if (!entry.HostAccessAllowed) {
      entry.Subject.next(buildDeniedState(entry.Item, reason));
      return;
    }
    if (entry.Item.Mode === 'Frozen' || entry.Item.BlockRef?.AllowSignedFallback) {
      this.emitFrozenState(entry, 'fallback');
      return;
    }
    entry.Subject.next(buildDeniedState(entry.Item, reason));
  }

  private emitFrozenState(entry: ScopedSubscriptionEntry, status: 'frozen' | 'fallback'): void {
    const check = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: entry.HostArtifactID,
      Item: entry.Item,
      HostAccessAllowed: entry.HostAccessAllowed,
      PreVerifiedFrozenSnapshots: entry.PreVerifiedFrozenSnapshots,
      SigningSecret: entry.SigningSecret,
    });
    if (!check.Verified || !check.Scene || !check.SvgMarkup) {
      entry.Subject.next(buildDeniedState(entry.Item, check.ErrorMessage ?? WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    entry.Subject.next({
      Status: status,
      ArtifactID: entry.Item.ArtifactID,
      ArtifactType: entry.Item.ArtifactType,
      Mode: 'Frozen',
      VersionID: check.Scene.SourceVersionID,
      PageID: check.Scene.PageID,
      Title: check.Scene.Title || entry.Item.Title || entry.Item.ArtifactType,
      SvgMarkup: check.SvgMarkup,
      Pages: [],
      NodeCount: check.Scene.Nodes.length,
      EdgeCount: check.Scene.Edges.length,
      ControlsEnabled: true,
      Message: status === 'fallback' ? 'Showing verified signed snapshot.' : undefined,
    });
  }

  private releaseEntry(entry: ScopedSubscriptionEntry): void {
    entry.RefCount = Math.max(0, entry.RefCount - 1);
    if (entry.RefCount === 0) {
      this.teardownEntry(entry);
      this.entries.delete(entry.Key);
    }
  }

  private teardownEntry(entry: ScopedSubscriptionEntry): void {
    entry.LoadSeq++;
    entry.CachedDocument = null;
    if (entry.UnsubscribeLive) {
      entry.UnsubscribeLive();
      entry.UnsubscribeLive = null;
    }
    entry.Subject.complete();
  }
}
