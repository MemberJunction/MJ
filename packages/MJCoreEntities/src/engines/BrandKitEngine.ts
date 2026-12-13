import {
    BaseEngine,
    BaseEnginePropertyConfig,
    IMetadataProvider,
    LogError,
    RunView,
    TransactionVariable,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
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

export type IBrandKitConfiguration = MJBrandKitVersionEntity_IBrandKitConfiguration;
export type IBrandKitAssetSnapshotItem = MJBrandKitVersionEntity_IBrandKitAssetSnapshotItem;
export type IBrandEditorialVoice = MJBrandKitVersionEntity_IBrandEditorialVoice;
export type IBrandWebTokens = MJBrandKitVersionEntity_IBrandWebTokens;
export type IBrandVersionTTSVoice = MJBrandKitVersionEntity_IBrandVersionTTSVoice;
export type IBrandVersionStyle = MJBrandKitVersionEntity_IBrandVersionStyle;
export type IBrandVersionGenerationPolicy = MJBrandKitVersionEntity_IBrandVersionGenerationPolicy;
export type IBrandCanonConceptRef = MJBrandKitVersionEntity_IBrandCanonConceptRef;
export type IBrandConfiguration = MJBrandEntity_IBrandConfiguration;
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
export interface ResolveBrandKitOptions {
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
export interface PublishBrandKitVersionOptions {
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
            if (!pinnedVersion) {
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
            const currentVersion = this.GetVersion(currentPublishedId);
            if (currentVersion && UUIDsEqual(currentVersion.BrandKitID, kit.ID)) {
                return this.buildResolvedFromVersion(kit, currentVersion, false);
            }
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

        const contextUser = options.publishedByUser ?? this.ContextUser;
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
            const draftVersion = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
            if (!(await draftVersion.Load(options.sourceDraftVersionId.trim()))) {
                return {
                    Success: false,
                    SupersededVersionIDs: [],
                    ErrorMessage: `Source draft version '${options.sourceDraftVersionId}' was not found.`,
                };
            }
            if (!UUIDsEqual(draftVersion.BrandKitID, kitEntity.ID)) {
                return {
                    Success: false,
                    SupersededVersionIDs: [],
                    ErrorMessage: `Source draft version '${options.sourceDraftVersionId}' does not belong to BrandKit '${kitEntity.ID}'.`,
                };
            }
            if (draftVersion.Status !== 'Draft') {
                return {
                    Success: false,
                    SupersededVersionIDs: [],
                    ErrorMessage: `Source version '${options.sourceDraftVersionId}' has Status '${draftVersion.Status}'; only 'Draft' versions may be promoted.`,
                };
            }
            baseSnapshotConfig = BrandKitEngine.cloneConfiguration(
                BrandKitEngine.readVersionConfiguration(draftVersion),
            );
            const draftAssets = BrandKitEngine.readVersionAssets(draftVersion);
            assetSnapshot = draftAssets.length > 0
                ? draftAssets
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
        this.syncLocalCacheAfterPublish(newVersion, supersededIds, kitEntity);

        return {
            Success: true,
            Version: newVersion,
            SupersededVersionIDs: supersededIds,
            BrandKit: kitEntity,
        };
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
        const canonRefs = Array.isArray(config.CanonConceptRefs) ? [...config.CanonConceptRefs] : [];

        return {
            Brand: brand,
            BrandKit: kit,
            BrandKitVersion: version,
            IsPinnedVersion: isPinnedVersion,
            VersionNumber: version.VersionNumber ?? null,
            Configuration: config,
            Style: config.Style ?? null,
            Voice: config.TTSVoice ?? null,
            EditorialVoice: config.EditorialVoice ?? null,
            GenerationPolicy: generationPolicy,
            NeverInvent: neverInvent,
            WebTokens: config.WebTokens ?? null,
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
        const canonRefs = Array.isArray(config.CanonConceptRefs) ? [...config.CanonConceptRefs] : [];

        return {
            Brand: brand,
            BrandKit: kit,
            BrandKitVersion: null,
            IsPinnedVersion: false,
            VersionNumber: null,
            Configuration: config,
            Style: config.Style ?? null,
            Voice: config.TTSVoice ?? null,
            EditorialVoice: config.EditorialVoice ?? null,
            GenerationPolicy: generationPolicy,
            NeverInvent: neverInvent,
            WebTokens: config.WebTokens ?? null,
            CanonConceptRefs: canonRefs,
            AssetSnapshot: assetSnapshot,
        };
    }

    private buildAssetSnapshotFromCache(brandKitId: string): IBrandKitAssetSnapshotItem[] {
        return this.GetAssets(brandKitId).map(asset => BrandKitEngine.toAssetSnapshotItem(asset));
    }

    private async buildAssetSnapshotFromProvider(
        brandKitId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<IBrandKitAssetSnapshotItem[]> {
        const cached = this.buildAssetSnapshotFromCache(brandKitId);
        if (cached.length > 0 || !BrandKitEngine.isRunViewProvider(provider)) {
            return cached;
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
        if (!res.Success || !res.Results) {
            return [];
        }
        return res.Results.map(asset => BrandKitEngine.toAssetSnapshotItem(asset));
    }

    private async loadVersionsForKit(
        brandKitId: string,
        provider: IMetadataProvider,
        contextUser: UserInfo | undefined,
    ): Promise<MJBrandKitVersionEntity[]> {
        const byId = new Map<string, MJBrandKitVersionEntity>();
        for (const cached of this.GetVersionsForKit(brandKitId)) {
            byId.set(cached.ID.toLowerCase(), cached);
        }
        if (BrandKitEngine.isRunViewProvider(provider)) {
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
            if (res.Success && res.Results) {
                for (const row of res.Results) {
                    byId.set(row.ID.toLowerCase(), row);
                }
            }
        }
        return Array.from(byId.values()).sort((a, b) => (b.VersionNumber ?? 0) - (a.VersionNumber ?? 0));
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
                candidateIds.Add(v.ID);
                if (typeof v.Save === 'function') {
                    result.push(v);
                } else {
                    const loaded = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
                    if (await loaded.Load(v.ID)) {
                        result.push(loaded);
                    }
                }
            }
        }

        const currentId = kit.CurrentPublishedVersionID?.trim();
        if (currentId && !candidateIds.Has(currentId)) {
            const loaded = await provider.GetEntityObject<MJBrandKitVersionEntity>('MJ: Brand Kit Versions', contextUser);
            if ((await loaded.Load(currentId)) && loaded.Status === 'Published') {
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
            let tg: Awaited<ReturnType<IMetadataProvider['CreateTransactionGroup']>> | null = null;
            try {
                tg = await provider.CreateTransactionGroup();
            } catch {
                // Provider does not implement CreateTransactionGroup (e.g. test harness) — fall back to compensating rollback
                tg = null;
            }

            if (tg) {
                try {
                    const versionHasId = Boolean(newVersion.ID && newVersion.ID.trim().length > 0);
                    newVersion.TransactionGroup = tg;
                    await newVersion.Save();
                    if (!versionHasId && typeof tg.AddVariable === 'function') {
                        tg.AddVariable(new TransactionVariable('publishedBrandKitVersionId', newVersion, 'ID', 'Define'));
                    }

                    for (const prior of priorPublished) {
                        prior.Status = 'Superseded';
                        prior.TransactionGroup = tg;
                        await prior.Save();
                    }

                    kitEntity.CurrentPublishedVersionID = versionHasId ? newVersion.ID : '';
                    kitEntity.TransactionGroup = tg;
                    await kitEntity.Save();
                    if (!versionHasId && typeof tg.AddVariable === 'function') {
                        tg.AddVariable(
                            new TransactionVariable('publishedBrandKitVersionId', kitEntity, 'CurrentPublishedVersionID', 'Use'),
                        );
                    }

                    const committed = await tg.Submit();
                    if (!committed) {
                        return {
                            Success: false,
                            ErrorMessage:
                                kitEntity.LatestResult?.CompleteMessage ??
                                newVersion.LatestResult?.CompleteMessage ??
                                'TransactionGroup commit failed while publishing BrandKitVersion.',
                        };
                    }
                    return { Success: true };
                } catch (err) {
                    return {
                        Success: false,
                        ErrorMessage: err instanceof Error ? err.message : String(err),
                    };
                }
            }
        }

        return this.commitPublishWithRollback(newVersion, priorPublished, kitEntity);
    }

    private async commitPublishWithRollback(
        newVersion: MJBrandKitVersionEntity,
        priorPublished: MJBrandKitVersionEntity[],
        kitEntity: MJBrandKitEntity,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        if (!(await newVersion.Save())) {
            return {
                Success: false,
                ErrorMessage: newVersion.LatestResult?.CompleteMessage ?? 'Failed to save new BrandKitVersion.',
            };
        }

        const transitioned: Array<{ entity: MJBrandKitVersionEntity; previousStatus: MJBrandKitVersionEntity['Status'] }> = [];
        for (const prior of priorPublished) {
            const previousStatus = prior.Status;
            prior.Status = 'Superseded';
            if (!(await prior.Save())) {
                const errMsg = prior.LatestResult?.CompleteMessage ?? `Failed to supersede prior BrandKitVersion '${prior.ID}'.`;
                prior.Status = previousStatus;
                await this.rollbackPublish(newVersion, transitioned);
                return { Success: false, ErrorMessage: errMsg };
            }
            transitioned.push({ entity: prior, previousStatus });
        }

        const previousCurrentId = kitEntity.CurrentPublishedVersionID;
        kitEntity.CurrentPublishedVersionID = newVersion.ID;
        if (!(await kitEntity.Save())) {
            const errMsg = kitEntity.LatestResult?.CompleteMessage ?? `Failed to update BrandKit.CurrentPublishedVersionID.`;
            kitEntity.CurrentPublishedVersionID = previousCurrentId;
            await this.rollbackPublish(newVersion, transitioned);
            return { Success: false, ErrorMessage: errMsg };
        }

        return { Success: true };
    }

    private async rollbackPublish(
        newVersion: MJBrandKitVersionEntity,
        transitioned: Array<{ entity: MJBrandKitVersionEntity; previousStatus: MJBrandKitVersionEntity['Status'] }>,
    ): Promise<void> {
        for (let i = transitioned.length - 1; i >= 0; i--) {
            const item = transitioned[i];
            item.entity.Status = item.previousStatus;
            try {
                await item.entity.Save();
            } catch (err) {
                LogError(`[BrandKitEngine] Rollback failed for BrandKitVersion '${item.entity.ID}': ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        try {
            if (typeof newVersion.Delete === 'function') {
                await newVersion.Delete();
            }
        } catch (err) {
            LogError(`[BrandKitEngine] Rollback delete failed for BrandKitVersion '${newVersion.ID}': ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private syncLocalCacheAfterPublish(
        newVersion: MJBrandKitVersionEntity,
        supersededIds: string[],
        kitEntity: MJBrandKitEntity,
    ): void {
        const supersededSet = new UUIDSet(supersededIds);
        const versions = this.BrandKitVersions;
        for (const cachedVersion of versions) {
            if (supersededSet.Has(cachedVersion.ID)) {
                cachedVersion.Status = 'Superseded';
            }
        }
        const alreadyInVersions = versions.some(v => UUIDsEqual(v.ID, newVersion.ID));
        if (!alreadyInVersions) {
            versions.push(newVersion);
        }
        if (this._brandKitVersions !== versions) {
            for (const v of this._brandKitVersions) {
                if (supersededSet.Has(v.ID)) {
                    v.Status = 'Superseded';
                }
            }
            if (!this._brandKitVersions.some(v => UUIDsEqual(v.ID, newVersion.ID))) {
                this._brandKitVersions.push(newVersion);
            }
        }
        const cachedKit = this.BrandKits.find(k => UUIDsEqual(k.ID, kitEntity.ID));
        if (cachedKit && cachedKit !== kitEntity) {
            cachedKit.CurrentPublishedVersionID = newVersion.ID;
        }
    }

    private static isRunViewProvider(provider: IMetadataProvider): boolean {
        return typeof (provider as { RunView?: unknown }).RunView === 'function';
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
        const raw = BrandKitEngine.safeReadTypedJson<IBrandKitConfiguration>(
            () => version.ConfigurationObject,
            () => version.Configuration,
        );
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return {};
        }
        return BrandKitEngine.cloneConfiguration(raw);
    }

    private static readVersionAssets(version: MJBrandKitVersionEntity): IBrandKitAssetSnapshotItem[] {
        const raw = BrandKitEngine.safeReadTypedJson<IBrandKitAssetSnapshotItem[]>(
            () => version.AssetSnapshotObject,
            () => version.AssetSnapshot,
        );
        if (!Array.isArray(raw)) {
            return [];
        }
        return raw.map(item => ({ ...item }));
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
        const generationPolicy = BrandKitEngine.safeReadTypedJson(
            () => kit.GenerationPolicyObject,
            () => kit.GenerationPolicy,
        );
        const neverInvent = BrandKitEngine.safeReadTypedJson(
            () => kit.NeverInventObject,
            () => kit.NeverInvent,
        );

        return {
            ...(style ? { Style: style } : {}),
            ...(ttsVoice ? { TTSVoice: ttsVoice } : {}),
            ...(extra?.EditorialVoice ? { EditorialVoice: extra.EditorialVoice } : {}),
            ...(generationPolicy ? { GenerationPolicy: generationPolicy } : {}),
            ...(Array.isArray(neverInvent) ? { NeverInvent: [...neverInvent] } : {}),
            ...(Array.isArray(extra?.CanonConceptRefs) ? { CanonConceptRefs: [...extra.CanonConceptRefs] } : {}),
            ...(extra?.WebTokens ? { WebTokens: extra.WebTokens } : {}),
            ...(extra?.Custom ? { Custom: extra.Custom } : {}),
        };
    }

    private static cloneConfiguration(config: IBrandKitConfiguration): IBrandKitConfiguration {
        return {
            ...(config.Style ? { Style: { ...config.Style } } : {}),
            ...(config.TTSVoice ? { TTSVoice: { ...config.TTSVoice } } : {}),
            ...(config.EditorialVoice ? { EditorialVoice: { ...config.EditorialVoice } } : {}),
            ...(config.GenerationPolicy ? { GenerationPolicy: { ...config.GenerationPolicy } } : {}),
            ...(Array.isArray(config.NeverInvent) ? { NeverInvent: [...config.NeverInvent] } : {}),
            ...(Array.isArray(config.CanonConceptRefs) ? { CanonConceptRefs: config.CanonConceptRefs.map(r => ({ ...r })) } : {}),
            ...(config.WebTokens ? { WebTokens: { ...config.WebTokens } } : {}),
            ...(config.Custom ? { Custom: { ...config.Custom } } : {}),
        };
    }

    private static mergeConfigurationOverrides(
        base: IBrandKitConfiguration,
        overrides?: Partial<IBrandKitConfiguration>,
    ): IBrandKitConfiguration {
        if (!overrides) {
            return base;
        }
        return {
            ...base,
            ...overrides,
            ...(base.Style || overrides.Style ? { Style: { ...(base.Style ?? { Palette: [], Typography: [] }), ...(overrides.Style ?? {}) } } : {}),
            ...(base.EditorialVoice || overrides.EditorialVoice
                ? { EditorialVoice: { ...(base.EditorialVoice ?? {}), ...(overrides.EditorialVoice ?? {}) } }
                : {}),
            ...(base.WebTokens || overrides.WebTokens
                ? { WebTokens: { ...(base.WebTokens ?? {}), ...(overrides.WebTokens ?? {}) } }
                : {}),
        };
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
