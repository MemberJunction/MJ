/**
 * @fileoverview Server-side `MJ: File Entity Record Links` reconciliation, authoritative managed-link
 * provenance, poster configuration stamping, and repair for `Video Production` artifacts
 * (`VideoGenerationSpec` JSON).
 *
 * Security & durability invariants:
 * - Fail-closed caller authorization: every newly referenced `MJ: Files` record is verified readable
 *   by the saving `actor` (unless `isSystemActor` is true) BEFORE persisting the artifact version or
 *   creating `MJ: File Entity Record Links` as the MJ system user — blocking IDOR/exfiltration.
 * - Typed outcomes & atomic transactions: missing system user, missing metadata, rejected FileIDs,
 *   or link persistence/cleanup failures return `{ Success: false, ErrorMessage }` so callers roll
 *   back the version mutation and never report silent success.
 * - TransactionGroup awareness & serialization: newly created and deleted link entities enlist in
 *   the caller's `TransactionGroup` when present, pending version mutations and link creations are
 *   overlaid onto DB queries so deferred groups reconcile against the effective final state without
 *   duplicate link inserts, concurrent reconciliations per artifact serialize via a per-artifact
 *   mutex, and concurrent duplicate-insert races outside groups resolve idempotently.
 * - Authoritative provenance: `Configuration.managedVideoFileIds` is computed exclusively from
 *   persisted `MJ: Artifact Versions` provenance plus links newly created by Video Production
 *   (never trusting caller-supplied `RawConfiguration.managedVideoFileIds`). Pre-existing user
 *   attachments are never adopted or deleted, while managed links inherit cleanly across v1 -> v2+.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    DatabaseProviderBase,
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    TransactionGroupBase,
    TransactionItem,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJArtifactVersionEntity,
    MJFileEntityRecordLinkEntity,
    SetFileEntityRecordLinkActingUser,
    ParseArtifactVersionConfiguration,
    type ArtifactVersionConfiguration,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IndexByUUID,
    IsValidUUID,
    MJGlobal,
    NormalizeUUID,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';

/** Canonical MIME type for `Video Production` artifact versions. */
export const VIDEO_PRODUCTION_MIME_TYPE = 'application/vnd.mj.video-production+json' as const;

/** Canonical `MJ: Artifact Types.Name` for Video Studio productions. */
export const VIDEO_PRODUCTION_TYPE_NAME = 'Video Production' as const;

/** Canonical `MJ: Artifact Types.ID` for Video Studio productions. */
export const VIDEO_PRODUCTION_ARTIFACT_TYPE_ID = '2E23F219-E790-4A77-9C86-CB19C711B71E' as const;

/** Input parameters for pre-save validation and configuration stamping. */
export interface PrepareVideoProductionSaveParams {
    ArtifactID: string;
    RawConfiguration: string | null | undefined;
    PreviousConfiguration?: string | null;
    Content: string | null | undefined;
    /** Optional `FileID` column value on file-backed Video Production versions (R11-M3). */
    CurrentVersionFileID?: string | null;
    Provider: IMetadataProvider;
    Actor: UserInfo | undefined | null;
    IsSystemActor: boolean;
    TransactionGroup?: TransactionGroupBase | null;
    InternalVersionQueryGuard?: (params: RunViewParams) => void;
}

/** Result returned by {@link PrepareVideoProductionVersionSaveConfig}. */
export interface PrepareVideoProductionSaveResult {
    Success: boolean;
    Configuration: string | null;
    DesiredFileIDs: string[];
    ManagedFileIDs: string[];
    RejectedFileIDs: string[];
    ErrorMessage?: string;
}

/** Input parameters for {@link ReconcileVideoProductionArtifactFileLinks}. */
export interface ReconcileVideoProductionFileLinksParams {
    ArtifactID: string;
    CurrentContent: string | null;
    PreviousContent: string | null;
    CurrentConfiguration?: string | null;
    PreviousConfiguration?: string | null;
    /** Optional ID of the version being created or updated (used to overlay pending state inside a TransactionGroup). */
    CurrentVersionID?: string | null;
    /** Optional `FileID` column value on the version being created or updated. */
    CurrentVersionFileID?: string | null;
    /** Optional previous `FileID` column value before an update (R11-M3). */
    PreviousVersionFileID?: string | null;
    /** Optional `FileID` column value of a deleted version (R11-M3). */
    DeletedVersionFileID?: string | null;
    Provider: IMetadataProvider;
    Actor: UserInfo | undefined | null;
    IsSystemActor: boolean;
    DeletedVersionID?: string | null;
    TransactionGroup?: TransactionGroupBase | null;
    InternalVersionQueryGuard?: (params: RunViewParams) => void;
    /** Pre-verified authorized file IDs from pre-save preparation, avoiding duplicate read queries. */
    PreVerifiedAuthorizedFileIDs?: ReadonlyArray<string>;
    /**
     * Optional array populated IMMEDIATELY as each link Create/Delete `TransactionItem` is queued
     * so callers can roll back partial items even if a later step throws (R11-H5).
     */
    QueuedItemsOut?: TransactionItem[];
}

/** Outcome returned by {@link ReconcileVideoProductionArtifactFileLinks}. */
export interface ReconcileVideoProductionFileLinksResult {
    Success: boolean;
    ErrorMessage?: string;
    LinkedFileIDs: string[];
    RemovedFileIDs: string[];
    RejectedFileIDs: string[];
    /** TransactionItems queued for link creation by this reconciliation call (for scoped rollback & cancellation — R10-H3, R10-H6). */
    CreatedTxItems?: TransactionItem[];
    /** TransactionItems queued for link deletion by this reconciliation call (for scoped rollback — R10-H3). */
    DeletedTxItems?: TransactionItem[];
}

/** Input parameters for {@link RepairVideoProductionArtifactFileLinks}. */
export interface RepairVideoProductionArtifactParams {
    ArtifactID: string;
    Provider: IMetadataProvider;
    Actor: UserInfo | undefined | null;
    IsSystemActor: boolean;
    InternalVersionQueryGuard?: (params: RunViewParams) => void;
}

/** Outcome returned by {@link RepairVideoProductionArtifactFileLinks}. */
export interface RepairVideoProductionArtifactResult {
    Success: boolean;
    LinkedFileIDs: string[];
    UnresolvedFileIDs: string[];
    PosterStamped: boolean;
    ErrorMessage?: string;
}

interface VideoSpecAssetEntry {
    FileID?: unknown;
    Provenance?: unknown;
}

interface VideoSpecNarrationLineEntry {
    AudioFileID?: unknown;
}

interface VideoSpecVideoEntry {
    FileID?: unknown;
}

interface VideoSpecReviewRoundEntry {
    ContactSheetFileIDs?: unknown;
}

interface ParsedVideoOutputManifest {
    Videos?: unknown;
    PosterFileID?: unknown;
    CaptionsFileID?: unknown;
    ContactSheetFileIDs?: unknown;
}

interface MediaSourceRefEntry {
    FileID?: unknown;
    Provenance?: unknown;
    DeletedAt?: unknown;
}

interface MediaRenditionRefEntry {
    FileID?: unknown;
    DeletedAt?: unknown;
}

interface MediaDataBindingRefEntry {
    SnapshotFileID?: unknown;
    DeletedAt?: unknown;
}

interface MediaLineMetaEntry {
    AudioFileID?: unknown;
    DeletedAt?: unknown;
}

interface MediaAudioTrackEntry {
    FileID?: unknown;
    DeletedAt?: unknown;
}

interface ParsedVideoProductionSpec {
    Assets?: {
        Approved?: unknown;
    };
    DataSnapshot?: {
        FileID?: unknown;
    };
    Audio?: {
        Narration?: {
            Script?: unknown;
        };
    };
    Review?: {
        Rounds?: unknown;
    };
    Output?: ParsedVideoOutputManifest;
    MediaExtensions?: {
        RenditionsById?: unknown;
    };
    SourcesById?: unknown;
    RenditionsById?: unknown;
    DataBindingsById?: unknown;
    Video?: {
        DataSnapshot?: {
            FileID?: unknown;
        };
        LineMetaById?: unknown;
        AudioTracksById?: unknown;
        Review?: {
            Rounds?: unknown;
        };
        OutputManifest?: ParsedVideoOutputManifest;
    };
}

export interface PendingVersionTxRecord {
    Content: string | null;
    FileID: string | null;
    Deleted: boolean;
    /** Managed FileIDs initially retained by another DB version when this version removed them (R10-M1, R11-M1/M2). */
    DeferredRemovalCandidates?: string[];
    /** Link-create TransactionItems attributed to this version (transferred on coalesce — R11-H4). */
    DependentCreateItems?: TransactionItem[];
    /** Link-delete TransactionItems attributed to this version (R11-H4). */
    DependentDeleteItems?: TransactionItem[];
}

interface GroupArtifactTxState {
    ArtifactID: string;
    ArtifactsEntityID: string | null;
    ActingUser?: UserInfo;
    HadTrackedVersionOperations: boolean;
    PendingCreatedFileIDs: UUIDSet;
    PendingCreatedEntities: Map<string, MJFileEntityRecordLinkEntity>;
    PendingDeletedFileIDs: UUIDSet;
    /** Persisted links that already have a queued Delete in this TransactionGroup (never double-delete). */
    PersistedDeletedFileIDs: UUIDSet;
    PendingManagedFileIDs: UUIDSet;
    /** FileIDs relied upon by non-versioned calls in this group via existing persisted links (R9-H2). */
    DesiredRetainedFileIDs: UUIDSet;
    /** Managed FileIDs initially retained by another DB version for non-versioned calls (R10-M1). */
    DeferredRemovalCandidates: UUIDSet;
    /** Result arrays that observed reuse in this group so commit-time recreation updates LinkedFileIDs. */
    ReuseResultSinks: Map<string, ReconcileVideoProductionFileLinksResult[]>;
    /** Live DB links loaded inside Submit()'s BeforeSubmitHook for duplicate-create pruning (R10-M2). */
    LiveLinksAtSubmit: ReturnType<typeof IndexByUUID<MJFileEntityRecordLinkEntity>> | null;
    /** Authoritative persisted managed provenance loaded at Submit() when live links overlap pending creates (R11-H6). */
    AuthoritativeManagedAtSubmit: UUIDSet | null;
    /** Pending link creates that are no longer desired by any surviving version at Submit() time (R12-H2). */
    UnneededCreatesAtSubmit: UUIDSet | null;
    BeforeSubmitHookRegistered: boolean;
    PendingVersions: Map<string, PendingVersionTxRecord>;
    CreateSeq: number;
}

/** Opaque per-version snapshot for scoped failure restoration that never clobbers sibling operations (R11-M1). */
export interface GroupVersionTxSnapshot {
    VersionKey: string | null;
    PriorRecord: PendingVersionTxRecord | null;
}

interface ArtifactLockLease {
    active: boolean;
}

interface SharedArtifactLinkLockState {
    mutexes: Map<string, Promise<void>>;
    heldLocks: AsyncLocalStorage<Map<string, ArtifactLockLease>>;
}

const SHARED_ARTIFACT_LOCK_STORE_KEY = '__MJ_VIDEO_PRODUCTION_ARTIFACT_LINK_LOCK_STATE__';

/**
 * Shared process-wide per-artifact lock state stored on `MJGlobal` so server-side entity
 * reconciliation and Video Studio Engine `SyncArtifactFileLinks` serialize on the exact same
 * per-artifact mutex with revocable leases and strict lock-order deadlock prevention (R11-H1/H2, R12-H1/M1/M10).
 */
function getSharedArtifactLockState(): SharedArtifactLinkLockState {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    let state = store[SHARED_ARTIFACT_LOCK_STORE_KEY] as SharedArtifactLinkLockState | undefined;
    if (!state) {
        state = {
            mutexes: new Map<string, Promise<void>>(),
            heldLocks: new AsyncLocalStorage<Map<string, ArtifactLockLease>>(),
        };
        store[SHARED_ARTIFACT_LOCK_STORE_KEY] = state;
    }
    return state;
}

/** Per-TransactionGroup pending-state overlay preventing stale DB scans and duplicate queued inserts (H2). */
const groupArtifactTxStates = new WeakMap<TransactionGroupBase, Map<string, GroupArtifactTxState>>();

function getArtifactLockKey(artifactId: string): string {
    return NormalizeUUID(artifactId);
}

function getGroupArtifactTxState(
    group: TransactionGroupBase,
    artifactId: string,
    artifactsEntityId?: string | null,
): GroupArtifactTxState {
    let byArtifact = groupArtifactTxStates.get(group);
    if (!byArtifact) {
        byArtifact = new Map<string, GroupArtifactTxState>();
        groupArtifactTxStates.set(group, byArtifact);
    }
    const key = NormalizeUUID(artifactId);
    let state = byArtifact.get(key);
    if (!state) {
        state = {
            ArtifactID: key,
            ArtifactsEntityID: artifactsEntityId ?? null,
            HadTrackedVersionOperations: false,
            PendingCreatedFileIDs: new UUIDSet(),
            PendingCreatedEntities: new Map<string, MJFileEntityRecordLinkEntity>(),
            PendingDeletedFileIDs: new UUIDSet(),
            PersistedDeletedFileIDs: new UUIDSet(),
            PendingManagedFileIDs: new UUIDSet(),
            DesiredRetainedFileIDs: new UUIDSet(),
            DeferredRemovalCandidates: new UUIDSet(),
            ReuseResultSinks: new Map<string, ReconcileVideoProductionFileLinksResult[]>(),
            LiveLinksAtSubmit: null,
            AuthoritativeManagedAtSubmit: null,
            UnneededCreatesAtSubmit: null,
            BeforeSubmitHookRegistered: false,
            PendingVersions: new Map<string, PendingVersionTxRecord>(),
            CreateSeq: 0,
        };
        byArtifact.set(key, state);
    } else if (artifactsEntityId && !state.ArtifactsEntityID) {
        state.ArtifactsEntityID = artifactsEntityId;
    }
    return state;
}

function collectDesiredFileIDsFromPendingVersions(state: GroupArtifactTxState): UUIDSet {
    const desired = new UUIDSet();
    for (const rec of state.PendingVersions.values()) {
        if (rec.Deleted) {
            continue;
        }
        for (const id of ExtractVideoProductionFileIDsFromJson(rec.Content)) {
            desired.Add(id);
        }
        if (rec.FileID && IsValidUUID(rec.FileID.trim())) {
            desired.Add(rec.FileID.trim());
        }
    }
    if (state.PendingVersions.size === 0) {
        for (const id of state.DesiredRetainedFileIDs) {
            desired.Add(id);
        }
    }
    return desired;
}

function collectDeferredRemovalCandidates(state: GroupArtifactTxState): UUIDSet {
    const candidates = new UUIDSet();
    for (const rec of state.PendingVersions.values()) {
        for (const id of rec.DeferredRemovalCandidates ?? []) {
            candidates.Add(id);
        }
    }
    for (const id of state.DeferredRemovalCandidates) {
        candidates.Add(id);
    }
    return candidates;
}

/**
 * Returns `true` ONLY when `entity` is an `MJ: File Entity Record Links` row targeting the exact
 * `(artifactsEntityId, artifactId)` pair (R12-M5). Prevents creates for another artifact or
 * non-link entities with a `FileID` column (e.g. file-mode `MJ: Artifact Versions`) from
 * masquerading as a link for this artifact.
 */
function isLinkEntityForArtifact(
    entity: BaseEntity,
    artifactsEntityId: string | null,
    artifactId: string,
): boolean {
    const entityName = entity.EntityInfo?.Name;
    if (entityName && entityName !== 'MJ: File Entity Record Links') {
        return false;
    }
    const link = entity as Partial<MJFileEntityRecordLinkEntity>;
    if (typeof link.FileID !== 'string' || !IsValidUUID(link.FileID.trim())) {
        return false;
    }
    if (typeof link.RecordID !== 'string' || !UUIDsEqual(link.RecordID.trim(), artifactId)) {
        return false;
    }
    if (artifactsEntityId) {
        if (typeof link.EntityID !== 'string' || !UUIDsEqual(link.EntityID.trim(), artifactsEntityId)) {
            return false;
        }
    }
    return true;
}

function resyncGroupPendingLinkTracking(group: TransactionGroupBase, state: GroupArtifactTxState): void {
    const livePendingItems = new Set<TransactionItem>(group.GetAllPendingItemsSnapshot());
    const liveCreateFileIds = new UUIDSet();
    const liveDeleteFileIds = new UUIDSet();
    for (const item of livePendingItems) {
        if (!isLinkEntityForArtifact(item.BaseEntity, state.ArtifactsEntityID, state.ArtifactID)) {
            continue;
        }
        const entity = item.BaseEntity as Partial<MJFileEntityRecordLinkEntity>;
        const fileId = typeof entity.FileID === 'string' && IsValidUUID(entity.FileID.trim()) ? entity.FileID.trim() : null;
        if (!fileId) {
            continue;
        }
        if (item.OperationType === 'Create') {
            liveCreateFileIds.Add(fileId);
        } else if (item.OperationType === 'Delete') {
            liveDeleteFileIds.Add(fileId);
        }
    }
    for (const [normId, ent] of Array.from(state.PendingCreatedEntities.entries())) {
        if (!liveCreateFileIds.Has(normId) && group.GetPendingItemsForEntity(ent).length === 0) {
            state.PendingCreatedEntities.delete(normId);
            state.PendingCreatedFileIDs.Delete(normId);
        }
    }
    for (const id of Array.from(state.PendingCreatedFileIDs)) {
        const ent = state.PendingCreatedEntities.get(NormalizeUUID(id));
        if (!liveCreateFileIds.Has(id) && (!ent || group.GetPendingItemsForEntity(ent).length === 0)) {
            state.PendingCreatedFileIDs.Delete(id);
        }
    }
    for (const id of Array.from(state.PersistedDeletedFileIDs)) {
        if (!liveDeleteFileIds.Has(id)) {
            state.PersistedDeletedFileIDs.Delete(id);
            state.PendingDeletedFileIDs.Delete(id);
        }
    }
}

/**
 * Captures ONLY the target version's prior pending record so rolling back a failed grouped save
 * or delete NEVER overwrites concurrent sibling operations in the same group (R11-M1).
 */
export function SnapshotGroupVersionTxState(
    group: TransactionGroupBase,
    artifactId: string,
    versionId: string | null | undefined,
): GroupVersionTxSnapshot {
    const versionKey = versionId && IsValidUUID(versionId) ? NormalizeUUID(versionId) : null;
    if (!versionKey) {
        return { VersionKey: null, PriorRecord: null };
    }
    const existing = groupArtifactTxStates.get(group)?.get(NormalizeUUID(artifactId))?.PendingVersions.get(versionKey);
    return {
        VersionKey: versionKey,
        PriorRecord: existing
            ? {
                  ...existing,
                  DeferredRemovalCandidates: existing.DeferredRemovalCandidates
                      ? [...existing.DeferredRemovalCandidates]
                      : undefined,
                  DependentCreateItems: existing.DependentCreateItems
                      ? [...existing.DependentCreateItems]
                      : undefined,
                  DependentDeleteItems: existing.DependentDeleteItems
                      ? [...existing.DependentDeleteItems]
                      : undefined,
              }
            : null,
    };
}

/**
 * Restores ONLY the target version's record and removes items owned by the failed operation,
 * preserving concurrent sibling state and previously accepted work intact (R11-M1).
 */
export function RollbackGroupVersionTxOperation(
    group: TransactionGroupBase,
    artifactId: string,
    snapshot: GroupVersionTxSnapshot,
    cancelledItems: ReadonlyArray<TransactionItem>,
): void {
    const state = groupArtifactTxStates.get(group)?.get(NormalizeUUID(artifactId));
    if (!state) {
        return;
    }
    if (snapshot.VersionKey) {
        if (snapshot.PriorRecord) {
            state.PendingVersions.set(snapshot.VersionKey, { ...snapshot.PriorRecord });
        } else {
            state.PendingVersions.delete(snapshot.VersionKey);
        }
    }
    const cancelledSet = new Set(cancelledItems);
    for (const [normId, ent] of Array.from(state.PendingCreatedEntities.entries())) {
        const stillLive = group.GetPendingItemsForEntity(ent).some((item) => !cancelledSet.has(item));
        if (!stillLive) {
            state.PendingCreatedEntities.delete(normId);
            state.PendingCreatedFileIDs.Delete(normId);
        }
    }
    for (const item of cancelledItems) {
        const fileId = (item.BaseEntity as Partial<MJFileEntityRecordLinkEntity>).FileID;
        if (fileId && IsValidUUID(fileId)) {
            if (item.OperationType === 'Delete') {
                state.PersistedDeletedFileIDs.Delete(fileId);
                state.PendingDeletedFileIDs.Delete(fileId);
            }
        }
    }
    resyncGroupPendingLinkTracking(group, state);
}

/**
 * Finds all pending `MJ: Artifact Versions` `TransactionItem`s in `group` whose entity ID matches
 * `versionId`, regardless of JS object identity — preventing two instances of the same version from
 * corrupting coalescing (R11-H7).
 */
export function FindPendingVersionTxItemsInGroup(
    group: TransactionGroupBase,
    versionId: string | null | undefined,
): TransactionItem[] {
    if (!versionId || !IsValidUUID(versionId)) {
        return [];
    }
    return group.GetAllPendingItemsSnapshot().filter((item) => {
        const ent = item.BaseEntity;
        const entityName = ent.EntityInfo?.Name;
        if (entityName && entityName !== 'MJ: Artifact Versions') {
            return false;
        }
        const entId = (ent as Partial<MJArtifactVersionEntity>).ID;
        return typeof entId === 'string' && UUIDsEqual(entId, versionId);
    });
}

/**
 * Records dependent link & cascade `TransactionItem`s against a queued version item (carrying
 * forward any still-required link creates from a coalesced prior save of the same version) and
 * installs an external-cancellation hook that cleans up every dependent create, delete, and
 * cascade item when the version item is cancelled externally (R10-H6, R11-H4).
 */
export function AttachVersionDependentCancellationInGroup(
    group: TransactionGroupBase,
    artifactId: string,
    versionId: string | null | undefined,
    versionTxItem: TransactionItem,
    newlyCreatedLinkItems: ReadonlyArray<TransactionItem>,
    newlyDeletedLinkItems: ReadonlyArray<TransactionItem>,
    cascadeItems: ReadonlyArray<TransactionItem>,
    coalescedItems: WeakSet<TransactionItem>,
): void {
    const state = IsValidUUID(artifactId) ? getGroupArtifactTxState(group, artifactId) : null;
    const versionKey = versionId && IsValidUUID(versionId) ? NormalizeUUID(versionId) : null;
    const record = state && versionKey ? state.PendingVersions.get(versionKey) : undefined;

    const liveItemsSet = new Set<TransactionItem>(group.GetAllPendingItemsSnapshot());
    const mergedCreateItems: TransactionItem[] = [];
    const seenCreates = new Set<TransactionItem>();
    for (const item of [...(record?.DependentCreateItems ?? []), ...newlyCreatedLinkItems]) {
        if (liveItemsSet.has(item) && !seenCreates.has(item)) {
            seenCreates.add(item);
            mergedCreateItems.push(item);
        }
    }
    const mergedDeleteItems: TransactionItem[] = [];
    const seenDeletes = new Set<TransactionItem>();
    for (const item of [...(record?.DependentDeleteItems ?? []), ...newlyDeletedLinkItems]) {
        if (liveItemsSet.has(item) && !seenDeletes.has(item)) {
            seenDeletes.add(item);
            mergedDeleteItems.push(item);
        }
    }
    if (record) {
        record.DependentCreateItems = mergedCreateItems;
        record.DependentDeleteItems = mergedDeleteItems;
    }

    const capturedCascades = [...cascadeItems];
    versionTxItem.AddCancelHook(() => {
        if (coalescedItems.has(versionTxItem)) {
            return;
        }
        const activeState = IsValidUUID(artifactId)
            ? groupArtifactTxStates.get(group)?.get(NormalizeUUID(artifactId))
            : undefined;
        const activeRecord = activeState && versionKey ? activeState.PendingVersions.get(versionKey) : undefined;
        const createsToEvaluate = activeRecord?.DependentCreateItems ?? mergedCreateItems;
        const deletesToCancel = activeRecord?.DependentDeleteItems ?? mergedDeleteItems;

        if (activeState && versionKey) {
            activeState.PendingVersions.delete(versionKey);
        }

        // Only compute remaining desired files from OTHER surviving pending versions (never
        // falling back to non-versioned DesiredRetainedFileIDs when the last version was cancelled).
        const retainedByOtherPending = new UUIDSet();
        if (activeState) {
            for (const rec of activeState.PendingVersions.values()) {
                if (rec.Deleted) continue;
                for (const id of ExtractVideoProductionFileIDsFromJson(rec.Content)) {
                    retainedByOtherPending.Add(id);
                }
                if (rec.FileID && IsValidUUID(rec.FileID.trim())) {
                    retainedByOtherPending.Add(rec.FileID.trim());
                }
            }
        }

        const toCancelSet = new Set<TransactionItem>();
        const markCreateCancelled = (item: TransactionItem, entityFileId?: string | null): void => {
            toCancelSet.add(item);
            if (activeState && entityFileId) {
                activeState.PendingCreatedFileIDs.Delete(entityFileId);
                activeState.PendingCreatedEntities.delete(NormalizeUUID(entityFileId));
            }
        };
        for (const item of createsToEvaluate) {
            const entityFileId = (item.BaseEntity as Partial<MJFileEntityRecordLinkEntity>).FileID;
            if (entityFileId && retainedByOtherPending.Has(entityFileId)) {
                continue;
            }
            markCreateCancelled(item, entityFileId);
        }
        // R12-H2: Shared pending link creates are owned by the set of surviving pending versions
        // collectively, NOT solely by the version that originally created the link. If Version A
        // created a link, Version B reused it, A was cancelled (link retained for B), and then B
        // is cancelled, no surviving version references the link and it MUST be cancelled now.
        if (activeState) {
            for (const [normFileId, linkEntity] of Array.from(activeState.PendingCreatedEntities.entries())) {
                if (retainedByOtherPending.Has(normFileId)) {
                    continue;
                }
                if (!activeState.HadTrackedVersionOperations && activeState.DesiredRetainedFileIDs.Has(normFileId)) {
                    continue;
                }
                for (const linkItem of group.GetPendingItemsForEntity(linkEntity)) {
                    if (linkItem.OperationType === 'Create') {
                        markCreateCancelled(linkItem, normFileId);
                    }
                }
            }
        }
        for (const item of deletesToCancel) {
            toCancelSet.add(item);
            const entityFileId = (item.BaseEntity as Partial<MJFileEntityRecordLinkEntity>).FileID;
            if (activeState && entityFileId) {
                activeState.PersistedDeletedFileIDs.Delete(entityFileId);
                activeState.PendingDeletedFileIDs.Delete(entityFileId);
            }
        }
        for (const item of capturedCascades) {
            toCancelSet.add(item);
        }

        const toCancel = Array.from(toCancelSet);
        if (toCancel.length > 0) {
            group.CancelPendingItems(toCancel);
        }
        if (activeState) {
            resyncGroupPendingLinkTracking(group, activeState);
        }
    });
}

async function acquireArtifactLinkMutexRaw(
    mutexes: Map<string, Promise<void>>,
    key: string,
): Promise<() => void> {
    const previous = mutexes.get(key) ?? Promise.resolve();
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
    });
    const tail = previous.then(() => gate);
    mutexes.set(key, tail);
    await previous;
    let released = false;
    return (): void => {
        if (released) {
            return;
        }
        released = true;
        releaseGate();
        if (mutexes.get(key) === tail) {
            mutexes.delete(key);
        }
    };
}

/**
 * Executes `fn` while holding the reentrant per-artifact mutex with:
 * - Same-artifact reentrancy guarded by a revocable lease so detached continuations that outlive
 *   their parent scope can NEVER bypass the mutex (R11-H1, R12-M1).
 * - Strict global lexicographical lock-order enforcement across nested acquisitions so inverse
 *   cross-artifact hook acquisitions (`A -> B` vs `B -> A`) reject immediately before waiting
 *   instead of deadlocking (R12-H1).
 * - Shared process-wide lock registry across server reconciliation and Engine sync (R11-H2, R12-M10).
 */
export async function WithVideoProductionArtifactLock<T>(
    artifactId: string,
    fn: () => Promise<T>,
): Promise<T> {
    if (!IsValidUUID(artifactId)) {
        return await fn();
    }
    const lockState = getSharedArtifactLockState();
    const key = getArtifactLockKey(artifactId);
    const held = lockState.heldLocks.getStore();
    if (held) {
        const existingLease = held.get(key);
        if (existingLease?.active) {
            return await fn();
        }
        // R12-H1: Enforce strict global lexicographical lock ordering across nested acquisitions.
        // Pre-registered TransactionGroup locks acquire in ascending order; any nested acquisition
        // requesting a lower-ordered key while holding a higher-ordered active key could form a
        // wait-for cycle and is rejected immediately before awaiting the mutex.
        let maxActiveHeldKey: string | null = null;
        for (const [heldKey, lease] of held.entries()) {
            if (lease.active && (maxActiveHeldKey === null || heldKey > maxActiveHeldKey)) {
                maxActiveHeldKey = heldKey;
            }
        }
        if (maxActiveHeldKey !== null && key < maxActiveHeldKey) {
            throw new Error(
                `videoProductionFileLinks: deadlock prevention rejected out-of-order acquisition of artifact lock "${key}" while holding higher-ordered lock "${maxActiveHeldKey}". Register cross-artifact locks up front via RegisterPreTransactionLock.`,
            );
        }
    }
    const release = await acquireArtifactLinkMutexRaw(lockState.mutexes, key);
    const nextHeld = new Map<string, ArtifactLockLease>();
    if (held) {
        for (const [heldKey, lease] of held.entries()) {
            if (lease.active) {
                nextHeld.set(heldKey, lease);
            }
        }
    }
    const lease: ArtifactLockLease = { active: true };
    nextHeld.set(key, lease);
    try {
        return await lockState.heldLocks.run(nextHeld, fn);
    } finally {
        // R12-M1: Revoke lease BEFORE releasing mutex so any detached continuation spawned inside
        // `fn` loses lock ownership immediately and must serialize behind the next writer.
        lease.active = false;
        release();
    }
}

/**
 * Returns `true` when `group` already holds a queued Video Production version state for
 * `(artifactId, versionId)` so subsequent saves of that version in the same `TransactionGroup`
 * still reconcile even if `Content` was restored back to its persisted `OldValue` (`Dirty === false`).
 */
export function HasPendingVideoProductionVersionInGroup(
    group: TransactionGroupBase | null | undefined,
    artifactId: string,
    versionId: string | null | undefined,
): boolean {
    if (!group || !IsValidUUID(artifactId)) {
        return false;
    }
    const byArtifact = groupArtifactTxStates.get(group);
    const state = byArtifact?.get(NormalizeUUID(artifactId));
    if (!state) {
        return false;
    }
    if (versionId && IsValidUUID(versionId)) {
        return state.PendingVersions.has(NormalizeUUID(versionId));
    }
    return state.PendingVersions.size > 0;
}

/**
 * Returns `true` when the artifact type name, MIME type, or type ID identifies a `Video Production`.
 */
export function IsVideoProductionArtifact(
    typeName: string | null | undefined,
    mimeType: string | null | undefined,
    typeId?: string | null,
): boolean {
    if (typeof typeName === 'string' && typeName.trim().toLowerCase() === VIDEO_PRODUCTION_TYPE_NAME.toLowerCase()) {
        return true;
    }
    if (typeof mimeType === 'string' && mimeType.trim().toLowerCase() === VIDEO_PRODUCTION_MIME_TYPE) {
        return true;
    }
    if (typeof typeId === 'string' && UUIDsEqual(typeId, VIDEO_PRODUCTION_ARTIFACT_TYPE_ID)) {
        return true;
    }
    return false;
}

function parseVideoSpecObject(content: string | null | undefined): ParsedVideoProductionSpec | null {
    if (typeof content !== 'string') {
        return null;
    }
    const trimmed = content.trim();
    if (!trimmed.startsWith('{')) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        return parsed as ParsedVideoProductionSpec;
    } catch {
        return null;
    }
}

function collectValidFileId(raw: unknown, out: string[], seen: UUIDSet): void {
    if (typeof raw !== 'string') {
        return;
    }
    const trimmed = raw.trim();
    if (!IsValidUUID(trimmed) || seen.Has(trimmed)) {
        return;
    }
    seen.Add(trimmed);
    out.push(trimmed);
}

function collectContactSheetMap(rawMap: unknown, out: string[], seen: UUIDSet): void {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
        return;
    }
    for (const sheetIds of Object.values(rawMap as Record<string, unknown>)) {
        if (Array.isArray(sheetIds)) {
            for (const id of sheetIds) {
                collectValidFileId(id, out, seen);
            }
        }
    }
}

/**
 * Extracts every persistent (non-ephemeral UUID) `MJ: Files` ID owned/referenced by either a
 * legacy `VideoGenerationSpec` 1.0 payload or an upgraded `MediaProjectSpec` (`MediaKind: 'video'`)
 * JSON payload: rendered videos, poster, captions, current and historical review-round contact
 * sheets, narration audio stems, audio track files, renditions, file-backed data snapshots, and
 * non-BrandKit approved assets / sources (excluding soft-deleted tombstones).
 */
export function ExtractVideoProductionFileIDsFromJson(
    content: string | null | undefined,
): string[] {
    const spec = parseVideoSpecObject(content);
    if (!spec) {
        return [];
    }

    const out: string[] = [];
    const seen = new UUIDSet();

    collectOutputFileIDs(spec.Output, out, seen);
    collectReviewRoundFileIDs(spec.Review?.Rounds, out, seen);
    collectNarrationFileIDs(spec.Audio?.Narration?.Script, out, seen);
    collectValidFileId(spec.DataSnapshot?.FileID, out, seen);
    collectApprovedAssetFileIDs(spec.Assets?.Approved, out, seen);
    collectMediaRenditionsFileIDs(spec.MediaExtensions?.RenditionsById, out, seen);
    collectMediaVideoProductionFileIDs(spec, out, seen);

    return out;
}

function isActiveMediaRecord(deletedAt: unknown): boolean {
    if (deletedAt === undefined || deletedAt === null) {
        return true;
    }
    if (typeof deletedAt !== 'string') {
        return false;
    }
    return deletedAt.trim().length === 0;
}

function collectMediaSourcesFileIDs(sourcesById: unknown, out: string[], seen: UUIDSet): void {
    if (!sourcesById || typeof sourcesById !== 'object' || Array.isArray(sourcesById)) {
        return;
    }
    for (const entry of Object.values(sourcesById as Record<string, MediaSourceRefEntry>)) {
        if (!entry || typeof entry !== 'object' || !isActiveMediaRecord(entry.DeletedAt)) {
            continue;
        }
        // Global BrandKit assets have their own BrandKitAsset read branch in UI: Accessible Files.
        if (typeof entry.Provenance === 'string' && entry.Provenance.trim().toLowerCase() === 'brandkit') {
            continue;
        }
        collectValidFileId(entry.FileID, out, seen);
    }
}

function collectMediaRenditionsFileIDs(renditionsById: unknown, out: string[], seen: UUIDSet): void {
    if (!renditionsById || typeof renditionsById !== 'object' || Array.isArray(renditionsById)) {
        return;
    }
    for (const entry of Object.values(renditionsById as Record<string, MediaRenditionRefEntry>)) {
        if (!entry || typeof entry !== 'object' || !isActiveMediaRecord(entry.DeletedAt)) {
            continue;
        }
        collectValidFileId(entry.FileID, out, seen);
    }
}

function collectMediaDataBindingsFileIDs(bindingsById: unknown, out: string[], seen: UUIDSet): void {
    if (!bindingsById || typeof bindingsById !== 'object' || Array.isArray(bindingsById)) {
        return;
    }
    for (const entry of Object.values(bindingsById as Record<string, MediaDataBindingRefEntry>)) {
        if (!entry || typeof entry !== 'object' || !isActiveMediaRecord(entry.DeletedAt)) {
            continue;
        }
        collectValidFileId(entry.SnapshotFileID, out, seen);
    }
}

function collectMediaLineMetaFileIDs(lineMetaById: unknown, out: string[], seen: UUIDSet): void {
    if (!lineMetaById || typeof lineMetaById !== 'object' || Array.isArray(lineMetaById)) {
        return;
    }
    for (const entry of Object.values(lineMetaById as Record<string, MediaLineMetaEntry>)) {
        if (!entry || typeof entry !== 'object' || !isActiveMediaRecord(entry.DeletedAt)) {
            continue;
        }
        collectValidFileId(entry.AudioFileID, out, seen);
    }
}

function collectMediaAudioTracksFileIDs(tracksById: unknown, out: string[], seen: UUIDSet): void {
    if (!tracksById || typeof tracksById !== 'object' || Array.isArray(tracksById)) {
        return;
    }
    for (const entry of Object.values(tracksById as Record<string, MediaAudioTrackEntry>)) {
        if (!entry || typeof entry !== 'object' || !isActiveMediaRecord(entry.DeletedAt)) {
            continue;
        }
        collectValidFileId(entry.FileID, out, seen);
    }
}

function collectMediaVideoProductionFileIDs(
    spec: ParsedVideoProductionSpec,
    out: string[],
    seen: UUIDSet,
): void {
    collectMediaSourcesFileIDs(spec.SourcesById, out, seen);
    collectMediaRenditionsFileIDs(spec.RenditionsById, out, seen);
    collectMediaDataBindingsFileIDs(spec.DataBindingsById, out, seen);

    const video = spec.Video;
    if (!video || typeof video !== 'object' || Array.isArray(video)) {
        return;
    }
    collectOutputFileIDs(video.OutputManifest, out, seen);
    collectReviewRoundFileIDs(video.Review?.Rounds, out, seen);
    collectValidFileId(video.DataSnapshot?.FileID, out, seen);
    collectMediaLineMetaFileIDs(video.LineMetaById, out, seen);
    collectMediaAudioTracksFileIDs(video.AudioTracksById, out, seen);
}

function extractValidUuid(raw: unknown): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return IsValidUUID(trimmed) ? trimmed : null;
}

function collectOutputFileIDs(
    output: ParsedVideoOutputManifest | undefined,
    out: string[],
    seen: UUIDSet,
): void {
    if (!output || typeof output !== 'object') {
        return;
    }
    if (output.Videos && typeof output.Videos === 'object' && !Array.isArray(output.Videos)) {
        for (const entry of Object.values(output.Videos as Record<string, VideoSpecVideoEntry>)) {
            if (entry && typeof entry === 'object') {
                collectValidFileId(entry.FileID, out, seen);
            }
        }
    }
    collectValidFileId(output.PosterFileID, out, seen);
    collectValidFileId(output.CaptionsFileID, out, seen);
    collectContactSheetMap(output.ContactSheetFileIDs, out, seen);
}

function collectReviewRoundFileIDs(rounds: unknown, out: string[], seen: UUIDSet): void {
    if (!Array.isArray(rounds)) {
        return;
    }
    for (const round of rounds as VideoSpecReviewRoundEntry[]) {
        if (round && typeof round === 'object') {
            collectContactSheetMap(round.ContactSheetFileIDs, out, seen);
        }
    }
}

function collectNarrationFileIDs(script: unknown, out: string[], seen: UUIDSet): void {
    if (!Array.isArray(script)) {
        return;
    }
    for (const entry of script as VideoSpecNarrationLineEntry[]) {
        if (entry && typeof entry === 'object') {
            collectValidFileId(entry.AudioFileID, out, seen);
        }
    }
}

function collectApprovedAssetFileIDs(approved: unknown, out: string[], seen: UUIDSet): void {
    if (!Array.isArray(approved)) {
        return;
    }
    for (const entry of approved as VideoSpecAssetEntry[]) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        // Global BrandKit assets have their own BrandKitAsset read branch in UI: Accessible Files.
        if (typeof entry.Provenance === 'string' && entry.Provenance.trim().toLowerCase() === 'brandkit') {
            continue;
        }
        collectValidFileId(entry.FileID, out, seen);
    }
}

/**
 * Extracts `Output.PosterFileID` (legacy `VideoGenerationSpec` 1.0) or `Video.OutputManifest.PosterFileID`
 * (`MediaProjectSpec`) from a Video Production JSON string when it is a valid UUID.
 */
export function ExtractVideoProductionPosterFileIDFromJson(
    content: string | null | undefined,
): string | null {
    const spec = parseVideoSpecObject(content);
    if (!spec) {
        return null;
    }
    return (
        extractValidUuid(spec.Output?.PosterFileID) ??
        extractValidUuid(spec.Video?.OutputManifest?.PosterFileID)
    );
}

/**
 * Extracts valid managed file IDs recorded in `MJ: Artifact Versions.Configuration.managedVideoFileIds`.
 */
export function ExtractManagedVideoFileIDsFromConfig(
    rawConfig: string | null | undefined,
): string[] {
    const parsed = ParseArtifactVersionConfiguration(rawConfig);
    if (!parsed || !Array.isArray(parsed.managedVideoFileIds)) {
        return [];
    }
    const out: string[] = [];
    const seen = new UUIDSet();
    for (const entry of parsed.managedVideoFileIds) {
        collectValidFileId(entry, out, seen);
    }
    return out;
}

interface FilterAuthorizedResult {
    Success: boolean;
    Authorized: UUIDSet;
    ErrorMessage?: string;
}

/**
 * Verifies which candidate `MJ: Files` IDs are readable by `actor` (or exist, for system callers).
 * Fails closed: returns `{ Success: false }` if `effectiveUser` is missing or if `RunView` fails.
 */
async function filterAuthorizedFileIDs(
    candidateFileIds: readonly string[],
    provider: IMetadataProvider,
    actor: UserInfo | undefined | null,
    systemUser: UserInfo | null,
    isSystemActor: boolean,
): Promise<FilterAuthorizedResult> {
    const authorized = new UUIDSet();
    if (candidateFileIds.length === 0) {
        return { Success: true, Authorized: authorized };
    }
    const effectiveUser = isSystemActor ? (systemUser ?? actor) : actor;
    if (!effectiveUser) {
        return {
            Success: false,
            Authorized: authorized,
            ErrorMessage: 'Authenticated user context is required to verify referenced MJ: Files records.',
        };
    }

    const inList = candidateFileIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Files',
            ExtraFilter: `ID IN (${inList})`,
            Fields: ['ID'],
            MaxRows: candidateFileIds.length,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        effectiveUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
        const msg = `videoProductionFileLinks: failed verifying readable MJ: Files for actor ${effectiveUser.ID}: ${
            res.ErrorMessage ?? 'RunView returned Success=false'
        }`;
        LogError(msg);
        return { Success: false, Authorized: authorized, ErrorMessage: msg };
    }

    for (const row of res.Results) {
        if (row?.ID && IsValidUUID(row.ID)) {
            authorized.Add(row.ID);
        }
    }
    return { Success: true, Authorized: authorized };
}

interface PersistedManagedProvenanceResult {
    Success: boolean;
    ManagedSet: UUIDSet;
    ErrorMessage?: string;
}

/**
 * Loads the authoritative union of `Configuration.managedVideoFileIds` from persisted
 * `MJ: Artifact Versions` rows for `artifactId` (never trusting untrusted incoming `RawConfiguration`)
 * plus any pending managed IDs queued in the same `TransactionGroup` (H3).
 */
async function loadAuthoritativePersistedManagedFileIds(
    provider: IMetadataProvider,
    artifactId: string,
    previousPersistedConfig: string | null | undefined,
    systemUser: UserInfo,
    transactionGroup: TransactionGroupBase | null | undefined,
    internalGuard?: (params: RunViewParams) => void,
): Promise<PersistedManagedProvenanceResult> {
    const managedSet = new UUIDSet(ExtractManagedVideoFileIDsFromConfig(previousPersistedConfig));
    if (transactionGroup) {
        const groupState = getGroupArtifactTxState(transactionGroup, artifactId);
        for (const id of groupState.PendingManagedFileIDs) {
            managedSet.Add(id);
        }
    }

    const versionParams: RunViewParams = {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['ID', 'Configuration'],
        IgnoreMaxRows: true,
        SkipTotalRowCount: true,
        ResultType: 'simple',
    };
    internalGuard?.(versionParams);
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(versionParams);

    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID?: string; Configuration?: string | null }>(versionParams, systemUser);
    if (!res.Success || !Array.isArray(res.Results)) {
        const msg = `videoProductionFileLinks: failed loading persisted managed-link provenance for artifact ${artifactId}: ${
            res.ErrorMessage ?? 'RunView returned Success=false'
        }`;
        LogError(msg);
        return { Success: false, ManagedSet: managedSet, ErrorMessage: msg };
    }

    for (const row of res.Results) {
        for (const id of ExtractManagedVideoFileIDsFromConfig(row?.Configuration)) {
            managedSet.Add(id);
        }
    }
    return { Success: true, ManagedSet: managedSet };
}

/**
 * Pre-save gate for `Video Production` artifact versions:
 * 1. Verifies caller readability for every persistent `MJ: Files` ID referenced in `Content`
 *    (fail-closed: rejects the save before database mutation if any referenced file is unreadable).
 * 2. Computes authoritative `managedVideoFileIds` provenance strictly from persisted versions and
 *    links not yet present on the artifact — NEVER trusting caller-supplied `RawConfiguration.managedVideoFileIds`
 *    so pre-existing user attachments cannot be adopted and deleted, while v1 managed links inherit into v2+ (H3).
 * 3. Stamps verified `posterFileId` and `managedVideoFileIds` into `Configuration` JSON.
 */
export async function PrepareVideoProductionVersionSaveConfig(
    params: PrepareVideoProductionSaveParams,
): Promise<PrepareVideoProductionSaveResult> {
    const existingConfig: ArtifactVersionConfiguration =
        ParseArtifactVersionConfiguration(params.RawConfiguration) ?? {};
    const nextConfig: ArtifactVersionConfiguration = { ...existingConfig };
    // Never carry over caller-supplied managedVideoFileIds — recompute authoritatively below (H3).
    delete nextConfig.managedVideoFileIds;

    const desiredSeen = new UUIDSet();
    const desiredFileIds: string[] = [];
    for (const id of ExtractVideoProductionFileIDsFromJson(params.Content)) {
        if (!desiredSeen.Has(id)) {
            desiredSeen.Add(id);
            desiredFileIds.push(id);
        }
    }
    if (params.CurrentVersionFileID && IsValidUUID(params.CurrentVersionFileID.trim())) {
        const trimmedFileId = params.CurrentVersionFileID.trim();
        if (!desiredSeen.Has(trimmedFileId)) {
            desiredSeen.Add(trimmedFileId);
            desiredFileIds.push(trimmedFileId);
        }
    }
    const candidatePosterId = ExtractVideoProductionPosterFileIDFromJson(params.Content);

    if (desiredFileIds.length === 0) {
        delete nextConfig.posterFileId;
        return {
            Success: true,
            Configuration: Object.keys(nextConfig).length > 0 ? JSON.stringify(nextConfig) : null,
            DesiredFileIDs: [],
            ManagedFileIDs: [],
            RejectedFileIDs: [],
        };
    }

    const artifactsEntity = params.Provider.EntityByName('MJ: Artifacts');
    if (!artifactsEntity?.ID) {
        const msg = `videoProductionFileLinks: entity 'MJ: Artifacts' not found in metadata; cannot prepare file links for artifact ${params.ArtifactID}.`;
        LogError(msg);
        return {
            Success: false,
            Configuration: params.RawConfiguration ?? null,
            DesiredFileIDs: desiredFileIds,
            ManagedFileIDs: [],
            RejectedFileIDs: [],
            ErrorMessage: msg,
        };
    }

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(params.Provider);
    if (!systemUser) {
        const msg = `videoProductionFileLinks: system user is not configured; cannot verify or link Video Production files for artifact ${params.ArtifactID}.`;
        LogError(msg);
        return {
            Success: false,
            Configuration: params.RawConfiguration ?? null,
            DesiredFileIDs: desiredFileIds,
            ManagedFileIDs: [],
            RejectedFileIDs: [],
            ErrorMessage: msg,
        };
    }

    const existingLinksRes = await loadArtifactFileLinks(
        params.Provider,
        artifactsEntity.ID,
        params.ArtifactID,
        systemUser,
    );
    if (!existingLinksRes.Success) {
        return {
            Success: false,
            Configuration: params.RawConfiguration ?? null,
            DesiredFileIDs: desiredFileIds,
            ManagedFileIDs: [],
            RejectedFileIDs: [],
            ErrorMessage: existingLinksRes.ErrorMessage,
        };
    }
    const existingByFileId = IndexByUUID(existingLinksRes.Links, (link) => link.FileID);

    const authRes = await filterAuthorizedFileIDs(
        desiredFileIds,
        params.Provider,
        params.Actor,
        systemUser,
        params.IsSystemActor,
    );
    if (!authRes.Success) {
        return {
            Success: false,
            Configuration: params.RawConfiguration ?? null,
            DesiredFileIDs: desiredFileIds,
            ManagedFileIDs: [],
            RejectedFileIDs: [],
            ErrorMessage: authRes.ErrorMessage,
        };
    }

    const rejected = desiredFileIds.filter((id) => !authRes.Authorized.Has(id));
    if (rejected.length > 0) {
        const msg = `Permission denied: Video Production references unreadable MJ: Files record(s): ${rejected.join(', ')}.`;
        LogError(`videoProductionFileLinks: ${msg}`);
        return {
            Success: false,
            Configuration: params.RawConfiguration ?? null,
            DesiredFileIDs: desiredFileIds,
            ManagedFileIDs: [],
            RejectedFileIDs: rejected,
            ErrorMessage: msg,
        };
    }

    // Load persisted provenance ONLY when at least one desired file already exists on the artifact
    // (if none exist yet, every desired file is guaranteed to be newly created by us).
    const anyAlreadyLinked = desiredFileIds.some((id) => existingByFileId.Has(id));
    let authoritativePriorManaged = new UUIDSet();
    if (anyAlreadyLinked) {
        const provRes = await loadAuthoritativePersistedManagedFileIds(
            params.Provider,
            params.ArtifactID,
            params.PreviousConfiguration,
            systemUser,
            params.TransactionGroup,
            params.InternalVersionQueryGuard,
        );
        if (!provRes.Success) {
            return {
                Success: false,
                Configuration: params.RawConfiguration ?? null,
                DesiredFileIDs: desiredFileIds,
                ManagedFileIDs: [],
                RejectedFileIDs: [],
                ErrorMessage: provRes.ErrorMessage,
            };
        }
        authoritativePriorManaged = provRes.ManagedSet;
    }

    const managedFileIds = desiredFileIds.filter(
        (id) => !existingByFileId.Has(id) || authoritativePriorManaged.Has(id),
    );
    if (params.TransactionGroup && managedFileIds.length > 0) {
        const groupState = getGroupArtifactTxState(params.TransactionGroup, params.ArtifactID);
        for (const id of managedFileIds) {
            groupState.PendingManagedFileIDs.Add(id);
        }
    }

    if (candidatePosterId && authRes.Authorized.Has(candidatePosterId)) {
        nextConfig.posterFileId = candidatePosterId;
    } else {
        delete nextConfig.posterFileId;
    }
    if (managedFileIds.length > 0) {
        nextConfig.managedVideoFileIds = managedFileIds;
    }

    return {
        Success: true,
        Configuration: Object.keys(nextConfig).length > 0 ? JSON.stringify(nextConfig) : null,
        DesiredFileIDs: desiredFileIds,
        ManagedFileIDs: managedFileIds,
        RejectedFileIDs: [],
    };
}

/**
 * Merges or clears `posterFileId` in `MJArtifactVersionEntity.Configuration` JSON after verifying
 * that `actor` is authorized to read the poster `MJ: Files` row.
 */
export async function StampVerifiedVideoProductionPosterConfig(
    rawConfig: string | null | undefined,
    content: string | null | undefined,
    provider: IMetadataProvider,
    actor: UserInfo | undefined | null,
    isSystemActor: boolean,
): Promise<string | null> {
    const existing: ArtifactVersionConfiguration = ParseArtifactVersionConfiguration(rawConfig) ?? {};
    const next: ArtifactVersionConfiguration = { ...existing };
    const candidatePosterId = ExtractVideoProductionPosterFileIDFromJson(content);

    if (!candidatePosterId) {
        if ('posterFileId' in next) {
            delete next.posterFileId;
            return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
        }
        return rawConfig ?? null;
    }

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser && isSystemActor && !actor) {
        throw new Error('videoProductionFileLinks: system user is not configured for poster verification.');
    }
    const authRes = await filterAuthorizedFileIDs(
        [candidatePosterId],
        provider,
        actor,
        systemUser,
        isSystemActor,
    );
    if (!authRes.Success) {
        throw new Error(authRes.ErrorMessage ?? 'Failed verifying poster file readability.');
    }
    if (authRes.Authorized.Has(candidatePosterId)) {
        next.posterFileId = candidatePosterId;
    } else {
        LogError(
            `videoProductionFileLinks: refused to stamp unauthorized posterFileId "${candidatePosterId}" into artifact version configuration.`,
        );
        delete next.posterFileId;
    }
    return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}

/**
 * Reconciles `MJ: File Entity Record Links` rows pointing at `MJ: Artifacts` for a `Video Production`
 * artifact after a version save or delete:
 * 1. Serializes per-artifact via an in-process mutex to prevent concurrent scan/delete races.
 * 2. When enlisted in a `TransactionGroup`, tracks pending version updates/deletes and deduplicates
 *    pending link creations/deletions so reconciliation evaluates the group's effective final state (H2).
 * 3. Creates missing links for caller-readable `FileID`s in `CurrentContent` (idempotent, as system user).
 * 4. Removes stale managed links (strictly from persisted provenance) no longer referenced by ANY
 *    remaining version's `Content` JSON or `FileID` column — preserving pre-existing attachments (H3).
 */
export async function ReconcileVideoProductionArtifactFileLinks(
    params: ReconcileVideoProductionFileLinksParams,
): Promise<ReconcileVideoProductionFileLinksResult> {
    if (!IsValidUUID(params.ArtifactID)) {
        return {
            Success: false,
            ErrorMessage: `Invalid ArtifactID for Video Production file link reconciliation: "${params.ArtifactID}".`,
            LinkedFileIDs: [],
            RemovedFileIDs: [],
            RejectedFileIDs: [],
        };
    }

    return WithVideoProductionArtifactLock(params.ArtifactID, () =>
        reconcileVideoProductionArtifactFileLinksLocked(params),
    );
}

async function reconcileVideoProductionArtifactFileLinksLocked(
    params: ReconcileVideoProductionFileLinksParams,
): Promise<ReconcileVideoProductionFileLinksResult> {
    const result: ReconcileVideoProductionFileLinksResult = {
        Success: true,
        LinkedFileIDs: [],
        RemovedFileIDs: [],
        RejectedFileIDs: [],
        CreatedTxItems: [],
        DeletedTxItems: [],
    };
    const { ArtifactID, CurrentContent, PreviousContent, Provider, Actor, IsSystemActor } = params;
    const artifactsEntityEarly = Provider.EntityByName('MJ: Artifacts');
    const groupState = params.TransactionGroup
        ? getGroupArtifactTxState(params.TransactionGroup, ArtifactID, artifactsEntityEarly?.ID ?? null)
        : null;

    // Capture any prior pending version content/FileID BEFORE overwriting so a second queued update
    // whose BaseEntity.OldValue still reflects the persisted DB row still reconciles removals
    // against the previous in-group pending version state (R5-H2, R11-M1/M3).
    let priorPendingContent: string | null = null;
    let priorPendingFileId: string | null = null;
    let activeVersionRecord: PendingVersionTxRecord | null = null;
    if (groupState) {
        if (params.DeletedVersionID && IsValidUUID(params.DeletedVersionID)) {
            groupState.HadTrackedVersionOperations = true;
            const verKey = NormalizeUUID(params.DeletedVersionID);
            const prevRec = groupState.PendingVersions.get(verKey);
            priorPendingContent = prevRec?.Content ?? null;
            priorPendingFileId = prevRec?.FileID ?? null;
            activeVersionRecord = {
                Content: null,
                FileID: null,
                Deleted: true,
                DeferredRemovalCandidates: [],
                DependentCreateItems: prevRec?.DependentCreateItems ?? [],
                DependentDeleteItems: prevRec?.DependentDeleteItems ?? [],
            };
            groupState.PendingVersions.set(verKey, activeVersionRecord);
        } else if (params.CurrentVersionID && IsValidUUID(params.CurrentVersionID)) {
            groupState.HadTrackedVersionOperations = true;
            const verKey = NormalizeUUID(params.CurrentVersionID);
            const prevRec = groupState.PendingVersions.get(verKey);
            priorPendingContent = prevRec?.Content ?? null;
            priorPendingFileId = prevRec?.FileID ?? null;
            activeVersionRecord = {
                Content: CurrentContent,
                FileID: params.CurrentVersionFileID ?? null,
                Deleted: false,
                DeferredRemovalCandidates: [],
                DependentCreateItems: prevRec?.DependentCreateItems ?? [],
                DependentDeleteItems: prevRec?.DependentDeleteItems ?? [],
            };
            groupState.PendingVersions.set(verKey, activeVersionRecord);
        } else if (CurrentContent !== null || (params.CurrentVersionFileID && IsValidUUID(params.CurrentVersionFileID.trim()))) {
            groupState.HadTrackedVersionOperations = true;
            activeVersionRecord = {
                Content: CurrentContent,
                FileID: params.CurrentVersionFileID ?? null,
                Deleted: false,
                DeferredRemovalCandidates: [],
            };
            groupState.PendingVersions.set(`pending-create-${++groupState.CreateSeq}`, activeVersionRecord);
        }
    }

    const desiredSeen = new UUIDSet();
    const desiredFileIds: string[] = [];
    for (const id of ExtractVideoProductionFileIDsFromJson(CurrentContent)) {
        if (!desiredSeen.Has(id)) {
            desiredSeen.Add(id);
            desiredFileIds.push(id);
        }
    }
    if (params.CurrentVersionFileID && IsValidUUID(params.CurrentVersionFileID.trim())) {
        const trimmedCurFileId = params.CurrentVersionFileID.trim();
        if (!desiredSeen.Has(trimmedCurFileId)) {
            desiredSeen.Add(trimmedCurFileId);
            desiredFileIds.push(trimmedCurFileId);
        }
    }

    const prevSeen = new UUIDSet();
    const previousFileIds: string[] = [];
    const extraPrevIds = [
        params.PreviousVersionFileID,
        params.DeletedVersionFileID,
        priorPendingFileId,
    ].filter((id): id is string => typeof id === 'string' && IsValidUUID(id.trim()));
    for (const id of [
        ...ExtractVideoProductionFileIDsFromJson(PreviousContent),
        ...ExtractVideoProductionFileIDsFromJson(priorPendingContent),
        ...extraPrevIds.map((id) => id.trim()),
    ]) {
        if (!prevSeen.Has(id)) {
            prevSeen.Add(id);
            previousFileIds.push(id);
        }
    }
    if (desiredFileIds.length === 0 && previousFileIds.length === 0) {
        // R12-M8: Even if a queued version Delete() had no files in its pre-submit before-image,
        // register submit coordination so BeforeSubmitHook inspects the live persisted version row
        // under the artifact lock and cleans up any managed files added concurrently before Submit().
        if (
            params.TransactionGroup &&
            groupState &&
            params.DeletedVersionID &&
            IsValidUUID(params.DeletedVersionID) &&
            artifactsEntityEarly?.ID
        ) {
            const sysUser = await WellKnownUserSource.Instance.GetSystemUser(Provider);
            if (sysUser) {
                ensureGroupSubmitCoordinationRegistered(
                    params.TransactionGroup,
                    groupState,
                    Provider,
                    artifactsEntityEarly.ID,
                    ArtifactID,
                    sysUser,
                    params.InternalVersionQueryGuard,
                );
            }
        }
        return result;
    }

    const artifactsEntity = artifactsEntityEarly;
    if (!artifactsEntity?.ID) {
        const msg = `videoProductionFileLinks: entity 'MJ: Artifacts' not found in metadata; cannot link files for artifact ${ArtifactID}.`;
        LogError(msg);
        return { ...result, Success: false, ErrorMessage: msg };
    }

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(Provider);
    if (!systemUser) {
        const msg = `videoProductionFileLinks: system user is not configured; cannot reconcile MJ: File Entity Record Links for artifact ${ArtifactID}.`;
        LogError(msg);
        return { ...result, Success: false, ErrorMessage: msg };
    }

    const existingLinksRes = await loadArtifactFileLinks(
        Provider,
        artifactsEntity.ID,
        ArtifactID,
        systemUser,
    );
    if (!existingLinksRes.Success) {
        return { ...result, Success: false, ErrorMessage: existingLinksRes.ErrorMessage };
    }
    const existingByFileId = IndexByUUID(existingLinksRes.Links, (link) => link.FileID);

    const createOutcome = await createMissingAuthorizedLinks(
        desiredFileIds,
        existingByFileId,
        artifactsEntity.ID,
        ArtifactID,
        Provider,
        Actor,
        systemUser,
        IsSystemActor,
        params.TransactionGroup ?? null,
        groupState,
        params.PreVerifiedAuthorizedFileIDs,
        params.QueuedItemsOut,
        result,
    );
    if (!createOutcome.Success) {
        return { ...result, Success: false, ErrorMessage: createOutcome.ErrorMessage };
    }

    const cleanupOutcome = await cleanupRemovedSpecLinks(
        desiredFileIds,
        previousFileIds,
        existingByFileId,
        params,
        systemUser,
        groupState,
        activeVersionRecord,
        result,
    );
    if (!cleanupOutcome.Success) {
        return { ...result, Success: false, ErrorMessage: cleanupOutcome.ErrorMessage };
    }

    return result;
}

/**
 * Controlled, idempotent repair helper for existing `Video Production` artifacts saved prior to
 * automatic `MJ: File Entity Record Links` and `posterFileId` stamping. Scans all versions of the
 * artifact, verifies each referenced `MJ: Files` row, creates any missing links to `MJ: Artifacts`,
 * records durable `managedVideoFileIds` provenance for created links, and stamps a verified
 * `posterFileId` on the latest version when missing.
 */
export async function RepairVideoProductionArtifactFileLinks(
    params: RepairVideoProductionArtifactParams,
): Promise<RepairVideoProductionArtifactResult> {
    const out: RepairVideoProductionArtifactResult = {
        Success: false,
        LinkedFileIDs: [],
        UnresolvedFileIDs: [],
        PosterStamped: false,
    };
    if (!IsValidUUID(params.ArtifactID)) {
        return { ...out, ErrorMessage: `Invalid ArtifactID "${params.ArtifactID}".` };
    }

    const artifactsEntity = params.Provider.EntityByName('MJ: Artifacts');
    if (!artifactsEntity?.ID) {
        return { ...out, ErrorMessage: "Entity 'MJ: Artifacts' not found in metadata." };
    }

    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(params.Provider);
    if (!systemUser) {
        return { ...out, ErrorMessage: 'System user is not configured for repair.' };
    }

    if (!params.IsSystemActor) {
        if (!params.Actor) {
            return { ...out, ErrorMessage: 'Authenticated user context is required for repair.' };
        }
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            params.Provider,
            params.ArtifactID,
            params.Actor,
        );
        if (!perms.CanEdit) {
            return {
                ...out,
                ErrorMessage: `Permission denied: caller does not hold Edit permission on artifact "${params.ArtifactID}".`,
            };
        }
    }

    return WithVideoProductionArtifactLock(params.ArtifactID, async () => {
        const versionParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID = '${EscapeSQLString(params.ArtifactID)}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: ['ID', 'VersionNumber', 'Content', 'Configuration', 'FileID'],
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        };
        params.InternalVersionQueryGuard?.(versionParams);
        ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(versionParams);

        const rv = RunView.FromMetadataProvider(params.Provider);
        const versionsRes = await rv.RunView<{
            ID?: string;
            VersionNumber?: number | null;
            Content?: string | null;
            Configuration?: string | null;
            FileID?: string | null;
        }>(versionParams, systemUser);
        if (!versionsRes.Success || !Array.isArray(versionsRes.Results)) {
            return {
                ...out,
                ErrorMessage: versionsRes.ErrorMessage ?? 'Failed loading artifact versions for repair.',
            };
        }

        const allReferenced: string[] = [];
        const seen = new UUIDSet();
        for (const row of versionsRes.Results) {
            for (const fileId of ExtractVideoProductionFileIDsFromJson(row.Content)) {
                if (!seen.Has(fileId)) {
                    seen.Add(fileId);
                    allReferenced.push(fileId);
                }
            }
            // R12-M7: Include file-backed artifact version FileIDs during repair.
            if (typeof row.FileID === 'string' && IsValidUUID(row.FileID.trim())) {
                const trimmedFileId = row.FileID.trim();
                if (!seen.Has(trimmedFileId)) {
                    seen.Add(trimmedFileId);
                    allReferenced.push(trimmedFileId);
                }
            }
        }

        const existingLinksRes = await loadArtifactFileLinks(
            params.Provider,
            artifactsEntity.ID,
            params.ArtifactID,
            systemUser,
        );
        if (!existingLinksRes.Success) {
            return { ...out, ErrorMessage: existingLinksRes.ErrorMessage };
        }
        const existingByFileId = IndexByUUID(existingLinksRes.Links, (link) => link.FileID);
        const missing = allReferenced.filter((id) => !existingByFileId.Has(id));

        const repairDb = params.Provider instanceof DatabaseProviderBase ? params.Provider : undefined;
        const repairTx = repairDb ? await repairDb.BeginEntityTransaction() : null;
        const createdLinkEntities: Array<{ fileId: string; entity: MJFileEntityRecordLinkEntity }> = [];
        const savedVersionSnapshots: Array<{
            versionId: string;
            entity: MJArtifactVersionEntity;
            previousConfig: string | null;
            stampedPoster: boolean;
        }> = [];
        const rollbackOrCompensateRepair = async (): Promise<{
            failedConfigRestoreIds: string[];
            posterRemainedStamped: boolean;
        }> => {
            if (repairTx) {
                await repairTx.Rollback();
                out.LinkedFileIDs.length = 0;
                out.PosterStamped = false;
                return { failedConfigRestoreIds: [], posterRemainedStamped: false };
            }
            const failedConfigRestoreIds: string[] = [];
            let posterRemainedStamped = false;
            for (const snap of [...savedVersionSnapshots].reverse()) {
                let restoredOk = false;
                try {
                    snap.entity.Configuration = snap.previousConfig;
                    restoredOk = Boolean(await snap.entity.Save());
                } catch (err) {
                    LogError(
                        `videoProductionFileLinks: repair compensation threw restoring configuration for version "${snap.versionId}": ${
                            err instanceof Error ? err.message : String(err)
                        }`,
                    );
                }
                if (!restoredOk) {
                    LogError(
                        `videoProductionFileLinks: repair compensation failed restoring configuration for version "${snap.versionId}" (Save() returned false).`,
                    );
                    failedConfigRestoreIds.push(snap.versionId);
                    if (snap.stampedPoster) {
                        posterRemainedStamped = true;
                    }
                }
            }
            const survivingIds: string[] = [];
            for (const entry of createdLinkEntities) {
                let deletedOk = false;
                try {
                    deletedOk = Boolean(await entry.entity.Delete());
                } catch (err) {
                    LogError(
                        `videoProductionFileLinks: repair compensation delete threw for file "${entry.fileId}": ${
                            err instanceof Error ? err.message : String(err)
                        }`,
                    );
                }
                if (!deletedOk) {
                    survivingIds.push(entry.fileId);
                }
            }
            out.LinkedFileIDs.splice(0, out.LinkedFileIDs.length, ...survivingIds);
            out.PosterStamped = posterRemainedStamped;
            return { failedConfigRestoreIds, posterRemainedStamped };
        };
        const formatCompensationFailureSuffix = (comp: {
            failedConfigRestoreIds: string[];
        }): string =>
            comp.failedConfigRestoreIds.length > 0
                ? ` Additionally, compensating configuration restoration failed for version(s): ${comp.failedConfigRestoreIds.join(', ')}.`
                : '';

        try {
            if (missing.length > 0) {
                const authRes = await filterAuthorizedFileIDs(
                    missing,
                    params.Provider,
                    params.Actor,
                    systemUser,
                    params.IsSystemActor,
                );
                if (!authRes.Success) {
                    await rollbackOrCompensateRepair();
                    return { ...out, ErrorMessage: authRes.ErrorMessage };
                }
                for (const fileId of missing) {
                    if (!authRes.Authorized.Has(fileId)) {
                        out.UnresolvedFileIDs.push(fileId);
                        continue;
                    }
                    const created = await saveLinkIdempotently(
                        params.Provider,
                        fileId,
                        artifactsEntity.ID,
                        params.ArtifactID,
                        systemUser,
                        null,
                        params.IsSystemActor ? null : params.Actor,
                    );
                    if (!created.Success) {
                        await rollbackOrCompensateRepair();
                        return { ...out, ErrorMessage: created.ErrorMessage };
                    }
                    if (created.Created) {
                        out.LinkedFileIDs.push(fileId);
                        if (created.Entity) {
                            createdLinkEntities.push({ fileId, entity: created.Entity });
                        }
                    }
                }
            }

            // Persist repaired posterFileId and/or newly created managedVideoFileIds onto the latest version
            // (and every referencing historical version) inside the same transaction (H4 + M2 + L3 + R8-M2).
            // Merge onto the FRESHLY loaded entity's Configuration and Content so concurrent edits
            // (such as thumbnailDataUrl or user poster overrides) are never clobbered.
            const createdSet = new UUIDSet(out.LinkedFileIDs);
            const latest = versionsRes.Results[0];
            let willStampPoster = false;

            for (const verRow of versionsRes.Results) {
                if (!verRow?.ID || !IsValidUUID(verRow.ID)) {
                    continue;
                }
                const isLatest = Boolean(latest?.ID && UUIDsEqual(verRow.ID, latest.ID));
                const scannedRefs = [...ExtractVideoProductionFileIDsFromJson(verRow.Content)];
                if (typeof verRow.FileID === 'string' && IsValidUUID(verRow.FileID.trim())) {
                    const scannedSet = new UUIDSet(scannedRefs);
                    if (!scannedSet.Has(verRow.FileID.trim())) {
                        scannedRefs.push(verRow.FileID.trim());
                    }
                }
                const scannedNewlyManaged = scannedRefs.filter((id) => createdSet.Has(id));
                const scannedCfg: ArtifactVersionConfiguration =
                    ParseArtifactVersionConfiguration(verRow.Configuration) ?? {};
                const scannedCandidatePoster = isLatest
                    ? ExtractVideoProductionPosterFileIDFromJson(verRow.Content)
                    : null;
                const mayNeedConfigRepair =
                    scannedNewlyManaged.length > 0 ||
                    (isLatest && out.LinkedFileIDs.length > 0) ||
                    Boolean(isLatest && scannedCandidatePoster && !scannedCfg.posterFileId);

                if (!mayNeedConfigRepair) {
                    continue;
                }

                const verEntity = await params.Provider.GetEntityObject<MJArtifactVersionEntity>(
                    'MJ: Artifact Versions',
                    systemUser,
                );
                const loaded = await verEntity.Load(verRow.ID);
                if (!loaded) {
                    const comp = await rollbackOrCompensateRepair();
                    return {
                        ...out,
                        ErrorMessage:
                            `Failed loading artifact version "${verRow.ID}" to persist repaired configuration.` +
                            formatCompensationFailureSuffix(comp),
                    };
                }

                const previousConfig = verEntity.Configuration ?? null;
                const parsedFreshCfg = ParseArtifactVersionConfiguration(previousConfig);
                if (previousConfig && previousConfig.trim().length > 0 && !parsedFreshCfg) {
                    // Fail closed and roll back/compensate rather than committing unmanaged links
                    // whose provenance cannot be durably persisted into malformed Configuration (R9-M5).
                    const comp = await rollbackOrCompensateRepair();
                    return {
                        ...out,
                        ErrorMessage:
                            `Cannot persist repaired provenance for artifact version "${verRow.ID}": Configuration is not a valid JSON object.` +
                            formatCompensationFailureSuffix(comp),
                    };
                }
                const freshCfg: ArtifactVersionConfiguration = parsedFreshCfg ? { ...parsedFreshCfg } : {};
                const freshContent =
                    typeof verEntity.Content === 'string'
                        ? verEntity.Content
                        : verEntity.Content === null
                          ? null
                          : verRow.Content;
                const freshRefs = [...ExtractVideoProductionFileIDsFromJson(freshContent)];
                const freshFileId =
                    typeof verEntity.FileID === 'string'
                        ? verEntity.FileID
                        : verEntity.FileID === null
                          ? null
                          : verRow.FileID;
                if (typeof freshFileId === 'string' && IsValidUUID(freshFileId.trim())) {
                    const fSet = new UUIDSet(freshRefs);
                    if (!fSet.Has(freshFileId.trim())) {
                        freshRefs.push(freshFileId.trim());
                    }
                }
                const freshRefSet = new UUIDSet(freshRefs);
                // Revalidate that every newly created link for this version is still referenced by
                // its freshly loaded Content (detecting concurrent removal — R9-M5).
                if (scannedNewlyManaged.some((id) => !freshRefSet.Has(id))) {
                    const comp = await rollbackOrCompensateRepair();
                    return {
                        ...out,
                        ErrorMessage:
                            `Artifact version "${verRow.ID}" changed concurrently during repair; retry repair to reconcile current references.` +
                            formatCompensationFailureSuffix(comp),
                    };
                }
                const freshNewlyManaged = freshRefs.filter((id) => createdSet.Has(id));
                let configChanged = false;
                let stampedPosterForRow = false;

                if (freshNewlyManaged.length > 0 || (isLatest && out.LinkedFileIDs.length > 0)) {
                    const priorManaged = ExtractManagedVideoFileIDsFromConfig(previousConfig);
                    const mergedSet = new UUIDSet([
                        ...priorManaged,
                        ...(isLatest ? out.LinkedFileIDs : freshNewlyManaged),
                    ]);
                    const nextManaged = Array.from(mergedSet);
                    const prevManagedSet = new UUIDSet(priorManaged);
                    const managedChanged =
                        nextManaged.length !== priorManaged.length ||
                        nextManaged.some((id) => !prevManagedSet.Has(id));
                    if (managedChanged) {
                        freshCfg.managedVideoFileIds = nextManaged;
                        configChanged = true;
                    }
                }

                if (isLatest && !freshCfg.posterFileId) {
                    const freshCandidatePoster = ExtractVideoProductionPosterFileIDFromJson(freshContent);
                    if (freshCandidatePoster) {
                        const updatedPosterJson = await StampVerifiedVideoProductionPosterConfig(
                            JSON.stringify(freshCfg),
                            freshContent,
                            params.Provider,
                            params.Actor,
                            params.IsSystemActor,
                        );
                        const parsedPosterCfg = ParseArtifactVersionConfiguration(updatedPosterJson);
                        if (parsedPosterCfg?.posterFileId) {
                            freshCfg.posterFileId = parsedPosterCfg.posterFileId;
                            stampedPosterForRow = true;
                            willStampPoster = true;
                            configChanged = true;
                        }
                    }
                }

                if (configChanged) {
                    verEntity.Configuration = JSON.stringify(freshCfg);
                    if (!(await verEntity.Save())) {
                        const comp = await rollbackOrCompensateRepair();
                        return {
                            ...out,
                            ErrorMessage:
                                (verEntity.LatestResult?.CompleteMessage ??
                                    'Failed saving repaired Video Production configuration.') +
                                formatCompensationFailureSuffix(comp),
                        };
                    }
                    savedVersionSnapshots.push({
                        versionId: verRow.ID,
                        entity: verEntity,
                        previousConfig,
                        stampedPoster: stampedPosterForRow,
                    });
                }
            }

            if (repairTx) {
                await repairTx.Commit();
            }
            out.PosterStamped = willStampPoster;
            return { ...out, Success: true };
        } catch (err) {
            const comp = await rollbackOrCompensateRepair();
            return {
                ...out,
                ErrorMessage:
                    (err instanceof Error ? err.message : String(err)) +
                    formatCompensationFailureSuffix(comp),
            };
        }
    });
}

interface LoadLinksResult {
    Success: boolean;
    Links: MJFileEntityRecordLinkEntity[];
    ErrorMessage?: string;
}

async function loadArtifactFileLinks(
    provider: IMetadataProvider,
    artifactsEntityId: string,
    artifactId: string,
    systemUser: UserInfo,
): Promise<LoadLinksResult> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJFileEntityRecordLinkEntity>(
        {
            EntityName: 'MJ: File Entity Record Links',
            ExtraFilter: `EntityID = '${EscapeSQLString(artifactsEntityId)}' AND RecordUUID = '${EscapeSQLString(NormalizeUUID(artifactId))}'`,
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    if (!res.Success) {
        const msg = `videoProductionFileLinks: failed loading existing links for artifact ${artifactId}: ${
            res.ErrorMessage ?? 'RunView returned Success=false'
        }`;
        LogError(msg);
        return { Success: false, Links: [], ErrorMessage: msg };
    }
    return { Success: true, Links: res.Results ?? [] };
}

interface SaveLinkOutcome {
    Success: boolean;
    Created: boolean;
    Entity?: MJFileEntityRecordLinkEntity;
    ErrorMessage?: string;
}

async function saveLinkIdempotently(
    provider: IMetadataProvider,
    fileId: string,
    artifactsEntityId: string,
    artifactId: string,
    systemUser: UserInfo,
    transactionGroup: TransactionGroupBase | null,
    actingUser?: UserInfo | null,
): Promise<SaveLinkOutcome> {
    const link = await provider.GetEntityObject<MJFileEntityRecordLinkEntity>(
        'MJ: File Entity Record Links',
        systemUser,
    );
    link.NewRecord();
    link.FileID = fileId;
    link.EntityID = artifactsEntityId;
    link.RecordID = NormalizeUUID(artifactId);
    if (transactionGroup) {
        link.TransactionGroup = transactionGroup;
    }
    if (actingUser && !UUIDsEqual(actingUser.ID, systemUser.ID)) {
        SetFileEntityRecordLinkActingUser(link, actingUser);
    }

    let saved = false;
    let saveErrMessage = '';
    try {
        saved = await link.Save();
        if (!saved) {
            saveErrMessage = link.LatestResult?.CompleteMessage ?? 'Save() returned false';
        }
    } catch (error) {
        saveErrMessage = error instanceof Error ? error.message : String(error);
    }

    if (saved) {
        return { Success: true, Created: true, Entity: link };
    }

    // Handle concurrent unique-constraint race idempotently when not queued in a TransactionGroup
    if (!transactionGroup) {
        const rv = RunView.FromMetadataProvider(provider);
        const recheck = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: File Entity Record Links',
                ExtraFilter: `FileID = '${EscapeSQLString(fileId)}' AND EntityID = '${EscapeSQLString(artifactsEntityId)}' AND RecordUUID = '${EscapeSQLString(NormalizeUUID(artifactId))}'`,
                Fields: ['ID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            systemUser,
        );
        if (recheck.Success && Array.isArray(recheck.Results) && recheck.Results.length > 0) {
            return { Success: true, Created: false };
        }
    }

    const msg = `videoProductionFileLinks: failed to link file "${fileId}" to artifact "${artifactId}": ${saveErrMessage}`;
    LogError(msg);
    return { Success: false, Created: false, ErrorMessage: msg };
}

async function createMissingAuthorizedLinks(
    desiredFileIds: readonly string[],
    existingByFileId: ReturnType<typeof IndexByUUID<MJFileEntityRecordLinkEntity>>,
    artifactsEntityId: string,
    artifactId: string,
    provider: IMetadataProvider,
    actor: UserInfo | undefined | null,
    systemUser: UserInfo,
    isSystemActor: boolean,
    transactionGroup: TransactionGroupBase | null,
    groupState: GroupArtifactTxState | null,
    preVerifiedAuthorizedFileIDs: ReadonlyArray<string> | undefined,
    queuedItemsOut: TransactionItem[] | undefined,
    result: ReconcileVideoProductionFileLinksResult,
): Promise<{ Success: boolean; ErrorMessage?: string }> {
    // Effective link presence inside a TransactionGroup accounts for both pending inserts AND
    // pending deletes so delete-then-re-add queues the replacement insert cleanly (H3).
    const isEffectivelyLinked = (id: string): boolean => {
        if (groupState?.PendingCreatedFileIDs.Has(id)) {
            return true;
        }
        if (groupState?.PendingDeletedFileIDs.Has(id)) {
            return false;
        }
        return existingByFileId.Has(id);
    };
    const reusedExisting = desiredFileIds.filter((id) => isEffectivelyLinked(id));
    if (transactionGroup && groupState) {
        for (const id of reusedExisting) {
            if (groupState.PendingVersions.size === 0) {
                groupState.DesiredRetainedFileIDs.Add(id);
            }
            const normId = NormalizeUUID(id);
            const sinks = groupState.ReuseResultSinks.get(normId) ?? [];
            sinks.push(result);
            groupState.ReuseResultSinks.set(normId, sinks);
        }
        ensureGroupSubmitCoordinationRegistered(
            transactionGroup,
            groupState,
            provider,
            artifactsEntityId,
            artifactId,
            systemUser,
        );
    }
    const missing = desiredFileIds.filter((id) => !isEffectivelyLinked(id));
    if (missing.length === 0) {
        return { Success: true };
    }

    let authorizedSet: UUIDSet;
    if (preVerifiedAuthorizedFileIDs && preVerifiedAuthorizedFileIDs.length > 0) {
        const preSet = new UUIDSet(preVerifiedAuthorizedFileIDs);
        const unverified = missing.filter((id) => !preSet.Has(id));
        if (unverified.length === 0) {
            authorizedSet = preSet;
        } else {
            const authRes = await filterAuthorizedFileIDs(
                missing,
                provider,
                actor,
                systemUser,
                isSystemActor,
            );
            if (!authRes.Success) {
                return { Success: false, ErrorMessage: authRes.ErrorMessage };
            }
            authorizedSet = authRes.Authorized;
        }
    } else {
        const authRes = await filterAuthorizedFileIDs(
            missing,
            provider,
            actor,
            systemUser,
            isSystemActor,
        );
        if (!authRes.Success) {
            return { Success: false, ErrorMessage: authRes.ErrorMessage };
        }
        authorizedSet = authRes.Authorized;
    }

    for (const fileId of missing) {
        if (!authorizedSet.Has(fileId)) {
            result.RejectedFileIDs.push(fileId);
            LogError(
                `videoProductionFileLinks: refused to link unreadable MJ: Files record "${fileId}" to artifact "${artifactId}" for actor "${actor?.ID ?? 'unknown'}".`,
            );
        }
    }
    if (result.RejectedFileIDs.length > 0) {
        return {
            Success: false,
            ErrorMessage: `Permission denied: refused to link unreadable MJ: Files record(s) to artifact "${artifactId}": ${result.RejectedFileIDs.join(', ')}.`,
        };
    }

    if (groupState && actor && !isSystemActor) {
        groupState.ActingUser = actor;
    }
    const createdEntries: Array<{ fileId: string; entity: MJFileEntityRecordLinkEntity }> = [];
    for (const fileId of missing) {
        const saved = await saveLinkIdempotently(
            provider,
            fileId,
            artifactsEntityId,
            artifactId,
            systemUser,
            transactionGroup,
            isSystemActor ? null : actor,
        );
        if (!saved.Success) {
            // Verify compensation Delete() return values before removing from LinkedFileIDs (M3).
            if (!transactionGroup) {
                const survivingIds: string[] = [];
                for (const entry of createdEntries) {
                    let deletedOk = false;
                    try {
                        deletedOk = Boolean(await entry.entity.Delete());
                    } catch (compErr) {
                        LogError(
                            `videoProductionFileLinks: compensation delete threw for file "${entry.fileId}" on artifact "${artifactId}": ${
                                compErr instanceof Error ? compErr.message : String(compErr)
                            }`,
                        );
                    }
                    if (!deletedOk) {
                        LogError(
                            `videoProductionFileLinks: compensation delete returned false for file "${entry.fileId}" on artifact "${artifactId}".`,
                        );
                        survivingIds.push(entry.fileId);
                    }
                }
                result.LinkedFileIDs.splice(0, result.LinkedFileIDs.length, ...survivingIds);
            }
            return { Success: false, ErrorMessage: saved.ErrorMessage };
        }
        if (saved.Created) {
            result.LinkedFileIDs.push(fileId);
            groupState?.PendingDeletedFileIDs.Delete(fileId);
            groupState?.PendingCreatedFileIDs.Add(fileId);
            groupState?.PendingManagedFileIDs.Add(fileId);
            if (saved.Entity) {
                groupState?.PendingCreatedEntities.set(NormalizeUUID(fileId), saved.Entity);
                createdEntries.push({ fileId, entity: saved.Entity });
                if (transactionGroup && groupState) {
                    const queuedItems = transactionGroup.GetPendingItemsForEntity(saved.Entity);
                    for (const txItem of queuedItems) {
                        result.CreatedTxItems?.push(txItem);
                        queuedItemsOut?.push(txItem);
                        attachDuplicateCreateSuppressionPredicate(txItem, fileId, groupState);
                    }
                }
            }
        }
    }
    return { Success: true };
}

async function cleanupRemovedSpecLinks(
    desiredFileIds: readonly string[],
    previousFileIds: readonly string[],
    existingByFileId: ReturnType<typeof IndexByUUID<MJFileEntityRecordLinkEntity>>,
    params: ReconcileVideoProductionFileLinksParams,
    systemUser: UserInfo,
    groupState: GroupArtifactTxState | null,
    activeVersionRecord: PendingVersionTxRecord | null,
    result: ReconcileVideoProductionFileLinksResult,
): Promise<{ Success: boolean; ErrorMessage?: string }> {
    if (previousFileIds.length === 0) {
        return { Success: true };
    }

    // Provenance check (H3 + H4): consult authoritative artifact-wide persisted provenance across
    // all versions (plus PreviousConfiguration and TransactionGroup) so repaired historical links
    // clean up cleanly while pre-existing user attachments are NEVER deleted.
    const desiredSet = new UUIDSet(desiredFileIds);
    const potentialRemovals = previousFileIds.filter(
        (id) =>
            !desiredSet.Has(id) &&
            (existingByFileId.Has(id) || Boolean(groupState?.PendingCreatedFileIDs.Has(id))) &&
            !(groupState?.PendingDeletedFileIDs.Has(id)),
    );
    if (potentialRemovals.length === 0) {
        return { Success: true };
    }

    const previousManagedSet = new UUIDSet(ExtractManagedVideoFileIDsFromConfig(params.PreviousConfiguration));
    if (groupState) {
        for (const id of groupState.PendingManagedFileIDs) {
            previousManagedSet.Add(id);
        }
    }
    const needsArtifactWideLookup = potentialRemovals.some((id) => !previousManagedSet.Has(id));
    if (needsArtifactWideLookup) {
        const provRes = await loadAuthoritativePersistedManagedFileIds(
            params.Provider,
            params.ArtifactID,
            params.PreviousConfiguration,
            systemUser,
            params.TransactionGroup,
            params.InternalVersionQueryGuard,
        );
        if (!provRes.Success) {
            return { Success: false, ErrorMessage: provRes.ErrorMessage };
        }
        for (const id of provRes.ManagedSet) {
            previousManagedSet.Add(id);
        }
    }

    const candidateRemovals = potentialRemovals.filter((id) => previousManagedSet.Has(id));
    if (candidateRemovals.length === 0) {
        return { Success: true };
    }

    const retainedRes = await loadRetainedFileIdsAcrossArtifactVersions(
        params.Provider,
        params.ArtifactID,
        params.DeletedVersionID ?? null,
        params.CurrentVersionID ?? null,
        desiredFileIds,
        params.CurrentVersionFileID ?? null,
        systemUser,
        groupState,
        params.InternalVersionQueryGuard,
    );
    if (!retainedRes.Success || !retainedRes.Retained) {
        return { Success: false, ErrorMessage: retainedRes.ErrorMessage };
    }

    if (params.TransactionGroup && groupState) {
        const artifactsEntity = params.Provider.EntityByName('MJ: Artifacts');
        if (artifactsEntity?.ID) {
            ensureGroupSubmitCoordinationRegistered(
                params.TransactionGroup,
                groupState,
                params.Provider,
                artifactsEntity.ID,
                params.ArtifactID,
                systemUser,
                params.InternalVersionQueryGuard,
            );
        }
    }

    // R10-H4: Defer destructive cancellation of previously accepted pending link inserts until
    // AFTER every persisted link Delete() in this reconciliation succeeds, so a failed
    // replacement save never drops an earlier accepted link insert.
    const pendingCreatesToCancel: Array<{
        fileId: string;
        normId: string;
        entity: MJFileEntityRecordLinkEntity;
        persistedEntity: MJFileEntityRecordLinkEntity | undefined;
    }> = [];

    for (const staleFileId of candidateRemovals) {
        if (retainedRes.Retained.Has(staleFileId)) {
            // R10-M1 + R11-M1: Track managed removal candidates per-version so Submit() re-evaluates
            // them against committed DB state while rollback/cancellation drops obsolete candidates cleanly.
            if (params.TransactionGroup && groupState && !desiredSet.Has(staleFileId)) {
                if (activeVersionRecord) {
                    activeVersionRecord.DeferredRemovalCandidates = activeVersionRecord.DeferredRemovalCandidates ?? [];
                    const existingDeferred = new UUIDSet(activeVersionRecord.DeferredRemovalCandidates);
                    if (!existingDeferred.Has(staleFileId)) {
                        activeVersionRecord.DeferredRemovalCandidates.push(staleFileId);
                    }
                } else {
                    groupState.DeferredRemovalCandidates.Add(staleFileId);
                }
            }
            continue;
        }
        const normStaleId = NormalizeUUID(staleFileId);
        const pendingCreatedEntity = groupState?.PendingCreatedEntities.get(normStaleId);
        const persistedEntity = existingByFileId.Get(staleFileId);

        if (pendingCreatedEntity && params.TransactionGroup) {
            pendingCreatesToCancel.push({
                fileId: staleFileId,
                normId: normStaleId,
                entity: pendingCreatedEntity,
                persistedEntity,
            });
            continue;
        }

        const linkEntity = persistedEntity;
        if (!linkEntity) {
            continue;
        }
        if (groupState?.PersistedDeletedFileIDs.Has(staleFileId)) {
            groupState.PendingDeletedFileIDs.Add(staleFileId);
            continue;
        }
        const beforeDeleteItems = params.TransactionGroup
            ? new Set<TransactionItem>(params.TransactionGroup.GetPendingItemsForEntity(linkEntity))
            : null;
        if (params.TransactionGroup) {
            linkEntity.TransactionGroup = params.TransactionGroup;
        }
        const deleted = await linkEntity.Delete();
        if (!deleted) {
            const msg = `videoProductionFileLinks: failed deleting stale link for file "${staleFileId}" on artifact "${params.ArtifactID}": ${
                linkEntity.LatestResult?.CompleteMessage ?? 'Delete() returned false'
            }`;
            LogError(msg);
            return { Success: false, ErrorMessage: msg };
        }
        if (params.TransactionGroup && groupState && beforeDeleteItems) {
            const addedDeleteItems = params.TransactionGroup
                .GetPendingItemsForEntity(linkEntity)
                .filter((item) => !beforeDeleteItems.has(item));

            // Revalidate retained references inside the group's DB transaction right before
            // physical DELETE executes (holding the pre-transaction artifact lock — R10-H1/H2/M3).
            const providerRef = params.Provider;
            const artifactIdRef = params.ArtifactID;
            const internalGuardRef = params.InternalVersionQueryGuard;
            const capturedGroupState = groupState;
            const capturedFileId = staleFileId;
            for (const txItem of addedDeleteItems) {
                result.DeletedTxItems?.push(txItem);
                params.QueuedItemsOut?.push(txItem);
                txItem.ShouldExecuteBeforeSubmit = async (): Promise<boolean> => {
                    // If this same group already queued a replacement Create after this Delete, execute
                    // the Delete so the replacement Create does not collide on the unique constraint.
                    if (capturedGroupState.PendingCreatedFileIDs.Has(capturedFileId)) {
                        return true;
                    }
                    const liveRetained = await loadRetainedFileIdsAcrossArtifactVersions(
                        providerRef,
                        artifactIdRef,
                        null,
                        null,
                        [],
                        null,
                        systemUser,
                        capturedGroupState,
                        internalGuardRef,
                    );
                    if (!liveRetained.Success || !liveRetained.Retained) {
                        // R10-M3: Propagate lookup failure so Submit() rolls back instead of silently
                        // reporting success when reconciliation could not verify live retention.
                        throw new Error(
                            liveRetained.ErrorMessage ??
                                `Failed verifying retained references for file "${capturedFileId}" on artifact "${artifactIdRef}" before delete.`,
                        );
                    }
                    return !liveRetained.Retained.Has(capturedFileId);
                };
            }
        }
        groupState?.PendingCreatedFileIDs.Delete(staleFileId);
        groupState?.PendingCreatedEntities.delete(normStaleId);
        groupState?.DesiredRetainedFileIDs.Delete(staleFileId);
        groupState?.PersistedDeletedFileIDs.Add(staleFileId);
        groupState?.PendingDeletedFileIDs.Add(staleFileId);
        result.RemovedFileIDs.push(staleFileId);
    }

    // All persisted link deletes succeeded; now safely cancel superseded pending Create items (R10-H4).
    for (const pending of pendingCreatesToCancel) {
        if (!params.TransactionGroup) {
            continue;
        }
        const cancelledInGroup = params.TransactionGroup.CancelPendingTransaction(pending.entity);
        if (!cancelledInGroup) {
            const deletedPending = await pending.entity.Delete();
            if (!deletedPending) {
                const msg = `videoProductionFileLinks: failed cancelling pending created link for file "${pending.fileId}" on artifact "${params.ArtifactID}": ${
                    pending.entity.LatestResult?.CompleteMessage ?? 'Cancel/Delete returned false'
                }`;
                LogError(msg);
                return { Success: false, ErrorMessage: msg };
            }
        }
        groupState?.PendingCreatedFileIDs.Delete(pending.fileId);
        groupState?.PendingCreatedEntities.delete(pending.normId);
        groupState?.DesiredRetainedFileIDs.Delete(pending.fileId);
        if (pending.persistedEntity && groupState?.PersistedDeletedFileIDs.Has(pending.fileId)) {
            groupState.PendingDeletedFileIDs.Add(pending.fileId);
        }
        result.RemovedFileIDs.push(pending.fileId);
    }
    return { Success: true };
}

/**
 * Attaches duplicate-suppression and orphan-create pruning to a queued link `Create`
 * `TransactionItem` (used for both initial reconciliation creates and late recreated links in
 * `BeforeSubmitHook` so `Submit(true)` retries never insert duplicates — R10-M2, R11-H6, R12-H2/M6).
 */
function attachDuplicateCreateSuppressionPredicate(
    txItem: TransactionItem,
    fileId: string,
    groupState: GroupArtifactTxState,
): void {
    const capturedFileId = fileId;
    const capturedState = groupState;
    txItem.ShouldExecuteBeforeSubmit = async (): Promise<boolean> => {
        if (capturedState.UnneededCreatesAtSubmit?.Has(capturedFileId)) {
            return false;
        }
        if (
            capturedState.LiveLinksAtSubmit?.Has(capturedFileId) &&
            !capturedState.PersistedDeletedFileIDs.Has(capturedFileId)
        ) {
            return false;
        }
        return true;
    };
}

/**
 * Registers deterministic pre-transaction locking and idempotent `BeforeSubmitHook` reconciliation
 * once per `(group, artifactId)`. Runs on every `Submit()` attempt (including `Submit(true)` retries)
 * without mutating any other transaction group (R10-H1, R10-H2, R10-H5, R10-M1, R10-M2, R10-M3).
 */
function ensureGroupSubmitCoordinationRegistered(
    group: TransactionGroupBase,
    groupState: GroupArtifactTxState,
    provider: IMetadataProvider,
    artifactsEntityId: string,
    artifactId: string,
    systemUser: UserInfo,
    internalGuard?: (params: RunViewParams) => void,
): void {
    if (!groupState.ArtifactsEntityID) {
        groupState.ArtifactsEntityID = artifactsEntityId;
    }
    const lockKey = getArtifactLockKey(artifactId);
    group.RegisterPreTransactionLock(lockKey, (fn) => WithVideoProductionArtifactLock(artifactId, fn));

    if (groupState.BeforeSubmitHookRegistered) {
        return;
    }
    groupState.BeforeSubmitHookRegistered = true;

    group.RegisterBeforeSubmitHook(async () => {
        resyncGroupPendingLinkTracking(group, groupState);
        const liveLinksRes = await loadArtifactFileLinks(provider, artifactsEntityId, artifactId, systemUser);
        if (!liveLinksRes.Success) {
            throw new Error(
                liveLinksRes.ErrorMessage ??
                    `Failed revalidating required links for artifact "${artifactId}" before commit.`,
            );
        }
        const liveByFileId = IndexByUUID(liveLinksRes.Links, (row) => row.FileID);
        groupState.LiveLinksAtSubmit = liveByFileId;
        groupState.AuthoritativeManagedAtSubmit = null;

        // 1. Derive desired files strictly from live non-deleted PendingVersions so superseded/cancelled
        //    saves never resurrect obsolete links (R9-H2, R10-H5, R11-M2, R12-H2).
        const currentDesiredSet = collectDesiredFileIDsFromPendingVersions(groupState);
        const unneededCreates = new UUIDSet();
        if (groupState.HadTrackedVersionOperations) {
            for (const fid of Array.from(groupState.PendingCreatedFileIDs)) {
                if (!currentDesiredSet.Has(fid)) {
                    unneededCreates.Add(fid);
                }
            }
        }
        groupState.UnneededCreatesAtSubmit = unneededCreates;

        // R11-H6: If any still-required pending link Create overlaps an already-existing live DB link
        // (and this group is not deleting that row), verify that the live link is authoritatively owned
        // by a persisted Video Production version. If NO persisted version owns it, a manual attachment
        // arrived concurrently after preparation — abort commit so this version's Configuration
        // never commits false `managedVideoFileIds` ownership over a manual attachment!
        const overlappingPendingCreates = Array.from(groupState.PendingCreatedFileIDs).filter(
            (id) =>
                !unneededCreates.Has(id) &&
                liveByFileId.Has(id) &&
                !groupState.PersistedDeletedFileIDs.Has(id),
        );
        if (overlappingPendingCreates.length > 0) {
            const provRes = await loadAuthoritativePersistedManagedFileIds(
                provider,
                artifactId,
                null,
                systemUser,
                null,
                internalGuard,
            );
            if (!provRes.Success) {
                throw new Error(
                    provRes.ErrorMessage ??
                        `Failed verifying managed provenance for overlapping link(s) on artifact "${artifactId}".`,
                );
            }
            groupState.AuthoritativeManagedAtSubmit = provRes.ManagedSet;
            const manualOverlap = overlappingPendingCreates.filter((id) => !provRes.ManagedSet.Has(id));
            if (manualOverlap.length > 0) {
                throw new Error(
                    `videoProductionFileLinks: manual attachment already exists for file(s) ${manualOverlap.join(', ')} on artifact "${artifactId}"; aborting commit so unmanaged attachments do not acquire managed provenance.`,
                );
            }
        }

        // R12-M5: Match ONLY live pending Create items for MJ: File Entity Record Links targeting
        // THIS exact (artifactsEntityId, artifactId) pair.
        const livePendingCreateFileIds = new UUIDSet();
        for (const item of group.GetAllPendingItemsSnapshot()) {
            if (
                item.OperationType === 'Create' &&
                isLinkEntityForArtifact(item.BaseEntity, artifactsEntityId, artifactId)
            ) {
                const fid = (item.BaseEntity as Partial<MJFileEntityRecordLinkEntity>).FileID;
                if (fid && IsValidUUID(fid.trim())) {
                    livePendingCreateFileIds.Add(fid.trim());
                }
            }
        }
        const stillDesired = Array.from(currentDesiredSet).filter(
            (id) => !livePendingCreateFileIds.Has(id),
        );
        for (const reqFileId of stillDesired) {
            if (liveByFileId.Has(reqFileId) || livePendingCreateFileIds.Has(reqFileId)) {
                continue;
            }
            const recreated = await saveLinkIdempotently(
                provider,
                reqFileId,
                artifactsEntityId,
                artifactId,
                systemUser,
                group,
                groupState.ActingUser ?? null,
            );
            if (!recreated.Success) {
                throw new Error(
                    recreated.ErrorMessage ??
                        `Failed recreating required link for file "${reqFileId}" on artifact "${artifactId}" before commit.`,
                );
            }
            if (recreated.Created) {
                groupState.PendingCreatedFileIDs.Add(reqFileId);
                groupState.PendingManagedFileIDs.Add(reqFileId);
                livePendingCreateFileIds.Add(reqFileId);
                if (recreated.Entity) {
                    groupState.PendingCreatedEntities.set(NormalizeUUID(reqFileId), recreated.Entity);
                    // R12-M6: Attach duplicate-suppression predicate on late-created links so a
                    // Submit(true) retry after concurrent link restoration skips the duplicate insert.
                    for (const recreatedItem of group.GetPendingItemsForEntity(recreated.Entity)) {
                        attachDuplicateCreateSuppressionPredicate(recreatedItem, reqFileId, groupState);
                    }
                }
                const sinks = groupState.ReuseResultSinks.get(NormalizeUUID(reqFileId));
                if (sinks) {
                    for (const sink of sinks) {
                        const existingSet = new UUIDSet(sink.LinkedFileIDs);
                        if (!existingSet.Has(reqFileId)) {
                            sink.LinkedFileIDs.push(reqFileId);
                        }
                    }
                }
            }
        }

        // 2. Re-evaluate initially retained removal candidates AND live persisted state of any
        //    pending deleted versions against live committed DB (R10-M1, R11-M1, R12-M8).
        const deferredCandidates = collectDeferredRemovalCandidates(groupState);
        const pendingDeletedVersionKeys = Array.from(groupState.PendingVersions.entries())
            .filter(([key, rec]) => rec.Deleted && IsValidUUID(key))
            .map(([key]) => key);
        if (pendingDeletedVersionKeys.length > 0 && liveLinksRes.Links.length > 0) {
            const delVerParams: RunViewParams = {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
                Fields: ['ID', 'Content', 'Configuration', 'FileID'],
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            };
            internalGuard?.(delVerParams);
            ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(delVerParams);
            const delVerRes = await RunView.FromMetadataProvider(provider).RunView<{
                ID?: string;
                Content?: string | null;
                Configuration?: string | null;
                FileID?: string | null;
            }>(delVerParams, systemUser);
            if (!delVerRes.Success || !Array.isArray(delVerRes.Results)) {
                throw new Error(
                    delVerRes.ErrorMessage ??
                        `Failed reloading live before-image for pending deleted version(s) on artifact "${artifactId}".`,
                );
            }
            const deletedKeySet = new UUIDSet(pendingDeletedVersionKeys);
            const managedAcrossArtifact = new UUIDSet(groupState.PendingManagedFileIDs);
            const freshDeletedRefs: string[] = [];
            for (const row of delVerRes.Results) {
                for (const mId of ExtractManagedVideoFileIDsFromConfig(row?.Configuration)) {
                    managedAcrossArtifact.Add(mId);
                }
                if (row?.ID && deletedKeySet.Has(row.ID)) {
                    for (const refId of ExtractVideoProductionFileIDsFromJson(row.Content)) {
                        freshDeletedRefs.push(refId);
                    }
                    if (typeof row.FileID === 'string' && IsValidUUID(row.FileID.trim())) {
                        freshDeletedRefs.push(row.FileID.trim());
                    }
                }
            }
            for (const refId of freshDeletedRefs) {
                if (managedAcrossArtifact.Has(refId) && !currentDesiredSet.Has(refId)) {
                    deferredCandidates.Add(refId);
                }
            }
        }
        if (deferredCandidates.Size > 0) {
            const liveRetained = await loadRetainedFileIdsAcrossArtifactVersions(
                provider,
                artifactId,
                null,
                null,
                [],
                null,
                systemUser,
                groupState,
                internalGuard,
            );
            if (!liveRetained.Success || !liveRetained.Retained) {
                throw new Error(
                    liveRetained.ErrorMessage ??
                        `Failed verifying retained references for deferred cleanup on artifact "${artifactId}".`,
                );
            }
            const handledDeferredSet = new UUIDSet();
            for (const candId of Array.from(deferredCandidates)) {
                if (
                    liveRetained.Retained.Has(candId) ||
                    groupState.PendingCreatedFileIDs.Has(candId) ||
                    groupState.PersistedDeletedFileIDs.Has(candId)
                ) {
                    continue;
                }
                const liveLink = liveByFileId.Get(candId);
                if (!liveLink) {
                    continue;
                }
                liveLink.TransactionGroup = group;
                const deleted = await liveLink.Delete();
                if (!deleted) {
                    throw new Error(
                        `videoProductionFileLinks: failed queueing deferred stale link delete for file "${candId}" on artifact "${artifactId}".`,
                    );
                }
                const queuedDeferredDeletes = group.GetPendingItemsForEntity(liveLink);
                for (const deferredTxItem of queuedDeferredDeletes) {
                    const capturedCandId = candId;
                    deferredTxItem.ShouldExecuteBeforeSubmit = async (): Promise<boolean> => {
                        const recheck = await loadRetainedFileIdsAcrossArtifactVersions(
                            provider,
                            artifactId,
                            null,
                            null,
                            [],
                            null,
                            systemUser,
                            groupState,
                            internalGuard,
                        );
                        if (!recheck.Success || !recheck.Retained) {
                            throw new Error(
                                recheck.ErrorMessage ??
                                    `Failed revalidating retained references for deferred link delete "${capturedCandId}" on artifact "${artifactId}".`,
                            );
                        }
                        return !recheck.Retained.Has(capturedCandId);
                    };
                }
                groupState.PersistedDeletedFileIDs.Add(candId);
                groupState.PendingDeletedFileIDs.Add(candId);
                groupState.DeferredRemovalCandidates.Delete(candId);
                handledDeferredSet.Add(candId);
            }
            if (handledDeferredSet.Size > 0) {
                for (const rec of groupState.PendingVersions.values()) {
                    if (rec.DeferredRemovalCandidates?.length) {
                        rec.DeferredRemovalCandidates = rec.DeferredRemovalCandidates.filter(
                            (id) => !handledDeferredSet.Has(id),
                        );
                    }
                }
            }
        }
    });
}

interface RetainedFilesResult {
    Success: boolean;
    Retained: UUIDSet | null;
    ErrorMessage?: string;
}

async function loadRetainedFileIdsAcrossArtifactVersions(
    provider: IMetadataProvider,
    artifactId: string,
    deletedVersionId: string | null,
    currentVersionId: string | null,
    currentFileIds: readonly string[],
    currentVersionFileId: string | null,
    systemUser: UserInfo,
    groupState: GroupArtifactTxState | null,
    internalGuard?: (params: RunViewParams) => void,
): Promise<RetainedFilesResult> {
    const retained = new UUIDSet(currentFileIds);
    // Retain the current version's own FileID column before skipping its stale DB row (R6-M4).
    if (!deletedVersionId && currentVersionFileId && IsValidUUID(currentVersionFileId.trim())) {
        retained.Add(currentVersionFileId.trim());
    }
    const versionParams: RunViewParams = {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID = '${EscapeSQLString(artifactId)}'`,
        Fields: ['ID', 'Content', 'FileID'],
        IgnoreMaxRows: true,
        SkipTotalRowCount: true,
        ResultType: 'simple',
    };
    internalGuard?.(versionParams);
    ArtifactPermissionEngine.MarkPermissionResolutionRecursionGuard(versionParams);

    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID?: string; Content?: string | null; FileID?: string | null }>(
        versionParams,
        systemUser,
    );
    if (!res.Success || !Array.isArray(res.Results)) {
        const msg = `videoProductionFileLinks: unable to load versions of artifact ${artifactId} for stale-link cleanup: ${
            res.ErrorMessage ?? 'RunView returned Success=false'
        }`;
        LogError(msg);
        return { Success: false, Retained: null, ErrorMessage: msg };
    }

    const deletedNorm = deletedVersionId ? NormalizeUUID(deletedVersionId) : null;
    const currentNorm = currentVersionId ? NormalizeUUID(currentVersionId) : null;
    const overlaidVersionIds = new Set<string>();

    for (const row of res.Results) {
        const rowNorm = row?.ID ? NormalizeUUID(row.ID) : null;
        if (deletedNorm && rowNorm === deletedNorm) {
            continue;
        }
        // When updating an existing version in a TransactionGroup, its DB row still holds the
        // pre-update Content; skip the stale DB copy because currentFileIds/PendingVersions hold its new state (H2).
        if (currentNorm && rowNorm === currentNorm) {
            overlaidVersionIds.add(rowNorm);
            continue;
        }
        if (groupState && rowNorm && groupState.PendingVersions.has(rowNorm)) {
            overlaidVersionIds.add(rowNorm);
            const pending = groupState.PendingVersions.get(rowNorm)!;
            if (!pending.Deleted) {
                if (pending.FileID && IsValidUUID(pending.FileID.trim())) {
                    retained.Add(pending.FileID.trim());
                }
                for (const id of ExtractVideoProductionFileIDsFromJson(pending.Content)) {
                    retained.Add(id);
                }
            }
            continue;
        }
        if (typeof row?.FileID === 'string' && IsValidUUID(row.FileID.trim())) {
            retained.Add(row.FileID.trim());
        }
        for (const id of ExtractVideoProductionFileIDsFromJson(row?.Content)) {
            retained.Add(id);
        }
    }

    // Include any newly queued pending versions in the TransactionGroup not yet in the DB (H2).
    if (groupState) {
        for (const [key, pending] of groupState.PendingVersions.entries()) {
            if (overlaidVersionIds.has(key) || pending.Deleted) {
                continue;
            }
            if (pending.FileID && IsValidUUID(pending.FileID.trim())) {
                retained.Add(pending.FileID.trim());
            }
            for (const id of ExtractVideoProductionFileIDsFromJson(pending.Content)) {
                retained.Add(id);
            }
        }
    }

    return { Success: true, Retained: retained };
}
