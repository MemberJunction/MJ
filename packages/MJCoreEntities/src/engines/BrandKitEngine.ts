import {
    BaseEngine,
    BaseEnginePropertyConfig,
    IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    TransactionVariable,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { ThemeEngine } from '@memberjunction/theme-engine';
import type { Observable } from 'rxjs';
import {
    MJBrandEntity,
    MJBrandEntity_IBrandConfiguration,
    MJBrandKitAssetEntity,
    MJBrandKitAssetEntity_IBrandKitAssetConfiguration,
    MJBrandKitEntity,
    MJBrandKitEntity_IBrandKitExtraConfiguration,
    MJBrandKitVersionEntity,
    MJBrandKitVersionEntity_IBrandCanonConceptRef,
    MJBrandKitVersionEntity_IBrandEditorialVoice,
    MJBrandKitVersionEntity_IBrandKitAssetSnapshotItem,
    MJBrandKitVersionEntity_IBrandKitConfiguration,
    MJBrandKitVersionEntity_IBrandVersionGenerationPolicy,
    MJBrandKitVersionEntity_IBrandVersionStyle,
    MJBrandKitVersionEntity_IBrandVersionTTSVoice,
    MJBrandKitVersionEntity_IBrandWebTokens,
} from '../generated/entity_subclasses';

/** Complete immutable configuration stored inside a `BrandKitVersion.Configuration` JSON column. */
export type IBrandKitConfiguration = MJBrandKitVersionEntity_IBrandKitConfiguration;
/** Frozen asset reference entry captured inside `BrandKitVersion.AssetSnapshot`. */
export type IBrandKitAssetSnapshotItem = MJBrandKitVersionEntity_IBrandKitAssetSnapshotItem;
/** Copywriting and editorial tone guidance (distinct from Video Studio TTS `Voice`). */
export type IBrandEditorialVoice = MJBrandKitVersionEntity_IBrandEditorialVoice;
/** Web presentation tokens (`BorderRadiusPx`, `ButtonStyle`, `Density`, logo file IDs) for themes and pages. */
export type IBrandWebTokens = MJBrandKitVersionEntity_IBrandWebTokens;
/** Text-to-speech voice synthesis settings preserved for Video Studio compatibility. */
export type IBrandVersionTTSVoice = MJBrandKitVersionEntity_IBrandVersionTTSVoice;
/** Visual palette, typography, imagery, and motion rules inside a Brand Kit snapshot. */
export type IBrandVersionStyle = MJBrandKitVersionEntity_IBrandVersionStyle;
/** Media-generation permissions and spend guardrails stored inside a Brand Kit snapshot. */
export type IBrandVersionGenerationPolicy = MJBrandKitVersionEntity_IBrandVersionGenerationPolicy;
/** Reference linking a Brand Kit claim or guideline to a governed `MJ: Graph Concepts` node. */
export type IBrandCanonConceptRef = MJBrandKitVersionEntity_IBrandCanonConceptRef;
/** Brand-level legal, compliance footer, and social profile metadata on `Brand.Configuration`. */
export type IBrandConfiguration = MJBrandEntity_IBrandConfiguration;
/** Additive `BrandKit.Configuration` JSON container alongside top-level `Style`, `Voice`, and `GenerationPolicy`. */
export type IBrandKitExtraConfiguration = MJBrandKitEntity_IBrandKitExtraConfiguration;

/**
 * Resolved media-generation permissions and guardrails for a brand kit, with
 * defaults applied and malformed or non-boolean values failing closed.
 */
export interface EffectiveBrandGenerationPolicy {
    AllowGeneratedImages: boolean;
    AllowGeneratedVideo: boolean;
    AllowSyntheticPeople: boolean;
    AvoidSubjects: string[];
    StylePrompt?: string;
    MaxGenerationCostPerRun?: number;
}

/**
 * Default media-generation policy when no brand kit is selected or `GenerationPolicy` is NULL:
 * generated images and video are allowed, synthetic people are disallowed (§3.4 + D20),
 * and no subjects, style prompt, or spend cap are set.
 */
export const DEFAULT_BRAND_GENERATION_POLICY: Readonly<EffectiveBrandGenerationPolicy> = Object.freeze({
    AllowGeneratedImages: true,
    AllowGeneratedVideo: true,
    AllowSyntheticPeople: false,
    AvoidSubjects: [],
});

/**
 * Options for resolving a Brand Kit snapshot via {@link BrandKitEngine.ResolveBrandKit}.
 * Supplying `brandKitVersionId` pins to that exact immutable version; omitting it follows
 * `BrandKit.CurrentPublishedVersionID` (or synthesizes from the live kit when unpublished).
 */
export interface ResolveBrandKitOptions {  // case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
    /** Resolve the default/active Brand Kit belonging to this `MJ: Brands` ID. */
    brandId?: string | null;
    /** Resolve this specific `MJ: Brand Kits` ID. */
    brandKitId?: string | null;
    /** Pin resolution to this exact immutable `MJ: Brand Kit Versions` ID. */
    brandKitVersionId?: string | null;
    /** Optional legacy company scope fallback when resolving the default kit with no IDs supplied. */
    companyId?: string | null;
}

/**
 * Strongly-typed resolved Brand Kit payload returned by {@link BrandKitEngine.ResolveBrandKit}.
 * Preserves backward-compatible Video Studio TTS `Voice` alongside copywriting `EditorialVoice`.
 */
export interface ResolvedBrandKit {
    Brand: MJBrandEntity | null;
    BrandKit: MJBrandKitEntity;
    BrandKitVersion: MJBrandKitVersionEntity | null;
    IsPinnedVersion: boolean;
    VersionNumber: number | null;
    Configuration: IBrandKitConfiguration;
    Style: IBrandVersionStyle | null;
    /** Backward-compatible Video Studio TTS voice (`BrandKit.Voice` / `Version.Configuration.TTSVoice`). */
    Voice: IBrandVersionTTSVoice | null;
    /** Copywriting and editorial voice guidance (distinct from Video Studio TTS `Voice`). */
    EditorialVoice: IBrandEditorialVoice | null;
    GenerationPolicy: EffectiveBrandGenerationPolicy;
    NeverInvent: string[];
    WebTokens: IBrandWebTokens | null;
    CanonConceptRefs: IBrandCanonConceptRef[];
    AssetSnapshot: IBrandKitAssetSnapshotItem[];
}

/**
 * Options for publishing a new immutable snapshot via {@link BrandKitEngine.PublishBrandKitVersion}.
 */
export interface PublishBrandKitVersionOptions {  // case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
    /** `MJ: Brand Kits` ID to snapshot and publish. */
    brandKitId: string;
    /** Optional human-readable notes describing what changed in this version. */
    changeSummary?: string | null;
    /** User publishing the version (recorded in `PublishedByUserID` and passed to entity saves). */
    publishedByUser?: UserInfo;
    /** Optional provider override (defaults to this engine's `ProviderToUse`). */
    provider?: IMetadataProvider;
    /** Optional Draft `MJ: Brand Kit Versions` ID whose configuration/assets seed the published snapshot. */
    sourceDraftVersionId?: string | null;
    /** Optional configuration overrides merged onto the snapshotted configuration before persisting. */
    configuration?: Partial<IBrandKitConfiguration>;
}

/**
 * Result of {@link BrandKitEngine.PublishBrandKitVersion}.
 */
export interface PublishBrandKitVersionResult {
    Success: boolean;
    Version?: MJBrandKitVersionEntity;
    SupersededVersionIDs: string[];
    BrandKit?: MJBrandKitEntity;
    ErrorMessage?: string;
}

const INITIAL_VERSION_NUMBER = 1;

type EntityTransactionCapableProvider = NonNullable<Parameters<typeof RunInEntityTransaction>[0]>;

function hasEntityTransactionSupport(
    provider: IMetadataProvider,
): provider is IMetadataProvider & Required<EntityTransactionCapableProvider> {
    const candidate: IMetadataProvider & Partial<EntityTransactionCapableProvider> = provider;
    return candidate.SupportsEntityTransactions === true && typeof candidate.BeginEntityTransaction === 'function';
}

/**
 * Independently owned read-only snapshot of a cached brand entity. Inherits directly from
 * `Object.prototype` (not `BaseEntity`) so `valueOf()` returns the snapshot itself and ORM
 * mutation/hydration methods (`Hydrate`, `Load`, `Save`, `Set`, `SetMany`, etc.) are absent.
 */
class DetachedBrandEntitySnapshot {
    public Get(fieldName: string): unknown {
        if (typeof fieldName !== 'string' || !fieldName) {
            return null;
        }
        if (Object.prototype.hasOwnProperty.call(this, fieldName)) {
            return cloneDetachedSnapshotValue(Reflect.get(this, fieldName));
        }
        const lower = fieldName.trim().toLowerCase();
        for (const key of Object.keys(this)) {
            if (key !== 'Fields' && !key.endsWith('Object') && key.toLowerCase() === lower) {
                return cloneDetachedSnapshotValue(Reflect.get(this, key));
            }
        }
        return null;
    }

    public GetAll(): Record<string, unknown> {
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(this)) {
            if (key === 'Fields' || key.endsWith('Object')) {
                continue;
            }
            out[key] = cloneDetachedSnapshotValue(Reflect.get(this, key));
        }
        return out;
    }

    public GetFieldByName(fieldName: string): unknown {
        if (typeof fieldName !== 'string' || !fieldName) {
            return undefined;
        }
        const fieldsVal: unknown = Object.prototype.hasOwnProperty.call(this, 'Fields')
            ? Reflect.get(this, 'Fields')
            : undefined;
        if (!Array.isArray(fieldsVal)) {
            return undefined;
        }
        const lower = fieldName.trim().toLowerCase();
        const found = fieldsVal.find((f: unknown) => {
            if (!f || typeof f !== 'object') {
                return false;
            }
            const nameVal: unknown = Reflect.get(f, 'Name');
            const codeNameVal: unknown = Reflect.get(f, 'CodeName');
            return (
                (typeof nameVal === 'string' && nameVal.toLowerCase() === lower) ||
                (typeof codeNameVal === 'string' && codeNameVal.toLowerCase() === lower)
            );
        });
        return found ? cloneDetachedFieldRecord(found) : undefined;
    }

    public toJSON(): Record<string, unknown> {
        return this.GetAll();
    }
}

function cloneDetachedSnapshotValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (value instanceof Date) {
        return new Date(value.getTime()) as T;
    }
    if (value instanceof RegExp) {
        return new RegExp(value.source, value.flags) as T;
    }
    if (seen.has(value)) {
        return seen.get(value) as T;
    }
    if (Array.isArray(value)) {
        const copy: unknown[] = [];
        seen.set(value, copy);
        for (const item of value) {
            copy.push(cloneDetachedSnapshotValue(item, seen));
        }
        return copy as T;
    }
    if (value instanceof Set) {
        const copy = new Set<unknown>();
        seen.set(value, copy);
        for (const item of value) {
            copy.add(cloneDetachedSnapshotValue(item, seen));
        }
        return copy as T;
    }
    if (value instanceof Map) {
        const copy = new Map<unknown, unknown>();
        seen.set(value, copy);
        for (const [k, v] of value.entries()) {
            copy.set(
                cloneDetachedSnapshotValue(k, seen),
                cloneDetachedSnapshotValue(v, seen),
            );
        }
        return copy as T;
    }
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto === Object.prototype || proto === null) {
        const copy: Record<string, unknown> = {};
        seen.set(value, copy);
        for (const [k, v] of Object.entries(value)) {
            copy[k] = cloneDetachedSnapshotValue(v, seen);
        }
        return copy as T;
    }
    return value;
}

function cloneDetachedFieldRecord(field: unknown): unknown {
    if (field && typeof field === 'object') {
        const name: unknown = Reflect.get(field, 'Name');
        const codeName: unknown = Reflect.get(field, 'CodeName');
        const value: unknown = Reflect.get(field, 'Value');
        return Object.freeze({
            Name: name,
            CodeName: codeName,
            Value: cloneDetachedSnapshotValue(value),
        });
    }
    return cloneDetachedSnapshotValue(field);
}

/**
 * Caches `MJ: Brand Kits`, `MJ: Brand Kit Assets`, `MJ: Brands`, and `MJ: Brand Kit Versions`
 * across both browser and server tiers, providing company- and brand-aware kit lookup,
 * pin-vs-follow-latest snapshot resolution (`ResolveBrandKit`), immutable version publishing
 * (`PublishBrandKitVersion`), asset ordering, generation-reference filtering, and fail-closed
 * generation policy evaluation.
 */
export class BrandKitEngine extends BaseEngine<BrandKitEngine> {
    public static get Instance(): BrandKitEngine {
        return super.getInstance<BrandKitEngine>();
    }

    private _brandKits: MJBrandKitEntity[] = [];
    private _brandKitAssets: MJBrandKitAssetEntity[] = [];
    private _brands: MJBrandEntity[] = [];
    private _brandKitVersions: MJBrandKitVersionEntity[] = [];
    private publishLocks = new WeakMap<IMetadataProvider, Map<string, Promise<unknown>>>();

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kits',
                PropertyName: '_brandKits',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kit Assets',
                PropertyName: '_brandKitAssets',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brands',
                PropertyName: '_brands',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kit Versions',
                PropertyName: '_brandKitVersions',
                CacheLocal: true,
            },
        ];
        await this.Load(configs, provider, forceRefresh, contextUser);
    }

    public get BrandKits(): MJBrandKitEntity[] {
        return this.GetConfigData<MJBrandKitEntity>('_brandKits');
    }

    public get BrandKitAssets(): MJBrandKitAssetEntity[] {
        return this.GetConfigData<MJBrandKitAssetEntity>('_brandKitAssets');
    }

    public get Brands(): MJBrandEntity[] {
        return this.GetConfigData<MJBrandEntity>('_brands');
    }

    public get BrandKitVersions(): MJBrandKitVersionEntity[] {
        return this.GetConfigData<MJBrandKitVersionEntity>('_brandKitVersions');
    }

    public get BrandKits$(): Observable<MJBrandKitEntity[]> {
        return this.ObserveProperty<MJBrandKitEntity>('_brandKits');
    }

    public get BrandKitAssets$(): Observable<MJBrandKitAssetEntity[]> {
        return this.ObserveProperty<MJBrandKitAssetEntity>('_brandKitAssets');
    }

    public get Brands$(): Observable<MJBrandEntity[]> {
        return this.ObserveProperty<MJBrandEntity>('_brands');
    }

    public get BrandKitVersions$(): Observable<MJBrandKitVersionEntity[]> {
        return this.ObserveProperty<MJBrandKitVersionEntity>('_brandKitVersions');
    }

    /**
     * Returns the cached `MJ: Brands` entity matching `brandId` (case-insensitive), or `null`.
     */
    public GetBrand(brandId: string | null | undefined): MJBrandEntity | null {
        if (!brandId?.trim()) {
            return null;
        }
        return this.Brands.find(b => UUIDsEqual(b.ID, brandId)) ?? null;
    }

    /**
     * Returns the cached `MJ: Brand Kit Versions` entity matching `versionId` (case-insensitive), or `null`.
     */
    public GetVersion(versionId: string | null | undefined): MJBrandKitVersionEntity | null {
        if (!versionId?.trim()) {
            return null;
        }
        return this.BrandKitVersions.find(v => UUIDsEqual(v.ID, versionId)) ?? null;
    }

    /**
     * Returns all cached versions for `brandKitId`, ordered newest-first by `VersionNumber` descending.
     */
    public GetVersionsForKit(brandKitId: string | null | undefined): MJBrandKitVersionEntity[] {
        if (!brandKitId?.trim()) {
            return [];
        }
        return this.BrandKitVersions
            .filter(v => UUIDsEqual(v.BrandKitID, brandKitId))
            .sort((a, b) => (b.VersionNumber ?? 0) - (a.VersionNumber ?? 0));
    }

    /**
     * Returns `Active` brand kits directly linked to `brandId`, ordered with default kits first,
     * then alphabetically by `Name`.
     */
    public GetKitsForBrand(brandId: string | null | undefined): MJBrandKitEntity[] {
        if (!brandId?.trim()) {
            return [];
        }
        return this.BrandKits
            .filter(k => k.Status === 'Active' && k.BrandID != null && UUIDsEqual(k.BrandID, brandId))
            .sort((a, b) => {
                if ((a.IsDefault === true) !== (b.IsDefault === true)) {
                    return a.IsDefault ? -1 : 1;
                }
                return (a.Name ?? '').localeCompare(b.Name ?? '');
            });
    }

    /**
     * Returns `Active` brand kits whose `CompanyID` is NULL or matches `companyId`
     * (case-insensitive via `UUIDsEqual`), ordered with the company's own kits first,
     * then alphabetically by `Name`.
     */
    public GetKitsForCompany(companyId: string | null): MJBrandKitEntity[] {
        const hasCompany = companyId != null && companyId.trim().length > 0;
        return this.BrandKits
            .filter(k => {
                if (k.Status !== 'Active') {
                    return false;
                }
                if (k.CompanyID == null) {
                    return true;
                }
                return hasCompany && UUIDsEqual(k.CompanyID, companyId);
            })
            .sort((a, b) => {
                const aIsCompany = hasCompany && a.CompanyID != null && UUIDsEqual(a.CompanyID, companyId);
                const bIsCompany = hasCompany && b.CompanyID != null && UUIDsEqual(b.CompanyID, companyId);
                if (aIsCompany !== bIsCompany) {
                    return aIsCompany ? -1 : 1;
                }
                return (a.Name ?? '').localeCompare(b.Name ?? '');
            });
    }

    /**
     * Returns the company's `Active` default brand kit when `companyId` is provided and
     * one exists; otherwise falls back to the org-wide (`CompanyID == null`) `Active`
     * default brand kit, or `null` when none exists.
     */
    public GetDefaultKit(companyId: string | null): MJBrandKitEntity | null {
        const activeDefaults = this.BrandKits.filter(k => k.Status === 'Active' && k.IsDefault === true);
        if (companyId != null && companyId.trim().length > 0) {
            const companyDefault = activeDefaults.find(k => k.CompanyID != null && UUIDsEqual(k.CompanyID, companyId));
            if (companyDefault) {
                return companyDefault;
            }
        }
        return activeDefaults.find(k => k.CompanyID == null) ?? null;
    }

    /**
     * Returns all cached assets for `brandKitId`, ordered by `Sequence` ascending, then `Name`.
     */
    public GetAssets(brandKitId: string): MJBrandKitAssetEntity[] {
        if (!brandKitId) {
            return [];
        }
        return this.BrandKitAssets
            .filter(a => UUIDsEqual(a.BrandKitID, brandKitId))
            .sort((a, b) => {
                const seqDiff = (a.Sequence ?? 0) - (b.Sequence ?? 0);
                if (seqDiff !== 0) {
                    return seqDiff;
                }
                return (a.Name ?? '').localeCompare(b.Name ?? '');
            });
    }

    /**
     * Returns cached assets for `brandKitId` that have `IsGenerationReference` set,
     * ordered by `Sequence` ascending, then `Name`.
     *
     * These are the only kit files that may be sent to a generation vendor (§13.3).
     */
    public GetGenerationReferenceAssets(brandKitId: string): MJBrandKitAssetEntity[] {
        return this.GetAssets(brandKitId).filter(a => a.IsGenerationReference === true);
    }

    /**
     * Resolves a Brand Kit in either **pinned** mode (`brandKitVersionId` provided) or
     * **follow-latest** mode (`brandKitVersionId` omitted, resolving `BrandKit.CurrentPublishedVersionID`).
     *
     * - When a `BrandKitVersion` resolves, `Configuration`, `EditorialVoice`, `Voice` (`TTSVoice`),
     *   `NeverInvent`, `WebTokens`, `Style`, `CanonConceptRefs`, and `AssetSnapshot` come strictly
     *   from that immutable snapshot so later kit edits never retroactively mutate pinned consumers.
     * - When no published version exists on the kit, synthesizes the configuration and asset snapshot
     *   from the live `BrandKit` and `BrandKitAssets`, preserving Video Studio `Voice` and legacy fields.
     */
    public async ResolveBrandKit(options: ResolveBrandKitOptions = {}): Promise<ResolvedBrandKit | null> {
        const pinnedVersionId = options.brandKitVersionId?.trim() ?? '';
        const requestedKitId = options.brandKitId?.trim() ?? '';
        const requestedBrandId = options.brandId?.trim() ?? '';

        if (pinnedVersionId.length > 0) {
            const pinnedVersion = this.GetVersion(pinnedVersionId);
            if (!pinnedVersion || pinnedVersion.Status === 'Draft') {
                return null;
            }
            if (requestedKitId.length > 0 && !UUIDsEqual(pinnedVersion.BrandKitID, requestedKitId)) {
                return null;
            }
            const kit = this.BrandKits.find(k => UUIDsEqual(k.ID, pinnedVersion.BrandKitID)) ?? null;
            if (!kit) {
                return null;
            }
            return this.buildResolvedFromVersion(kit, pinnedVersion, true);
        }

        const kit = this.resolveTargetKit(requestedKitId, requestedBrandId, options.companyId ?? null);
        if (!kit) {
            return null;
        }

        const currentPublishedId = kit.CurrentPublishedVersionID?.trim() ?? '';
        if (currentPublishedId.length > 0) {
            let currentVersion = this.GetVersion(currentPublishedId);
            if (!currentVersion && this.ProviderToUse && BrandKitEngine.isRunViewProvider(this.ProviderToUse)) {
                currentVersion = await this.loadSingleVersionFromProvider(currentPublishedId, this.ProviderToUse, this.ContextUser);
            }
            if (!currentVersion || !UUIDsEqual(currentVersion.BrandKitID, kit.ID) || currentVersion.Status !== 'Published') {
                return null;
            }
            return this.buildResolvedFromVersion(kit, currentVersion, false);
        }

        return this.buildResolvedFromLiveKit(kit);
    }

    /**
     * Snapshots the live `BrandKit` configuration and `BrandKitAssets` into a new immutable
     * `MJBrandKitVersionEntity` (`Status = 'Published'`), transitions any prior `Published`
     * versions for the kit to `Superseded`, and updates `BrandKit.CurrentPublishedVersionID`
     * atomically (via `TransactionGroup` when supported, or compensating rollback otherwise).
     */
    public async PublishBrandKitVersion(
        options: PublishBrandKitVersionOptions,
    ): Promise<PublishBrandKitVersionResult> {
        const brandKitId = options.brandKitId?.trim() ?? '';
        if (!brandKitId) {
            return {
                Success: false,
                SupersededVersionIDs: [],
                ErrorMessage: 'brandKitId is required to publish a BrandKitVersion.',
            };
        }

        const provider = options.provider ?? this.ProviderToUse;
        if (!provider || typeof provider.GetEntityObject !== 'function') {
            return {
                Success: false,
                SupersededVersionIDs: [],
                ErrorMessage: 'A configured IMetadataProvider is required to publish a BrandKitVersion.',
            };
        }

        const isServerProvider = provider.ProviderType === 'Database';
        if (isServerProvider && !options.publishedByUser) {
            return {
                Success: false,
                SupersededVersionIDs: [],
                ErrorMessage: 'publishedByUser is required for server-side BrandKitVersion publication.',
            };
        }
        const contextUser = options.publishedByUser ?? (isServerProvider ? undefined : provider.CurrentUser);

        return this.runSerializedPublish(provider, brandKitId, () =>
            this.executePublishBrandKitVersion(options, brandKitId, provider, contextUser),
        );
    }

    private async runSerializedPublish<T>(
        provider: IMetadataProvider,
        brandKitId: string,
        work: () => Promise<T>,
    ): Promise<T> {
        let providerLocks = this.publishLocks.get(provider);
        if (!providerLocks) {
            providerLocks = new Map<string, Promise<unknown>>();
            this.publishLocks.set(provider, providerLocks);
        }
        const lockKey = NormalizeUUID(brandKitId) || brandKitId.toLowerCase();
        const prior = providerLocks.get(lockKey) ?? Promise.resolve();
        const next = prior.catch(() => undefined).then(work);
        const settled = next.finally(() => {
            if (providerLocks?.get(lockKey) === settled) {
                providerLocks.delete(lockKey);
            }
        });
        providerLocks.set(lockKey, settled);
        return next;
    }

    private async executePublishBrandKitVersion(
        options: PublishBrandKitVersionOptions,
        brandKitId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<PublishBrandKitVersionResult> {
        try {
            const kitEntity = await provider.GetEntityObject<MJBrandKitEntity>('MJ: Brand Kits', contextUser);
            if (!(await kitEntity.Load(brandKitId))) {
                return {
                    Success: false,
                    SupersededVersionIDs: [],
                    ErrorMessage: `BrandKit '${brandKitId}' was not found.`,
                };
            }

            const existingVersions = await this.loadVersionsForKit(kitEntity.ID, provider, contextUser);
            const maxVersionNum = existingVersions.reduce((max, v) => Math.max(max, v.VersionNumber ?? 0), 0);
            const nextVersionNumber = maxVersionNum > 0 ? maxVersionNum + 1 : INITIAL_VERSION_NUMBER;

            let baseSnapshotConfig: IBrandKitConfiguration;
            let assetSnapshot: IBrandKitAssetSnapshotItem[];

            if (options.sourceDraftVersionId?.trim()) {
                const draftId = options.sourceDraftVersionId.trim();
                const draftVersion = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
                if (!(await draftVersion.Load(draftId))) {
                    return {
                        Success: false,
                        SupersededVersionIDs: [],
                        ErrorMessage: `Source draft version '${draftId}' was not found.`,
                    };
                }
                if (!UUIDsEqual(draftVersion.BrandKitID, kitEntity.ID)) {
                    return {
                        Success: false,
                        SupersededVersionIDs: [],
                        ErrorMessage: `Source draft version '${draftId}' does not belong to BrandKit '${kitEntity.ID}'.`,
                    };
                }
                if (draftVersion.Status !== 'Draft') {
                    return {
                        Success: false,
                        SupersededVersionIDs: [],
                        ErrorMessage: `Source version '${draftId}' has Status '${draftVersion.Status}'; only 'Draft' versions may be promoted.`,
                    };
                }
                baseSnapshotConfig = BrandKitEngine.cloneConfiguration(
                    BrandKitEngine.readVersionConfiguration(draftVersion),
                );
                const draftAssets = BrandKitEngine.tryReadVersionAssets(draftVersion);
                if (!draftAssets.valid) {
                    return {
                        Success: false,
                        SupersededVersionIDs: [],
                        ErrorMessage: `Source draft version '${draftId}' has an invalid AssetSnapshot.`,
                    };
                }
                assetSnapshot = draftAssets.present
                    ? draftAssets.items
                    : await this.buildAssetSnapshotFromProvider(kitEntity.ID, provider, contextUser);
            } else {
                baseSnapshotConfig = BrandKitEngine.buildConfigurationFromLiveKit(kitEntity);
                assetSnapshot = await this.buildAssetSnapshotFromProvider(kitEntity.ID, provider, contextUser);
            }

            const finalConfig = BrandKitEngine.mergeConfigurationOverrides(baseSnapshotConfig, options.configuration);

            const newVersion = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
            newVersion.NewRecord();
            newVersion.BrandKitID = kitEntity.ID;
            newVersion.VersionNumber = nextVersionNumber;
            newVersion.Status = 'Published';
            newVersion.Configuration = JSON.stringify(finalConfig);
            newVersion.AssetSnapshot = JSON.stringify(assetSnapshot);
            newVersion.ChangeSummary = options.changeSummary ?? null;
            newVersion.PublishedAt = new Date();
            newVersion.PublishedByUserID = contextUser?.ID ?? null;

            const priorPublished = await this.loadPublishedVersionsToSupersede(
                kitEntity,
                existingVersions,
                provider,
                contextUser,
            );

            const commitResult = await this.commitPublishAtomically(
                newVersion,
                priorPublished,
                kitEntity,
                provider,
            );

            if (!commitResult.Success) {
                return {
                    Success: false,
                    SupersededVersionIDs: [],
                    ErrorMessage: commitResult.ErrorMessage,
                };
            }

            const supersededIds = priorPublished.map(v => v.ID);
            if (this.isOwnedProvider(provider)) {
                this.syncLocalCacheAfterPublish(newVersion, supersededIds, kitEntity);
            }

            return {
                Success: true,
                Version: newVersion,
                SupersededVersionIDs: supersededIds,
                BrandKit: kitEntity,
            };
        } catch (err) {
            return {
                Success: false,
                SupersededVersionIDs: [],
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    /**
     * Resolves the effective generation policy for `kit`:
     * - When `kit` is `null` or its `GenerationPolicy` is `NULL`, returns the defaults
     *   (`AllowGeneratedImages: true`, `AllowGeneratedVideo: true`, `AllowSyntheticPeople: false`,
     *   `AvoidSubjects: []`).
     * - Otherwise each boolean is the stored value when it is a boolean, the default when
     *   missing (`undefined`), and `false` when it is anything else.
     * - `AvoidSubjects` retains only string entries; `StylePrompt` is included only if a string;
     *   `MaxGenerationCostPerRun` is included only if a finite number >= 0.
     * - **Fails closed:** if `GenerationPolicyObject` throws (malformed JSON) or is not a plain
     *   object, logs once via `LogError` and returns everything disallowed (all three booleans `false`).
     *   Never throws.
     */
    public GetEffectiveGenerationPolicy(kit: MJBrandKitEntity | null): EffectiveBrandGenerationPolicy {
        if (!kit) {
            return BrandKitEngine.cloneDefaultPolicy();
        }

        let raw: unknown;
        try {
            raw = kit.GenerationPolicyObject;
            if (raw === undefined && typeof kit.GenerationPolicy === 'string' && kit.GenerationPolicy.trim().length > 0) {
                raw = JSON.parse(kit.GenerationPolicy);
            }
        } catch (err) {
            LogError(
                `[BrandKitEngine] Failed to read GenerationPolicy for brand kit "${kit.Name ?? kit.ID}": ${err instanceof Error ? err.message : String(err)}`
            );
            return BrandKitEngine.failClosedPolicy();
        }

        return BrandKitEngine.evaluateGenerationPolicyValue(raw, kit.Name ?? kit.ID);
    }

    private resolveTargetKit(
        brandKitId: string,
        brandId: string,
        companyId: string | null,
    ): MJBrandKitEntity | null {
        if (brandKitId.length > 0) {
            return this.BrandKits.find(k => UUIDsEqual(k.ID, brandKitId)) ?? null;
        }
        if (brandId.length > 0) {
            const visited = new UUIDSet();
            let currentBrandId: string | null = brandId;
            while (currentBrandId && !visited.Has(currentBrandId)) {
                visited.Add(currentBrandId);
                const kits = this.GetKitsForBrand(currentBrandId);
                if (kits.length > 0) {
                    return kits[0];
                }
                const brand = this.GetBrand(currentBrandId);
                currentBrandId = brand?.ParentBrandID ?? null;
            }
            return null;
        }
        return this.GetDefaultKit(companyId);
    }

    private buildResolvedFromVersion(
        kit: MJBrandKitEntity,
        version: MJBrandKitVersionEntity,
        isPinnedVersion: boolean,
    ): ResolvedBrandKit {
        const config = BrandKitEngine.readVersionConfiguration(version);
        const assetSnapshot = BrandKitEngine.readVersionAssets(version);
        const brand = this.GetBrand(kit.BrandID);
        const generationPolicy = config.GenerationPolicy !== undefined
            ? BrandKitEngine.evaluateGenerationPolicyValue(config.GenerationPolicy, kit.Name ?? kit.ID)
            : BrandKitEngine.cloneDefaultPolicy();
        const neverInvent = Array.isArray(config.NeverInvent)
            ? config.NeverInvent.filter((item): item is string => typeof item === 'string')
            : [];
        const canonRefs = Array.isArray(config.CanonConceptRefs)
            ? BrandKitEngine.deepCloneJson(config.CanonConceptRefs)
            : [];

        return {
            Brand: brand ? BrandKitEngine.detachEntitySnapshot(brand) : null,
            BrandKit: BrandKitEngine.detachEntitySnapshot(kit),
            BrandKitVersion: BrandKitEngine.detachEntitySnapshot(version),
            IsPinnedVersion: isPinnedVersion,
            VersionNumber: version.VersionNumber ?? null,
            Configuration: config,
            Style: config.Style ? BrandKitEngine.deepCloneJson(config.Style) : null,
            Voice: config.TTSVoice ? BrandKitEngine.deepCloneJson(config.TTSVoice) : null,
            EditorialVoice: config.EditorialVoice ? BrandKitEngine.deepCloneJson(config.EditorialVoice) : null,
            GenerationPolicy: generationPolicy,
            NeverInvent: [...neverInvent],
            WebTokens: config.WebTokens ? BrandKitEngine.deepCloneJson(config.WebTokens) : null,
            CanonConceptRefs: canonRefs,
            AssetSnapshot: assetSnapshot,
        };
    }

    private buildResolvedFromLiveKit(kit: MJBrandKitEntity): ResolvedBrandKit {
        const config = BrandKitEngine.buildConfigurationFromLiveKit(kit);
        const assetSnapshot = this.buildAssetSnapshotFromCache(kit.ID);
        const brand = this.GetBrand(kit.BrandID);
        const generationPolicy = this.GetEffectiveGenerationPolicy(kit);
        const neverInvent = Array.isArray(config.NeverInvent)
            ? config.NeverInvent.filter((item): item is string => typeof item === 'string')
            : [];
        const canonRefs = Array.isArray(config.CanonConceptRefs)
            ? BrandKitEngine.deepCloneJson(config.CanonConceptRefs)
            : [];

        return {
            Brand: brand ? BrandKitEngine.detachEntitySnapshot(brand) : null,
            BrandKit: BrandKitEngine.detachEntitySnapshot(kit),
            BrandKitVersion: null,
            IsPinnedVersion: false,
            VersionNumber: null,
            Configuration: config,
            Style: config.Style ? BrandKitEngine.deepCloneJson(config.Style) : null,
            Voice: config.TTSVoice ? BrandKitEngine.deepCloneJson(config.TTSVoice) : null,
            EditorialVoice: config.EditorialVoice ? BrandKitEngine.deepCloneJson(config.EditorialVoice) : null,
            GenerationPolicy: generationPolicy,
            NeverInvent: [...neverInvent],
            WebTokens: config.WebTokens ? BrandKitEngine.deepCloneJson(config.WebTokens) : null,
            CanonConceptRefs: canonRefs,
            AssetSnapshot: assetSnapshot,
        };
    }

    private buildAssetSnapshotFromCache(brandKitId: string): IBrandKitAssetSnapshotItem[] {
        return this.GetAssets(brandKitId).map(asset => BrandKitEngine.toAssetSnapshotItem(asset));
    }

    private isOwnedProvider(provider: IMetadataProvider): boolean {
        return !this.ProviderToUse || this.ProviderToUse === provider;
    }

    private async loadSingleVersionFromProvider(
        versionId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<MJBrandKitVersionEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJBrandKitVersionEntity>(
            {
                EntityName: 'MJ: Brand Kit Versions',
                ExtraFilter: `ID='${EscapeSQLString(versionId)}'`,
                ResultType: 'entity_object',
                MaxRows: 1,
            },
            contextUser,
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            return null;
        }
        return res.Results[0];
    }

    private async buildAssetSnapshotFromProvider(
        brandKitId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<IBrandKitAssetSnapshotItem[]> {
        if (!BrandKitEngine.isRunViewProvider(provider)) {
            throw new Error('Provider does not support RunView for reading MJ: Brand Kit Assets.');
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJBrandKitAssetEntity>(
            {
                EntityName: 'MJ: Brand Kit Assets',
                ExtraFilter: `BrandKitID='${EscapeSQLString(brandKitId)}'`,
                OrderBy: 'Sequence ASC, Name ASC',
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            throw new Error(res.ErrorMessage ?? `Failed to read MJ: Brand Kit Assets for BrandKit '${brandKitId}'.`);
        }
        return res.Results.map(asset => BrandKitEngine.toAssetSnapshotItem(asset));
    }

    private async loadVersionsForKit(
        brandKitId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<MJBrandKitVersionEntity[]> {
        if (!BrandKitEngine.isRunViewProvider(provider)) {
            throw new Error('Provider does not support RunView for reading MJ: Brand Kit Versions.');
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<MJBrandKitVersionEntity>(
            {
                EntityName: 'MJ: Brand Kit Versions',
                ExtraFilter: `BrandKitID='${EscapeSQLString(brandKitId)}'`,
                OrderBy: 'VersionNumber DESC',
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            throw new Error(res.ErrorMessage ?? `Failed to read MJ: Brand Kit Versions for BrandKit '${brandKitId}'.`);
        }
        return res.Results
            .filter(v => UUIDsEqual(v.BrandKitID, brandKitId))
            .sort((a, b) => (b.VersionNumber ?? 0) - (a.VersionNumber ?? 0));
    }

    private async loadPublishedVersionsToSupersede(
        kit: MJBrandKitEntity,
        versions: MJBrandKitVersionEntity[],
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<MJBrandKitVersionEntity[]> {
        const candidateIds = new UUIDSet();
        const result: MJBrandKitVersionEntity[] = [];

        for (const v of versions) {
            if (v.Status === 'Published' && !candidateIds.Has(v.ID)) {
                if (!UUIDsEqual(v.BrandKitID, kit.ID)) {
                    throw new Error(
                        `Published BrandKitVersion '${v.ID}' belongs to BrandKit '${v.BrandKitID}', not target BrandKit '${kit.ID}'.`,
                    );
                }
                candidateIds.Add(v.ID);
                if (typeof v.Save === 'function') {
                    result.push(v);
                } else {
                    const loaded = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
                    if (!(await loaded.Load(v.ID))) {
                        throw new Error(`Failed to load Published BrandKitVersion '${v.ID}' for supersession.`);
                    }
                    if (!UUIDsEqual(loaded.BrandKitID, kit.ID)) {
                        throw new Error(
                            `Published BrandKitVersion '${loaded.ID}' belongs to BrandKit '${loaded.BrandKitID}', not target BrandKit '${kit.ID}'.`,
                        );
                    }
                    result.push(loaded);
                }
            }
        }

        const currentId = kit.CurrentPublishedVersionID?.trim();
        if (currentId && !candidateIds.Has(currentId)) {
            const loaded = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
            if (!(await loaded.Load(currentId))) {
                throw new Error(
                    `CurrentPublishedVersionID '${currentId}' on BrandKit '${kit.ID}' could not be loaded.`,
                );
            }
            if (!UUIDsEqual(loaded.BrandKitID, kit.ID)) {
                throw new Error(
                    `CurrentPublishedVersionID '${currentId}' belongs to BrandKit '${loaded.BrandKitID}', not target BrandKit '${kit.ID}'.`,
                );
            }
            if (loaded.Status === 'Published') {
                candidateIds.Add(loaded.ID);
                result.push(loaded);
            }
        }

        return result;
    }

    private async commitPublishAtomically(
        newVersion: MJBrandKitVersionEntity,
        priorPublished: MJBrandKitVersionEntity[],
        kitEntity: MJBrandKitEntity,
        provider: IMetadataProvider,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        if (typeof provider.CreateTransactionGroup === 'function') {
            return this.commitPublishWithTransactionGroup(newVersion, priorPublished, kitEntity, provider);
        }
        if (hasEntityTransactionSupport(provider)) {
            return this.commitPublishWithEntityTransaction(newVersion, priorPublished, kitEntity, provider);
        }
        return this.commitPublishWithRollback(newVersion, priorPublished, kitEntity);
    }

    private async commitPublishWithTransactionGroup(
        newVersion: MJBrandKitVersionEntity,
        priorPublished: MJBrandKitVersionEntity[],
        kitEntity: MJBrandKitEntity,
        provider: IMetadataProvider,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const priorOriginals = priorPublished.map(prior => ({ entity: prior, previousStatus: prior.Status }));
        const previousCurrentId = kitEntity.CurrentPublishedVersionID;
        const restorePendingEdits = (): void => {
            for (const item of priorOriginals) {
                item.entity.Status = item.previousStatus;
                item.entity.TransactionGroup = null;
            }
            kitEntity.CurrentPublishedVersionID = previousCurrentId;
            kitEntity.TransactionGroup = null;
            newVersion.TransactionGroup = null;
        };

        try {
            const tg = await provider.CreateTransactionGroup();
            if (!tg) {
                return { Success: false, ErrorMessage: 'CreateTransactionGroup returned no transaction group.' };
            }

            const versionHasId = Boolean(newVersion.ID && newVersion.ID.trim().length > 0);
            newVersion.TransactionGroup = tg;
            if (!(await newVersion.Save())) {
                restorePendingEdits();
                return {
                    Success: false,
                    ErrorMessage:
                        newVersion.LatestResult?.CompleteMessage ||
                        'Failed to enlist new BrandKitVersion in TransactionGroup.',
                };
            }
            if (!versionHasId && typeof tg.AddVariable === 'function') {
                tg.AddVariable(new TransactionVariable('publishedBrandKitVersionId', newVersion, 'ID', 'Define'));
            }

            for (const prior of priorPublished) {
                prior.Status = 'Superseded';
                prior.TransactionGroup = tg;
                if (!(await prior.Save())) {
                    const errMsg =
                        prior.LatestResult?.CompleteMessage ||
                        `Failed to enlist superseded BrandKitVersion '${prior.ID}' in TransactionGroup.`;
                    restorePendingEdits();
                    return { Success: false, ErrorMessage: errMsg };
                }
            }

            kitEntity.CurrentPublishedVersionID = versionHasId ? newVersion.ID : '';
            kitEntity.TransactionGroup = tg;
            if (!(await kitEntity.Save())) {
                const errMsg =
                    kitEntity.LatestResult?.CompleteMessage ||
                    'Failed to enlist BrandKit.CurrentPublishedVersionID update in TransactionGroup.';
                restorePendingEdits();
                return { Success: false, ErrorMessage: errMsg };
            }
            if (!versionHasId && typeof tg.AddVariable === 'function') {
                tg.AddVariable(
                    new TransactionVariable('publishedBrandKitVersionId', kitEntity, 'CurrentPublishedVersionID', 'Use'),
                );
            }

            const committed = await tg.Submit();
            if (!committed) {
                restorePendingEdits();
                return {
                    Success: false,
                    ErrorMessage:
                        kitEntity.LatestResult?.CompleteMessage ||
                        newVersion.LatestResult?.CompleteMessage ||
                        'TransactionGroup commit failed while publishing BrandKitVersion.',
                };
            }
            return { Success: true };
        } catch (err) {
            restorePendingEdits();
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async commitPublishWithEntityTransaction(
        newVersion: MJBrandKitVersionEntity,
        priorPublished: MJBrandKitVersionEntity[],
        kitEntity: MJBrandKitEntity,
        provider: IMetadataProvider & Required<EntityTransactionCapableProvider>,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const priorOriginals = priorPublished.map(prior => ({ entity: prior, previousStatus: prior.Status }));
        const previousCurrentId = kitEntity.CurrentPublishedVersionID;
        try {
            await RunInEntityTransaction(provider, async () => {
                if (!(await newVersion.Save())) {
                    throw new Error(newVersion.LatestResult?.CompleteMessage || 'Failed to save new BrandKitVersion.');
                }
                for (const prior of priorPublished) {
                    prior.Status = 'Superseded';
                    if (!(await prior.Save())) {
                        throw new Error(
                            prior.LatestResult?.CompleteMessage || `Failed to supersede prior BrandKitVersion '${prior.ID}'.`,
                        );
                    }
                }
                kitEntity.CurrentPublishedVersionID = newVersion.ID;
                if (!(await kitEntity.Save())) {
                    throw new Error(
                        kitEntity.LatestResult?.CompleteMessage || 'Failed to update BrandKit.CurrentPublishedVersionID.',
                    );
                }
            });
            return { Success: true };
        } catch (err) {
            for (const item of priorOriginals) {
                item.entity.Status = item.previousStatus;
            }
            kitEntity.CurrentPublishedVersionID = previousCurrentId;
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    private async commitPublishWithRollback(
        newVersion: MJBrandKitVersionEntity,
        priorPublished: MJBrandKitVersionEntity[],
        kitEntity: MJBrandKitEntity,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        try {
            if (!(await newVersion.Save())) {
                return {
                    Success: false,
                    ErrorMessage: newVersion.LatestResult?.CompleteMessage || 'Failed to save new BrandKitVersion.',
                };
            }
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }

        const transitioned: Array<{ entity: MJBrandKitVersionEntity; previousStatus: MJBrandKitVersionEntity['Status'] }> = [];
        for (const prior of priorPublished) {
            const previousStatus = prior.Status;
            prior.Status = 'Superseded';
            try {
                if (!(await prior.Save())) {
                    const errMsg = prior.LatestResult?.CompleteMessage || `Failed to supersede prior BrandKitVersion '${prior.ID}'.`;
                    prior.Status = previousStatus;
                    const rollbackErrors = await this.rollbackPublish(newVersion, transitioned);
                    return { Success: false, ErrorMessage: BrandKitEngine.formatPublishAndRollbackError(errMsg, rollbackErrors) };
                }
            } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                prior.Status = previousStatus;
                const rollbackErrors = await this.rollbackPublish(newVersion, transitioned);
                return { Success: false, ErrorMessage: BrandKitEngine.formatPublishAndRollbackError(errMsg, rollbackErrors) };
            }
            transitioned.push({ entity: prior, previousStatus });
        }

        const previousCurrentId = kitEntity.CurrentPublishedVersionID;
        kitEntity.CurrentPublishedVersionID = newVersion.ID;
        try {
            if (!(await kitEntity.Save())) {
                const errMsg = kitEntity.LatestResult?.CompleteMessage || 'Failed to update BrandKit.CurrentPublishedVersionID.';
                kitEntity.CurrentPublishedVersionID = previousCurrentId;
                const rollbackErrors = await this.rollbackPublish(newVersion, transitioned);
                return { Success: false, ErrorMessage: BrandKitEngine.formatPublishAndRollbackError(errMsg, rollbackErrors) };
            }
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            kitEntity.CurrentPublishedVersionID = previousCurrentId;
            const rollbackErrors = await this.rollbackPublish(newVersion, transitioned);
            return { Success: false, ErrorMessage: BrandKitEngine.formatPublishAndRollbackError(errMsg, rollbackErrors) };
        }

        return { Success: true };
    }

    private async rollbackPublish(
        newVersion: MJBrandKitVersionEntity,
        transitioned: Array<{ entity: MJBrandKitVersionEntity; previousStatus: MJBrandKitVersionEntity['Status'] }>,
    ): Promise<string[]> {
        const errors: string[] = [];
        for (let i = transitioned.length - 1; i >= 0; i--) {
            const item = transitioned[i];
            item.entity.Status = item.previousStatus;
            try {
                if (!(await item.entity.Save())) {
                    const msg = `Rollback failed for BrandKitVersion '${item.entity.ID}': ${item.entity.LatestResult?.CompleteMessage || 'Save returned false'}`;
                    LogError(`[BrandKitEngine] ${msg}`);
                    errors.push(msg);
                }
            } catch (err) {
                const msg = `Rollback failed for BrandKitVersion '${item.entity.ID}': ${err instanceof Error ? err.message : String(err)}`;
                LogError(`[BrandKitEngine] ${msg}`);
                errors.push(msg);
            }
        }
        try {
            if (typeof newVersion.Delete === 'function' && !(await newVersion.Delete())) {
                const msg = `Rollback delete failed for BrandKitVersion '${newVersion.ID}': ${newVersion.LatestResult?.CompleteMessage || 'Delete returned false'}`;
                LogError(`[BrandKitEngine] ${msg}`);
                errors.push(msg);
            }
        } catch (err) {
            const msg = `Rollback delete failed for BrandKitVersion '${newVersion.ID}': ${err instanceof Error ? err.message : String(err)}`;
            LogError(`[BrandKitEngine] ${msg}`);
            errors.push(msg);
        }
        return errors;
    }

    private static formatPublishAndRollbackError(primaryError: string, rollbackErrors: string[]): string {
        if (rollbackErrors.length === 0) {
            return primaryError;
        }
        return `${primaryError} (rollback errors: ${rollbackErrors.join('; ')})`;
    }

    private syncLocalCacheAfterPublish(
        newVersion: MJBrandKitVersionEntity,
        supersededIds: string[],
        kitEntity: MJBrandKitEntity,
    ): void {
        const versions = this.BrandKitVersions;
        const cachedKit = this.BrandKits.find(k => UUIDsEqual(k.ID, kitEntity.ID));
        const incomingVersionNum = newVersion.VersionNumber ?? 0;

        // Guard against out-of-order completion: never overwrite a newer Published version or pointer
        const currentPointerVersion = cachedKit?.CurrentPublishedVersionID
            ? versions.find(v => UUIDsEqual(v.ID, cachedKit.CurrentPublishedVersionID))
            : undefined;
        const newerCachedVersion = versions.find(
            v =>
                UUIDsEqual(v.BrandKitID, kitEntity.ID) &&
                !UUIDsEqual(v.ID, newVersion.ID) &&
                v.Status === 'Published' &&
                (v.VersionNumber ?? 0) > incomingVersionNum,
        );
        if (
            newerCachedVersion ||
            (currentPointerVersion &&
                !UUIDsEqual(currentPointerVersion.ID, newVersion.ID) &&
                (currentPointerVersion.VersionNumber ?? 0) > incomingVersionNum)
        ) {
            return;
        }

        const supersededSet = new UUIDSet(supersededIds);
        const markSuperseded = (list: MJBrandKitVersionEntity[]): void => {
            for (const cachedVersion of list) {
                if (
                    UUIDsEqual(cachedVersion.BrandKitID, kitEntity.ID) &&
                    !UUIDsEqual(cachedVersion.ID, newVersion.ID) &&
                    (supersededSet.Has(cachedVersion.ID) ||
                        (cachedVersion.Status === 'Published' && (cachedVersion.VersionNumber ?? 0) <= incomingVersionNum))
                ) {
                    cachedVersion.Status = 'Superseded';
                }
            }
            if (!list.some(v => UUIDsEqual(v.ID, newVersion.ID))) {
                list.push(newVersion);
            }
        };

        markSuperseded(versions);
        if (this._brandKitVersions !== versions) {
            markSuperseded(this._brandKitVersions);
        }
        if (cachedKit && cachedKit !== kitEntity) {
            cachedKit.CurrentPublishedVersionID = newVersion.ID;
        }
    }

    private static isRunViewProvider(provider: IMetadataProvider): boolean {
        return 'RunView' in provider && typeof provider.RunView === 'function';
    }

    private static isPlainObject(value: unknown): value is Record<string, unknown> {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    private static deepCloneJson<T>(value: T): T {
        if (value === null || value === undefined || typeof value !== 'object') {
            return value;
        }
        return JSON.parse(JSON.stringify(value)) as T;
    }

    private static detachEntitySnapshot<T extends object>(entity: T): T {
        const snapshotObjectKeys = [
            'ConfigurationObject',
            'AssetSnapshotObject',
            'StyleObject',
            'VoiceObject',
            'GenerationPolicyObject',
            'NeverInventObject',
        ];
        const internalEntityKeys = new Set([
            'Fields',
            'TransactionGroup',
            'LatestResult',
            'ContextCurrentUser',
            'ProviderToUse',
            'PrimaryKeys',
            'EntityInfo',
            'ParentEntity',
            'RootEntity',
        ]);
        const fallbackEntityFieldKeys = [
            'ID',
            'Name',
            'Description',
            'Slug',
            'ParentBrandID',
            'CompanyID',
            'BrandID',
            'CurrentPublishedVersionID',
            'IsDefault',
            'Status',
            'Style',
            'Voice',
            'GenerationPolicy',
            'NeverInvent',
            'Configuration',
            'BrandKitID',
            'VersionNumber',
            'AssetSnapshot',
            'ChangeSummary',
            'PublishedAt',
            'PublishedByUserID',
            '__mj_CreatedAt',
            '__mj_UpdatedAt',
            'Brand',
            'Company',
            'BrandKit',
            'PublishedByUser',
        ];
        const snapshot = new DetachedBrandEntitySnapshot();

        const getAllFn: unknown = Reflect.get(entity, 'GetAll', entity);
        if (typeof getAllFn === 'function') {
            try {
                const allData: unknown = getAllFn.call(entity);
                if (allData && typeof allData === 'object' && !Array.isArray(allData)) {
                    for (const [k, v] of Object.entries(allData)) {
                        if (typeof v !== 'function') {
                            Reflect.set(snapshot, k, cloneDetachedSnapshotValue(v));
                        }
                    }
                }
            } catch {
                // ignore GetAll errors on malformed test doubles
            }
        } else {
            for (const key of fallbackEntityFieldKeys) {
                try {
                    const val: unknown = Reflect.get(entity, key, entity);
                    if (val !== undefined && typeof val !== 'function') {
                        Reflect.set(snapshot, key, cloneDetachedSnapshotValue(val));
                    }
                } catch {
                    // ignore getter errors on malformed test doubles
                }
            }
        }

        for (const [k, v] of Object.entries(entity)) {
            if (k.startsWith('_') || internalEntityKeys.has(k) || typeof v === 'function') {
                continue;
            }
            Reflect.set(snapshot, k, cloneDetachedSnapshotValue(v));
        }

        for (const key of snapshotObjectKeys) {
            if (key in entity) {
                try {
                    const objVal: unknown = Reflect.get(entity, key, entity);
                    if (objVal !== undefined) {
                        Reflect.set(snapshot, key, cloneDetachedSnapshotValue(objVal));
                    }
                } catch {
                    // ignore malformed JSON getters when snapshotting
                }
            }
        }

        const rawFields: unknown = Reflect.get(entity, 'Fields', entity);
        if (Array.isArray(rawFields)) {
            Reflect.set(
                snapshot,
                'Fields',
                Object.freeze(rawFields.map((field: unknown) => cloneDetachedFieldRecord(field))),
            );
        }

        Object.freeze(snapshot);
        const asObject: object = snapshot;
        return asObject as T;
    }

    private static toAssetSnapshotItem(asset: MJBrandKitAssetEntity): IBrandKitAssetSnapshotItem {
        const config = BrandKitEngine.readAssetConfig(asset);
        return {
            AssetID: asset.ID,
            FileID: asset.FileID,
            Name: asset.Name,
            AssetType: asset.AssetType,
            IsPrimary: Boolean(asset.IsPrimary),
            ...(typeof config?.PublicURL === 'string' && config.PublicURL.trim().length > 0
                ? { PublicURL: config.PublicURL.trim() }
                : {}),
            ...(typeof config?.AltText === 'string' && config.AltText.trim().length > 0
                ? { AltText: config.AltText.trim() }
                : {}),
        };
    }

    private static safeReadTypedJson<T>(
        readObj: () => T | null | undefined,
        readRaw: () => string | null | undefined,
    ): T | null {
        try {
            const objVal = readObj();
            if (objVal !== undefined && objVal !== null) {
                return objVal;
            }
        } catch {
            return null;
        }
        const strVal = readRaw();
        if (typeof strVal === 'string' && strVal.trim().length > 0) {
            try {
                return JSON.parse(strVal) as T;
            } catch {
                return null;
            }
        }
        return null;
    }

    private static readAssetConfig(asset: MJBrandKitAssetEntity): MJBrandKitAssetEntity_IBrandKitAssetConfiguration | null {
        return BrandKitEngine.safeReadTypedJson(
            () => asset.ConfigurationObject,
            () => asset.Configuration,
        );
    }

    private static readVersionConfiguration(version: MJBrandKitVersionEntity): IBrandKitConfiguration {
        let objVal: unknown;
        try {
            objVal = version.ConfigurationObject;
        } catch {
            return { GenerationPolicy: BrandKitEngine.failClosedPolicy() };
        }
        let raw: unknown = objVal;
        if (raw === undefined || raw === null) {
            const strVal = version.Configuration;
            if (typeof strVal === 'string' && strVal.trim().length > 0) {
                try {
                    raw = JSON.parse(strVal);
                } catch {
                    return { GenerationPolicy: BrandKitEngine.failClosedPolicy() };
                }
            }
        }
        if (raw === undefined || raw === null) {
            return {};
        }
        if (!BrandKitEngine.isPlainObject(raw)) {
            return { GenerationPolicy: BrandKitEngine.failClosedPolicy() };
        }
        return BrandKitEngine.cloneConfiguration(raw as IBrandKitConfiguration);
    }

    private static tryReadVersionAssets(
        version: MJBrandKitVersionEntity,
    ): { present: boolean; valid: boolean; items: IBrandKitAssetSnapshotItem[] } {
        let objVal: unknown;
        try {
            objVal = version.AssetSnapshotObject;
        } catch {
            return { present: true, valid: false, items: [] };
        }
        if (objVal !== undefined && objVal !== null) {
            if (!Array.isArray(objVal)) {
                return { present: true, valid: false, items: [] };
            }
            return {
                present: true,
                valid: true,
                items: BrandKitEngine.deepCloneJson(objVal as IBrandKitAssetSnapshotItem[]),
            };
        }
        const strVal = version.AssetSnapshot;
        if (typeof strVal === 'string' && strVal.trim().length > 0) {
            try {
                const parsed: unknown = JSON.parse(strVal);
                if (!Array.isArray(parsed)) {
                    return { present: true, valid: false, items: [] };
                }
                return {
                    present: true,
                    valid: true,
                    items: BrandKitEngine.deepCloneJson(parsed as IBrandKitAssetSnapshotItem[]),
                };
            } catch {
                return { present: true, valid: false, items: [] };
            }
        }
        return { present: false, valid: true, items: [] };
    }

    private static readVersionAssets(version: MJBrandKitVersionEntity): IBrandKitAssetSnapshotItem[] {
        const parsed = BrandKitEngine.tryReadVersionAssets(version);
        return parsed.valid ? parsed.items : [];
    }

    private static readLiveGenerationPolicy(
        kit: MJBrandKitEntity,
    ): { present: boolean; value?: IBrandVersionGenerationPolicy } {
        let objVal: unknown;
        try {
            objVal = kit.GenerationPolicyObject;
        } catch {
            return { present: true, value: BrandKitEngine.failClosedPolicy() };
        }
        let raw: unknown = objVal;
        if (raw === undefined || raw === null) {
            const strVal = kit.GenerationPolicy;
            if (typeof strVal === 'string' && strVal.trim().length > 0) {
                try {
                    raw = JSON.parse(strVal);
                } catch {
                    return { present: true, value: BrandKitEngine.failClosedPolicy() };
                }
            }
        }
        if (raw === undefined || raw === null) {
            return { present: false };
        }
        if (!BrandKitEngine.isPlainObject(raw)) {
            return { present: true, value: BrandKitEngine.failClosedPolicy() };
        }
        return {
            present: true,
            value: BrandKitEngine.deepCloneJson(raw as IBrandVersionGenerationPolicy),
        };
    }

    private static buildConfigurationFromLiveKit(kit: MJBrandKitEntity): IBrandKitConfiguration {
        const style = BrandKitEngine.safeReadTypedJson(
            () => kit.StyleObject,
            () => kit.Style,
        );
        const ttsVoice = BrandKitEngine.safeReadTypedJson(
            () => kit.VoiceObject,
            () => kit.Voice,
        );
        const extra = BrandKitEngine.safeReadTypedJson(
            () => kit.ConfigurationObject,
            () => kit.Configuration,
        );
        const generationPolicy = BrandKitEngine.readLiveGenerationPolicy(kit);
        const neverInvent = BrandKitEngine.safeReadTypedJson(
            () => kit.NeverInventObject,
            () => kit.NeverInvent,
        );

        return {
            ...(BrandKitEngine.isPlainObject(style) ? { Style: BrandKitEngine.deepCloneJson(style) } : {}),
            ...(BrandKitEngine.isPlainObject(ttsVoice) ? { TTSVoice: BrandKitEngine.deepCloneJson(ttsVoice) } : {}),
            ...(BrandKitEngine.isPlainObject(extra?.EditorialVoice)
                ? { EditorialVoice: BrandKitEngine.deepCloneJson(extra.EditorialVoice) }
                : {}),
            ...(generationPolicy.present && generationPolicy.value
                ? { GenerationPolicy: generationPolicy.value }
                : {}),
            ...(Array.isArray(neverInvent) ? { NeverInvent: BrandKitEngine.deepCloneJson(neverInvent) } : {}),
            ...(Array.isArray(extra?.CanonConceptRefs)
                ? { CanonConceptRefs: BrandKitEngine.deepCloneJson(extra.CanonConceptRefs) }
                : {}),
            ...(BrandKitEngine.isPlainObject(extra?.WebTokens)
                ? { WebTokens: BrandKitEngine.deepCloneJson(extra.WebTokens) }
                : {}),
            ...(BrandKitEngine.isPlainObject(extra?.Custom) ? { Custom: BrandKitEngine.deepCloneJson(extra.Custom) } : {}),
        };
    }

    private static cloneConfiguration(config: IBrandKitConfiguration): IBrandKitConfiguration {
        const clonedPolicy = config.GenerationPolicy !== undefined
            ? (BrandKitEngine.isPlainObject(config.GenerationPolicy)
                ? BrandKitEngine.deepCloneJson(config.GenerationPolicy)
                : BrandKitEngine.failClosedPolicy())
            : undefined;
        return {
            ...(BrandKitEngine.isPlainObject(config.Style) ? { Style: BrandKitEngine.deepCloneJson(config.Style) } : {}),
            ...(BrandKitEngine.isPlainObject(config.TTSVoice) ? { TTSVoice: BrandKitEngine.deepCloneJson(config.TTSVoice) } : {}),
            ...(BrandKitEngine.isPlainObject(config.EditorialVoice)
                ? { EditorialVoice: BrandKitEngine.deepCloneJson(config.EditorialVoice) }
                : {}),
            ...(clonedPolicy !== undefined ? { GenerationPolicy: clonedPolicy } : {}),
            ...(Array.isArray(config.NeverInvent) ? { NeverInvent: BrandKitEngine.deepCloneJson(config.NeverInvent) } : {}),
            ...(Array.isArray(config.CanonConceptRefs)
                ? { CanonConceptRefs: BrandKitEngine.deepCloneJson(config.CanonConceptRefs) }
                : {}),
            ...(BrandKitEngine.isPlainObject(config.WebTokens) ? { WebTokens: BrandKitEngine.deepCloneJson(config.WebTokens) } : {}),
            ...(BrandKitEngine.isPlainObject(config.Custom) ? { Custom: BrandKitEngine.deepCloneJson(config.Custom) } : {}),
        };
    }

    private static mergeConfigurationOverrides(
        base: IBrandKitConfiguration,
        overrides?: Partial<IBrandKitConfiguration>,
    ): IBrandKitConfiguration {
        if (!overrides) {
            return base;
        }
        const overridePolicy = overrides.GenerationPolicy !== undefined
            ? (BrandKitEngine.isPlainObject(overrides.GenerationPolicy)
                ? BrandKitEngine.deepCloneJson(overrides.GenerationPolicy)
                : BrandKitEngine.failClosedPolicy())
            : base.GenerationPolicy;
        return BrandKitEngine.cloneConfiguration({
            ...base,
            ...overrides,
            ...(overridePolicy !== undefined ? { GenerationPolicy: overridePolicy } : {}),
            ...(base.Style || overrides.Style ? { Style: { ...(base.Style ?? { Palette: [], Typography: [] }), ...(overrides.Style ?? {}) } } : {}),
            ...(base.EditorialVoice || overrides.EditorialVoice
                ? { EditorialVoice: { ...(base.EditorialVoice ?? {}), ...(overrides.EditorialVoice ?? {}) } }
                : {}),
            ...(base.WebTokens || overrides.WebTokens
                ? { WebTokens: { ...(base.WebTokens ?? {}), ...(overrides.WebTokens ?? {}) } }
                : {}),
        });
    }

    private static evaluateGenerationPolicyValue(raw: unknown, label: string): EffectiveBrandGenerationPolicy {
        if (raw === null || raw === undefined) {
            return BrandKitEngine.cloneDefaultPolicy();
        }

        if (typeof raw !== 'object' || Array.isArray(raw)) {
            LogError(
                `[BrandKitEngine] GenerationPolicy for brand kit "${label}" is not a JSON object; failing closed.`
            );
            return BrandKitEngine.failClosedPolicy();
        }

        const allowImagesVal: unknown = Reflect.get(raw, 'AllowGeneratedImages');
        const allowVideoVal: unknown = Reflect.get(raw, 'AllowGeneratedVideo');
        const allowPeopleVal: unknown = Reflect.get(raw, 'AllowSyntheticPeople');
        const avoidSubjectsVal: unknown = Reflect.get(raw, 'AvoidSubjects');
        const stylePromptVal: unknown = Reflect.get(raw, 'StylePrompt');
        const maxCostVal: unknown = Reflect.get(raw, 'MaxGenerationCostPerRun');

        const effective: EffectiveBrandGenerationPolicy = {
            AllowGeneratedImages: BrandKitEngine.resolveBooleanValue(
                allowImagesVal,
                'AllowGeneratedImages' in raw,
                DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedImages
            ),
            AllowGeneratedVideo: BrandKitEngine.resolveBooleanValue(
                allowVideoVal,
                'AllowGeneratedVideo' in raw,
                DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedVideo
            ),
            AllowSyntheticPeople: BrandKitEngine.resolveBooleanValue(
                allowPeopleVal,
                'AllowSyntheticPeople' in raw,
                DEFAULT_BRAND_GENERATION_POLICY.AllowSyntheticPeople
            ),
            AvoidSubjects: Array.isArray(avoidSubjectsVal)
                ? avoidSubjectsVal.filter((item): item is string => typeof item === 'string')
                : [],
        };

        if (typeof stylePromptVal === 'string') {
            effective.StylePrompt = stylePromptVal;
        }
        if (
            typeof maxCostVal === 'number' &&
            Number.isFinite(maxCostVal) &&
            maxCostVal >= 0
        ) {
            effective.MaxGenerationCostPerRun = maxCostVal;
        }

        return effective;
    }

    private static resolveBooleanValue(
        val: unknown,
        hasKey: boolean,
        defaultValue: boolean
    ): boolean {
        if (!hasKey || val === undefined) {
            return defaultValue;
        }
        return typeof val === 'boolean' ? val : false;
    }

    private static cloneDefaultPolicy(): EffectiveBrandGenerationPolicy {
        return {
            AllowGeneratedImages: DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedImages,
            AllowGeneratedVideo: DEFAULT_BRAND_GENERATION_POLICY.AllowGeneratedVideo,
            AllowSyntheticPeople: DEFAULT_BRAND_GENERATION_POLICY.AllowSyntheticPeople,
            AvoidSubjects: [],
        };
    }

    private static failClosedPolicy(): EffectiveBrandGenerationPolicy {
        return {
            AllowGeneratedImages: false,
            AllowGeneratedVideo: false,
            AllowSyntheticPeople: false,
            AvoidSubjects: [],
        };
    }
}

/**
 * Registers `BrandKitEngine.Instance` as the process-wide `BrandKitResolver` for
 * `@memberjunction/theme-engine`, allowing `ThemeEngine.ResolveThemeWithBrandKit`
 * to resolve `Theme.BrandKitID` without creating a circular package dependency.
 */
export function LoadBrandKitThemeSync(): void {
    ThemeEngine.RegisterBrandKitResolver(() => BrandKitEngine.Instance);
}
