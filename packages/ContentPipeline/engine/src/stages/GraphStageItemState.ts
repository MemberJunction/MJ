/**
 * @fileoverview Isolated per-item state for {@link GraphStage}, persisted in
 * `MJ: Content Item Attributes` without schema changes (Finding 116).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { MJContentItemAttributeEntity } from '@memberjunction/core-entities';
import { WhereEqual } from '../Filters.js';

/** Attribute storing `GraphStage`'s own item state (`'Complete' | 'Retry' | 'Fatal'`). */
export const GRAPH_STATE_ATTRIBUTE = 'GraphOverlay:State';
/** Attribute storing `GraphStage`'s own consecutive retry attempt count. */
export const GRAPH_RETRY_COUNT_ATTRIBUTE = 'GraphOverlay:RetryCount';
/** Attribute storing `GraphStage`'s own retry backoff delay in seconds (deleted on Complete/Fatal). */
export const GRAPH_RETRY_DELAY_ATTRIBUTE = 'GraphOverlay:RetryDelaySeconds';
/** Attribute prefix storing the content/config hash of a section that hit a non-transient fatal model error. */
export const GRAPH_FATAL_SECTION_PREFIX = 'GraphFatal:';

const GRAPH_RETRY_BASE_SECONDS = 60; // First GraphStage retry waits 60s
const GRAPH_RETRY_MAX_SECONDS = 3600; // Exponential backoff capped at 1h
const MAX_ATTRIBUTE_NAME_LENGTH = 100; // Matches MJ: Content Item Attributes.Name nvarchar(100)

/** Persisted per-item lifecycle state owned exclusively by `GraphStage`. */
export type GraphItemStateValue = 'Complete' | 'Retry' | 'Fatal';

/** Loaded per-item GraphStage state from `MJ: Content Item Attributes`. */
export interface GraphItemState {
    readonly State: GraphItemStateValue | null;
    readonly RetryCount: number;
    /** Map from section key (suffix after `GraphFatal:`) to the fatal section's content/config hash. */
    readonly FatalHashes: ReadonlyMap<string, string>;
}

/** Exponential retry backoff in whole seconds: `min(3600, 60 * 2^(retryCount - 1))`. */
export function ComputeGraphRetryDelaySeconds(retryCount: number): number {
    const attempt = Math.max(1, Math.floor(retryCount));
    return Math.min(GRAPH_RETRY_MAX_SECONDS, GRAPH_RETRY_BASE_SECONDS * Math.pow(2, Math.min(20, attempt - 1)));
}

/** Builds `GraphFatal:<sectionKey>` within the 100-character `ContentItemAttribute.Name` limit. */
export function BuildFatalSectionAttributeName(sectionKey: string): string {
    const raw = `${GRAPH_FATAL_SECTION_PREFIX}${sectionKey}`;
    if (raw.length <= MAX_ATTRIBUTE_NAME_LENGTH) {
        return raw;
    }
    const digest = createHash('sha256').update(sectionKey, 'utf8').digest('hex').slice(0, 32);
    return `${GRAPH_FATAL_SECTION_PREFIX}sha256:${digest}`;
}

/** Normalizes a `sectionID` to the key stored in `GraphItemState.FatalHashes`. */
export function NormalizeFatalSectionKey(sectionID: string): string {
    return BuildFatalSectionAttributeName(sectionID).slice(GRAPH_FATAL_SECTION_PREFIX.length);
}

/** Loads `GraphStage`'s per-item state from `MJ: Content Item Attributes`. Throws on read failure. */
export async function LoadGraphItemState(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<GraphItemState> {
    if (!itemID) {
        return { State: null, RetryCount: 0, FatalHashes: new Map<string, string>() };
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
    const fatalHashes = new Map<string, string>();
    for (const row of res.Results ?? []) {
        if (row.Name === GRAPH_STATE_ATTRIBUTE && (row.Value === 'Complete' || row.Value === 'Retry' || row.Value === 'Fatal')) {
            state = row.Value;
        } else if (row.Name === GRAPH_RETRY_COUNT_ATTRIBUTE) {
            const parsed = Number.parseInt(row.Value, 10);
            if (Number.isFinite(parsed) && parsed > 0) retryCount = parsed;
        } else if (row.Name.startsWith(GRAPH_FATAL_SECTION_PREFIX) && row.Value.trim().length > 0) {
            fatalHashes.set(row.Name.slice(GRAPH_FATAL_SECTION_PREFIX.length), row.Value.trim());
        }
    }
    return { State: state, RetryCount: retryCount, FatalHashes: fatalHashes };
}

/** Marks `GraphOverlay:State = 'Complete'` and deletes any lingering Graph retry attributes. */
export async function SaveGraphItemComplete(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID) return;
    // Refresh timestamp even when already 'Complete' so re-runs after an item/source/prompt/config
    // edit advance GraphOverlay:State.__mj_UpdatedAt past the edit timestamp (Finding 127).
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Complete', provider, contextUser, true);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
}

/** Marks `GraphOverlay:State = 'Retry'`, saves `RetryCount`, and refreshes `RetryDelaySeconds`. */
export async function SaveGraphItemRetry(
    itemID: string,
    nextRetryCount: number,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<number> {
    const attempt = Math.max(1, Math.floor(nextRetryCount));
    const delaySeconds = ComputeGraphRetryDelaySeconds(attempt);
    if (!itemID) return delaySeconds;
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Retry', provider, contextUser, false);
    await upsertAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, String(attempt), provider, contextUser, false);
    // Refresh row timestamp even at the 3600s cap so DATEADD(second, Value, __mj_UpdatedAt) starts now.
    await upsertAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, String(delaySeconds), provider, contextUser, true);
    return delaySeconds;
}

/** Marks `GraphOverlay:State = 'Fatal'` and deletes any lingering Graph retry attributes. */
export async function SaveGraphItemFatal(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID) return;
    // Refresh timestamp even when already 'Fatal' so re-runs after a config/item edit advance
    // GraphOverlay:State.__mj_UpdatedAt past the edit timestamp (Finding 127).
    await upsertAttribute(itemID, GRAPH_STATE_ATTRIBUTE, 'Fatal', provider, contextUser, true);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
}

/** Deletes `GraphOverlay:State`, `GraphOverlay:RetryCount`, and `GraphOverlay:RetryDelaySeconds`. */
export async function ClearGraphItemState(
    itemID: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<void> {
    if (!itemID) return;
    await deleteAttribute(itemID, GRAPH_STATE_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_COUNT_ATTRIBUTE, provider, contextUser);
    await deleteAttribute(itemID, GRAPH_RETRY_DELAY_ATTRIBUTE, provider, contextUser);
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
        if (existing.Value === value && !refreshTimestampIfUnchanged) return;
        if (existing.Value === value) {
            if (!(await existing.Delete())) {
                const message = `GraphStageItemState failed to refresh '${attrName}' for ContentItem '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                LogError(message);
                throw new Error(message);
            }
        } else {
            existing.Value = value;
            if (!(await existing.Save())) {
                const message = `GraphStageItemState failed to save '${attrName}' for ContentItem '${itemID}': ${existing.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                LogError(message);
                throw new Error(message);
            }
            return;
        }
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
