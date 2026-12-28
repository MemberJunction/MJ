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
    ParseArtifactVersionConfiguration,
    type ArtifactVersionConfiguration,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IndexByUUID,
    IsValidUUID,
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
    Provider: IMetadataProvider;
    Actor: UserInfo | undefined | null;
    IsSystemActor: boolean;
    DeletedVersionID?: string | null;
    TransactionGroup?: TransactionGroupBase | null;
    InternalVersionQueryGuard?: (params: RunViewParams) => void;
    /** Pre-verified authorized file IDs from pre-save preparation, avoiding duplicate read queries. */
    PreVerifiedAuthorizedFileIDs?: ReadonlyArray<string>;
}

/** Outcome returned by {@link ReconcileVideoProductionArtifactFileLinks}. */
export interface ReconcileVideoProductionFileLinksResult {
    Success: boolean;
    ErrorMessage?: string;
    LinkedFileIDs: string[];
    RemovedFileIDs: string[];
    RejectedFileIDs: string[];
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
    Output?: {
        Videos?: unknown;
        PosterFileID?: unknown;
        CaptionsFileID?: unknown;
        ContactSheetFileIDs?: unknown;
    };
}

interface PendingVersionTxRecord {
    Content: string | null;
    FileID: string | null;
    Deleted: boolean;
}

interface GroupArtifactTxState {
    PendingCreatedFileIDs: UUIDSet;
    PendingCreatedEntities: Map<string, MJFileEntityRecordLinkEntity>;
    PendingDeletedFileIDs: UUIDSet;
    /** Persisted links that already have a queued Delete in this TransactionGroup (never double-delete). */
    PersistedDeletedFileIDs: UUIDSet;
    PendingManagedFileIDs: UUIDSet;
    /** FileIDs relied upon by this group via existing persisted links, revalidated at Submit() (R9-H2). */
    DesiredRetainedFileIDs: UUIDSet;
    /** Result arrays that observed reuse in this group so commit-time recreation updates LinkedFileIDs. */
    ReuseResultSinks: Map<string, ReconcileVideoProductionFileLinksResult[]>;
    BeforeSubmitHookRegistered: boolean;
    PendingVersions: Map<string, PendingVersionTxRecord>;
    CreateSeq: number;
}

/** Opaque snapshot of a group's per-artifact reconciliation overlay for atomic failure restoration (R9-H3). */
export interface GroupArtifactTxStateSnapshot {
    PendingCreatedFileIDs: string[];
    PendingCreatedEntities: Array<[string, MJFileEntityRecordLinkEntity]>;
    PendingDeletedFileIDs: string[];
    PersistedDeletedFileIDs: string[];
    PendingManagedFileIDs: string[];
    DesiredRetainedFileIDs: string[];
    PendingVersions: Array<[string, PendingVersionTxRecord]>;
    CreateSeq: number;
}

/** Per-provider identity registry so mutexes and pending-delete coordination never cross databases (R9-M3). */
const providerScopeIds = new WeakMap<object, number>();
let nextProviderScopeId = 1;

function getProviderScopeId(provider: IMetadataProvider): number {
    let id = providerScopeIds.get(provider);
    if (id === undefined) {
        id = nextProviderScopeId++;
        providerScopeIds.set(provider, id);
    }
    return id;
}

function getScopedArtifactKey(provider: IMetadataProvider, artifactId: string): string {
    return `p${getProviderScopeId(provider)}:${NormalizeUUID(artifactId)}`;
}

/** Per-(provider, artifact) in-process serialization mutex preventing concurrent link/cleanup races. */
const artifactLinkMutexes = new Map<string, Promise<void>>();

/** Per-TransactionGroup pending-state overlay preventing stale DB scans and duplicate queued inserts (H2). */
const groupArtifactTxStates = new WeakMap<TransactionGroupBase, Map<string, GroupArtifactTxState>>();

interface PendingGroupLinkDeleteEntry {
    GroupRef: WeakRef<TransactionGroupBase>;
    GroupState: GroupArtifactTxState;
    ScopedArtifactKey: string;
    FileID: string;
    LinkEntityRef: WeakRef<BaseEntity>;
    TxItems: ReadonlyArray<TransactionItem>;
    SettledPromise: Promise<void>;
}

interface GroupSettlementRecord {
    Promise: Promise<void>;
    Resolve: () => void;
    Entries: Set<PendingGroupLinkDeleteEntry>;
}

/**
 * Tracks queued `MJ: File Entity Record Links` deletions across active `TransactionGroup`s,
 * scoped by `(provider, artifactId)` and holding weak group references so abandoned groups
 * never leak memory and separate databases never interfere (R8-H2, R9-H2, R9-M3, R9-M4).
 */
const pendingGroupLinkDeletesByScope = new Map<string, Set<PendingGroupLinkDeleteEntry>>();
const groupSettlementRecords = new WeakMap<TransactionGroupBase, GroupSettlementRecord>();

function getOrCreateGroupSettlement(group: TransactionGroupBase): GroupSettlementRecord {
    let rec = groupSettlementRecords.get(group);
    if (!rec) {
        let resolve!: () => void;
        const promise = new Promise<void>((res) => {
            resolve = res;
        });
        const entries = new Set<PendingGroupLinkDeleteEntry>();
        rec = { Promise: promise, Resolve: resolve, Entries: entries };
        groupSettlementRecords.set(group, rec);
        group.RegisterLifecycleCleanup(() => {
            for (const entry of entries) {
                const bucket = pendingGroupLinkDeletesByScope.get(entry.ScopedArtifactKey);
                if (bucket) {
                    bucket.delete(entry);
                    if (bucket.size === 0) {
                        pendingGroupLinkDeletesByScope.delete(entry.ScopedArtifactKey);
                    }
                }
            }
            entries.clear();
            groupSettlementRecords.delete(group);
            resolve();
        });
    }
    return rec;
}

function registerPendingGroupLinkDelete(
    group: TransactionGroupBase,
    entry: PendingGroupLinkDeleteEntry,
): void {
    let bucket = pendingGroupLinkDeletesByScope.get(entry.ScopedArtifactKey);
    if (!bucket) {
        bucket = new Set<PendingGroupLinkDeleteEntry>();
        pendingGroupLinkDeletesByScope.set(entry.ScopedArtifactKey, bucket);
    }
    bucket.add(entry);
    const settlement = getOrCreateGroupSettlement(group);
    settlement.Entries.add(entry);
}

function unregisterPendingGroupLinkDelete(
    group: TransactionGroupBase | undefined,
    entry: PendingGroupLinkDeleteEntry,
): void {
    const bucket = pendingGroupLinkDeletesByScope.get(entry.ScopedArtifactKey);
    if (bucket) {
        bucket.delete(entry);
        if (bucket.size === 0) {
            pendingGroupLinkDeletesByScope.delete(entry.ScopedArtifactKey);
        }
    }
    if (group) {
        groupSettlementRecords.get(group)?.Entries.delete(entry);
    }
}

function sweepAndGetLiveEntries(scopedKey: string): PendingGroupLinkDeleteEntry[] {
    const bucket = pendingGroupLinkDeletesByScope.get(scopedKey);
    if (!bucket || bucket.size === 0) {
        return [];
    }
    const live: PendingGroupLinkDeleteEntry[] = [];
    for (const entry of Array.from(bucket)) {
        const group = entry.GroupRef.deref();
        if (!group || (group.Status !== 'Pending' && group.Status !== 'In Progress')) {
            bucket.delete(entry);
        } else {
            live.push(entry);
        }
    }
    if (bucket.size === 0) {
        pendingGroupLinkDeletesByScope.delete(scopedKey);
    }
    return live;
}

function collectInProgressGroupPromisesForArtifact(
    provider: IMetadataProvider,
    artifactId: string,
    ownGroup: TransactionGroupBase | null,
): Promise<void>[] {
    const live = sweepAndGetLiveEntries(getScopedArtifactKey(provider, artifactId));
    const promises = new Set<Promise<void>>();
    for (const entry of live) {
        const otherGroup = entry.GroupRef.deref();
        if (otherGroup && otherGroup !== ownGroup && otherGroup.Status === 'In Progress') {
            promises.add(entry.SettledPromise);
        }
    }
    return Array.from(promises);
}

/**
 * Coordinates conflicting pending link deletions in OTHER active groups for a committed writer
 * (either a standalone save or a `TransactionGroup` actively executing `Submit()`).
 *
 * Uncommitted `'Pending'` groups NEVER invoke this to cancel another group's pending delete
 * (R9-H2): they instead register a `BeforeSubmitHook` and reconcile at commit time so an
 * abandoned writer can never retain an obsolete link. Moreover, another group's pending delete
 * is NEVER cancelled when that group also queued a replacement `Create` for the same file
 * (avoiding unique-constraint collisions — R9-H2).
 */
function resolveConflictingGroupLinkDeletesOnCommit(
    provider: IMetadataProvider,
    artifactId: string,
    desiredFileIds: readonly string[],
    ownGroup: TransactionGroupBase | null,
): Promise<void>[] {
    if (desiredFileIds.length === 0) {
        return [];
    }
    const live = sweepAndGetLiveEntries(getScopedArtifactKey(provider, artifactId));
    if (live.length === 0) {
        return [];
    }
    const desiredSet = new UUIDSet(desiredFileIds);
    const inProgressPromises = new Set<Promise<void>>();
    for (const entry of live) {
        const otherGroup = entry.GroupRef.deref();
        if (!otherGroup || otherGroup === ownGroup || !desiredSet.Has(entry.FileID)) {
            continue;
        }
        if (otherGroup.Status === 'Pending') {
            // Never cancel a delete paired with a replacement Create in the same group (R9-H2 Seq 3).
            if (entry.GroupState.PendingCreatedFileIDs.Has(entry.FileID)) {
                continue;
            }
            if (entry.TxItems.length > 0) {
                otherGroup.CancelPendingItems(entry.TxItems);
            } else {
                const linkEntity = entry.LinkEntityRef.deref();
                if (linkEntity) {
                    otherGroup.CancelPendingTransaction(linkEntity);
                }
            }
            entry.GroupState.PendingDeletedFileIDs.Delete(entry.FileID);
            entry.GroupState.PersistedDeletedFileIDs.Delete(entry.FileID);
            unregisterPendingGroupLinkDelete(otherGroup, entry);
        } else if (otherGroup.Status === 'In Progress') {
            inProgressPromises.add(entry.SettledPromise);
        }
    }
    return Array.from(inProgressPromises);
}

function getGroupArtifactTxState(
    group: TransactionGroupBase,
    artifactId: string,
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
            PendingCreatedFileIDs: new UUIDSet(),
            PendingCreatedEntities: new Map<string, MJFileEntityRecordLinkEntity>(),
            PendingDeletedFileIDs: new UUIDSet(),
            PersistedDeletedFileIDs: new UUIDSet(),
            PendingManagedFileIDs: new UUIDSet(),
            DesiredRetainedFileIDs: new UUIDSet(),
            ReuseResultSinks: new Map<string, ReconcileVideoProductionFileLinksResult[]>(),
            BeforeSubmitHookRegistered: false,
            PendingVersions: new Map<string, PendingVersionTxRecord>(),
            CreateSeq: 0,
        };
        byArtifact.set(key, state);
    }
    return state;
}

/**
 * Captures a deep snapshot of a `TransactionGroup`'s per-artifact reconciliation overlay so a
 * failed grouped save or delete can restore exact prior state atomically (R9-H3).
 */
export function SnapshotGroupArtifactTxState(
    group: TransactionGroupBase,
    artifactId: string,
): GroupArtifactTxStateSnapshot | null {
    const state = groupArtifactTxStates.get(group)?.get(NormalizeUUID(artifactId));
    if (!state) {
        return null;
    }
    return {
        PendingCreatedFileIDs: Array.from(state.PendingCreatedFileIDs),
        PendingCreatedEntities: Array.from(state.PendingCreatedEntities.entries()),
        PendingDeletedFileIDs: Array.from(state.PendingDeletedFileIDs),
        PersistedDeletedFileIDs: Array.from(state.PersistedDeletedFileIDs),
        PendingManagedFileIDs: Array.from(state.PendingManagedFileIDs),
        DesiredRetainedFileIDs: Array.from(state.DesiredRetainedFileIDs),
        PendingVersions: Array.from(state.PendingVersions.entries()).map(([k, v]) => [k, { ...v }]),
        CreateSeq: state.CreateSeq,
    };
}

/**
 * Restores a previously captured {@link GroupArtifactTxStateSnapshot} after a failed grouped
 * operation, or removes the entry if none existed before the failed call (R9-H3).
 */
export function RestoreGroupArtifactTxState(
    group: TransactionGroupBase,
    artifactId: string,
    snapshot: GroupArtifactTxStateSnapshot | null,
): void {
    const byArtifact = groupArtifactTxStates.get(group);
    const key = NormalizeUUID(artifactId);
    if (!snapshot) {
        byArtifact?.delete(key);
        return;
    }
    const state = getGroupArtifactTxState(group, artifactId);
    state.PendingCreatedFileIDs = new UUIDSet(snapshot.PendingCreatedFileIDs);
    state.PendingCreatedEntities = new Map(snapshot.PendingCreatedEntities);
    state.PendingDeletedFileIDs = new UUIDSet(snapshot.PendingDeletedFileIDs);
    state.PersistedDeletedFileIDs = new UUIDSet(snapshot.PersistedDeletedFileIDs);
    state.PendingManagedFileIDs = new UUIDSet(snapshot.PendingManagedFileIDs);
    state.DesiredRetainedFileIDs = new UUIDSet(snapshot.DesiredRetainedFileIDs);
    state.PendingVersions = new Map(snapshot.PendingVersions.map(([k, v]) => [k, { ...v }]));
    state.CreateSeq = snapshot.CreateSeq;
}

async function withArtifactLinkMutex<T>(
    provider: IMetadataProvider,
    artifactId: string,
    fn: () => Promise<T>,
): Promise<T> {
    const key = getScopedArtifactKey(provider, artifactId);
    const previous = artifactLinkMutexes.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => gate);
    artifactLinkMutexes.set(key, tail);
    await previous;
    try {
        return await fn();
    } finally {
        release();
        if (artifactLinkMutexes.get(key) === tail) {
            artifactLinkMutexes.delete(key);
        }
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
 * Extracts every persistent (non-ephemeral UUID) `MJ: Files` ID owned/referenced by a
 * `VideoGenerationSpec` JSON payload: rendered videos, poster, captions, current and
 * historical review-round contact sheets, narration audio stems, file-backed data snapshot,
 * and non-BrandKit approved assets.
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

    return out;
}

function collectOutputFileIDs(
    output: ParsedVideoProductionSpec['Output'],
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
 * Extracts `Output.PosterFileID` from a `VideoGenerationSpec` JSON string when it is a valid UUID.
 */
export function ExtractVideoProductionPosterFileIDFromJson(
    content: string | null | undefined,
): string | null {
    const spec = parseVideoSpecObject(content);
    const raw = spec?.Output?.PosterFileID;
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return IsValidUUID(trimmed) ? trimmed : null;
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

    const desiredFileIds = ExtractVideoProductionFileIDsFromJson(params.Content);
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

    const ownGroup = params.TransactionGroup ?? null;
    while (true) {
        const preWait = collectInProgressGroupPromisesForArtifact(params.Provider, params.ArtifactID, ownGroup);
        if (preWait.length > 0) {
            await Promise.all(preWait);
        }
        let retryAfter: Promise<void>[] = [];
        const outcome = await withArtifactLinkMutex(params.Provider, params.ArtifactID, async () => {
            // Standalone (non-grouped) writes are already committing directly to DB, so they can
            // safely cancel un-submitted competing deletes (without replacement creates) or wait
            // for an In Progress group. Grouped writes defer cross-group coordination to their
            // BeforeSubmitHook so an abandoned group never suppresses another group's cleanup (R9-H2).
            if (!ownGroup) {
                const desiredPreview = ExtractVideoProductionFileIDsFromJson(params.CurrentContent);
                const inProgress = resolveConflictingGroupLinkDeletesOnCommit(
                    params.Provider,
                    params.ArtifactID,
                    desiredPreview,
                    null,
                );
                if (inProgress.length > 0) {
                    retryAfter = inProgress;
                    return null;
                }
            }
            return reconcileVideoProductionArtifactFileLinksLocked(params);
        });
        if (outcome !== null) {
            return outcome;
        }
        await Promise.all(retryAfter);
    }
}

async function reconcileVideoProductionArtifactFileLinksLocked(
    params: ReconcileVideoProductionFileLinksParams,
): Promise<ReconcileVideoProductionFileLinksResult> {
    const result: ReconcileVideoProductionFileLinksResult = {
        Success: true,
        LinkedFileIDs: [],
        RemovedFileIDs: [],
        RejectedFileIDs: [],
    };
    const { ArtifactID, CurrentContent, PreviousContent, Provider, Actor, IsSystemActor } = params;
    const groupState = params.TransactionGroup
        ? getGroupArtifactTxState(params.TransactionGroup, ArtifactID)
        : null;

    // Capture any prior pending version content BEFORE overwriting so a second queued update
    // whose BaseEntity.OldValue still reflects the persisted DB row still reconciles removals
    // against the previous in-group pending version state (R5-H2).
    let priorPendingContent: string | null = null;
    if (groupState) {
        if (params.DeletedVersionID && IsValidUUID(params.DeletedVersionID)) {
            const verKey = NormalizeUUID(params.DeletedVersionID);
            priorPendingContent = groupState.PendingVersions.get(verKey)?.Content ?? null;
            groupState.PendingVersions.set(verKey, {
                Content: null,
                FileID: null,
                Deleted: true,
            });
        } else if (params.CurrentVersionID && IsValidUUID(params.CurrentVersionID)) {
            const verKey = NormalizeUUID(params.CurrentVersionID);
            priorPendingContent = groupState.PendingVersions.get(verKey)?.Content ?? null;
            groupState.PendingVersions.set(verKey, {
                Content: CurrentContent,
                FileID: params.CurrentVersionFileID ?? null,
                Deleted: false,
            });
        } else if (CurrentContent !== null) {
            groupState.PendingVersions.set(`pending-create-${++groupState.CreateSeq}`, {
                Content: CurrentContent,
                FileID: params.CurrentVersionFileID ?? null,
                Deleted: false,
            });
        }
    }

    const desiredFileIds = ExtractVideoProductionFileIDsFromJson(CurrentContent);
    const prevSeen = new UUIDSet();
    const previousFileIds: string[] = [];
    for (const id of [
        ...ExtractVideoProductionFileIDsFromJson(PreviousContent),
        ...ExtractVideoProductionFileIDsFromJson(priorPendingContent),
    ]) {
        if (!prevSeen.Has(id)) {
            prevSeen.Add(id);
            previousFileIds.push(id);
        }
    }
    if (desiredFileIds.length === 0 && previousFileIds.length === 0) {
        return result;
    }

    const artifactsEntity = Provider.EntityByName('MJ: Artifacts');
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

    return withArtifactLinkMutex(params.Provider, params.ArtifactID, async () => {
        const versionParams: RunViewParams = {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID = '${EscapeSQLString(params.ArtifactID)}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: ['ID', 'VersionNumber', 'Content', 'Configuration'],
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
                const scannedRefs = ExtractVideoProductionFileIDsFromJson(verRow.Content);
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
                const freshRefs = ExtractVideoProductionFileIDsFromJson(freshContent);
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
    if (transactionGroup && groupState && reusedExisting.length > 0) {
        // Track reused persisted links so Submit() revalidates/recreates any link deleted by
        // an earlier committing group, and safely coordinates competing deletes at commit time (R9-H2).
        for (const id of reusedExisting) {
            groupState.DesiredRetainedFileIDs.Add(id);
            const normId = NormalizeUUID(id);
            const sinks = groupState.ReuseResultSinks.get(normId) ?? [];
            sinks.push(result);
            groupState.ReuseResultSinks.set(normId, sinks);
        }
        if (!groupState.BeforeSubmitHookRegistered) {
            groupState.BeforeSubmitHookRegistered = true;
            const capturedGroup = transactionGroup;
            const capturedState = groupState;
            capturedGroup.RegisterBeforeSubmitHook(async () => {
                const stillDesired = Array.from(capturedState.DesiredRetainedFileIDs).filter(
                    (id) => !capturedState.PendingCreatedFileIDs.Has(id),
                );
                if (stillDesired.length === 0) {
                    return;
                }
                // Wait for any other In Progress group on this (provider, artifact) to commit first.
                while (true) {
                    const preWait = collectInProgressGroupPromisesForArtifact(provider, artifactId, capturedGroup);
                    if (preWait.length > 0) {
                        await Promise.all(preWait);
                    }
                    let retryWait: Promise<void>[] = [];
                    const done = await withArtifactLinkMutex(provider, artifactId, async () => {
                        const inProgress = resolveConflictingGroupLinkDeletesOnCommit(
                            provider,
                            artifactId,
                            stillDesired,
                            capturedGroup,
                        );
                        if (inProgress.length > 0) {
                            retryWait = inProgress;
                            return false;
                        }
                        const liveLinksRes = await loadArtifactFileLinks(
                            provider,
                            artifactsEntityId,
                            artifactId,
                            systemUser,
                        );
                        if (!liveLinksRes.Success) {
                            throw new Error(
                                liveLinksRes.ErrorMessage ??
                                    `Failed revalidating required links for artifact "${artifactId}" before commit.`,
                            );
                        }
                        const liveByFileId = IndexByUUID(liveLinksRes.Links, (row) => row.FileID);
                        for (const reqFileId of stillDesired) {
                            if (liveByFileId.Has(reqFileId) || capturedState.PendingCreatedFileIDs.Has(reqFileId)) {
                                continue;
                            }
                            const recreated = await saveLinkIdempotently(
                                provider,
                                reqFileId,
                                artifactsEntityId,
                                artifactId,
                                systemUser,
                                capturedGroup,
                            );
                            if (!recreated.Success) {
                                throw new Error(
                                    recreated.ErrorMessage ??
                                        `Failed recreating required link for file "${reqFileId}" on artifact "${artifactId}" before commit.`,
                                );
                            }
                            if (recreated.Created) {
                                capturedState.PendingCreatedFileIDs.Add(reqFileId);
                                capturedState.PendingManagedFileIDs.Add(reqFileId);
                                if (recreated.Entity) {
                                    capturedState.PendingCreatedEntities.set(NormalizeUUID(reqFileId), recreated.Entity);
                                }
                                const sinks = capturedState.ReuseResultSinks.get(NormalizeUUID(reqFileId));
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
                        return true;
                    });
                    if (done) {
                        break;
                    }
                    await Promise.all(retryWait);
                }
            });
        }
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

    const createdEntries: Array<{ fileId: string; entity: MJFileEntityRecordLinkEntity }> = [];
    for (const fileId of missing) {
        const saved = await saveLinkIdempotently(
            provider,
            fileId,
            artifactsEntityId,
            artifactId,
            systemUser,
            transactionGroup,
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

    for (const staleFileId of candidateRemovals) {
        if (retainedRes.Retained.Has(staleFileId)) {
            continue;
        }
        const normStaleId = NormalizeUUID(staleFileId);
        const pendingCreatedEntity = groupState?.PendingCreatedEntities.get(normStaleId);
        const persistedEntity = existingByFileId.Get(staleFileId);

        if (pendingCreatedEntity && params.TransactionGroup) {
            // Cancel the queued Create directly in TransactionGroupBase (DatabaseProviderBase.Delete()
            // rejects unsaved entities because IsSaved === false — R5-H2). Fall back to entity.Delete()
            // only if the group did not register the Create (e.g. lightweight unit test stubs).
            const cancelledInGroup = params.TransactionGroup.CancelPendingTransaction(pendingCreatedEntity);
            if (!cancelledInGroup) {
                const deletedPending = await pendingCreatedEntity.Delete();
                if (!deletedPending) {
                    const msg = `videoProductionFileLinks: failed cancelling pending created link for file "${staleFileId}" on artifact "${params.ArtifactID}": ${
                        pendingCreatedEntity.LatestResult?.CompleteMessage ?? 'Cancel/Delete returned false'
                    }`;
                    LogError(msg);
                    return { Success: false, ErrorMessage: msg };
                }
            }
            groupState?.PendingCreatedFileIDs.Delete(staleFileId);
            groupState?.PendingCreatedEntities.delete(normStaleId);
            groupState?.DesiredRetainedFileIDs.Delete(staleFileId);
            if (persistedEntity && groupState?.PersistedDeletedFileIDs.Has(staleFileId)) {
                // Persisted row already has a queued Delete; mark effective state deleted again.
                groupState.PendingDeletedFileIDs.Add(staleFileId);
            }
            result.RemovedFileIDs.push(staleFileId);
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
            const settlement = getOrCreateGroupSettlement(params.TransactionGroup);
            const scopedArtifactKey = getScopedArtifactKey(params.Provider, params.ArtifactID);
            const deleteEntry: PendingGroupLinkDeleteEntry = {
                GroupRef: new WeakRef(params.TransactionGroup),
                GroupState: groupState,
                ScopedArtifactKey: scopedArtifactKey,
                FileID: staleFileId,
                LinkEntityRef: new WeakRef(linkEntity),
                TxItems: addedDeleteItems,
                SettledPromise: settlement.Promise,
            };
            registerPendingGroupLinkDelete(params.TransactionGroup, deleteEntry);
            const capturedGroupForCancel = params.TransactionGroup;
            for (const txItem of addedDeleteItems) {
                txItem.AddCancelHook(() => {
                    unregisterPendingGroupLinkDelete(capturedGroupForCancel, deleteEntry);
                });
            }

            // Revalidate retained references inside the group's DB transaction right before
            // physical DELETE executes so concurrent cross-process/out-of-group writers that
            // reused this file never lose their required link (R8-H2).
            const providerRef = params.Provider;
            const artifactIdRef = params.ArtifactID;
            const internalGuardRef = params.InternalVersionQueryGuard;
            const capturedGroupState = groupState;
            const capturedFileId = staleFileId;
            for (const txItem of addedDeleteItems) {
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
                        // Fail conservative: preserve link rather than deleting when live retention cannot be confirmed.
                        return false;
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
    return { Success: true };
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
