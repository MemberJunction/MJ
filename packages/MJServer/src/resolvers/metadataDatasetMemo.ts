import { BaseSingleton } from '@memberjunction/global';
import type { DatabaseProviderBase, DatasetItemResultType, DatasetResultType, UserInfo } from '@memberjunction/core';

/** Dataset name served through the process-wide memo when unfiltered. */
export const METADATA_DATASET_NAME = 'MJ_Metadata';

/**
 * Collections `ProviderBase.PostProcessEntityMetadata` and `GetAllMetadata` attach to rows on 6.2,
 * by dataset item code. Left out of the serialized `MJ_Metadata` payload because the same rows
 * travel in their own dataset items and the client rebuilds these collections from them.
 */
export const METADATA_DERIVED_COLLECTIONS: Readonly<Record<string, readonly string[]>> = {
    Entities: ['EntityFields', 'EntityPermissions', 'EntityRelationships', 'EntitySettings', 'EntityOrganicKeys', 'EntityAlternateBaseViews'],
    EntityFields: ['EntityFieldValues', 'EntityFieldPermissions'],
    Applications: ['ApplicationEntities', 'ApplicationSettings'],
    EntityOrganicKeys: ['EntityOrganicKeyRelatedEntities'],
};

/** Wire shape returned by `DatasetResolverExtended.GetDatasetByName`. */
export interface MetadataDatasetResponse {
    DatasetID: string;
    DatasetName: string;
    Success: boolean;
    Status: string;
    LatestUpdateDate: Date;
    Results: string;
}

interface MemoEntry {
    signature: string;
    checkedAt: number;
    value: MetadataDatasetResponse;
}

type LoadOutcome =
    | { kind: 'shared'; value: MetadataDatasetResponse }
    | { kind: 'per-caller'; dataset: DatasetResultType };

function stripKeys(row: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    if (row == null || typeof row !== 'object') {
        return row;
    }
    const copy: Record<string, unknown> = { ...row };
    for (const key of keys) {
        delete copy[key];
    }
    return copy;
}

/**
 * Returns `item` with its derived collections omitted from every row, or `item` itself when its
 * code has none or no row carries any derived key. Never mutates `item` or its rows.
 */
export function WithoutDerivedCollections(item: DatasetItemResultType): DatasetItemResultType {
    const derived = Object.hasOwn(METADATA_DERIVED_COLLECTIONS, item.Code)
        ? METADATA_DERIVED_COLLECTIONS[item.Code]
        : undefined;
    if (!derived || !item.Results?.some((row: Record<string, unknown>) => row != null && typeof row === 'object' && derived.some((key) => key in row))) {
        return item;
    }
    return {
        ...item,
        Results: item.Results.map((row: Record<string, unknown>) => stripKeys(row, derived)),
    };
}

/**
 * Keeps one serialized copy of the unfiltered `MJ_Metadata` dataset per process, revalidating
 * against `GetDatasetStatusByName` after {@link RecheckMs}. Concurrent callers share the provider
 * read; when any item has an encrypted field, each caller runs its own `build` (`ProtectEncryptedFields`)
 * and nothing is memoized.
 */
export class MetadataDatasetMemo extends BaseSingleton<MetadataDatasetMemo> {
    /** How long a served copy is trusted before the dataset status (one SQL batch) is read again. */
    public static RecheckMs: number = 5000; // 5000: matches the server cache's verification interval

    private memo: MemoEntry | null = null;
    private inFlight: Promise<LoadOutcome> | null = null;
    private generation = 0;

    protected constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): MetadataDatasetMemo {
        return super.getInstance<MetadataDatasetMemo>();
    }

    /**
     * Serves `MJ_Metadata` from the memo within {@link RecheckMs}, revalidating on status change.
     * Callers provide `build` so per-caller field protection runs under the caller's own `user`
     * whenever any item's entity declares encrypted fields.
     */
    public async Serve(
        md: DatabaseProviderBase,
        user: UserInfo,
        build: (items: DatasetItemResultType[]) => Promise<DatasetItemResultType[]>,
    ): Promise<MetadataDatasetResponse> {
        const memo = this.memo;
        if (memo && Date.now() - memo.checkedAt <= MetadataDatasetMemo.RecheckMs) {
            return memo.value;
        }

        const outcome = await this.getOrStartLoad(md, user, build);
        if (outcome.kind === 'per-caller') {
            const items = (await build(outcome.dataset.Results)).map(WithoutDerivedCollections);
            return this.toResponse(outcome.dataset, items);
        }
        return outcome.value;
    }

    /** Clears the memoized dataset and detaches any in-flight load reference. */
    public Clear(): void {
        this.generation += 1;
        this.memo = null;
        this.inFlight = null;
    }

    private getOrStartLoad(
        md: DatabaseProviderBase,
        user: UserInfo,
        build: (items: DatasetItemResultType[]) => Promise<DatasetItemResultType[]>,
    ): Promise<LoadOutcome> {
        if (!this.inFlight) {
            const generationAtStart = this.generation;
            const load = this.loadFromProvider(md, user, build, generationAtStart).finally(() => {
                if (this.inFlight === load) {
                    this.inFlight = null;
                }
            });
            this.inFlight = load;
        }
        return this.inFlight;
    }

    private async loadFromProvider(
        md: DatabaseProviderBase,
        user: UserInfo,
        build: (items: DatasetItemResultType[]) => Promise<DatasetItemResultType[]>,
        generationAtStart: number,
    ): Promise<LoadOutcome> {
        const status = await md.GetDatasetStatusByName(METADATA_DATASET_NAME, undefined, user);
        const signature = status?.Success ? JSON.stringify(status.EntityUpdateDates) : null;
        if (signature && this.memo?.signature === signature) {
            this.memo.checkedAt = Date.now();
            return { kind: 'shared', value: this.memo.value };
        }

        const result = await md.GetDatasetByName(METADATA_DATASET_NAME, undefined, user);
        if (!result) {
            throw new Error(`Error retrieving Dataset: ${METADATA_DATASET_NAME}`);
        }

        if (this.hasEncryptedFields(result.Results, md)) {
            if (this.generation === generationAtStart) {
                this.memo = null;
            }
            return { kind: 'per-caller', dataset: result };
        }

        const items = (await build(result.Results)).map(WithoutDerivedCollections);
        const value = this.toResponse(result, items);
        const shareable = result.Success && items.every((item) => item.Success !== false);
        if (this.generation === generationAtStart) {
            this.memo = signature && shareable ? { signature, checkedAt: Date.now(), value } : null;
        }
        return { kind: 'shared', value };
    }

    private hasEncryptedFields(items: readonly DatasetItemResultType[], md: DatabaseProviderBase): boolean {
        return items.some((item) => (md.EntityByName(item.EntityName)?.EncryptedFields?.length ?? 0) > 0);
    }

    private toResponse(result: DatasetResultType, items: DatasetItemResultType[]): MetadataDatasetResponse {
        return {
            DatasetID: result.DatasetID,
            DatasetName: result.DatasetName,
            Success: result.Success,
            Status: result.Status,
            LatestUpdateDate: result.LatestUpdateDate,
            Results: JSON.stringify(items),
        };
    }
}
