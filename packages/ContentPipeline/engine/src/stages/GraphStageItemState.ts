/**
 * @fileoverview Isolated per-item state for {@link GraphStage}, persisted in
 * `MJ: Content Item Attributes` without schema changes (Findings 116, 127, 139, 140, 147).
 *
 * Updates existing attribute rows in place (using `EntitySaveOptions.IgnoreDirtyState = true`
 * when refreshing `__mj_UpdatedAt` for unchanged values) rather than deleting and re-creating
 * rows outside a transaction.
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { EntitySaveOptions, IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    MJAIConfigurationEntity,
    MJAIModelEntity,
    MJAIModelVendorEntity,
    MJAIPromptEntity,
    MJAIPromptModelEntity,
    MJApplicationSettingEntity,
    MJContentItemAttributeEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphModelExtractionError,
    StageContext,
    StageOutcome,
    TransientGraphModelExtractionError,
    TransientStageError,
    WorkingRecord,
} from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { ResolvePipelineRunScope } from '../PipelineProcessor.js';

/** Attribute storing `GraphStage`'s own item state (`'Complete' | 'Retry' | 'Fatal' | 'Skipped'`). */
export const GRAPH_STATE_ATTRIBUTE = 'GraphOverlay:State';
/** Attribute storing `GraphStage`'s own consecutive retry attempt count. */
export const GRAPH_RETRY_COUNT_ATTRIBUTE = 'GraphOverlay:RetryCount';
/** Attribute storing `GraphStage`'s own retry backoff delay in seconds (deleted on Complete/Fatal/Skipped). */
export const GRAPH_RETRY_DELAY_ATTRIBUTE = 'GraphOverlay:RetryDelaySeconds';
/** Attribute storing the fixed-width UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:mm:ss.sssZ`) before which a `Retry` item must not be re-selected (Finding 144). */
export const GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE = 'GraphOverlay:RetryNotBefore';
/** Attribute storing why an item entered `Fatal` (e.g., max retries exceeded or fatal error). */
export const GRAPH_FATAL_REASON_ATTRIBUTE = 'GraphOverlay:FatalReason';
/** Attribute storing why an item entered `Skipped` (e.g., all sections over media size limit). */
export const GRAPH_SKIP_REASON_ATTRIBUTE = 'GraphOverlay:SkipReason';
/** Attribute storing the exact `ContentSource.Configuration` active when the item settled (prevents Discover timestamps from invalidating finished items, Finding 127). */
export const GRAPH_SOURCE_CONFIG_ATTRIBUTE = 'GraphOverlay:SourceConfiguration';
/** Attribute storing the lowercase `ContentSource.GraphID` active when the item settled (Finding 127). */
export const GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE = 'GraphOverlay:SourceGraphID';
/** Attribute prefix storing the content/config hash of a section that hit a non-transient fatal model error. */
export const GRAPH_FATAL_SECTION_PREFIX = 'GraphFatal:';
/** Attribute prefix storing the content/metadata tag of a section permanently skipped (e.g., over-limit media, Finding 139). */
export const GRAPH_SKIPPED_SECTION_PREFIX = 'GraphSkipped:';

/** `MJ: Application Settings` key configuring the maximum consecutive retries before transitioning to `Fatal`. */
export const GRAPH_MAX_RETRIES_SETTING_NAME = 'canon.graph.maxRetries';
/** Default maximum consecutive retries (~31m total exponential backoff: 60+120+240+480+960s) before Fatal so failing items never bill models hourly forever (Finding 140). */
export const DEFAULT_GRAPH_MAX_RETRIES = 5;

const GRAPH_RETRY_BASE_SECONDS = 60; // First GraphStage retry waits 60s
const GRAPH_RETRY_MAX_SECONDS = 3600; // Exponential backoff capped at 1h
const MAX_ATTRIBUTE_NAME_LENGTH = 100; // Matches MJ: Content Item Attributes.Name nvarchar(100)
const MAX_REASON_LENGTH = 1000; // Bounds persisted FatalReason/SkipReason text to concise diagnostics

/** Persisted per-item lifecycle state owned exclusively by `GraphStage`. */
export type GraphItemStateValue = 'Complete' | 'Retry' | 'Fatal' | 'Skipped';

/** Snapshot of the Content Source's graph-relevant columns saved alongside terminal item state. */
export interface GraphSourceConfigSnapshot {
    readonly GraphID: string | null;
    readonly Configuration: string | null;
}

/** Loaded per-item GraphStage state from `MJ: Content Item Attributes`. */
export interface GraphItemState {
    readonly State: GraphItemStateValue | null;
    readonly RetryCount: number;
    readonly FatalReason?: string | null;
    /** Map from section key (suffix after `GraphFatal:`) to the fatal section's content/config hash. */
    readonly FatalHashes: ReadonlyMap<string, string>;
    /** Map from section key (suffix after `GraphSkipped:`) to the permanently skipped section's tag/hash. */
    readonly SkippedHashes?: ReadonlyMap<string, string>;
}

/** Exponential retry backoff in whole seconds: `min(3600, 60 * 2^(retryCount - 1))`. */
export function ComputeGraphRetryDelaySeconds(retryCount: number): number {
    const attempt = Math.max(1, Math.floor(retryCount));
    return Math.min(GRAPH_RETRY_MAX_SECONDS, GRAPH_RETRY_BASE_SECONDS * Math.pow(2, Math.min(20, attempt - 1)));
}

/**
 * Resolves the configured maximum retry limit for `GraphStage` (Finding 140).
 * Precedence: explicit numeric `configOverride` -> `MJ: Application Settings` (`canon.graph.maxRetries`)
 * -> {@link DEFAULT_GRAPH_MAX_RETRIES} (`5`). Propagates real database read errors (never silently
 * swallows failed `RunView` calls).
 */
export async function ResolveGraphMaxRetries(
    contextUser: UserInfo,
    provider: IMetadataProvider,
    configOverride?: unknown,
): Promise<number> {
    if (typeof configOverride === 'number' && Number.isFinite(configOverride) && configOverride >= 1) {
        return Math.floor(configOverride);
    }
    if (!provider || !('RunView' in provider) || typeof provider.RunView !== 'function') {
        return DEFAULT_GRAPH_MAX_RETRIES;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
        {
            EntityName: 'MJ: Application Settings',
            Fields: ['Name', 'Value'],
            ExtraFilter: WhereEqual({ Name: GRAPH_MAX_RETRIES_SETTING_NAME }),
            ResultType: 'simple',
            MaxRows: 1,
        },
        contextUser,
    );
    if (!res.Success) {
        const message = `GraphStageItemState.ResolveGraphMaxRetries failed reading '${GRAPH_MAX_RETRIES_SETTING_NAME}': ${res.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }
    const raw = res.Results?.[0]?.Value;
    if (raw == null || raw.trim().length === 0) {
        return DEFAULT_GRAPH_MAX_RETRIES;
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_GRAPH_MAX_RETRIES;
}

/** Builds `GraphFatal:<sectionKey>` within the 100-character `ContentItemAttribute.Name` limit. */
export function BuildFatalSectionAttributeName(sectionKey: string): string {
    return buildPrefixedSectionAttributeName(GRAPH_FATAL_SECTION_PREFIX, sectionKey);
}

/** Normalizes a `sectionID` to the key stored in `GraphItemState.FatalHashes`. */
export function NormalizeFatalSectionKey(sectionID: string): string {
    return BuildFatalSectionAttributeName(sectionID).slice(GRAPH_FATAL_SECTION_PREFIX.length);
}

/** Builds `GraphSkipped:<sectionKey>` within the 100-character `ContentItemAttribute.Name` limit. */
export function BuildSkippedSectionAttributeName(sectionKey: string): string {
    return buildPrefixedSectionAttributeName(GRAPH_SKIPPED_SECTION_PREFIX, sectionKey);
}

/** Normalizes a `sectionID` to the key stored in `GraphItemState.SkippedHashes`. */
export function NormalizeSkippedSectionKey(sectionID: string): string {
    return BuildSkippedSectionAttributeName(sectionID).slice(GRAPH_SKIPPED_SECTION_PREFIX.length);
}

/**
 * Computes the persisted `GraphSkipped:<sectionKey>` value combining BOTH the section's
 * content/media hash and the active extraction `promptFingerprint` (including `AIPromptModel`
 * and `AIConfiguration` rows), so adding a multimodal-capable model or updating the prompt
 * automatically invalidates any prior permanent media skip and re-extracts the section (Finding 137).
 */
export function ComputeSkippedSectionHash(
    sectionContentHash: string,
    promptFingerprint: string,
    mediaContentTag?: string | null,
): string {
    return createHash('sha256')
        .update(
            JSON.stringify({
                contentHash: sectionContentHash.trim(),
                mediaContentTag: mediaContentTag?.trim() || null,
                promptFingerprint: promptFingerprint.trim(),
            }),
            'utf8',
        )
        .digest('hex');
}

/** Minimal section shape for checking remaining uncached/non-fatal/non-skipped sections. */
export interface SectionSkipCheckLike {
    readonly SectionID: string;
    readonly Sequence: number;
    readonly ContentHash: string;
    readonly MediaSkippedOverLimit?: boolean;
    readonly MediaContentTag?: string | null;
}

/** Returns true if any section after `currentIndex` still needs extraction under `promptFingerprint`. */
export function HasRemainingSectionWithFingerprint(
    sections: readonly SectionSkipCheckLike[],
    currentIndex: number,
    cachedHashes: Readonly<Record<string, string>>,
    itemState: GraphItemState,
    newFatal: ReadonlyMap<string, string>,
    newSkipped: ReadonlyMap<string, string>,
    promptFingerprint: string,
): boolean {
    for (let i = currentIndex + 1; i < sections.length; i++) {
        const c = sections[i];
        const fatalKey = NormalizeFatalSectionKey(c.SectionID);
        if (itemState.FatalHashes.get(fatalKey) === c.ContentHash || newFatal.get(fatalKey) === c.ContentHash) continue;
        const skipKey = NormalizeSkippedSectionKey(c.SectionID);
        const skipTag = ComputeSkippedSectionHash(c.ContentHash, promptFingerprint, c.MediaContentTag);
        if (c.MediaSkippedOverLimit || itemState.SkippedHashes?.get(skipKey) === skipTag || newSkipped.get(skipKey) === skipTag) continue;
        if (cachedHashes[`sec-${c.Sequence}:${c.SectionID}`] !== c.ContentHash) return true;
    }
    return false;
}

function buildPrefixedSectionAttributeName(prefix: string, sectionKey: string): string {
    const raw = `${prefix}${sectionKey}`;
    if (raw.length <= MAX_ATTRIBUTE_NAME_LENGTH) {
        return raw;
    }
    const digest = createHash('sha256').update(sectionKey, 'utf8').digest('hex').slice(0, 32);
    return `${prefix}sha256:${digest}`;
}

/** Loads `GraphStage`'s per-item state from `MJ: Content Item Attributes`. Throws on read failure. */
export async function LoadGraphItemState(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<GraphItemState> {
    if (!itemID) {
        return {
            State: null,
            RetryCount: 0,
            FatalReason: null,
            FatalHashes: new Map<string, string>(),
            SkippedHashes: new Map<string, string>(),
        };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJContentItemAttributeEntity, 'Name' | 'Value'>>(
        {
            EntityName: 'MJ: Content Item Attributes',
            Fields: ['Name', 'Value'],
            ExtraFilter: WhereEqual({ ContentItemID: itemID }),
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!res.Success) {
        const message = `GraphStageItemState.LoadGraphItemState failed for ContentItem '${itemID}': ${res.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }

    let state: GraphItemStateValue | null = null;
    let retryCount = 0;
    let fatalReason: string | null = null;
    const fatalHashes = new Map<string, string>();
    const skippedHashes = new Map<string, string>();
    for (const row of res.Results ?? []) {
        if (
            row.Name === GRAPH_STATE_ATTRIBUTE &&
            (row.Value === 'Complete' || row.Value === 'Retry' || row.Value === 'Fatal' || row.Value === 'Skipped')
        ) {
            state = row.Value;
        } else if (row.Name === GRAPH_RETRY_COUNT_ATTRIBUTE) {
            const parsed = Number.parseInt(row.Value, 10);
            if (Number.isFinite(parsed) && parsed > 0) retryCount = parsed;
        } else if (row.Name === GRAPH_FATAL_REASON_ATTRIBUTE && row.Value.trim().length > 0) {
            fatalReason = row.Value.trim();
        } else if (row.Name.startsWith(GRAPH_FATAL_SECTION_PREFIX) && row.Value.trim().length > 0) {
            fatalHashes.set(row.Name.slice(GRAPH_FATAL_SECTION_PREFIX.length), row.Value.trim());
        } else if (row.Name.startsWith(GRAPH_SKIPPED_SECTION_PREFIX) && row.Value.trim().length > 0) {
            skippedHashes.set(row.Name.slice(GRAPH_SKIPPED_SECTION_PREFIX.length), row.Value.trim());
        }
    }
    return { State: state, RetryCount: retryCount, FatalReason: fatalReason, FatalHashes: fatalHashes, SkippedHashes: skippedHashes };
}

/**
 * Marks `GraphOverlay:State = 'Complete'`, snapshots the source's `GraphID` + `Configuration`
 * so Discover timestamp bumps do not invalidate finished items (Finding 127), and deletes any
 * lingering Graph retry/fatal/skip attributes.
 */
export async function SaveGraphItemComplete(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    sourceSnapshot?: GraphSourceConfigSnapshot | null,
): Promise<void> {
    if (!itemID) return;
    // Refresh timestamp in place even when already 'Complete' so re-runs after an item/source/prompt/config
    // edit advance GraphOverlay:State.__mj_UpdatedAt past the edit timestamp (Findings 127, 147).
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Complete', provider, contextUser, true);
    await persistSourceConfigSnapshot(itemID, provider, contextUser, sourceSnapshot);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_FATAL_REASON_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_SKIP_REASON_ATTRIBUTE, provider, contextUser);
}

/**
 * Marks `GraphOverlay:State = 'Retry'`, saves `RetryCount`, writes `GraphOverlay:RetryNotBefore`
 * as a fixed-width ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:mm:ss.sssZ`) for cross-DBMS direct string
 * comparison without `TRY_CAST` (Finding 144), and refreshes `RetryDelaySeconds` in place.
 *
 * Accepts `nextRetryCount = 0` for non-failure retries (cost-cap stops and partial progress,
 * Finding 154) while still applying the minimum 60-second backoff window.
 */
export async function SaveGraphItemRetry(
    itemID: string,
    nextRetryCount: number,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<number> {
    const storedRetryCount = Math.max(0, Math.floor(nextRetryCount));
    const delaySeconds = ComputeGraphRetryDelaySeconds(Math.max(1, storedRetryCount));
    if (!itemID) return delaySeconds;
    const retryNotBeforeIso = new Date(Date.now() + delaySeconds * 1000).toISOString();
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Retry', provider, contextUser, false);
    await upsertAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, String(storedRetryCount), provider, contextUser, false);
    await upsertAttribute(itemID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE, retryNotBeforeIso, provider, contextUser, true);
    await upsertAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, String(delaySeconds), provider, contextUser, true);
    return delaySeconds;
}

/**
 * Marks `GraphOverlay:State = 'Fatal'`, records `GraphOverlay:FatalReason` when provided,
 * snapshots the source's graph configuration, and deletes any lingering Graph retry attributes
 * (Findings 116, 127, 140, 147, 154).
 */
export async function SaveGraphItemFatal(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    reason?: string | null,
    sourceSnapshot?: GraphSourceConfigSnapshot | null,
): Promise<void> {
    if (!itemID) return;
    // Refresh timestamp in place even when already 'Fatal' so re-runs after a config/item edit advance
    // GraphOverlay:State.__mj_UpdatedAt past the edit timestamp (Findings 127, 147).
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Fatal', provider, contextUser, true);
    if (reason && reason.trim().length > 0) {
        await upsertAttribute(itemID, GRAPH_FATAL_REASON_ATTRIBUTE, reason.trim().slice(0, MAX_REASON_LENGTH), provider, contextUser, false);
    }
    await persistSourceConfigSnapshot(itemID, provider, contextUser, sourceSnapshot);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_SKIP_REASON_ATTRIBUTE, provider, contextUser);
}

/**
 * Marks `GraphOverlay:State = 'Skipped'` with `GraphOverlay:SkipReason` and source config snapshot
 * so permanently skipped items (e.g., all sections over media limit or empty chunks) are not
 * endlessly re-selected until content, source config, prompt, or graph settings change (Findings 139, 147, 155).
 */
export async function SaveGraphItemSkipped(
    itemID: string,
    reason: string | null | undefined,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    sourceSnapshot?: GraphSourceConfigSnapshot | null,
): Promise<void> {
    if (!itemID) return;
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Skipped', provider, contextUser, true);
    if (reason && reason.trim().length > 0) {
        await upsertAttribute(itemID, GRAPH_SKIP_REASON_ATTRIBUTE, reason.trim().slice(0, MAX_REASON_LENGTH), provider, contextUser, false);
    }
    await persistSourceConfigSnapshot(itemID, provider, contextUser, sourceSnapshot);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_FATAL_REASON_ATTRIBUTE, provider, contextUser);
}

/** Deletes all `GraphOverlay:*` item-state attributes while keeping per-section `GraphFatal:*` / `GraphSkipped:*` hashes. */
export async function ClearGraphItemState(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID) return;
    await deleteAttribute(itemID, GRAPH_STATE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_NOT_BEFORE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_FATAL_REASON_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_SKIP_REASON_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_SOURCE_CONFIG_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE, provider, contextUser);
}

/** Persists `GraphFatal:<sectionKey> = <sectionHash>` attributes for fatally failed sections. */
export async function SaveFatalSectionHashes(
    itemID: string,
    fatalHashes: ReadonlyMap<string, string>,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID || fatalHashes.size === 0) return;
    for (const [sectionKey, hash] of fatalHashes.entries()) {
        if (!hash.trim()) continue;
        await upsertAttribute(itemID, BuildFatalSectionAttributeName(sectionKey), hash.trim(), provider, contextUser, false);
    }
}

/** Persists `GraphSkipped:<sectionKey> = <skipTag>` attributes for permanently skipped sections (e.g., oversized media). */
export async function SaveSkippedSectionHashes(
    itemID: string,
    skippedHashes: ReadonlyMap<string, string>,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID || skippedHashes.size === 0) return;
    for (const [sectionKey, tag] of skippedHashes.entries()) {
        if (!tag.trim()) continue;
        await upsertAttribute(itemID, BuildSkippedSectionAttributeName(sectionKey), tag.trim(), provider, contextUser, false);
    }
}

async function persistSourceConfigSnapshot(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    explicitSnapshot?: GraphSourceConfigSnapshot | null,
): Promise<void> {
    const snapshot = explicitSnapshot ?? (await loadSourceConfigSnapshotForItem(itemID, provider, contextUser));
    if (!snapshot) {
        return;
    }
    await upsertAttribute(itemID, GRAPH_SOURCE_CONFIG_ATTRIBUTE, snapshot.Configuration ?? '', provider, contextUser, false);
    await upsertAttribute(
        itemID,
        GRAPH_SOURCE_GRAPH_ID_ATTRIBUTE,
        (snapshot.GraphID ?? '').trim().toLowerCase(),
        provider,
        contextUser,
        false,
    );
}

async function loadSourceConfigSnapshotForItem(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<GraphSourceConfigSnapshot | null> {
    if (!provider || !('RunView' in provider) || typeof provider.RunView !== 'function') {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const itemRes = await rv.RunView<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>(
        {
            EntityName: 'MJ: Content Items',
            Fields: ['ID', 'ContentSourceID'],
            ExtraFilter: WhereEqual({ ID: itemID }),
            ResultType: 'simple',
            MaxRows: 1,
        },
        contextUser,
    );
    if (!itemRes.Success || !itemRes.Results?.[0]?.ContentSourceID) {
        return null;
    }
    const sourceRes = await rv.RunView<Pick<MJContentSourceEntity, 'ID' | 'GraphID' | 'Configuration'>>(
        {
            EntityName: 'MJ: Content Sources',
            Fields: ['ID', 'GraphID', 'Configuration'],
            ExtraFilter: WhereEqual({ ID: itemRes.Results[0].ContentSourceID }),
            ResultType: 'simple',
            MaxRows: 1,
        },
        contextUser,
    );
    if (!sourceRes.Success || !sourceRes.Results?.[0]) {
        return null;
    }
    const source = sourceRes.Results[0];
    return {
        GraphID: source.GraphID ?? null,
        Configuration: source.Configuration ?? null,
    };
}

async function loadAttributeEntity(
    itemID: string,
    attrName: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<MJContentItemAttributeEntity | null> {
    const res = await RunView.FromMetadataProvider(provider).RunView<MJContentItemAttributeEntity>(
        {
            EntityName: 'MJ: Content Item Attributes',
            ExtraFilter: WhereEqual({ ContentItemID: itemID, Name: attrName }),
            ResultType: 'entity_object',
            MaxRows: 1,
        },
        contextUser,
    );
    if (!res.Success) {
        const message = `GraphStageItemState lookup '${attrName}' failed for ContentItem '${itemID}': ${res.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }
    return Array.isArray(res.Results) && res.Results.length > 0 ? res.Results[0] : null;
}

/**
 * Upserts a `MJ: Content Item Attributes` row strictly in place when it already exists (Finding 147):
 * uses `EntitySaveOptions.IgnoreDirtyState = true` to refresh `__mj_UpdatedAt` without delete-then-create.
 */
async function upsertAttribute(
    itemID: string,
    attrName: string,
    value: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
    refreshTimestampIfUnchanged: boolean,
): Promise<void> {
    const existing = await loadAttributeEntity(itemID, attrName, provider, contextUser);
    if (existing) {
        if (existing.Value === value && !refreshTimestampIfUnchanged) {
            return;
        }
        if (existing.Value === value) {
            const saveOptions = new EntitySaveOptions();
            saveOptions.IgnoreDirtyState = true;
            if (!(await existing.Save(saveOptions))) {
                const message = `GraphStageItemState failed to refresh '${attrName}' in place for ContentItem '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                LogError(message);
                throw new Error(message);
            }
            return;
        }
        existing.Value = value;
        if (!(await existing.Save())) {
            const message = `GraphStageItemState failed to save '${attrName}' for ContentItem '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(message);
            throw new Error(message);
        }
        return;
    }
    const created = await provider.GetEntityObject<MJContentItemAttributeEntity>('MJ: Content Item Attributes', contextUser);
    created.NewRecord();
    created.ContentItemID = itemID;
    created.Name = attrName;
    created.Value = value;
    if (!(await created.Save())) {
        const message = `GraphStageItemState failed to create '${attrName}' for ContentItem '${itemID}': ${created.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(message);
        throw new Error(message);
    }
}

async function deleteAttribute(
    itemID: string,
    attrName: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    const existing = await loadAttributeEntity(itemID, attrName, provider, contextUser);
    if (!existing) return;
    if (!(await existing.Delete())) {
        const message = `GraphStageItemState failed to delete '${attrName}' for ContentItem '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(message);
        throw new Error(message);
    }
}

/** Narrow store surface needed by {@link PersistGraphItemOutcome}. */
export interface GraphItemStateStore {
    SaveGraphItemComplete?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    SaveGraphItemRetry?(contentItemID: string, nextRetryCount: number, contextUser: UserInfo, provider: IMetadataProvider): Promise<number>;
    SaveGraphItemFatal?(contentItemID: string, contextUser: UserInfo, provider: IMetadataProvider, reason?: string | null, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    SaveGraphItemSkipped?(contentItemID: string, reason: string | null | undefined, contextUser: UserInfo, provider: IMetadataProvider, sourceSnapshot?: GraphSourceConfigSnapshot | null): Promise<void>;
    SaveFatalSectionHashes?(contentItemID: string, fatalHashes: ReadonlyMap<string, string>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
    SaveSkippedSectionHashes?(contentItemID: string, skippedHashes: ReadonlyMap<string, string>, contextUser: UserInfo, provider: IMetadataProvider): Promise<void>;
}

/** Parameters for persisting `GraphStage`'s isolated item state (Findings 116, 139, 140, 147, 154). */
export interface PersistItemOutcomeParams {
    readonly Record: WorkingRecord;
    readonly Store: GraphItemStateStore | null;
    readonly Context: StageContext;
    readonly ItemState: GraphItemState;
    readonly NewFatalSectionHashes: ReadonlyMap<string, string>;
    readonly NewSkippedSectionHashes?: ReadonlyMap<string, string>;
    readonly Outcome: StageOutcome | null;
    readonly FirstError: Error | null;
    readonly HasRemainingWork: boolean;
    readonly SourceSnapshot?: GraphSourceConfigSnapshot | null;
    /** True when the run stopped cleanly at the per-source cost cap with no section failure (Finding 154). */
    readonly StoppedAtCostCap?: boolean;
    /**
     * True ONLY when this item stopped cleanly before attempting any extraction OR triggering an
     * unknown-cost embedding backfill of its own (e.g., source cost cap or unknown cost carried over
     * from an earlier item) with zero section failures (Finding 163). Preserves `RetryCount` unchanged
     * and never goes `Fatal`.
     */
    readonly StoppedBeforeExtraction?: boolean;
    /** True when this run completed at least one new section or persisted at least one concept (Finding 154). */
    readonly MadeProgress?: boolean;
}

/** Result of {@link PersistGraphItemOutcome}, indicating whether bounded retries forced a transition to `Fatal`. */
export interface PersistItemOutcomeResult {
    readonly TransitionedToFatal: boolean;
    readonly FatalReason?: string;
}

/** True when an error thrown by an extractor is a non-transient fatal model error (not transient). */
export function IsFatalModelExtractionError(err: unknown): boolean {
    return err instanceof GraphModelExtractionError && !(err instanceof TransientGraphModelExtractionError);
}

/**
 * Persists `GraphFatal:<sectionKey>`, `GraphSkipped:<sectionKey>`, and `GraphOverlay:State` /
 * `RetryCount` / `RetryNotBefore` / `RetryDelaySeconds` / `FatalReason` / `SkipReason` attributes on
 * `MJ: Content Item Attributes` without touching `ContentItem.RetryCount` or `ContentItem.RetryAfter`.
 *
 * Finding 154 retry rules:
 *   - Only genuine failures with zero forward progress increment `RetryCount`.
 *   - A run that extracted at least one new section (`MadeProgress === true`) resets `RetryCount` to `0`
 *     and never transitions to `Fatal`.
 *   - A clean stop at the cost cap (`StoppedAtCostCap === true` with no thrown error) preserves
 *     `RetryCount` unchanged (or resets to `0` on progress) and never transitions to `Fatal`.
 *   - Genuine failure transitions to `Fatal` when `nextRetryCount > maxRetries` (so `maxRetries = 5`
 *     allows 5 retries before transitioning to `Fatal`, not 4).
 */
export async function PersistGraphItemOutcome(params: PersistItemOutcomeParams): Promise<PersistItemOutcomeResult> {
    const { Record: record, Store: store, Context: context, ItemState: itemState } = params;
    const recordID = record.Identity.RecordID;
    if (context.IsTest || !store || !recordID) {
        return { TransitionedToFatal: false };
    }

    if (params.NewFatalSectionHashes.size > 0 && store.SaveFatalSectionHashes) {
        await store.SaveFatalSectionHashes(recordID, params.NewFatalSectionHashes, context.ContextUser, context.Provider);
    }
    if (params.NewSkippedSectionHashes && params.NewSkippedSectionHashes.size > 0) {
        if (store.SaveSkippedSectionHashes) {
            await store.SaveSkippedSectionHashes(recordID, params.NewSkippedSectionHashes, context.ContextUser, context.Provider);
        } else if (store.SaveGraphItemComplete && 'RunView' in context.Provider) {
            await SaveSkippedSectionHashes(recordID, params.NewSkippedSectionHashes, context.Provider, context.ContextUser);
        }
    }

    const recordRetryOrExhausted = async (detail: string, isFailure: boolean): Promise<PersistItemOutcomeResult> => {
        if (context.Signal.aborted) {
            return { TransitionedToFatal: false };
        }
        // Finding 154: forward progress resets RetryCount and never counts toward max retries.
        if (params.MadeProgress) {
            if (store.SaveGraphItemRetry) {
                await store.SaveGraphItemRetry(recordID, 0, context.ContextUser, context.Provider);
            }
            return { TransitionedToFatal: false };
        }
        // Finding 154 & 163: clean cost-cap stop OR stopping before this item attempted any extraction
        // (including CostUnknown carried over from an earlier item/backfill) preserves RetryCount unchanged and never goes Fatal.
        if (!isFailure && (params.StoppedAtCostCap || params.StoppedBeforeExtraction)) {
            if (store.SaveGraphItemRetry) {
                await store.SaveGraphItemRetry(recordID, itemState.RetryCount, context.ContextUser, context.Provider);
            }
            return { TransitionedToFatal: false };
        }
        const nextRetryCount = itemState.RetryCount + 1;
        const maxRetries = await ResolveGraphMaxRetries(
            context.ContextUser,
            context.Provider,
            context.Configuration['GraphMaxRetries'],
        );
        // Finding 154: allow full `maxRetries` retries (e.g. 5 retries when maxRetries = 5) before Fatal.
        if (nextRetryCount > maxRetries) {
            const fatalReason = `Max retries (${maxRetries}) exceeded: ${detail}`;
            context.Log.Error(`GraphStage: item '${recordID}' reached max retries (${maxRetries}); marking Fatal: ${detail}`);
            context.ReportProgress(fatalReason);
            if (store.SaveGraphItemFatal) {
                await store.SaveGraphItemFatal(recordID, context.ContextUser, context.Provider, fatalReason, params.SourceSnapshot);
            }
            return { TransitionedToFatal: true, FatalReason: fatalReason };
        }
        if (store.SaveGraphItemRetry) {
            await store.SaveGraphItemRetry(recordID, nextRetryCount, context.ContextUser, context.Provider);
        }
        return { TransitionedToFatal: false };
    };

    if (params.FirstError) {
        if (context.Signal.aborted) {
            return { TransitionedToFatal: false };
        }
        if (params.FirstError instanceof TransientStageError || params.HasRemainingWork) {
            return recordRetryOrExhausted(params.FirstError.message, true);
        }
        if (store.SaveGraphItemFatal) {
            await store.SaveGraphItemFatal(recordID, context.ContextUser, context.Provider, params.FirstError.message, params.SourceSnapshot);
        }
        return { TransitionedToFatal: false };
    }

    const outcome = params.Outcome;
    if (!outcome) {
        return { TransitionedToFatal: false };
    }
    if (outcome.Status === 'Complete' && store.SaveGraphItemComplete) {
        await store.SaveGraphItemComplete(recordID, context.ContextUser, context.Provider, params.SourceSnapshot);
    } else if (outcome.Status === 'Retry') {
        const isNonFailureStop = Boolean(params.StoppedAtCostCap || params.StoppedBeforeExtraction);
        return recordRetryOrExhausted(outcome.Message ?? 'GraphStage requested retry', !isNonFailureStop);
    } else if (outcome.Status === 'Failed' && !context.Signal.aborted && store.SaveGraphItemFatal) {
        await store.SaveGraphItemFatal(recordID, context.ContextUser, context.Provider, outcome.Message ?? null, params.SourceSnapshot);
    } else if (outcome.Status === 'Skipped') {
        if (store.SaveGraphItemSkipped) {
            await store.SaveGraphItemSkipped(recordID, outcome.Message ?? null, context.ContextUser, context.Provider, params.SourceSnapshot);
        } else if (store.SaveGraphItemComplete && 'RunView' in context.Provider) {
            await SaveGraphItemSkipped(recordID, outcome.Message ?? null, context.Provider, context.ContextUser, params.SourceSnapshot);
        }
    }
    return { TransitionedToFatal: false };
}

function formatUpdatedAt(value: Date | string | null | undefined): string {
    return value instanceof Date ? value.toISOString() : String(value ?? '');
}

function snapshotDriverFileCapabilities(driverClasses: Iterable<string>) {
    return [...new Set([...driverClasses].map((dc) => dc.trim()).filter((dc) => dc.length > 0))].sort().map((driverClass) => {
        const snap = AIPromptRunner.InspectDriverFileCapabilities(driverClass);
        return {
            driverClass, driverResolved: snap.DriverResolved, supportsFiles: snap.SupportsFiles,
            supportedMimeTypes: [...snap.SupportedMimeTypes].map((m) => m.trim().toLowerCase()).sort(),
            maxFileSize: snap.MaxFileSize, maxFilesPerRequest: snap.MaxFilesPerRequest, hasFileAPI: snap.HasFileAPI,
        };
    });
}

function buildModelSelectionSnapshot(
    prompt: { AIModelTypeID?: string | null; SelectionStrategy?: string | null },
    referencedModelIDs: UUIDSet,
    models: readonly Pick<MJAIModelEntity, 'ID' | 'AIModelTypeID' | 'DriverClass' | 'IsActive' | 'PowerRank' | '__mj_UpdatedAt'>[],
    vendors: readonly Pick<MJAIModelVendorEntity, 'ID' | 'ModelID' | 'VendorID' | 'TypeID' | 'DriverClass' | 'Priority' | 'Status' | '__mj_UpdatedAt'>[],
) {
    const isSpecificWithBindings =
        referencedModelIDs.Size > 0 && (prompt.SelectionStrategy ?? '').trim().toLowerCase() === 'specific';
    const candidateModels = models
        .filter((m) =>
            m.IsActive !== false &&
            (isSpecificWithBindings
                ? referencedModelIDs.Has(m.ID)
                : referencedModelIDs.Has(m.ID) || !prompt.AIModelTypeID || UUIDsEqual(m.AIModelTypeID, prompt.AIModelTypeID)),
        )
        .map((m) => ({ id: m.ID.toLowerCase(), aiModelTypeID: m.AIModelTypeID?.toLowerCase() ?? null, driverClass: m.DriverClass ?? null, powerRank: m.PowerRank ?? null, updatedAt: formatUpdatedAt(m.__mj_UpdatedAt) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const candidateModelIDs = new UUIDSet([...referencedModelIDs, ...candidateModels.map((m) => m.id)]);
    const candidateModelVendors = vendors
        .filter((mv) => mv.Status === 'Active' && candidateModelIDs.Has(mv.ModelID))
        .map((mv) => ({ id: mv.ID.toLowerCase(), modelID: mv.ModelID.toLowerCase(), vendorID: mv.VendorID?.toLowerCase() ?? null, typeID: mv.TypeID?.toLowerCase() ?? null, driverClass: mv.DriverClass ?? null, priority: mv.Priority ?? null, updatedAt: formatUpdatedAt(mv.__mj_UpdatedAt) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const driverCapabilities = snapshotDriverFileCapabilities([
        ...candidateModels.map((m) => m.driverClass ?? ''),
        ...candidateModelVendors.map((mv) => mv.driverClass ?? ''),
    ]);
    return { candidateModels, candidateModelVendors, driverCapabilities };
}

function augmentFallbackWithEngineModelSelection(baseFallback: string, promptName: string, aiConfigurationID: string | null): string {
    const engine = AIEngine.Instance;
    if (!engine.Loaded) return baseFallback;
    const target = promptName.trim().toLowerCase();
    const prompt = engine.Prompts.find((p) => p.Name.trim().toLowerCase() === target);
    if (!prompt) return baseFallback;
    const promptModels = (
        engine.PromptModelsByPromptID?.get(NormalizeUUID(prompt.ID)) ??
        engine.PromptModels?.filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID)) ??
        []
    ).filter((pm) => pm.Status === 'Active' || pm.Status === 'Preview');
    const selection = buildModelSelectionSnapshot(prompt, new UUIDSet(promptModels.map((pm) => pm.ModelID)), engine.Models ?? [], engine.ModelVendors ?? []);
    const digest = createHash('sha256')
        .update(JSON.stringify({ baseFallback, aiConfigurationID: aiConfigurationID?.toLowerCase() ?? null, selectionStrategy: prompt.SelectionStrategy ?? null, aiModelTypeID: prompt.AIModelTypeID?.toLowerCase() ?? null, status: prompt.Status ?? null, promptUpdatedAt: formatUpdatedAt(prompt.__mj_UpdatedAt), ...selection }), 'utf8')
        .digest('hex');
    return `${baseFallback}|sel:${digest}`;
}

type ActiveAIModelRow = Pick<MJAIModelEntity, 'ID' | 'AIModelTypeID' | 'DriverClass' | 'IsActive' | 'PowerRank' | '__mj_UpdatedAt'>;
type ActiveAIModelVendorRow = Pick<MJAIModelVendorEntity, 'ID' | 'ModelID' | 'VendorID' | 'TypeID' | 'DriverClass' | 'Priority' | 'Status' | '__mj_UpdatedAt'>;

interface ActiveModelCatalogSnapshot {
    readonly Models: readonly ActiveAIModelRow[];
    readonly Vendors: readonly ActiveAIModelVendorRow[];
}

interface RunFingerprintCache {
    ModelsAndVendorsPromise: Promise<ActiveModelCatalogSnapshot> | null;
    readonly FingerprintByKey: Map<string, Promise<string>>;
}

/**
 * Per-run fingerprint & active model/vendor catalog cache keyed by {@link ResolvePipelineRunScope}
 * (the `PipelineProcessor` run token shared across every record in one run) and `context.Provider`
 * (Finding 137). Automatically garbage-collected when the pipeline run ends.
 */
const runFingerprintCacheByScope = new WeakMap<object, WeakMap<IMetadataProvider, RunFingerprintCache>>();

function getOrCreateRunFingerprintCache(context: StageContext): RunFingerprintCache | null {
    const scopeKey = ResolvePipelineRunScope(
        context.Signal,
        context.Configuration && typeof context.Configuration === 'object' ? context.Configuration : null,
    );
    if (!scopeKey || !context.Provider) return null;
    let byProvider = runFingerprintCacheByScope.get(scopeKey);
    if (!byProvider) {
        byProvider = new WeakMap<IMetadataProvider, RunFingerprintCache>();
        runFingerprintCacheByScope.set(scopeKey, byProvider);
    }
    let entry = byProvider.get(context.Provider);
    if (!entry) {
        entry = { ModelsAndVendorsPromise: null, FingerprintByKey: new Map<string, Promise<string>>() };
        byProvider.set(context.Provider, entry);
    }
    return entry;
}

async function loadActiveModelsAndVendorsForRun(
    rv: RunView,
    context: StageContext,
    promptLabel: string,
    runCache: RunFingerprintCache | null,
): Promise<ActiveModelCatalogSnapshot> {
    if (runCache?.ModelsAndVendorsPromise) {
        return runCache.ModelsAndVendorsPromise;
    }
    const loadPromise = (async (): Promise<ActiveModelCatalogSnapshot> => {
        const [aiModelsRes, aiModelVendorsRes] = await Promise.all([
            rv.RunView<ActiveAIModelRow>(
                { EntityName: 'MJ: AI Models', Fields: ['ID', 'AIModelTypeID', 'DriverClass', 'IsActive', 'PowerRank', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ IsActive: 1 }), ResultType: 'simple', IgnoreMaxRows: true },
                context.ContextUser,
            ),
            rv.RunView<ActiveAIModelVendorRow>(
                { EntityName: 'MJ: AI Model Vendors', Fields: ['ID', 'ModelID', 'VendorID', 'TypeID', 'DriverClass', 'Priority', 'Status', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ Status: 'Active' }), ResultType: 'simple', IgnoreMaxRows: true },
                context.ContextUser,
            ),
        ]);
        if (!aiModelsRes.Success) {
            const message = `GraphStage could not read MJ: AI Models for prompt '${promptLabel}': ${aiModelsRes.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        if (!aiModelVendorsRes.Success) {
            const message = `GraphStage could not read MJ: AI Model Vendors for prompt '${promptLabel}': ${aiModelVendorsRes.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
        return { Models: aiModelsRes.Results ?? [], Vendors: aiModelVendorsRes.Results ?? [] };
    })();
    if (runCache) {
        runCache.ModelsAndVendorsPromise = loadPromise.catch((err: unknown) => {
            if (runCache.ModelsAndVendorsPromise === loadPromise) runCache.ModelsAndVendorsPromise = null;
            throw err;
        });
        return runCache.ModelsAndVendorsPromise;
    }
    return loadPromise;
}

/**
 * Resolves a live fingerprint for the extraction prompt covering ALL model-selection inputs directly
 * from `context.Provider` via `RunView` (Findings 127, 137): `MJ: AI Prompts` (`SelectionStrategy`,
 * `AIModelTypeID`, `Status`, `__mj_UpdatedAt`), active `MJ: Template Contents`, `MJ: AI Prompt Models`,
 * `MJ: AI Configurations`, active `MJ: AI Models` & `MJ: AI Model Vendors`, and active driver
 * `FileInputCapabilities` (`AIPromptRunner.InspectDriverFileCapabilities`).
 *
 * Cached once per pipeline run (keyed by `context.Signal` / `context.Configuration` + `context.Provider`)
 * so active models/vendors and resolved fingerprints are loaded once per run rather than once per item.
 */
export async function ResolveLiveExtractionPromptFingerprint(
    baseFingerprint: string,
    promptName: string,
    aiConfigurationID: string | null,
    context: StageContext,
    fallbackAugment: (base: string, name: string, cfgId: string | null) => string,
): Promise<string> {
    const trimmedName = promptName.trim();
    if (!trimmedName || !context.Provider || !('RunView' in context.Provider) || typeof context.Provider.RunView !== 'function') {
        return augmentFallbackWithEngineModelSelection(fallbackAugment(baseFingerprint, promptName, aiConfigurationID), promptName, aiConfigurationID);
    }
    const runCache = getOrCreateRunFingerprintCache(context);
    const cacheKey = `${trimmedName.toLowerCase()}::${aiConfigurationID ? aiConfigurationID.trim().toLowerCase() : ''}`;
    const existing = runCache?.FingerprintByKey.get(cacheKey);
    if (existing) {
        return existing;
    }

    const resolvePromise = resolveLiveExtractionPromptFingerprintUncached(
        baseFingerprint, trimmedName, promptName, aiConfigurationID, context, fallbackAugment, runCache,
    );
    if (runCache) {
        const guarded = resolvePromise.catch((err: unknown) => {
            if (runCache.FingerprintByKey.get(cacheKey) === guarded) runCache.FingerprintByKey.delete(cacheKey);
            throw err;
        });
        runCache.FingerprintByKey.set(cacheKey, guarded);
        return guarded;
    }
    return resolvePromise;
}

async function resolveLiveExtractionPromptFingerprintUncached(
    baseFingerprint: string,
    trimmedName: string,
    promptName: string,
    aiConfigurationID: string | null,
    context: StageContext,
    fallbackAugment: (base: string, name: string, cfgId: string | null) => string,
    runCache: RunFingerprintCache | null,
): Promise<string> {
    const rv = RunView.FromMetadataProvider(context.Provider);
    const promptRes = await rv.RunView<
        Pick<MJAIPromptEntity, 'ID' | 'Name' | 'TemplateID' | 'SelectionStrategy' | 'AIModelTypeID' | 'Status' | '__mj_UpdatedAt'>
    >({ EntityName: 'MJ: AI Prompts', Fields: ['ID', 'Name', 'TemplateID', 'SelectionStrategy', 'AIModelTypeID', 'Status', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ Name: trimmedName }), ResultType: 'simple', MaxRows: 1 }, context.ContextUser);
    if (!promptRes.Success) {
        const message = `GraphStage could not read MJ: AI Prompts '${trimmedName}' for section fingerprint: ${promptRes.ErrorMessage}`;
        LogError(message);
        throw new Error(message);
    }
    const prompt = promptRes.Results?.[0];
    if (!prompt) {
        return augmentFallbackWithEngineModelSelection(fallbackAugment(baseFingerprint, promptName, aiConfigurationID), promptName, aiConfigurationID);
    }

    const [templateRes, modelRes, configRes, activeCatalog] = await Promise.all([
        prompt.TemplateID
            ? rv.RunView<Pick<MJTemplateContentEntity, 'ID' | 'TemplateText' | 'Priority' | 'IsActive' | '__mj_UpdatedAt'>>(
                  { EntityName: 'MJ: Template Contents', Fields: ['ID', 'TemplateText', 'Priority', 'IsActive', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ TemplateID: prompt.TemplateID }), ResultType: 'simple', IgnoreMaxRows: true },
                  context.ContextUser,
              )
            : Promise.resolve(null),
        rv.RunView<Pick<MJAIPromptModelEntity, 'ID' | 'PromptID' | 'ModelID' | 'VendorID' | 'ConfigurationID' | 'Priority' | 'Status' | 'EffortLevel' | '__mj_UpdatedAt'>>(
            { EntityName: 'MJ: AI Prompt Models', Fields: ['ID', 'PromptID', 'ModelID', 'VendorID', 'ConfigurationID', 'Priority', 'Status', 'EffortLevel', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ PromptID: prompt.ID }), ResultType: 'simple', IgnoreMaxRows: true },
            context.ContextUser,
        ),
        aiConfigurationID
            ? rv.RunView<Pick<MJAIConfigurationEntity, 'ID' | '__mj_UpdatedAt'>>(
                  { EntityName: 'MJ: AI Configurations', Fields: ['ID', '__mj_UpdatedAt'], ExtraFilter: WhereEqual({ ID: aiConfigurationID }), ResultType: 'simple', MaxRows: 1 },
                  context.ContextUser,
              )
            : Promise.resolve(null),
        loadActiveModelsAndVendorsForRun(rv, context, trimmedName, runCache),
    ]);

    for (const [label, res] of [
        [`MJ: Template Contents for prompt '${trimmedName}'`, templateRes],
        [`MJ: AI Prompt Models for prompt '${trimmedName}'`, modelRes],
        [`MJ: AI Configurations '${aiConfigurationID}'`, configRes],
    ] as const) {
        if (res && !res.Success) {
            const message = `GraphStage could not read ${label}: ${res.ErrorMessage}`;
            LogError(message);
            throw new Error(message);
        }
    }

    const templateRows = (templateRes?.Results ?? [])
        .filter((t) => t.IsActive)
        .map((t) => ({ id: t.ID.toLowerCase(), priority: t.Priority, text: t.TemplateText ?? '', updatedAt: formatUpdatedAt(t.__mj_UpdatedAt) }))
        .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const allModels = modelRes.Results ?? [];
    const tierModels = aiConfigurationID ? allModels.filter((pm) => pm.ConfigurationID == null || UUIDsEqual(pm.ConfigurationID, aiConfigurationID)) : allModels;
    const modelRows = (tierModels.length > 0 ? tierModels : allModels)
        .map((pm) => ({
            id: pm.ID.toLowerCase(), modelID: pm.ModelID.toLowerCase(), vendorID: pm.VendorID?.toLowerCase() ?? null,
            configurationID: pm.ConfigurationID?.toLowerCase() ?? null, priority: pm.Priority, status: pm.Status,
            effortLevel: pm.EffortLevel ?? null, updatedAt: formatUpdatedAt(pm.__mj_UpdatedAt),
        }))
        .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

    const selection = buildModelSelectionSnapshot(prompt, new UUIDSet(modelRows.map((pm) => pm.modelID)), activeCatalog.Models, activeCatalog.Vendors);
    const configRow = configRes?.Results?.[0];
    const digest = createHash('sha256')
        .update(JSON.stringify({
            promptID: prompt.ID.toLowerCase(), selectionStrategy: prompt.SelectionStrategy ?? null,
            aiModelTypeID: prompt.AIModelTypeID?.toLowerCase() ?? null, promptStatus: prompt.Status ?? null,
            promptUpdatedAt: formatUpdatedAt(prompt.__mj_UpdatedAt), templateRows,
            aiConfigurationID: aiConfigurationID?.toLowerCase() ?? null,
            configUpdatedAt: configRow ? formatUpdatedAt(configRow.__mj_UpdatedAt) : null, modelRows, ...selection,
        }), 'utf8')
        .digest('hex');
    return `prompt-live:${prompt.ID.toLowerCase()}:${digest}`;
}
