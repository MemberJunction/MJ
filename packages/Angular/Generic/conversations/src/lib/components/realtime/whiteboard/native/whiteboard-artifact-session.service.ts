/**
 * Viewer-scoped, refcounted live subscription & slot-bound signed frozen fallback service for
 * native Diagram and Workflow cards embedded inside Whiteboards (§5.7, §2.7).
 *
 * Composes existing public `@memberjunction/artifacts-core`, `@memberjunction/ng-artifacts`,
 * `@memberjunction/core-entities`, `@memberjunction/diagram-core`, and
 * `@memberjunction/workflow-studio-core/diagram` APIs.
 * Does NOT import `RealtimeWhiteboardBoardComponent` (keeps session service decoupled from board slots).
 */

import { Injectable, OnDestroy, Optional } from '@angular/core';
import { BehaviorSubject, type Observable, type Subscription } from 'rxjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  DocumentLiveBlockEngine,
  type DocumentBlockExecutionResult,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  BuildDiagramScene,
  ImportDiagramFromJson,
  RenderDiagramSceneToSvg,
  ResolveDiagramExportTheme,
  type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
  BuildFrozenSnapshotCacheKey,
  RenderProjectedFrozenSceneToSvg,
  ResolveFrozenSnapshotSigningSecret,
  ValidateProjectedFrozenDiagramScene,
  VerifyProtectedDiagramFrozenBlock,
  WORKFLOW_CANONICAL_PAGE_ID,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
  type ProjectedFrozenDiagramScene,
} from '@memberjunction/artifacts-core';
import {
  DocumentCollaborationService,
  ResolvePreVerifiedFrozenSnapshotState,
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

/** Context passed when rechecking authorization prior to Whiteboard HTML/SVG export. */
export interface WhiteboardExportVisualContext {
  HostArtifactID: string;
  Provider?: IMetadataProvider | null;
  CurrentUser?: UserInfo | null;
  HostAccessAllowed?: boolean;
  PreVerifiedFrozenSnapshots?: PreVerifiedFrozenSnapshotMap | null;
  SigningSecret?: string;
  LiveLoader?: WhiteboardArtifactLiveLoader | null;
  CollaborationService?: DocumentCollaborationService | null;
}

interface VerifiedFrozenVisualRecord {
  readonly Fingerprint: string;
  readonly Scene: ProjectedFrozenDiagramScene;
  readonly SvgMarkup: string;
}

interface SlotHandleState {
  readonly HostArtifactID: string;
  readonly Item: WhiteboardArtifactItem;
  HostAccessAllowed: boolean;
  readonly PreVerifiedFrozenSnapshots: PreVerifiedFrozenSnapshotMap | null;
  readonly SigningSecret?: string;
  readonly CollaborationService: DocumentCollaborationService | null;
  ActivePageID: string | null;
  PageLoadSeq: number;
  FrozenVerifySeq: number;
  VerifiedFrozen: VerifiedFrozenVisualRecord | null;
  readonly Subject: BehaviorSubject<WhiteboardArtifactWidgetViewState>;
}

interface ScopedSubscriptionEntry {
  readonly Key: string;
  RefCount: number;
  readonly ProviderKey: string;
  readonly ViewerKey: string;
  readonly HostArtifactID: string;
  readonly Item: WhiteboardArtifactItem;
  readonly Provider: IMetadataProvider | null;
  readonly CurrentUser: UserInfo | null;
  HostAccessAllowed: boolean;
  readonly LiveLoader: WhiteboardArtifactLiveLoader | null;
  readonly Slots: Set<SlotHandleState>;
  readonly SlotsByItemId: UUIDMap<SlotHandleState[]>;
  UnsubscribeLive: (() => void) | null;
  LoadSeq: number;
  CachedDocument: DiagramDocument | null;
  LatestLiveState: WhiteboardArtifactWidgetViewState | null;
  LatestFailureReason: string | null;
  LatestStatus: 'loading' | 'live' | 'frozen' | 'revoked' | 'error';
  Revoked: boolean;
}

const EXECUTE_WHITEBOARD_LIVE_BLOCK_QUERY = `
  query ExecuteDocumentLiveBlock($specJson: String!, $hostArtifactId: String) {
    ExecuteDocumentLiveBlock(specJson: $specJson, hostArtifactId: $hostArtifactId) {
      Success
      AccessDenied
      ErrorMessage
      ResultJSON
    }
  }
`;

interface GraphQLProviderWithExecuteGQL extends IMetadataProvider {
  ExecuteGQL: (
    query: string,
    variables?: Record<string, unknown>,
  ) => Promise<{
    ExecuteDocumentLiveBlock?: {
      Success: boolean;
      AccessDenied?: boolean;
      ErrorMessage?: string;
      ResultJSON?: string;
    } | null;
  }>;
}

function isGraphQLLiveProvider(
  provider: IMetadataProvider | null | undefined,
): provider is GraphQLProviderWithExecuteGQL {
  return Boolean(provider && typeof (provider as Partial<GraphQLProviderWithExecuteGQL>).ExecuteGQL === 'function');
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
  // Frozen cards include Block/Item scope so two slots never share unverified bindings.
  const slotPart = modeKey === 'Frozen' && request.ItemID ? `|slot:${request.ItemID}` : '';
  return `${providerKey}|${viewerKey}|host:${hostKey}|art:${artifactKey}|type:${request.ArtifactType}|ver:${versionKey}|page:${pageKey}|mode:${modeKey}${slotPart}`;
}

interface BuiltWhiteboardFrozenBlock {
  Valid: boolean;
  HostArtifactID: string;
  SlotBlockID: string;
  ExpectedArtifactID: string;
  ExpectedVersionID: string;
  ExpectedPageID: string;
  PreVerified: boolean;
  BlockSpec?: DocumentBlockSpec;
  ErrorMessage?: string;
}

function invalidBuiltWhiteboardFrozenBlock(
  hostId: string,
  errorMessage: string,
  partial?: Partial<Pick<BuiltWhiteboardFrozenBlock, 'SlotBlockID' | 'ExpectedArtifactID' | 'ExpectedVersionID' | 'ExpectedPageID'>>,
): BuiltWhiteboardFrozenBlock {
  return {
    Valid: false,
    HostArtifactID: hostId,
    SlotBlockID: partial?.SlotBlockID ?? '',
    ExpectedArtifactID: partial?.ExpectedArtifactID ?? '',
    ExpectedVersionID: partial?.ExpectedVersionID ?? '',
    ExpectedPageID: partial?.ExpectedPageID ?? '',
    PreVerified: false,
    ErrorMessage: errorMessage,
  };
}

function resolvePreVerifiedWhiteboardSlot(
  preVerifiedMap: PreVerifiedFrozenSnapshotMap | null | undefined,
  hostId: string,
  slotBlockId: string,
  itemId: string,
): { Verified: boolean; FrozenByUserName?: string; FrozenAt?: string } | null {
  if (!preVerifiedMap) {
    return null;
  }
  const candidateKeys: Array<string | null | undefined> = [
    slotBlockId,
    hostId ? `${hostId}:${slotBlockId}` : null,
    itemId,
  ];
  let verifiedEntry: { Verified: boolean; FrozenByUserName?: string; FrozenAt?: string } | null = null;
  for (const rawKey of candidateKeys) {
    const entry = ResolvePreVerifiedFrozenSnapshotState(preVerifiedMap, [rawKey]);
    if (entry?.Verified === false) {
      return entry;
    }
    if (entry?.Verified === true && !verifiedEntry) {
      verifiedEntry = entry;
    }
  }
  return verifiedEntry;
}

function buildWhiteboardFrozenBlockSpec(params: {
  HostArtifactID: string;
  Item: WhiteboardArtifactItem;
  HostAccessAllowed?: boolean;
  PreVerifiedFrozenSnapshots?: PreVerifiedFrozenSnapshotMap | null;
}): BuiltWhiteboardFrozenBlock {
  if (params.HostAccessAllowed === false) {
    return invalidBuiltWhiteboardFrozenBlock('', 'Host Whiteboard access denied.');
  }
  const hostId = (params.HostArtifactID ?? '').trim();
  const blockRef = params.Item.BlockRef;
  const rawSnap = blockRef?.FrozenSnapshot;
  if (!blockRef || !rawSnap) {
    return invalidBuiltWhiteboardFrozenBlock(hostId, 'No signed frozen snapshot is attached to this Whiteboard card.');
  }

  const itemArtifactId = (params.Item.ArtifactID ?? '').trim();
  const refArtifactId = (blockRef.ArtifactID ?? '').trim();
  if (itemArtifactId && refArtifactId && !UUIDsEqual(itemArtifactId, refArtifactId)) {
    return invalidBuiltWhiteboardFrozenBlock(hostId, 'Frozen Whiteboard card ArtifactID does not match BlockRef.ArtifactID.');
  }
  if (blockRef.ArtifactType && blockRef.ArtifactType !== params.Item.ArtifactType) {
    return invalidBuiltWhiteboardFrozenBlock(hostId, 'Frozen Whiteboard card ArtifactType does not match BlockRef.ArtifactType.');
  }
  const itemVersionId = (params.Item.VersionID ?? '').trim();
  const refVersionId = (blockRef.VersionID ?? '').trim();
  if (itemVersionId && refVersionId && !UUIDsEqual(itemVersionId, refVersionId)) {
    return invalidBuiltWhiteboardFrozenBlock(hostId, 'Frozen Whiteboard card VersionID does not match BlockRef.VersionID.');
  }
  if (params.Item.ArtifactType !== 'Workflow') {
    const itemPageId = (params.Item.PageID ?? '').trim();
    const refPageId = (blockRef.PageID ?? '').trim();
    if (itemPageId && refPageId && itemPageId.toLowerCase() !== refPageId.toLowerCase()) {
      return invalidBuiltWhiteboardFrozenBlock(hostId, 'Frozen Whiteboard card PageID does not match BlockRef.PageID.');
    }
  }

  const slotBlockId = (blockRef.BlockID || params.Item.ID || '').trim();
  const expectedArtifactId = itemArtifactId || refArtifactId;
  const expectedVersionId = refVersionId || itemVersionId;
  const expectedPageId = params.Item.ArtifactType === 'Workflow'
    ? WORKFLOW_CANONICAL_PAGE_ID
    : (blockRef.PageID ?? params.Item.PageID ?? '').trim();

  if (!slotBlockId || !expectedArtifactId || !expectedVersionId || !expectedPageId) {
    return invalidBuiltWhiteboardFrozenBlock(
      hostId,
      'Frozen Whiteboard card requires pinned BlockID, ArtifactID, VersionID, and PageID.',
      {
        SlotBlockID: slotBlockId,
        ExpectedArtifactID: expectedArtifactId,
        ExpectedVersionID: expectedVersionId,
        ExpectedPageID: expectedPageId,
      },
    );
  }

  // Consult server-supplied PreVerifiedFrozenSnapshots BEFORE requiring a non-empty HostArtifactID:
  // external guest shares (PublicArtifactGuestComponent) intentionally carry ArtifactID = '' (H4).
  const preVerified = resolvePreVerifiedWhiteboardSlot(
    params.PreVerifiedFrozenSnapshots,
    hostId,
    slotBlockId,
    params.Item.ID,
  );
  if (preVerified?.Verified === false) {
    return invalidBuiltWhiteboardFrozenBlock(
      hostId,
      'Server pre-verification rejected frozen Whiteboard snapshot.',
      {
        SlotBlockID: slotBlockId,
        ExpectedArtifactID: expectedArtifactId,
        ExpectedVersionID: expectedVersionId,
        ExpectedPageID: expectedPageId,
      },
    );
  }
  const isPreVerified = preVerified?.Verified === true;
  if (!isPreVerified && !hostId) {
    return invalidBuiltWhiteboardFrozenBlock(
      '',
      'Host Whiteboard artifact ID is required for frozen verification.',
      {
        SlotBlockID: slotBlockId,
        ExpectedArtifactID: expectedArtifactId,
        ExpectedVersionID: expectedVersionId,
        ExpectedPageID: expectedPageId,
      },
    );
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
          SourceTargetID: rawSnap.Binding.SourceTargetID ?? expectedArtifactId,
        }
      : undefined,
    SecurityWarningAcknowledged: rawSnap.SecurityWarningAcknowledged === true,
    ...(typeof rawSnap.VersionPinnedByFreeze === 'boolean'
      ? { VersionPinnedByFreeze: rawSnap.VersionPinnedByFreeze }
      : {}),
    ...(typeof rawSnap.PagePinnedByFreeze === 'boolean'
      ? { PagePinnedByFreeze: rawSnap.PagePinnedByFreeze }
      : {}),
  };

  const blockSpec: DocumentBlockSpec = {
    BlockID: slotBlockId,
    Kind: 'Artifact',
    ArtifactID: expectedArtifactId,
    ArtifactType: params.Item.ArtifactType,
    VersionID: expectedVersionId,
    PageID: expectedPageId,
    Mode: 'Frozen',
    FrozenSnapshot: frozenSnapshot,
  };

  return {
    Valid: true,
    HostArtifactID: hostId,
    SlotBlockID: slotBlockId,
    ExpectedArtifactID: expectedArtifactId,
    ExpectedVersionID: expectedVersionId,
    ExpectedPageID: expectedPageId,
    PreVerified: isPreVerified,
    BlockSpec: blockSpec,
  };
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
  const built = buildWhiteboardFrozenBlockSpec({
    HostArtifactID: params.HostArtifactID,
    Item: params.Item,
    HostAccessAllowed: params.HostAccessAllowed,
    PreVerifiedFrozenSnapshots: params.PreVerifiedFrozenSnapshots,
  });
  if (!built.Valid || !built.BlockSpec) {
    return { Verified: false, ErrorMessage: built.ErrorMessage ?? WHITEBOARD_RESTRICTED_CARD_LABEL };
  }
  const {
    HostArtifactID: hostId,
    ExpectedArtifactID: expectedArtifactId,
    ExpectedVersionID: expectedVersionId,
    ExpectedPageID: expectedPageId,
    PreVerified: isPreVerified,
    BlockSpec: blockSpec,
  } = built;

  if (isPreVerified) {
    const snapType = typeof blockSpec.FrozenSnapshot?.ArtifactTypeSnapshot === 'string'
      ? blockSpec.FrozenSnapshot.ArtifactTypeSnapshot.trim()
      : '';
    if (snapType && snapType.toLowerCase() !== params.Item.ArtifactType.toLowerCase()) {
      return {
        Verified: false,
        ErrorMessage: `Frozen snapshot ArtifactTypeSnapshot '${snapType}' does not match '${params.Item.ArtifactType}'.`,
      };
    }
    const sceneCheck = ValidateProjectedFrozenDiagramScene(blockSpec.FrozenSnapshot?.ArtifactContentSnapshot, {
      SourceType: params.Item.ArtifactType,
      SourceArtifactID: expectedArtifactId,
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

  // Standard HMAC-SHA256 + host-bound identity + closed scene verification via artifacts-core
  // strictly requires a non-empty HostArtifactID.
  if (!hostId) {
    return { Verified: false, ErrorMessage: 'Host Whiteboard artifact ID is required for frozen verification.' };
  }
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

/**
 * Creates a default live transport loader composing `ExecuteDocumentLiveBlock` (GraphQL or
 * `DocumentLiveBlockEngine`) and `@memberjunction/ng-artifacts`'s {@link DocumentCollaborationService}.
 */
export function CreateDefaultWhiteboardArtifactLiveLoader(
  collaborationService?: DocumentCollaborationService | null,
): WhiteboardArtifactLiveLoader {
  const loadProjectedScene = async (request: {
    HostArtifactID: string;
    ItemID: string;
    ArtifactID: string;
    ArtifactType: WhiteboardArtifactType;
    VersionID: string | null;
    PageID: string | null;
    Provider: IMetadataProvider | null;
    CurrentUser: UserInfo | null;
  }): Promise<WhiteboardArtifactLiveLoadResult> => {
    const hostId = (request.HostArtifactID ?? '').trim();
    if (!hostId || !request.Provider) {
      return { Authorized: false, ErrorMessage: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const requestedPageId = request.ArtifactType === 'Workflow'
      ? WORKFLOW_CANONICAL_PAGE_ID
      : (request.PageID?.trim() || undefined);
    const liveSpec: DocumentBlockSpec = {
      BlockID: request.ItemID || `wb-${request.ArtifactID}`,
      Kind: 'Artifact',
      Mode: 'Live',
      ArtifactID: request.ArtifactID,
      ArtifactType: request.ArtifactType,
      VersionID: request.VersionID ?? null,
      ...(requestedPageId ? { PageID: requestedPageId } : {}),
      EmbedMode: 'Link',
    };

    let execResult: DocumentBlockExecutionResult | null = null;
    if (isGraphQLLiveProvider(request.Provider)) {
      const gqlRes = await request.Provider.ExecuteGQL(EXECUTE_WHITEBOARD_LIVE_BLOCK_QUERY, {
        specJson: JSON.stringify(liveSpec),
        hostArtifactId: hostId,
      });
      const payload = gqlRes?.ExecuteDocumentLiveBlock;
      if (!payload) {
        return { Authorized: false, ErrorMessage: 'Server did not return a projected preview.' };
      }
      if (payload.AccessDenied) {
        return {
          Authorized: false,
          AccessDenied: true,
          ErrorMessage: payload.ErrorMessage || 'Access denied reading embedded artifact.',
        };
      }
      if (!payload.Success) {
        return { Authorized: false, ErrorMessage: payload.ErrorMessage || 'Failed to project embedded artifact.' };
      }
      execResult = payload.ResultJSON ? SafeJSONParse<DocumentBlockExecutionResult>(payload.ResultJSON) : null;
    }
    else if (request.CurrentUser) {
      execResult = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
        liveSpec,
        request.CurrentUser,
        request.Provider,
        undefined,
        hostId,
      );
    }

    if (!execResult) {
      return { Authorized: false, ErrorMessage: 'Projected preview payload was empty.' };
    }
    if (execResult.AccessDenied) {
      return {
        Authorized: false,
        AccessDenied: true,
        ErrorMessage: execResult.ErrorMessage || 'Access denied reading embedded artifact.',
      };
    }
    if (!execResult.Success || !execResult.ArtifactContent) {
      return { Authorized: false, ErrorMessage: execResult.ErrorMessage || 'Unable to project embedded artifact.' };
    }

    const sceneCheck = ValidateProjectedFrozenDiagramScene(execResult.ArtifactContent, {
      SourceType: request.ArtifactType,
      SourceArtifactID: request.ArtifactID,
      ...(request.VersionID ? { SourceVersionID: request.VersionID } : {}),
      ...(requestedPageId ? { PageID: requestedPageId } : {}),
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
      return {
        Authorized: false,
        ErrorMessage: sceneCheck.ErrorMessage || 'Embedded projection failed closed scene validation.',
      };
    }
    return {
      Authorized: true,
      VersionID: sceneCheck.Scene.SourceVersionID,
      Title: execResult.ArtifactName || sceneCheck.Scene.Title,
      ProjectedScene: sceneCheck.Scene,
    };
  };

  return {
    Load: loadProjectedScene,
    Subscribe: (request, onUpdate, onRevoked) => {
      if (
        !collaborationService
        || !request.Provider
        || !request.CurrentUser?.ID
        || request.VersionID !== null
        || !collaborationService.HasCollaborationBackend(request.Provider)
      ) {
        return () => {};
      }
      const roomKind = request.ArtifactType === 'Workflow' ? 'workflow' : 'diagram';
      const session = collaborationService.CreateSession(
        request.ArtifactID,
        '',
        {
          id: request.CurrentUser.ID,
          name: request.CurrentUser.Name || 'Viewer',
          email: request.CurrentUser.Email,
        },
        false,
        true,
        roomKind,
      );
      let disposed = false;
      const subs: Subscription[] = [];
      const triggerRefresh = (): void => {
        if (disposed) {
          return;
        }
        void loadProjectedScene({
          ...request,
          ItemID: `wb-live-${request.ArtifactID}`,
        }).then((res) => {
          if (!disposed) {
            onUpdate(res);
          }
        }).catch(() => {
          // Transient refresh failure leaves existing authorized view until next event or explicit refresh
        });
      };

      subs.push(
        session.StatusChanged$.subscribe((status) => {
          if (!disposed && status === 'revoked') {
            onRevoked('Live collaboration access revoked.');
          }
        }),
        session.RemoteContent$.subscribe(() => triggerRefresh()),
        session.VersionSaved$.subscribe(() => triggerRefresh()),
      );

      void session.Connect(undefined, request.Provider).catch(() => {
        // Live WebSocket unavailable; initial ExecuteDocumentLiveBlock snapshot remains active
      });

      return () => {
        if (disposed) {
          return;
        }
        disposed = true;
        for (const sub of subs) {
          sub.unsubscribe();
        }
        session.Destroy();
      };
    },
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

function buildVerifiedFrozenViewState(
  item: WhiteboardArtifactItem,
  scene: ProjectedFrozenDiagramScene,
  svgMarkup: string,
  status: 'frozen' | 'fallback',
): WhiteboardArtifactWidgetViewState {
  return {
    Status: status,
    ArtifactID: item.ArtifactID,
    ArtifactType: item.ArtifactType,
    Mode: 'Frozen',
    VersionID: scene.SourceVersionID,
    PageID: scene.PageID,
    Title: scene.Title || item.Title || item.ArtifactType,
    SvgMarkup: svgMarkup,
    Pages: [],
    NodeCount: scene.Nodes.length,
    EdgeCount: scene.Edges.length,
    ControlsEnabled: true,
    Message: status === 'fallback' ? 'Showing verified signed snapshot.' : undefined,
  };
}

/**
 * Viewer-scoped, refcounted subscription manager for native Diagram & Workflow cards
 * embedded inside Whiteboards (§5.7, §2.7).
 */
@Injectable({ providedIn: 'root' })
export class WhiteboardArtifactSessionService implements OnDestroy {
  private readonly entries = new Map<string, ScopedSubscriptionEntry>();
  private verifiedFrozenByProvider = new WeakMap<IMetadataProvider, Map<string, VerifiedFrozenVisualRecord>>();

  constructor(
    @Optional() private readonly defaultCollaborationService?: DocumentCollaborationService | null,
  ) {}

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
   * artifact card. Deduplicates live source streams while keeping slot-bound signed fallback
   * and per-card page targeting strictly isolated per slot handle.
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

    const effectiveCollab = request.CollaborationService ?? this.defaultCollaborationService ?? null;
    const slot: SlotHandleState = {
      HostArtifactID: request.HostArtifactID,
      Item: request.Item,
      HostAccessAllowed: request.HostAccessAllowed !== false,
      PreVerifiedFrozenSnapshots: request.PreVerifiedFrozenSnapshots ?? null,
      SigningSecret: request.SigningSecret,
      CollaborationService: effectiveCollab,
      ActivePageID: request.Item.ArtifactType === 'Workflow'
        ? WORKFLOW_CANONICAL_PAGE_ID
        : (request.Item.PageID ?? null),
      PageLoadSeq: 0,
      FrozenVerifySeq: 0,
      VerifiedFrozen: null,
      Subject: new BehaviorSubject<WhiteboardArtifactWidgetViewState>(buildLoadingState(request.Item)),
    };

    let entry = this.entries.get(key);
    let created = false;
    if (!entry) {
      created = true;
      const effectiveLoader = request.LiveLoader
        ?? (request.Provider && request.HostArtifactID
          ? CreateDefaultWhiteboardArtifactLiveLoader(effectiveCollab)
          : null);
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
        LiveLoader: effectiveLoader,
        Slots: new Set<SlotHandleState>(),
        SlotsByItemId: new UUIDMap<SlotHandleState[]>(),
        UnsubscribeLive: null,
        LoadSeq: 0,
        CachedDocument: null,
        LatestLiveState: null,
        LatestFailureReason: null,
        LatestStatus: 'loading',
        Revoked: false,
      };
      this.entries.set(key, entry);
    }

    entry.Slots.add(slot);
    const bucket = entry.SlotsByItemId.Get(slot.Item.ID) ?? [];
    bucket.push(slot);
    entry.SlotsByItemId.Set(slot.Item.ID, bucket);
    entry.RefCount++;

    if (created) {
      this.startEntry(entry);
    }
    else {
      this.syncSlotFromEntry(entry, slot);
    }

    let released = false;
    const boundEntry = entry;
    return {
      Key: key,
      State$: slot.Subject.asObservable(),
      get Snapshot(): WhiteboardArtifactWidgetViewState {
        return slot.Subject.value;
      },
      Refresh: () => this.refreshEntry(boundEntry),
      SetPage: (pageId: string) => this.setSlotPage(boundEntry, slot, pageId),
      Release: () => {
        if (released) {
          return;
        }
        released = true;
        this.releaseSlot(boundEntry, slot);
      },
    };
  }

  /**
   * Revokes access for a viewer (optionally scoped to one artifact ID), immediately tearing down
   * live subscriptions, clearing live content/controls, and falling back to each slot's OWN
   * verified slot-bound signed snapshot ONLY when host access remains authorized and fallback
   * is explicitly enabled on that slot (§5.7, §2.7.3).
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
        for (const slot of entry.Slots) {
          slot.HostAccessAllowed = false;
        }
      }
      if (options?.HostAccessAllowed === false) {
        entry.HostAccessAllowed = false;
        this.clearVerifiedFrozenCacheForHost(entry.Provider, entry.ViewerKey, entry.HostArtifactID);
        for (const slot of entry.Slots) {
          slot.HostAccessAllowed = false;
          slot.FrozenVerifySeq++;
          slot.VerifiedFrozen = null;
        }
      }
      this.applyPermissionLoss(entry, options?.Reason ?? 'Access to this artifact was revoked.');
    }
  }

  /**
   * Synchronously re-checks authorization right before Whiteboard HTML/SVG export (§5.7).
   * Returns verified safe SVG visuals for authorized live/frozen cards and masked placeholders
   * (`Restricted card`) for revoked, denied, offline, or unverified cards.
   */
  public BuildAuthorizedExportVisuals(
    items: readonly WhiteboardArtifactItem[],
    context: WhiteboardExportVisualContext,
  ): Record<string, WhiteboardArtifactExportVisual> {
    const visuals: Record<string, WhiteboardArtifactExportVisual> = {};
    for (const item of items) {
      visuals[item.ID] = this.resolveItemExportVisualSync(item, context);
    }
    return visuals;
  }

  /**
   * Asynchronously re-checks live authorization via `LiveLoader` or `ExecuteDocumentLiveBlock`
   * before Whiteboard export, falling back to slot-bound signed snapshots only when permitted (§5.7).
   * Never returns cached live content when live authorization recheck throws (M5).
   */
  public async BuildAuthorizedExportVisualsAsync(
    items: readonly WhiteboardArtifactItem[],
    context: WhiteboardExportVisualContext,
  ): Promise<Record<string, WhiteboardArtifactExportVisual>> {
    const visuals: Record<string, WhiteboardArtifactExportVisual> = {};
    const effectiveCollab = context.CollaborationService ?? this.defaultCollaborationService ?? null;
    const effectiveLoader = context.LiveLoader
      ?? (context.Provider && context.HostArtifactID
        ? CreateDefaultWhiteboardArtifactLiveLoader(effectiveCollab)
        : null);

    for (const item of items) {
      if (context.HostAccessAllowed === false) {
        visuals[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
        continue;
      }
      if (item.Mode === 'Frozen') {
        visuals[item.ID] = await this.resolveFrozenExportVisualAsync(item, context, effectiveCollab);
        continue;
      }
      if (!effectiveLoader) {
        visuals[item.ID] = item.BlockRef?.AllowSignedFallback
          ? await this.resolveFrozenExportVisualAsync(item, context, effectiveCollab)
          : { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
        continue;
      }
      const activeKey = BuildWhiteboardArtifactSubscriptionKey({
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
      const activeEntry = this.entries.get(activeKey);
      const activeSlot = activeEntry?.SlotsByItemId.Get(item.ID)?.[0];
      const requestedPageId = item.ArtifactType === 'Workflow'
        ? WORKFLOW_CANONICAL_PAGE_ID
        : (activeSlot?.ActivePageID ?? item.PageID ?? null);
      try {
        const res = await effectiveLoader.Load({
          HostArtifactID: context.HostArtifactID,
          ItemID: item.ID,
          ArtifactID: item.ArtifactID,
          ArtifactType: item.ArtifactType,
          VersionID: item.VersionID ?? null,
          PageID: requestedPageId,
          Provider: context.Provider ?? null,
          CurrentUser: context.CurrentUser ?? null,
        });
        if (res.HostAccessDenied) {
          visuals[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
          continue;
        }
        const liveView = res.Authorized && !res.AccessDenied
          ? this.projectLiveResultToViewState(item, requestedPageId, res)
          : null;
        if (liveView && liveView.SvgMarkup) {
          visuals[item.ID] = { Masked: false, SvgMarkup: liveView.SvgMarkup };
        }
        else if (item.BlockRef?.AllowSignedFallback) {
          visuals[item.ID] = await this.resolveFrozenExportVisualAsync(item, context, effectiveCollab);
        }
        else {
          visuals[item.ID] = { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
        }
      }
      catch {
        // Fail closed: never reuse cached live content when live export recheck throws (M5).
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
    this.verifiedFrozenByProvider = new WeakMap<IMetadataProvider, Map<string, VerifiedFrozenVisualRecord>>();
  }

  public ngOnDestroy(): void {
    this.Dispose();
  }

  private buildVerifiedFrozenCacheKey(viewerKey: string, hostArtifactId: string, fingerprint: string): string {
    const normHost = NormalizeUUID(hostArtifactId) || hostArtifactId.trim().toLowerCase();
    return `${viewerKey}|${normHost}|${fingerprint}`;
  }

  private getVerifiedFrozenVisual(
    provider: IMetadataProvider | null | undefined,
    viewerKey: string,
    hostArtifactId: string,
    fingerprint: string,
  ): VerifiedFrozenVisualRecord | null {
    if (!provider || typeof provider !== 'object' || !fingerprint) {
      return null;
    }
    const providerMap = this.verifiedFrozenByProvider.get(provider);
    if (!providerMap) {
      return null;
    }
    return providerMap.get(this.buildVerifiedFrozenCacheKey(viewerKey, hostArtifactId, fingerprint)) ?? null;
  }

  private storeVerifiedFrozenVisual(
    provider: IMetadataProvider | null | undefined,
    viewerKey: string,
    hostArtifactId: string,
    record: VerifiedFrozenVisualRecord,
  ): void {
    if (!provider || typeof provider !== 'object' || !record.Fingerprint) {
      return;
    }
    let providerMap = this.verifiedFrozenByProvider.get(provider);
    if (!providerMap) {
      providerMap = new Map<string, VerifiedFrozenVisualRecord>();
      this.verifiedFrozenByProvider.set(provider, providerMap);
    }
    providerMap.set(this.buildVerifiedFrozenCacheKey(viewerKey, hostArtifactId, record.Fingerprint), record);
  }

  private clearVerifiedFrozenCacheForHost(
    provider: IMetadataProvider | null | undefined,
    viewerKey: string,
    hostArtifactId: string,
  ): void {
    if (!provider || typeof provider !== 'object') {
      return;
    }
    const providerMap = this.verifiedFrozenByProvider.get(provider);
    if (!providerMap) {
      return;
    }
    const normHost = NormalizeUUID(hostArtifactId) || hostArtifactId.trim().toLowerCase();
    const prefix = `${viewerKey}|${normHost}|`;
    for (const cacheKey of Array.from(providerMap.keys())) {
      if (cacheKey.startsWith(prefix)) {
        providerMap.delete(cacheKey);
      }
    }
  }

  private resolveFrozenExportVisualSync(
    item: WhiteboardArtifactItem,
    context: WhiteboardExportVisualContext,
  ): WhiteboardArtifactExportVisual {
    if (context.HostAccessAllowed === false) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const built = buildWhiteboardFrozenBlockSpec({
      HostArtifactID: context.HostArtifactID,
      Item: item,
      HostAccessAllowed: context.HostAccessAllowed,
      PreVerifiedFrozenSnapshots: context.PreVerifiedFrozenSnapshots,
    });
    if (!built.Valid || !built.BlockSpec) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    if (built.PreVerified || ResolveFrozenSnapshotSigningSecret(context.SigningSecret)) {
      const check = VerifyWhiteboardSlotFrozenSnapshot({
        HostArtifactID: context.HostArtifactID,
        Item: item,
        HostAccessAllowed: context.HostAccessAllowed,
        PreVerifiedFrozenSnapshots: context.PreVerifiedFrozenSnapshots,
        SigningSecret: context.SigningSecret,
      });
      return check.Verified && check.SvgMarkup
        ? { Masked: false, SvgMarkup: check.SvgMarkup }
        : { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    if (!built.HostArtifactID) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const fingerprint = BuildFrozenSnapshotCacheKey(built.BlockSpec, built.HostArtifactID);
    const cached = this.getVerifiedFrozenVisual(
      context.Provider,
      resolveViewerScopeKey(context.CurrentUser),
      built.HostArtifactID,
      fingerprint,
    );
    return cached
      ? { Masked: false, SvgMarkup: cached.SvgMarkup }
      : { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
  }

  private async resolveFrozenExportVisualAsync(
    item: WhiteboardArtifactItem,
    context: WhiteboardExportVisualContext,
    collab: DocumentCollaborationService | null,
  ): Promise<WhiteboardArtifactExportVisual> {
    if (context.HostAccessAllowed === false) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const built = buildWhiteboardFrozenBlockSpec({
      HostArtifactID: context.HostArtifactID,
      Item: item,
      HostAccessAllowed: context.HostAccessAllowed,
      PreVerifiedFrozenSnapshots: context.PreVerifiedFrozenSnapshots,
    });
    if (!built.Valid || !built.BlockSpec) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const syncVisual = this.resolveFrozenExportVisualSync(item, context);
    if (!syncVisual.Masked && syncVisual.SvgMarkup) {
      return syncVisual;
    }
    if (built.PreVerified || ResolveFrozenSnapshotSigningSecret(context.SigningSecret)) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    if (!built.HostArtifactID || !collab || !context.Provider) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const fingerprint = BuildFrozenSnapshotCacheKey(built.BlockSpec, built.HostArtifactID);
    if (!fingerprint) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    let serverVerified = false;
    try {
      serverVerified = await collab.VerifyFrozenSnapshotOnServer(
        built.BlockSpec,
        built.HostArtifactID,
        context.Provider,
      );
    }
    catch {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    if (!serverVerified) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const sceneCheck = ValidateProjectedFrozenDiagramScene(built.BlockSpec.FrozenSnapshot?.ArtifactContentSnapshot, {
      SourceType: item.ArtifactType,
      SourceArtifactID: built.ExpectedArtifactID,
      SourceVersionID: built.ExpectedVersionID,
      PageID: built.ExpectedPageID,
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    const svgMarkup = RenderProjectedFrozenSceneToSvg(sceneCheck.Scene, { IncludeDimensions: false });
    this.storeVerifiedFrozenVisual(context.Provider, resolveViewerScopeKey(context.CurrentUser), built.HostArtifactID, {
      Fingerprint: fingerprint,
      Scene: sceneCheck.Scene,
      SvgMarkup: svgMarkup,
    });
    return { Masked: false, SvgMarkup: svgMarkup };
  }

  private resolveItemExportVisualSync(
    item: WhiteboardArtifactItem,
    context: WhiteboardExportVisualContext,
  ): WhiteboardArtifactExportVisual {
    if (context.HostAccessAllowed === false) {
      return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
    }
    if (item.Mode === 'Frozen') {
      return this.resolveFrozenExportVisualSync(item, context);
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
    if (active && !active.Revoked && active.HostAccessAllowed && active.LatestStatus === 'live') {
      // Prefer the matching slot's current authorized live view (preserving per-slot page state), else shared live state.
      const matchingSlot = active.SlotsByItemId.Get(item.ID)?.[0];
      const liveSvg = matchingSlot?.Subject.value.Status === 'live'
        ? matchingSlot.Subject.value.SvgMarkup
        : active.LatestLiveState?.SvgMarkup;
      if (liveSvg) {
        return { Masked: false, SvgMarkup: liveSvg };
      }
    }
    if (item.BlockRef?.AllowSignedFallback) {
      return this.resolveFrozenExportVisualSync(item, context);
    }
    return { Masked: true, StatusLabel: WHITEBOARD_RESTRICTED_CARD_LABEL };
  }

  private startEntry(entry: ScopedSubscriptionEntry): void {
    if (!entry.HostAccessAllowed) {
      entry.LatestStatus = 'revoked';
      entry.LatestFailureReason = 'Host Whiteboard access denied.';
      this.syncAllSlots(entry);
      return;
    }
    if (entry.Item.Mode === 'Frozen') {
      entry.LatestStatus = 'frozen';
      this.syncAllSlots(entry);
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
          PageID: entry.Item.ArtifactType === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (entry.Item.PageID ?? null),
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
      entry.LatestStatus = 'revoked';
      entry.LatestFailureReason = 'Host Whiteboard access denied.';
      this.syncAllSlots(entry);
      return;
    }
    if (entry.Item.Mode === 'Frozen') {
      entry.LatestStatus = 'frozen';
      this.syncAllSlots(entry);
      return;
    }
    if (!entry.LiveLoader) {
      // Offline / no live transport configured: allow verified signed fallback per-slot only if explicitly enabled.
      entry.LatestStatus = 'revoked';
      entry.LatestFailureReason = WHITEBOARD_RESTRICTED_CARD_LABEL;
      this.syncAllSlots(entry);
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
        PageID: entry.Item.ArtifactType === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (entry.Item.PageID ?? null),
        Provider: entry.Provider,
        CurrentUser: entry.CurrentUser,
      });
      this.applyLiveResult(entry, seq, result);
    }
    catch (err) {
      if (seq !== entry.LoadSeq || !this.entries.has(entry.Key)) {
        return;
      }
      entry.LatestStatus = 'error';
      entry.LatestFailureReason = err instanceof Error ? err.message : 'Unable to load embedded artifact.';
      this.syncAllSlots(entry);
    }
  }

  private async setSlotPage(entry: ScopedSubscriptionEntry, slot: SlotHandleState, pageId: string): Promise<void> {
    if (slot.Item.ArtifactType === 'Workflow' || slot.Item.Mode === 'Frozen' || entry.Revoked || !entry.HostAccessAllowed || !slot.HostAccessAllowed) {
      return;
    }
    const trimmed = pageId.trim();
    if (!trimmed) {
      return;
    }
    slot.ActivePageID = trimmed;
    if (entry.CachedDocument) {
      const rendered = renderDiagramDocumentToSvg(entry.CachedDocument, trimmed);
      slot.Subject.next({
        ...slot.Subject.value,
        PageID: rendered.PageID,
        Pages: rendered.Pages,
        SvgMarkup: rendered.SvgMarkup,
        NodeCount: rendered.NodeCount,
        EdgeCount: rendered.EdgeCount,
      });
      return;
    }
    if (!entry.LiveLoader) {
      return;
    }
    const pageSeq = ++slot.PageLoadSeq;
    try {
      const result = await entry.LiveLoader.Load({
        HostArtifactID: slot.HostArtifactID,
        ItemID: slot.Item.ID,
        ArtifactID: slot.Item.ArtifactID,
        ArtifactType: slot.Item.ArtifactType,
        VersionID: slot.Item.VersionID ?? null,
        PageID: trimmed,
        Provider: entry.Provider,
        CurrentUser: entry.CurrentUser,
      });
      if (pageSeq !== slot.PageLoadSeq || !entry.Slots.has(slot) || entry.Revoked) {
        return;
      }
      if (result.HostAccessDenied) {
        entry.HostAccessAllowed = false;
        slot.HostAccessAllowed = false;
        this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Host Whiteboard access denied.');
        return;
      }
      if (!result.Authorized || result.AccessDenied) {
        this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Access to embedded artifact denied.');
        return;
      }
      const nextView = this.projectLiveResultToViewState(slot.Item, trimmed, result);
      if (nextView) {
        slot.Subject.next(nextView);
      }
    }
    catch {
      // Keep current page view on transient page switch error
    }
  }

  private applyLiveResult(entry: ScopedSubscriptionEntry, seq: number, result: WhiteboardArtifactLiveLoadResult): void {
    if (seq !== entry.LoadSeq || !this.entries.has(entry.Key)) {
      return;
    }
    if (result.HostAccessDenied) {
      entry.HostAccessAllowed = false;
      this.clearVerifiedFrozenCacheForHost(entry.Provider, entry.ViewerKey, entry.HostArtifactID);
      for (const slot of entry.Slots) {
        slot.HostAccessAllowed = false;
        slot.FrozenVerifySeq++;
        slot.VerifiedFrozen = null;
      }
      this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Host Whiteboard access denied.');
      return;
    }
    if (!result.Authorized || result.AccessDenied) {
      this.applyPermissionLoss(entry, result.ErrorMessage ?? 'Access to embedded artifact denied.');
      return;
    }

    entry.Revoked = false;
    entry.LatestFailureReason = null;

    if (entry.Item.ArtifactType === 'Diagram' && result.DiagramJson) {
      try {
        const doc = ImportDiagramFromJson(result.DiagramJson);
        entry.CachedDocument = doc;
        const rendered = renderDiagramDocumentToSvg(doc, entry.Item.PageID ?? null);
        entry.LatestLiveState = {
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
        };
        entry.LatestStatus = 'live';
        this.syncAllSlots(entry);
        return;
      }
      catch {
        // Fall through to error handling below
      }
    }

    const projected = this.projectLiveResultToViewState(
      entry.Item,
      entry.Item.ArtifactType === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (entry.Item.PageID ?? null),
      result,
    );
    if (projected) {
      entry.CachedDocument = null;
      entry.LatestLiveState = projected;
      entry.LatestStatus = 'live';
      this.syncAllSlots(entry);
      return;
    }

    entry.CachedDocument = null;
    entry.LatestLiveState = null;
    entry.LatestStatus = 'error';
    entry.LatestFailureReason = result.ErrorMessage ?? 'Unsupported or invalid artifact projection.';
    this.syncAllSlots(entry);
  }

  private projectLiveResultToViewState(
    item: WhiteboardArtifactItem,
    requestedPageId: string | null,
    result: WhiteboardArtifactLiveLoadResult,
  ): WhiteboardArtifactWidgetViewState | null {
    if (result.ProjectedScene) {
      const check = ValidateProjectedFrozenDiagramScene(result.ProjectedScene, {
        SourceType: item.ArtifactType,
        SourceArtifactID: item.ArtifactID,
      });
      if (check.Valid && check.Scene) {
        return {
          Status: 'live',
          ArtifactID: item.ArtifactID,
          ArtifactType: item.ArtifactType,
          Mode: item.Mode,
          VersionID: result.VersionID ?? check.Scene.SourceVersionID,
          PageID: check.Scene.PageID,
          Title: result.Title || check.Scene.Title || item.Title || item.ArtifactType,
          SvgMarkup: RenderProjectedFrozenSceneToSvg(check.Scene, { IncludeDimensions: false }),
          Pages: [],
          NodeCount: check.Scene.Nodes.length,
          EdgeCount: check.Scene.Edges.length,
          ControlsEnabled: true,
        };
      }
    }

    if (item.ArtifactType === 'Workflow' && result.WorkflowDraft) {
      // Workflow embeds ALWAYS render through safe read-only visual projection (never executable editor, §2.7.1).
      const projectedDoc = ProjectWorkflowToDiagram(result.WorkflowDraft, { SafeLabelsOnly: true });
      const rendered = renderDiagramDocumentToSvg(projectedDoc, WORKFLOW_CANONICAL_PAGE_ID);
      return {
        Status: 'live',
        ArtifactID: item.ArtifactID,
        ArtifactType: 'Workflow',
        Mode: item.Mode,
        VersionID: result.VersionID ?? item.VersionID ?? null,
        PageID: WORKFLOW_CANONICAL_PAGE_ID,
        Title: result.Title || result.WorkflowDraft.Agent?.Name || item.Title || 'Workflow',
        SvgMarkup: rendered.SvgMarkup,
        Pages: [],
        NodeCount: rendered.NodeCount,
        EdgeCount: rendered.EdgeCount,
        ControlsEnabled: true,
      };
    }

    if (item.ArtifactType === 'Diagram' && result.DiagramJson) {
      try {
        const doc = ImportDiagramFromJson(result.DiagramJson);
        const rendered = renderDiagramDocumentToSvg(doc, requestedPageId);
        return {
          Status: 'live',
          ArtifactID: item.ArtifactID,
          ArtifactType: 'Diagram',
          Mode: item.Mode,
          VersionID: result.VersionID ?? item.VersionID ?? null,
          PageID: rendered.PageID,
          Title: result.Title || doc.Title || item.Title || 'Diagram',
          SvgMarkup: rendered.SvgMarkup,
          Pages: rendered.Pages,
          NodeCount: rendered.NodeCount,
          EdgeCount: rendered.EdgeCount,
          ControlsEnabled: true,
        };
      }
      catch {
        return null;
      }
    }
    return null;
  }

  private applyPermissionLoss(entry: ScopedSubscriptionEntry, reason: string): void {
    entry.Revoked = true;
    entry.LoadSeq++;
    entry.CachedDocument = null;
    entry.LatestLiveState = null;
    entry.LatestStatus = 'revoked';
    entry.LatestFailureReason = reason;
    if (entry.UnsubscribeLive) {
      entry.UnsubscribeLive();
      entry.UnsubscribeLive = null;
    }
    this.syncAllSlots(entry);
  }

  private syncAllSlots(entry: ScopedSubscriptionEntry): void {
    for (const slot of entry.Slots) {
      this.syncSlotFromEntry(entry, slot);
    }
  }

  private syncSlotFromEntry(entry: ScopedSubscriptionEntry, slot: SlotHandleState): void {
    const effectiveHostAllowed = entry.HostAccessAllowed && slot.HostAccessAllowed;
    if (!effectiveHostAllowed) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, entry.LatestFailureReason ?? 'Host Whiteboard access denied.'));
      return;
    }
    if (entry.LatestStatus === 'frozen' || slot.Item.Mode === 'Frozen') {
      this.syncSlotFrozenOrFallback(entry, slot, 'frozen');
      return;
    }
    if (entry.LatestStatus === 'loading') {
      slot.Subject.next(buildLoadingState(slot.Item));
      return;
    }
    if (entry.LatestStatus === 'live' && entry.LatestLiveState) {
      slot.FrozenVerifySeq++;
      if (entry.CachedDocument && slot.Item.ArtifactType === 'Diagram') {
        const rendered = renderDiagramDocumentToSvg(entry.CachedDocument, slot.ActivePageID);
        slot.Subject.next({
          ...entry.LatestLiveState,
          Title: entry.LatestLiveState.Title || slot.Item.Title || 'Diagram',
          PageID: rendered.PageID,
          Pages: rendered.Pages,
          SvgMarkup: rendered.SvgMarkup,
          NodeCount: rendered.NodeCount,
          EdgeCount: rendered.EdgeCount,
        });
        return;
      }
      slot.Subject.next({
        ...entry.LatestLiveState,
        Title: entry.LatestLiveState.Title || slot.Item.Title || slot.Item.ArtifactType,
      });
      return;
    }
    // Revoked / offline / error: evaluate THIS slot's own signed fallback strictly bound to slot.Item & slot.HostArtifactID
    if (slot.Item.BlockRef?.AllowSignedFallback) {
      this.syncSlotFrozenOrFallback(entry, slot, 'fallback');
      return;
    }
    slot.FrozenVerifySeq++;
    slot.VerifiedFrozen = null;
    const reason = entry.LatestFailureReason ?? WHITEBOARD_RESTRICTED_CARD_LABEL;
    slot.Subject.next({
      ...buildDeniedState(slot.Item, reason),
      Status: entry.LatestStatus === 'error' ? 'error' : 'denied',
    });
  }

  private syncSlotFrozenOrFallback(
    entry: ScopedSubscriptionEntry,
    slot: SlotHandleState,
    status: 'frozen' | 'fallback',
  ): void {
    const effectiveHostAllowed = entry.HostAccessAllowed && slot.HostAccessAllowed;
    const built = buildWhiteboardFrozenBlockSpec({
      HostArtifactID: slot.HostArtifactID,
      Item: slot.Item,
      HostAccessAllowed: effectiveHostAllowed,
      PreVerifiedFrozenSnapshots: slot.PreVerifiedFrozenSnapshots,
    });
    if (!built.Valid || !built.BlockSpec) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, built.ErrorMessage ?? WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    if (built.PreVerified || ResolveFrozenSnapshotSigningSecret(slot.SigningSecret)) {
      slot.FrozenVerifySeq++;
      const check = VerifyWhiteboardSlotFrozenSnapshot({
        HostArtifactID: slot.HostArtifactID,
        Item: slot.Item,
        HostAccessAllowed: effectiveHostAllowed,
        PreVerifiedFrozenSnapshots: slot.PreVerifiedFrozenSnapshots,
        SigningSecret: slot.SigningSecret,
      });
      if (!check.Verified || !check.Scene || !check.SvgMarkup) {
        slot.VerifiedFrozen = null;
        slot.Subject.next(buildDeniedState(slot.Item, check.ErrorMessage ?? WHITEBOARD_RESTRICTED_CARD_LABEL));
        return;
      }
      const fingerprint = built.HostArtifactID
        ? BuildFrozenSnapshotCacheKey(built.BlockSpec, built.HostArtifactID)
        : '';
      slot.VerifiedFrozen = fingerprint
        ? { Fingerprint: fingerprint, Scene: check.Scene, SvgMarkup: check.SvgMarkup }
        : null;
      slot.Subject.next(buildVerifiedFrozenViewState(slot.Item, check.Scene, check.SvgMarkup, status));
      return;
    }

    if (!built.HostArtifactID) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    const fingerprint = BuildFrozenSnapshotCacheKey(built.BlockSpec, built.HostArtifactID);
    if (!fingerprint) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    const cached = slot.VerifiedFrozen?.Fingerprint === fingerprint
      ? slot.VerifiedFrozen
      : this.getVerifiedFrozenVisual(entry.Provider, entry.ViewerKey, built.HostArtifactID, fingerprint);
    if (cached) {
      slot.VerifiedFrozen = cached;
      slot.Subject.next(buildVerifiedFrozenViewState(slot.Item, cached.Scene, cached.SvgMarkup, status));
      return;
    }

    const collab = slot.CollaborationService ?? this.defaultCollaborationService ?? null;
    if (!collab || !entry.Provider) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }

    // Signed-in browser verification via VerifyFrozenSnapshotOnServer: stay in 'loading' until resolved (H2).
    const verifySeq = ++slot.FrozenVerifySeq;
    slot.Subject.next(buildLoadingState(slot.Item));
    void this.verifySlotFrozenOnServerAsync(entry, slot, built as BuiltWhiteboardFrozenBlock & { BlockSpec: DocumentBlockSpec }, fingerprint, verifySeq, status, collab);
  }

  private async verifySlotFrozenOnServerAsync(
    entry: ScopedSubscriptionEntry,
    slot: SlotHandleState,
    built: BuiltWhiteboardFrozenBlock & { BlockSpec: DocumentBlockSpec },
    fingerprint: string,
    verifySeq: number,
    status: 'frozen' | 'fallback',
    collab: DocumentCollaborationService,
  ): Promise<void> {
    let serverVerified = false;
    try {
      serverVerified = await collab.VerifyFrozenSnapshotOnServer(
        built.BlockSpec,
        built.HostArtifactID,
        entry.Provider,
      );
    }
    catch {
      serverVerified = false;
    }
    if (verifySeq !== slot.FrozenVerifySeq || !this.entries.has(entry.Key) || !entry.Slots.has(slot)) {
      return;
    }
    if (!entry.HostAccessAllowed || !slot.HostAccessAllowed) {
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, entry.LatestFailureReason ?? 'Host Whiteboard access denied.'));
      return;
    }
    if (status === 'fallback' && entry.LatestStatus === 'live' && !entry.Revoked) {
      return;
    }
    const postBuilt = buildWhiteboardFrozenBlockSpec({
      HostArtifactID: slot.HostArtifactID,
      Item: slot.Item,
      HostAccessAllowed: true,
    });
    const postFingerprint = postBuilt.Valid && postBuilt.BlockSpec
      ? BuildFrozenSnapshotCacheKey(postBuilt.BlockSpec, postBuilt.HostArtifactID)
      : '';
    if (!serverVerified || !postFingerprint || postFingerprint !== fingerprint) {
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    const sceneCheck = ValidateProjectedFrozenDiagramScene(built.BlockSpec.FrozenSnapshot?.ArtifactContentSnapshot, {
      SourceType: slot.Item.ArtifactType,
      SourceArtifactID: built.ExpectedArtifactID,
      SourceVersionID: built.ExpectedVersionID,
      PageID: built.ExpectedPageID,
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
      slot.VerifiedFrozen = null;
      slot.Subject.next(buildDeniedState(slot.Item, sceneCheck.ErrorMessage ?? WHITEBOARD_RESTRICTED_CARD_LABEL));
      return;
    }
    const svgMarkup = RenderProjectedFrozenSceneToSvg(sceneCheck.Scene, { IncludeDimensions: false });
    const record: VerifiedFrozenVisualRecord = { Fingerprint: fingerprint, Scene: sceneCheck.Scene, SvgMarkup: svgMarkup };
    slot.VerifiedFrozen = record;
    this.storeVerifiedFrozenVisual(entry.Provider, entry.ViewerKey, built.HostArtifactID, record);
    slot.Subject.next(buildVerifiedFrozenViewState(slot.Item, sceneCheck.Scene, svgMarkup, status));
  }

  private releaseSlot(entry: ScopedSubscriptionEntry, slot: SlotHandleState): void {
    slot.FrozenVerifySeq++;
    slot.VerifiedFrozen = null;
    entry.Slots.delete(slot);
    const bucket = entry.SlotsByItemId.Get(slot.Item.ID);
    if (bucket) {
      const next = bucket.filter((s) => s !== slot);
      if (next.length > 0) {
        entry.SlotsByItemId.Set(slot.Item.ID, next);
      }
      else {
        entry.SlotsByItemId.Delete(slot.Item.ID);
      }
    }
    slot.Subject.complete();
    entry.RefCount = Math.max(0, entry.RefCount - 1);
    if (entry.RefCount === 0) {
      this.teardownEntry(entry);
      this.entries.delete(entry.Key);
    }
  }

  private teardownEntry(entry: ScopedSubscriptionEntry): void {
    entry.LoadSeq++;
    entry.CachedDocument = null;
    entry.LatestLiveState = null;
    if (entry.UnsubscribeLive) {
      entry.UnsubscribeLive();
      entry.UnsubscribeLive = null;
    }
    for (const slot of Array.from(entry.Slots)) {
      slot.FrozenVerifySeq++;
      slot.VerifiedFrozen = null;
      slot.Subject.complete();
    }
    entry.Slots.clear();
    entry.SlotsByItemId.Clear();
  }
}
