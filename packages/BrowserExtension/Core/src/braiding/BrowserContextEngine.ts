/**
 * @fileoverview `BrowserContextEngine` — Multi-App Context "Braiding" Engine for the
 * MemberJunction Browser Extension.
 *
 * Extends {@link BaseSingleton} from `@memberjunction/global` and performs two-stage
 * batched `RunViews()` resolution:
 * - **Stage 1 (Anchor Entity Resolution):** Matches the active tab URL against declarative
 *   {@link BrowserContextRuleSpec} rules, extracts page signals via {@link BaseBrowserPageExtractor}
 *   (or a `@RegisterClass`-registered custom extractor such as {@link LinkedInPageExtractor}),
 *   and executes a single batched `RunViews()` call to resolve Anchor Entities (`Organizations`,
 *   `People`, etc.).
 * - **Stage 2 (Cross-App Facet Braiding):** For every matched Anchor Entity, collects all
 *   {@link BrowserEntityFacetSpec} declarations targeting that `AnchorEntityName` across all
 *   installed Open Apps (CRM, Recruiting, Assessments, Tasks, Portal) and executes
 *   a second single batched `RunViews()` call in parallel.
 * - **Page-to-Entity Diffing & 1-Click Capture:** Computes field-level diffs (`add`, `update`,
 *   `unchanged`) between extracted page metadata and the MJ entity record, or surfaces a 1-click
 *   creation candidate when no record exists yet (`AllowCreateIfUnmatched: true`).
 *
 * @module @memberjunction/browser-extension-core
 */

import {
    BaseEntity,
    CompositeKey,
    type EntityInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    Metadata,
    RunView,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import type {
    AmbiguousPageEntityMatch,
    BraidedEntityContextMatch,
    BraidedEntityFacetItem,
    BraidedEntityFacetResult,
    BraidedPageContextPayload,
    BrowserAnchorEntityMatch,
    BrowserAnchorMatchConfidence,
    BrowserContextExactSignalMatchSpec,
    BrowserContextLookupError,
    BrowserContextRuleSpec,
    BrowserEntityFacetSpec,
    BrowserEntityFieldDiff,
    BrowserFacetCardFieldFormat,
    BrowserPageStateSnapshot,
    TruncatedPageEntityLookup,
    UnmatchedPageEntityCandidate,
} from '../types/extension-types.js';
import {
    BaseBrowserPageExtractor,
    ExtractRegistrableDomain,
    type ExtractedPageSignals,
} from './BaseBrowserPageExtractor.js';
import { LoadStandardPageExtractor, StandardPageExtractor } from './StandardPageExtractor.js';
import { ExtractLinkedInHandle, LoadLinkedInPageExtractor } from './LinkedInPageExtractor.js';
import {
    REFERENCE_BROWSER_CONTEXT_RULES,
    REFERENCE_BROWSER_ENTITY_FACETS,
} from './ReferenceOpenAppConfigs.js';
import {
    BaseExtensionContextProvider,
    BuildProviderQuickActionCompositeKey,
    ExtensionContextProviderRegistry,
    MatchesBrowserContextRuleUrl,
    type ExtensionQuickAction,
    type MergedExtensionBraidingConfig,
} from './BaseExtensionContextProvider.js';
import { LoadReferenceExtensionContextProviders } from './ReferenceContextProviders.js';

// Ensure standard/LinkedIn extractors and reference context providers are registered in ClassFactory
LoadStandardPageExtractor();
LoadLinkedInPageExtractor();
LoadReferenceExtensionContextProviders();

const ENTITY_NOT_FOUND_IN_METADATA_PATTERN = /\bentity\b[^.\n]*\bnot found in metadata\b/i;

/**
 * Returns `true` when an error message from MemberJunction `RunView` / metadata lookup indicates
 * that the requested entity is not installed in the active workspace's metadata (e.g. an optional
 * Open App such as BizApps Common is absent) rather than a transient SQL, permission, or network error.
 */
export function IsEntityNotFoundInMetadataError(errorMessage: string | undefined): boolean {
    if (!errorMessage) {
        return false;
    }
    return ENTITY_NOT_FOUND_IN_METADATA_PATTERN.test(errorMessage);
}

/**
 * Lightweight row returned by a batched view query.
 */
export type BrowserEntityViewRow = Record<string, string | number | boolean | null | undefined>;

/**
 * Single column/value pair belonging to a row's primary key (e.g., returned by GraphQL
 * `RunViews.Results[].PrimaryKey { FieldName Value }`).
 */
export interface BrowserEntityPrimaryKeyPair {
    FieldName: string;
    Value: string | number | boolean | null;
}

/**
 * Result of a single view query within `IBrowserEntityViewRunner.RunViews`.
 */
export interface BrowserEntityViewResult {
    Success: boolean;
    Results: BrowserEntityViewRow[];
    /**
     * Optional per-row primary key pairs parallel to `Results` (e.g. preserved from GraphQL
     * `RunViews.Results[].PrimaryKey`). Takes precedence over entity metadata and `ID` fallback.
     */
    RowPrimaryKeys?: Array<readonly BrowserEntityPrimaryKeyPair[] | null>;
    TotalRowCount: number;
    ErrorMessage?: string;
}

/**
 * Resolves the canonical compact record key (`CompositeKey.ToCompactURLSegment()`) for a
 * `ResultType: 'simple'` entity view row using (in priority order):
 * 1. Explicit per-row `PrimaryKey` pairs (e.g., from GraphQL `RunViews.Results[].PrimaryKey`).
 * 2. Entity metadata (`EntityInfo.PrimaryKeys` via `CompositeKey.FromEntityRecord`), supporting
 *    single non-`ID` primary keys (e.g., `individual_id`) and composite keys (`OrderID|100||LineNo|2`).
 * 3. Fallback to an `ID` / `Id` / `id` column on the row ONLY when neither explicit `PrimaryKey`
 *    pairs nor `EntityInfo` with declared `PrimaryKeys` are available.
 *
 * Returns `null` when a key cannot be resolved so callers fail closed instead of fabricating a key
 * or treating an existing record as missing.
 */
export function ResolveRecordKeyFromRow(
    row: BrowserEntityViewRow,
    entityInfo?: EntityInfo | null,
    rowPrimaryKeyPairs?: readonly BrowserEntityPrimaryKeyPair[] | null
): { Key: CompositeKey; RecordID: string } | null {
    if (Array.isArray(rowPrimaryKeyPairs) && rowPrimaryKeyPairs.length > 0) {
        const normalizedPairs: Array<{ FieldName: string; Value: string | number | boolean }> = [];
        let allValid = true;
        for (const pair of rowPrimaryKeyPairs) {
            const fieldName = typeof pair?.FieldName === 'string' ? pair.FieldName.trim() : '';
            const rawVal = pair?.Value;
            if (!fieldName || rawVal === null || rawVal === undefined) {
                allValid = false;
                break;
            }
            const normalizedVal = typeof rawVal === 'string' ? rawVal.trim() : rawVal;
            if (typeof normalizedVal === 'string' && normalizedVal.length === 0) {
                allValid = false;
                break;
            }
            normalizedPairs.push({ FieldName: fieldName, Value: normalizedVal });
        }
        if (allValid && normalizedPairs.length > 0) {
            const key = CompositeKey.FromKeyValuePairs(normalizedPairs);
            const recordId = key.ToCompactURLSegment().trim();
            if (recordId.length > 0) {
                return { Key: key, RecordID: recordId };
            }
        }
    }

    if (entityInfo && Array.isArray(entityInfo.PrimaryKeys) && entityInfo.PrimaryKeys.length > 0) {
        const rowKeysLower = new Map<string, string>();
        for (const rowKey of Object.keys(row)) {
            rowKeysLower.set(rowKey.toLowerCase(), rowKey);
        }
        const recordForKey: Record<string, unknown> = {};
        for (const pk of entityInfo.PrimaryKeys) {
            let rawVal = row[pk.Name];
            if (rawVal === undefined) {
                const matchedKey = rowKeysLower.get(pk.Name.toLowerCase());
                if (matchedKey !== undefined) {
                    rawVal = row[matchedKey];
                }
            }
            if (rawVal === null || rawVal === undefined) {
                return null;
            }
            const normalizedVal = typeof rawVal === 'string' ? rawVal.trim() : rawVal;
            if (typeof normalizedVal === 'string' && normalizedVal.length === 0) {
                return null;
            }
            recordForKey[pk.Name] = normalizedVal;
        }
        const key = CompositeKey.FromEntityRecord(entityInfo, recordForKey);
        const recordId = key.ToCompactURLSegment().trim();
        return recordId.length > 0 ? { Key: key, RecordID: recordId } : null;
    }

    const fallbackField =
        row['ID'] !== undefined
            ? 'ID'
            : row['Id'] !== undefined
              ? 'Id'
              : row['id'] !== undefined
                ? 'id'
                : null;
    if (fallbackField !== null) {
        const rawId = row[fallbackField];
        const trimmed = rawId !== null && rawId !== undefined ? String(rawId).trim() : '';
        if (trimmed.length > 0) {
            const key = CompositeKey.FromKeyValuePairs([{ FieldName: fallbackField, Value: trimmed }]);
            const recordId = key.ToCompactURLSegment().trim();
            if (recordId.length > 0) {
                return { Key: key, RecordID: recordId };
            }
        }
    }

    return null;
}

/**
 * Pluggable batched view runner interface (backed by MemberJunction `RunView.RunViews` in production
 * or an in-memory/mock runner in tests).
 */
export interface IBrowserEntityViewRunner {
    RunViews(params: RunViewParams[]): Promise<BrowserEntityViewResult[]>;
}

/**
 * Pluggable persistence adapter for 1-click Page-to-Entity creation and field enrichment.
 */
export interface IBrowserEntityPersistenceAdapter {
    CreateRecord(
        entityName: string,
        fields: Record<string, string>
    ): Promise<{ Success: boolean; RecordID?: string; ErrorMessage?: string }>;
    UpdateRecord(
        entityName: string,
        recordId: string,
        fields: Record<string, string>
    ): Promise<{ Success: boolean; ErrorMessage?: string }>;
}

/**
 * Default `IBrowserEntityViewRunner` delegating to MemberJunction's `RunView.RunViews()`.
 */
export class MJRunViewBatchAdapter implements IBrowserEntityViewRunner {
    private readonly provider?: IRunViewProvider;
    private readonly contextUser?: UserInfo;

    /**
     * Creates a batch view adapter bound to an optional provider and context user for server/client authorization.
     */
    public constructor(provider?: IRunViewProvider, contextUser?: UserInfo) {
        this.provider = provider;
        this.contextUser = contextUser;
    }

    public async RunViews(params: RunViewParams[]): Promise<BrowserEntityViewResult[]> {
        if (params.length === 0) {
            return [];
        }
        const rv = new RunView(this.provider);
        const rawResults = await rv.RunViews<BrowserEntityViewRow>(params, this.contextUser);
        return rawResults.map((r) => ({
            Success: r.Success,
            Results: r.Results ?? [],
            TotalRowCount: r.TotalRowCount ?? (r.Results ? r.Results.length : 0),
            ErrorMessage: r.ErrorMessage,
        }));
    }
}

/**
 * Default `IBrowserEntityPersistenceAdapter` delegating to MemberJunction's `Metadata.GetEntityObject()`
 * and `BaseEntity.SetMany()` / `Save()` for 1-click Page-to-Entity creation and field enrichment.
 */
export class MJMetadataPersistenceAdapter implements IBrowserEntityPersistenceAdapter {
    private readonly provider?: IMetadataProvider;
    private readonly contextUser?: UserInfo;

    /**
     * Creates a metadata persistence adapter bound to an optional provider and context user for authorization.
     */
    public constructor(provider?: IMetadataProvider, contextUser?: UserInfo) {
        this.provider = provider;
        this.contextUser = contextUser;
    }

    public async CreateRecord(
        entityName: string,
        fields: Record<string, string>
    ): Promise<{ Success: boolean; RecordID?: string; ErrorMessage?: string }> {
        try {
            const md = this.provider ?? new Metadata();
            const entity = await md.GetEntityObject<BaseEntity>(entityName, this.contextUser);
            entity.NewRecord();
            entity.SetMany(fields, true);
            const saved = await entity.Save();
            if (!saved) {
                return {
                    Success: false,
                    ErrorMessage:
                        entity.LatestResult?.CompleteMessage ||
                        `Failed to create "${entityName}" record.`,
                };
            }
            const pkVal = entity.PrimaryKey.ToCompactURLSegment();
            return {
                Success: true,
                RecordID: pkVal || undefined,
            };
        } catch (err: unknown) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }

    public async UpdateRecord(
        entityName: string,
        recordId: string,
        fields: Record<string, string>
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        try {
            const md = this.provider ?? new Metadata();
            const entity = await md.GetEntityObject<BaseEntity>(entityName, this.contextUser);
            const key = CompositeKey.FromRecordID(entity.EntityInfo, recordId);
            const loaded = await entity.InnerLoad(key);
            if (!loaded) {
                return {
                    Success: false,
                    ErrorMessage: `Could not load "${entityName}" record "${recordId}" for enrichment.`,
                };
            }
            entity.SetMany(fields, true);
            const saved = await entity.Save();
            if (!saved) {
                return {
                    Success: false,
                    ErrorMessage:
                        entity.LatestResult?.CompleteMessage ||
                        `Failed to update "${entityName}" record "${recordId}".`,
                };
            }
            return {
                Success: true,
            };
        } catch (err: unknown) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        }
    }
}

interface ProviderBraidingContribution {
    Provider: BaseExtensionContextProvider;
    Rules: BrowserContextRuleSpec[];
    Facets: BrowserEntityFacetSpec[];
    CustomExtractor: BaseBrowserPageExtractor | null;
}

interface PendingAnchorTargetHydration {
    EntityName: string;
    RecordID: string;
    ExtractedFields: Record<string, string>;
}

interface ResolvedAnchorEntry {
    Anchor: BrowserAnchorEntityMatch;
    Diffs: BrowserEntityFieldDiff[];
    PendingTargetHydration?: PendingAnchorTargetHydration;
}

interface RowWithPrimaryKey {
    Row: BrowserEntityViewRow;
    PrimaryKeyPairs?: readonly BrowserEntityPrimaryKeyPair[] | null;
}

interface ExactSignalFilterResult {
    Rows: RowWithPrimaryKey[];
    MissingFieldName?: string;
    IndeterminateCount?: number;
    IndeterminateFieldName?: string;
}

type ExactSignalTokenOutcome = 'match' | 'mismatch' | 'indeterminate';

type Stage1RuleMatchOutcome =
    | { Status: 'matched' | 'ambiguous' | 'unmatched' }
    | { Status: 'key-unresolved' | 'lookup-error'; EntityName: string; ErrorMessage: string }
    | { Status: 'truncated'; Truncation: TruncatedPageEntityLookup };

/**
 * Multi-App Context Braiding Engine (`BaseSingleton`).
 */
export class BrowserContextEngine extends BaseSingleton<BrowserContextEngine> {
    private manualRules: BrowserContextRuleSpec[] = [...REFERENCE_BROWSER_CONTEXT_RULES];
    private manualFacets: BrowserEntityFacetSpec[] = [...REFERENCE_BROWSER_ENTITY_FACETS];
    private rules: BrowserContextRuleSpec[] = [...REFERENCE_BROWSER_CONTEXT_RULES];
    private facets: BrowserEntityFacetSpec[] = [...REFERENCE_BROWSER_ENTITY_FACETS];
    private readonly providerContributions = new Map<string, ProviderBraidingContribution>();
    private activeProviders: BaseExtensionContextProvider[] = [];
    private hasConfiguredProviders = false;
    private customExtractorsByRuleName: Record<string, BaseBrowserPageExtractor> = {};
    private viewRunner: IBrowserEntityViewRunner = new MJRunViewBatchAdapter();
    private persistenceAdapter: IBrowserEntityPersistenceAdapter | null = new MJMetadataPersistenceAdapter();
    private metadataProvider?: IMetadataProvider;
    private readonly defaultExtractor = new StandardPageExtractor();

    protected constructor() {
        super();
    }

    /**
     * Singleton instance of `BrowserContextEngine`.
     */
    public static get Instance(): BrowserContextEngine {
        return super.getInstance<BrowserContextEngine>();
    }

    /**
     * Configures the active context rules and entity facets (e.g., merged from `IAgentSettings.BrowserExtension`
     * and installed Open Apps).
     */
    public Configure(options: {
        ContextRules?: BrowserContextRuleSpec[];
        EntityFacets?: BrowserEntityFacetSpec[];
        ViewRunner?: IBrowserEntityViewRunner;
        PersistenceAdapter?: IBrowserEntityPersistenceAdapter | null;
        MetadataProvider?: IMetadataProvider | null;
    }): void {
        if (options.ContextRules !== undefined) {
            this.manualRules = [...options.ContextRules];
            this.providerContributions.clear();
            this.activeProviders = [];
            this.hasConfiguredProviders = false;
        }
        if (options.EntityFacets !== undefined) {
            this.manualFacets = [...options.EntityFacets];
        }
        if (options.ViewRunner) {
            this.viewRunner = options.ViewRunner;
        }
        if (options.PersistenceAdapter !== undefined) {
            this.persistenceAdapter = options.PersistenceAdapter;
        }
        if (options.MetadataProvider !== undefined) {
            this.metadataProvider = options.MetadataProvider ?? undefined;
        }
        if (options.ContextRules !== undefined || options.EntityFacets !== undefined) {
            this.rebuildBraidingFromContributions();
        }
    }

    /**
     * Registers (or replaces by `ProviderKey`) a {@link BaseExtensionContextProvider} on
     * {@link ExtensionContextProviderRegistry} and updates its Stage 1 context rules, Stage 2
     * cross-app entity facets, and optional custom page extractor in this engine without
     * duplicating prior contributions for the same key.
     */
    public RegisterContextProvider(provider: BaseExtensionContextProvider): void {
        ExtensionContextProviderRegistry.Instance.RegisterProvider(provider);
        const normalizedKey = provider.ProviderKey.trim().toLowerCase();
        this.providerContributions.set(normalizedKey, this.buildProviderContribution(provider));
        this.hasConfiguredProviders = true;
        this.rebuildBraidingFromContributions();
    }

    /**
     * Configures this engine directly from {@link ExtensionContextProviderRegistry.BuildMergedBraidingConfig}
     * so Stage 1 & Stage 2 batched `RunViews()` execute only the active providers' rules and facets
     * under the configured `ViewRunner` (preserving user RLS/FLS).
     */
    public ConfigureFromProviders(options?: {
        EnabledProviderKeys?: readonly string[];
        ExactProviderKeys?: boolean;
        AdditionalContextRules?: readonly BrowserContextRuleSpec[];
        ViewRunner?: IBrowserEntityViewRunner;
        PersistenceAdapter?: IBrowserEntityPersistenceAdapter | null;
        MetadataProvider?: IMetadataProvider | null;
    }): MergedExtensionBraidingConfig {
        const merged = ExtensionContextProviderRegistry.Instance.BuildMergedBraidingConfig(
            options?.EnabledProviderKeys,
            options?.ExactProviderKeys !== undefined
                ? { ExactProviderKeys: options.ExactProviderKeys }
                : undefined
        );
        this.manualRules = options?.AdditionalContextRules
            ? [...options.AdditionalContextRules]
            : [];
        this.manualFacets = [];
        this.providerContributions.clear();
        for (const provider of merged.Providers) {
            const key = provider.ProviderKey.trim().toLowerCase();
            this.providerContributions.set(key, this.buildProviderContribution(provider));
        }
        this.hasConfiguredProviders = true;
        this.rebuildBraidingFromContributions();
        if (options?.ViewRunner) {
            this.viewRunner = options.ViewRunner;
        }
        if (options?.PersistenceAdapter !== undefined) {
            this.persistenceAdapter = options.PersistenceAdapter;
        }
        if (options?.MetadataProvider !== undefined) {
            this.metadataProvider = options.MetadataProvider ?? undefined;
        }
        return merged;
    }

    /**
     * Returns the currently active {@link BaseExtensionContextProvider} instances configured on this engine.
     */
    public GetActiveContextProviders(): readonly BaseExtensionContextProvider[] {
        return this.activeProviders;
    }

    /**
     * Collects deduplicated contextual quick actions from all active providers matching the current
     * page snapshot URL and resolved entity match.
     *
     * Each provider's `MatchesUrl` and `GetQuickActions` calls are isolated in a `try/catch` so a
     * throwing third-party provider is logged and skipped without disrupting healthy providers or
     * aborting host context assembly.
     */
    public GetQuickActionsForContext(
        snapshot: BrowserPageStateSnapshot,
        match: BraidedEntityContextMatch | null
    ): ExtensionQuickAction[] {
        const providers = this.hasConfiguredProviders
            ? this.activeProviders
            : this.activeProviders.length > 0
              ? this.activeProviders
              : ExtensionContextProviderRegistry.Instance.GetActiveProviders();
        const actions: ExtensionQuickAction[] = [];
        const seenKeys = new Set<string>();
        for (const provider of providers) {
            const providerKey = provider.ProviderKey.trim();
            try {
                if (!provider.MatchesUrl(snapshot.Url)) {
                    continue;
                }
                const contributed = provider.GetQuickActions({ Snapshot: snapshot, Match: match });
                for (const action of contributed) {
                    const owningProviderKey = (action.ProviderKey ?? providerKey).trim();
                    const compositeKey = BuildProviderQuickActionCompositeKey(
                        owningProviderKey,
                        action.ActionKey
                    );
                    if (!seenKeys.has(compositeKey)) {
                        seenKeys.add(compositeKey);
                        actions.push({
                            ...action,
                            ProviderKey: owningProviderKey,
                        });
                    }
                }
            } catch (err: unknown) {
                console.warn(
                    `[BrowserContextEngine] Provider "${providerKey || provider.ProviderKey}" failed in GetQuickActionsForContext:`,
                    err
                );
            }
        }
        return actions;
    }

    /**
     * Registers additional Open App context rules and facets without replacing existing ones.
     */
    public RegisterOpenAppBraiding(
        rules: BrowserContextRuleSpec[],
        facets: BrowserEntityFacetSpec[]
    ): void {
        this.manualRules = [...this.manualRules, ...rules];
        this.manualFacets = [...this.manualFacets, ...facets];
        this.rebuildBraidingFromContributions();
    }

    private buildProviderContribution(provider: BaseExtensionContextProvider): ProviderBraidingContribution {
        let rules: BrowserContextRuleSpec[] = [];
        try {
            rules = provider.GetContextRules().map((rule) => ({
                ...rule,
                Priority: rule.Priority ?? provider.Priority,
            }));
        } catch (err: unknown) {
            console.warn(
                `[BrowserContextEngine] Provider "${provider.ProviderKey}" failed in GetContextRules:`,
                err
            );
        }

        let facets: BrowserEntityFacetSpec[] = [];
        try {
            facets = provider.GetEntityFacets().map((facet) => ({
                ...facet,
                ProviderKey: facet.ProviderKey ?? provider.ProviderKey,
                OpenAppSlug: facet.OpenAppSlug ?? provider.OpenAppSlug,
                CardTemplate: { ...facet.CardTemplate },
            }));
        } catch (err: unknown) {
            console.warn(
                `[BrowserContextEngine] Provider "${provider.ProviderKey}" failed in GetEntityFacets:`,
                err
            );
        }

        let customExtractor: BaseBrowserPageExtractor | null = null;
        try {
            customExtractor = provider.GetCustomExtractor();
        } catch (err: unknown) {
            console.warn(
                `[BrowserContextEngine] Provider "${provider.ProviderKey}" failed in GetCustomExtractor:`,
                err
            );
        }

        return {
            Provider: provider,
            Rules: rules,
            Facets: facets,
            CustomExtractor: customExtractor,
        };
    }

    private rebuildBraidingFromContributions(): void {
        const orderedContributions = Array.from(this.providerContributions.values()).sort((a, b) => {
            if (a.Provider.Priority !== b.Provider.Priority) {
                return a.Provider.Priority - b.Provider.Priority;
            }
            return a.Provider.ProviderKey.localeCompare(b.Provider.ProviderKey);
        });
        this.activeProviders = orderedContributions.map((c) => c.Provider);
        const nextRules: BrowserContextRuleSpec[] = [...this.manualRules];
        const nextFacets: BrowserEntityFacetSpec[] = [...this.manualFacets];
        const nextExtractors: Record<string, BaseBrowserPageExtractor> = {};

        for (const contribution of orderedContributions) {
            for (const rule of contribution.Rules) {
                nextRules.push(rule);
                if (contribution.CustomExtractor) {
                    nextExtractors[rule.Name] = contribution.CustomExtractor;
                }
            }
            for (const facet of contribution.Facets) {
                nextFacets.push(facet);
            }
        }

        nextRules.sort((a, b) => (a.Priority ?? 100) - (b.Priority ?? 100));
        this.rules = nextRules;
        this.facets = nextFacets;
        this.customExtractorsByRuleName = nextExtractors;
    }

    /**
     * Returns the currently configured context rules sorted by ascending `Priority`.
     */
    public GetContextRules(): readonly BrowserContextRuleSpec[] {
        return this.rules;
    }

    /**
     * Returns the currently configured entity facets.
     */
    public GetEntityFacets(): readonly BrowserEntityFacetSpec[] {
        return this.facets;
    }

    /**
     * Resolves the full Multi-App Braided Context for a page snapshot in at most two batched
     * `RunViews()` calls (Stage 1: Anchor Entities; Stage 2: Cross-App Entity Facets).
     *
     * Pass `options.ShouldQueryRule`, `options.ShouldQueryEntity`, and/or `options.ShouldQueryFacet`
     * to skip rules, related lookups, and facets whose target entities are not installed in the
     * active workspace metadata so absent optional Open Apps are never reported as outages.
     */
    public async ResolveBraidedContext(
        snapshot: BrowserPageStateSnapshot,
        options?: {
            ShouldQueryRule?: (rule: BrowserContextRuleSpec) => boolean;
            ShouldQueryEntity?: (entityName: string) => boolean;
            ShouldQueryFacet?: (facet: BrowserEntityFacetSpec) => boolean;
            MetadataProvider?: IMetadataProvider | null;
            ResolveEntityInfo?: (entityName: string) => EntityInfo | undefined;
        }
    ): Promise<BraidedPageContextPayload> {
        const resolveEntity = (entityName: string): EntityInfo | undefined =>
            this.resolveEntityInfo(entityName, options);
        const matchingRules = this.findMatchingRules(snapshot.Url).filter((rule) => {
            if (options?.ShouldQueryRule && !options.ShouldQueryRule(rule)) {
                return false;
            }
            if (options?.ShouldQueryEntity && !options.ShouldQueryEntity(rule.TargetEntityName)) {
                return false;
            }
            return true;
        });
        if (matchingRules.length === 0) {
            return {
                PageSnapshot: snapshot,
                Matches: [],
                UnmatchedCandidates: [],
                LookupErrors: [],
                AmbiguousCandidates: [],
                TruncatedLookups: [],
                ResolvedAtIso: new Date().toISOString(),
            };
        }

        // Prepare Stage 1 queries for all matching rules that produce a primary and/or related filter
        const stage1Entries: Array<{
            Rule: BrowserContextRuleSpec;
            Extracted: ExtractedPageSignals;
            PrimaryFilter: string | null;
            PrimaryParamIndex: number | null;
            RelatedFilter: string | null;
            RelatedParamIndex: number | null;
        }> = [];
        const stage1Params: RunViewParams[] = [];
        const lookupErrors: BrowserContextLookupError[] = [];

        for (const rule of matchingRules) {
            const extractor = this.resolveExtractor(rule.CustomExtractorClass, rule.Name);
            let extracted: ExtractedPageSignals;
            try {
                extracted = extractor.Extract(snapshot, rule);
            } catch (err: unknown) {
                console.warn(
                    `[BrowserContextEngine] Extractor failed for rule "${rule.Name}":`,
                    err
                );
                lookupErrors.push({
                    RuleName: rule.Name,
                    EntityName: rule.TargetEntityName,
                    ErrorMessage: `Page signal extraction failed for "${rule.TargetEntityName}".`,
                });
                continue;
            }
            const primaryFilter = this.interpolateFilterTemplate(
                rule.LookupFilterTemplate,
                extracted.SignalsByKey
            );
            const canQueryRelated =
                Boolean(rule.RelatedLookup) &&
                (!options?.ShouldQueryEntity ||
                    options.ShouldQueryEntity(rule.RelatedLookup!.EntityName));
            const relatedFilter =
                canQueryRelated && rule.RelatedLookup
                    ? this.interpolateFilterTemplate(
                          rule.RelatedLookup.FilterTemplate,
                          extracted.SignalsByKey
                      )
                    : null;
            if (!primaryFilter && !relatedFilter) {
                continue;
            }
            const DEFAULT_STAGE1_MAX_ROWS = 5; // Default Stage 1 lookup batch cap per rule
            const MIN_UNIQUE_MATCH_ROWS = 2; // Floor so RequireUniquePrimaryMatch can detect duplicates
            let primaryParamIndex: number | null = null;
            if (primaryFilter) {
                primaryParamIndex = stage1Params.length;
                const requestedPrimaryMaxRows = rule.MaxRows ?? DEFAULT_STAGE1_MAX_ROWS;
                stage1Params.push({
                    EntityName: rule.TargetEntityName,
                    ExtraFilter: primaryFilter,
                    MaxRows: rule.RequireUniquePrimaryMatch
                        ? Math.max(requestedPrimaryMaxRows, MIN_UNIQUE_MATCH_ROWS)
                        : requestedPrimaryMaxRows,
                    ResultType: 'simple',
                });
            }
            let relatedParamIndex: number | null = null;
            if (relatedFilter && rule.RelatedLookup) {
                relatedParamIndex = stage1Params.length;
                const requestedRelatedMaxRows =
                    rule.RelatedLookup.MaxRows ?? rule.MaxRows ?? DEFAULT_STAGE1_MAX_ROWS;
                stage1Params.push({
                    EntityName: rule.RelatedLookup.EntityName,
                    ExtraFilter: relatedFilter,
                    MaxRows: rule.RequireUniquePrimaryMatch
                        ? Math.max(requestedRelatedMaxRows, MIN_UNIQUE_MATCH_ROWS)
                        : requestedRelatedMaxRows,
                    ResultType: 'simple',
                });
            }
            stage1Entries.push({
                Rule: rule,
                Extracted: extracted,
                PrimaryFilter: primaryFilter,
                PrimaryParamIndex: primaryParamIndex,
                RelatedFilter: relatedFilter,
                RelatedParamIndex: relatedParamIndex,
            });
        }

        if (stage1Entries.length === 0) {
            return {
                PageSnapshot: snapshot,
                Matches: [],
                UnmatchedCandidates: [],
                LookupErrors: lookupErrors,
                AmbiguousCandidates: [],
                TruncatedLookups: [],
                ResolvedAtIso: new Date().toISOString(),
            };
        }

        // Stage 1: Single batched RunViews() call for all candidate Anchor Entities (plus related lookups)
        const stage1Results = await this.viewRunner.RunViews(stage1Params);

        const resolvedAnchors: ResolvedAnchorEntry[] = [];
        const unmatchedCandidates: UnmatchedPageEntityCandidate[] = [];
        const ambiguousCandidates: AmbiguousPageEntityMatch[] = [];
        const truncatedLookups: TruncatedPageEntityLookup[] = [];
        const fallbackEntries: Array<{
            Rule: BrowserContextRuleSpec;
            Extracted: ExtractedPageSignals;
            FallbackFilter: string;
            Stage1Truncation: TruncatedPageEntityLookup | null;
        }> = [];

        for (const entry of stage1Entries) {
            const primaryRes =
                entry.PrimaryParamIndex !== null ? stage1Results[entry.PrimaryParamIndex] : undefined;
            const relatedRes =
                entry.RelatedParamIndex !== null ? stage1Results[entry.RelatedParamIndex] : undefined;

            const primaryNotInstalled =
                primaryRes !== undefined &&
                !primaryRes.Success &&
                IsEntityNotFoundInMetadataError(primaryRes.ErrorMessage);
            const relatedNotInstalled =
                relatedRes !== undefined &&
                !relatedRes.Success &&
                IsEntityNotFoundInMetadataError(relatedRes.ErrorMessage);

            // When the rule's target entity itself is not installed in workspace metadata, skip the
            // rule completely (never emit a LookupError, fallback query, or UnmatchedCandidate).
            if (primaryNotInstalled) {
                continue;
            }
            // If only the related lookup ran and its entity is not installed, skip without error.
            if (entry.PrimaryParamIndex === null && relatedNotInstalled) {
                continue;
            }

            const primaryFailed = primaryRes !== undefined && !primaryRes.Success;
            // Treat an absent related-lookup entity as skipped rather than a workspace outage so
            // the primary target entity's match, ambiguous, or unmatched outcome still surfaces cleanly.
            const effectiveRelatedRes = relatedNotInstalled ? undefined : relatedRes;
            const relatedFailed = effectiveRelatedRes !== undefined && !effectiveRelatedRes.Success;

            const outcome = this.collectStage1RuleMatches(
                entry.Rule,
                entry.Extracted,
                primaryRes,
                effectiveRelatedRes,
                resolvedAnchors,
                ambiguousCandidates,
                false,
                primaryFailed || relatedFailed,
                resolveEntity
            );
            if (outcome.Status === 'matched') {
                continue;
            }

            // F-5: When nothing matched and ANY executed Stage 1 query for the rule failed with a
            // real error (permission, SQL, network), report a LookupError and never emit an UnmatchedCandidate.
            if (primaryFailed || relatedFailed) {
                const failingRes = primaryFailed ? primaryRes : effectiveRelatedRes;
                const failingEntity = primaryFailed
                    ? entry.Rule.TargetEntityName
                    : (entry.Rule.RelatedLookup?.EntityName ?? entry.Rule.TargetEntityName);
                lookupErrors.push({
                    RuleName: entry.Rule.Name,
                    EntityName: failingEntity,
                    ErrorMessage:
                        failingRes?.ErrorMessage ||
                        `Entity lookup failed for "${failingEntity}".`,
                });
                continue;
            }

            if (outcome.Status === 'key-unresolved' || outcome.Status === 'lookup-error') {
                lookupErrors.push({
                    RuleName: entry.Rule.Name,
                    EntityName: outcome.EntityName,
                    ErrorMessage: outcome.ErrorMessage,
                });
                continue;
            }

            if (outcome.Status === 'ambiguous') {
                continue;
            }

            if (outcome.Status === 'truncated') {
                truncatedLookups.push(outcome.Truncation);
                continue;
            }

            const stage1Truncation = this.detectStage1Truncation(
                entry.Rule,
                primaryRes,
                effectiveRelatedRes
            );

            const fallbackFilter = entry.Rule.FallbackLookupFilterTemplate
                ? this.interpolateFilterTemplate(
                      entry.Rule.FallbackLookupFilterTemplate,
                      entry.Extracted.SignalsByKey
                  )
                : null;
            if (fallbackFilter) {
                fallbackEntries.push({
                    Rule: entry.Rule,
                    Extracted: entry.Extracted,
                    FallbackFilter: fallbackFilter,
                    Stage1Truncation: stage1Truncation,
                });
            } else if (stage1Truncation) {
                truncatedLookups.push(stage1Truncation);
            } else {
                this.recordUnmatchedCandidateIfAllowed(entry.Rule, entry.Extracted, unmatchedCandidates);
            }
        }

        // Optional Stage 1 fallback pass for rules that succeeded with 0 rows and define FallbackLookupFilterTemplate
        if (fallbackEntries.length > 0) {
            const DEFAULT_FALLBACK_MAX_ROWS = 5; // Default fallback lookup batch cap per rule
            const MIN_UNIQUE_FALLBACK_ROWS = 2; // Floor so RequireUniquePrimaryMatch detects duplicates in fallback
            const fallbackParams: RunViewParams[] = fallbackEntries.map((fb) => {
                const requestedMaxRows = fb.Rule.MaxRows ?? DEFAULT_FALLBACK_MAX_ROWS;
                return {
                    EntityName: fb.Rule.TargetEntityName,
                    ExtraFilter: fb.FallbackFilter,
                    MaxRows: fb.Rule.RequireUniquePrimaryMatch
                        ? Math.max(requestedMaxRows, MIN_UNIQUE_FALLBACK_ROWS)
                        : requestedMaxRows,
                    ResultType: 'simple',
                };
            });
            const fallbackResults = await this.viewRunner.RunViews(fallbackParams);
            fallbackEntries.forEach((fb, idx) => {
                const fbRes = fallbackResults[idx];
                if (
                    fbRes !== undefined &&
                    !fbRes.Success &&
                    IsEntityNotFoundInMetadataError(fbRes.ErrorMessage)
                ) {
                    return;
                }
                const fbFailed = fbRes !== undefined && !fbRes.Success;
                const fbOutcome = this.collectStage1RuleMatches(
                    fb.Rule,
                    fb.Extracted,
                    fbRes,
                    undefined,
                    resolvedAnchors,
                    ambiguousCandidates,
                    true,
                    fbFailed,
                    resolveEntity
                );
                if (fbOutcome.Status === 'matched') {
                    return;
                }
                if (fbFailed) {
                    lookupErrors.push({
                        RuleName: fb.Rule.Name,
                        EntityName: fb.Rule.TargetEntityName,
                        ErrorMessage:
                            fbRes?.ErrorMessage ||
                            `Fallback entity lookup failed for "${fb.Rule.TargetEntityName}".`,
                    });
                    return;
                }
                if (fbOutcome.Status === 'key-unresolved' || fbOutcome.Status === 'lookup-error') {
                    lookupErrors.push({
                        RuleName: fb.Rule.Name,
                        EntityName: fbOutcome.EntityName,
                        ErrorMessage: fbOutcome.ErrorMessage,
                    });
                    return;
                }
                if (fbOutcome.Status === 'ambiguous') {
                    return;
                }
                if (fbOutcome.Status === 'truncated') {
                    truncatedLookups.push(fbOutcome.Truncation);
                    return;
                }
                const fbTruncation = this.isResultTruncated(fbRes)
                    ? {
                          RuleName: fb.Rule.Name,
                          EntityName: fb.Rule.TargetEntityName,
                          ReturnedCount: fbRes!.Results.length,
                          TotalRowCount: fbRes!.TotalRowCount,
                      }
                    : null;
                const effectiveTruncation = fb.Stage1Truncation ?? fbTruncation;
                if (effectiveTruncation) {
                    truncatedLookups.push(effectiveTruncation);
                } else {
                    this.recordUnmatchedCandidateIfAllowed(fb.Rule, fb.Extracted, unmatchedCandidates);
                }
            });
        }

        // Prefer exact 'identity' matches over 'name-only' matches while preserving ascending
        // rule priority order within each confidence tier (stable sort).
        resolvedAnchors.sort((a, b) => {
            const rankA = a.Anchor.MatchConfidence === 'name-only' ? 1 : 0;
            const rankB = b.Anchor.MatchConfidence === 'name-only' ? 1 : 0;
            return rankA - rankB;
        });

        // Stage 2: Collect target-row hydrations for anchors resolved solely via RelatedLookup
        // alongside all matching BrowserEntityFacetSpec across all resolved Anchor Entities,
        // executing both in a single batched RunViews() call.
        const targetHydrationPlan = this.buildTargetHydrationPlan(resolvedAnchors, resolveEntity);
        const DEFAULT_FACET_MAX_RECORDS = 5; // Default display cap per Stage 2 facet group
        const ROW_FILTER_OVERFETCH_MULTIPLIER = 5; // Over-fetch factor when client-side RowFilter narrows a widened SQL cutoff
        const ROW_FILTER_MAX_FETCH_ROWS = 50; // Upper bound for Stage 2 over-fetch when RowFilter is configured

        const stage2Plan: Array<{
            AnchorIndex: number;
            FacetSpec: BrowserEntityFacetSpec;
            DisplayLimit: number;
            FetchLimit: number;
            Params: RunViewParams;
        }> = [];

        resolvedAnchors.forEach((item, anchorIdx) => {
            const matchingFacets = this.facets.filter(
                (f) =>
                    f.AnchorEntityName.toLowerCase() === item.Anchor.EntityName.toLowerCase() &&
                    (!options?.ShouldQueryFacet || options.ShouldQueryFacet(f))
            );
            for (const facet of matchingFacets) {
                const safeId = EscapeSQLString(item.Anchor.RecordID);
                const fkFilter = `${facet.ForeignKeyField} = '${safeId}'`;
                const extraFilter = facet.ExtraFilter
                    ? `(${fkFilter}) AND (${facet.ExtraFilter})`
                    : fkFilter;
                const displayLimit = facet.MaxRecords ?? DEFAULT_FACET_MAX_RECORDS;
                const fetchLimit = facet.RowFilter
                    ? Math.min(
                          ROW_FILTER_MAX_FETCH_ROWS,
                          Math.max(displayLimit * ROW_FILTER_OVERFETCH_MULTIPLIER, displayLimit)
                      )
                    : displayLimit;

                stage2Plan.push({
                    AnchorIndex: anchorIdx,
                    FacetSpec: facet,
                    DisplayLimit: displayLimit,
                    FetchLimit: fetchLimit,
                    Params: {
                        EntityName: facet.FacetEntityName,
                        ExtraFilter: extraFilter,
                        OrderBy: facet.OrderBy,
                        MaxRows: fetchLimit,
                        ResultType: 'simple',
                    },
                });
            }
        });

        const facetsByAnchorIndex = new Map<number, BraidedEntityFacetResult[]>();
        resolvedAnchors.forEach((_, idx) => facetsByAnchorIndex.set(idx, []));

        const combinedStage2Params: RunViewParams[] = [
            ...targetHydrationPlan.map((h) => h.Params),
            ...stage2Plan.map((p) => p.Params),
        ];

        if (combinedStage2Params.length > 0) {
            const combinedResults = await this.viewRunner.RunViews(combinedStage2Params);
            const hydrationCount = targetHydrationPlan.length;

            if (hydrationCount > 0) {
                this.applyTargetHydrationResults(
                    resolvedAnchors,
                    targetHydrationPlan,
                    combinedResults.slice(0, hydrationCount),
                    resolveEntity
                );
            }

            const preparedFacets = stage2Plan
                .map((planItem, idx) => {
                    const res = combinedResults[hydrationCount + idx];
                    if (
                        res !== undefined &&
                        !res.Success &&
                        IsEntityNotFoundInMetadataError(res.ErrorMessage)
                    ) {
                        return null;
                    }
                    const failed = !res || !res.Success;
                    const rawRows = !failed ? this.pairRowsWithPrimaryKeys(res) : [];
                    let rowFilterFailed = false;
                    let filteredRows = rawRows;
                    if (!failed && planItem.FacetSpec.RowFilter) {
                        try {
                            filteredRows = rawRows.filter((entry) =>
                                planItem.FacetSpec.RowFilter!(entry.Row)
                            );
                        } catch (err: unknown) {
                            console.warn(
                                `[BrowserContextEngine] RowFilter failed for facet "${planItem.FacetSpec.CardTemplate.HeaderTitle}" (${planItem.FacetSpec.FacetEntityName}):`,
                                err
                            );
                            rowFilterFailed = true;
                            filteredRows = [];
                        }
                    }
                    const effectiveFailed = failed || rowFilterFailed;
                    const visibleRows = effectiveFailed
                        ? []
                        : filteredRows.slice(0, planItem.DisplayLimit);
                    const filteredOutCount = rawRows.length - filteredRows.length;
                    const totalCount = effectiveFailed
                        ? 0
                        : planItem.FacetSpec.RowFilter
                          ? rawRows.length < planItem.FetchLimit
                              ? filteredRows.length
                              : Math.max(filteredRows.length, (res.TotalRowCount ?? rawRows.length) - filteredOutCount)
                          : (res.TotalRowCount ?? rawRows.length);
                    const errorMessage = rowFilterFailed
                        ? 'Unavailable'
                        : failed
                          ? res?.ErrorMessage ||
                            `Unable to load "${planItem.FacetSpec.CardTemplate.HeaderTitle}".`
                          : undefined;
                    return { planItem, failed: effectiveFailed, visibleRows, totalCount, errorMessage };
                })
                .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

            const resolvedTitlesByFacetIndex = await this.resolveFacetTitleLookups(
                preparedFacets,
                options?.ShouldQueryEntity
            );

            preparedFacets.forEach((entry, idx) => {
                const facetResult = this.mapRowsToFacetResult(
                    entry.planItem.FacetSpec,
                    entry.visibleRows,
                    entry.totalCount,
                    entry.errorMessage,
                    resolvedTitlesByFacetIndex.get(idx),
                    resolveEntity(entry.planItem.FacetSpec.FacetEntityName)
                );
                facetsByAnchorIndex.get(entry.planItem.AnchorIndex)?.push(facetResult);
            });
        }

        const braidedMatches: BraidedEntityContextMatch[] = resolvedAnchors.map((item, idx) => ({
            Anchor: item.Anchor,
            Facets: facetsByAnchorIndex.get(idx) ?? [],
            FieldDiffs: item.Diffs,
        }));

        return {
            PageSnapshot: snapshot,
            Matches: braidedMatches,
            UnmatchedCandidates: unmatchedCandidates,
            LookupErrors: lookupErrors,
            AmbiguousCandidates: ambiguousCandidates,
            TruncatedLookups: truncatedLookups,
            ResolvedAtIso: new Date().toISOString(),
        };
    }

    /**
     * Computes field-level diffs (`add`, `update`, `unchanged`) between extracted page fields
     * and an existing MemberJunction entity record's fields.
     */
    public ComputeFieldDiffs(
        extractedPageFields: Record<string, string>,
        existingRecordFields: Record<string, string | number | boolean | null>
    ): BrowserEntityFieldDiff[] {
        const diffs: BrowserEntityFieldDiff[] = [];

        for (const [fieldName, rawPageValue] of Object.entries(extractedPageFields)) {
            const pageValue = rawPageValue.trim();
            if (!pageValue) {
                continue;
            }
            const existingRaw = existingRecordFields[fieldName];
            const currentEntityValue =
                existingRaw === null || existingRaw === undefined
                    ? null
                    : String(existingRaw).trim();

            if (!currentEntityValue) {
                diffs.push({
                    FieldName: fieldName,
                    FieldLabel: this.formatFieldLabel(fieldName),
                    CurrentEntityValue: null,
                    ExtractedPageValue: pageValue,
                    Status: 'add',
                    SelectedForApply: true,
                });
            } else if (currentEntityValue.toLowerCase() !== pageValue.toLowerCase()) {
                diffs.push({
                    FieldName: fieldName,
                    FieldLabel: this.formatFieldLabel(fieldName),
                    CurrentEntityValue: currentEntityValue,
                    ExtractedPageValue: pageValue,
                    Status: 'update',
                    SelectedForApply: true,
                });
            } else {
                diffs.push({
                    FieldName: fieldName,
                    FieldLabel: this.formatFieldLabel(fieldName),
                    CurrentEntityValue: currentEntityValue,
                    ExtractedPageValue: pageValue,
                    Status: 'unchanged',
                    SelectedForApply: false,
                });
            }
        }

        return diffs;
    }

    /**
     * Applies 1-click Page-to-Entity creation or field enrichment for the selected diff fields.
     */
    public async ApplyCaptureOrEnrichment(request: {
        EntityName: string;
        RecordID?: string;
        Diffs: BrowserEntityFieldDiff[];
    }): Promise<{ Success: boolean; RecordID?: string; UpdatedFields: string[]; ErrorMessage?: string }> {
        if (!this.persistenceAdapter) {
            return {
                Success: false,
                UpdatedFields: [],
                ErrorMessage: 'No IBrowserEntityPersistenceAdapter is configured on BrowserContextEngine.',
            };
        }

        const fieldsToApply: Record<string, string> = {};
        const updatedFields: string[] = [];

        for (const diff of request.Diffs) {
            if (diff.SelectedForApply && (diff.Status === 'add' || diff.Status === 'update')) {
                fieldsToApply[diff.FieldName] = diff.ExtractedPageValue;
                updatedFields.push(diff.FieldName);
            }
        }

        if (updatedFields.length === 0) {
            return {
                Success: true,
                RecordID: request.RecordID,
                UpdatedFields: [],
            };
        }

        if (request.RecordID) {
            const res = await this.persistenceAdapter.UpdateRecord(
                request.EntityName,
                request.RecordID,
                fieldsToApply
            );
            return {
                Success: res.Success,
                RecordID: request.RecordID,
                UpdatedFields: res.Success ? updatedFields : [],
                ErrorMessage: res.ErrorMessage,
            };
        }

        const createRes = await this.persistenceAdapter.CreateRecord(
            request.EntityName,
            fieldsToApply
        );
        return {
            Success: createRes.Success,
            RecordID: createRes.RecordID,
            UpdatedFields: createRes.Success ? updatedFields : [],
            ErrorMessage: createRes.ErrorMessage,
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Private helpers
    // ──────────────────────────────────────────────────────────────────────────

    private resolveEntityInfo(
        entityName: string,
        options?: {
            MetadataProvider?: IMetadataProvider | null;
            ResolveEntityInfo?: (entityName: string) => EntityInfo | undefined;
        }
    ): EntityInfo | undefined {
        if (options?.ResolveEntityInfo) {
            const resolved = options.ResolveEntityInfo(entityName);
            if (resolved) {
                return resolved;
            }
        }
        try {
            const md = options?.MetadataProvider ?? this.metadataProvider ?? Metadata.Provider;
            if (md && typeof md.EntityByName === 'function') {
                return md.EntityByName(entityName);
            }
        } catch {
            // Metadata provider may not be initialized in standalone unit tests
        }
        return undefined;
    }

    private pairRowsWithPrimaryKeys(res: BrowserEntityViewResult | undefined): RowWithPrimaryKey[] {
        if (!res?.Success || !Array.isArray(res.Results)) {
            return [];
        }
        return res.Results.map((row, idx) => ({
            Row: row,
            PrimaryKeyPairs: res.RowPrimaryKeys?.[idx] ?? null,
        }));
    }

    private collectStage1RuleMatches(
        rule: BrowserContextRuleSpec,
        extracted: ExtractedPageSignals,
        primaryRes: BrowserEntityViewResult | undefined,
        relatedRes: BrowserEntityViewResult | undefined,
        resolvedAnchors: ResolvedAnchorEntry[],
        ambiguousCandidates: AmbiguousPageEntityMatch[],
        isFallback: boolean,
        hasQueryFailure: boolean,
        resolveEntity: (entityName: string) => EntityInfo | undefined
    ): Stage1RuleMatchOutcome {
        const seenNormalizedKeys = new Set<string>();
        const targetEntityInfo = resolveEntity(rule.TargetEntityName);
        const primaryRowsRaw = this.pairRowsWithPrimaryKeys(primaryRes);
        const primaryMatchSpec = isFallback ? rule.FallbackExactSignalMatch : rule.ExactSignalMatch;
        const primaryFilter = this.filterRowsByExactSignalMatch(
            primaryRowsRaw,
            primaryMatchSpec,
            extracted
        );
        const primaryRowsById = this.indexPrimaryRowsByNormalizedId(
            primaryFilter.Rows,
            targetEntityInfo
        );

        const relatedSpec = rule.RelatedLookup;
        const relatedRowsRaw = relatedSpec ? this.pairRowsWithPrimaryKeys(relatedRes) : [];
        const relatedFilter: ExactSignalFilterResult = relatedSpec
            ? this.filterRowsByExactSignalMatch(relatedRowsRaw, relatedSpec.ExactSignalMatch, extracted)
            : { Rows: [] };

        const runPrimary = (): Stage1RuleMatchOutcome => {
            if (primaryFilter.MissingFieldName) {
                return {
                    Status: 'lookup-error',
                    EntityName: rule.TargetEntityName,
                    ErrorMessage: `Exact signal match column "${primaryFilter.MissingFieldName}" was absent from returned "${rule.TargetEntityName}" row(s).`,
                };
            }
            if (
                primaryFilter.IndeterminateCount &&
                (primaryFilter.Rows.length === 0 || rule.RequireUniquePrimaryMatch)
            ) {
                return {
                    Status: 'lookup-error',
                    EntityName: rule.TargetEntityName,
                    ErrorMessage: `Exact signal match column "${primaryFilter.IndeterminateFieldName ?? primaryMatchSpec?.Field ?? ''}" contained value(s) that could not be normalized on "${rule.TargetEntityName}".`,
                };
            }
            return this.appendPrimaryLookupMatches(
                rule,
                extracted,
                primaryFilter.Rows,
                primaryRes,
                Boolean(primaryMatchSpec),
                targetEntityInfo,
                seenNormalizedKeys,
                resolvedAnchors,
                ambiguousCandidates,
                hasQueryFailure,
                isFallback
            );
        };

        const runRelated = (): Stage1RuleMatchOutcome => {
            if (relatedSpec && relatedFilter.MissingFieldName) {
                return {
                    Status: 'lookup-error',
                    EntityName: relatedSpec.EntityName,
                    ErrorMessage: `Exact signal match column "${relatedFilter.MissingFieldName}" was absent from returned "${relatedSpec.EntityName}" row(s).`,
                };
            }
            if (
                relatedSpec &&
                relatedFilter.IndeterminateCount &&
                (relatedFilter.Rows.length === 0 || rule.RequireUniquePrimaryMatch)
            ) {
                return {
                    Status: 'lookup-error',
                    EntityName: relatedSpec.EntityName,
                    ErrorMessage: `Exact signal match column "${relatedFilter.IndeterminateFieldName ?? relatedSpec.ExactSignalMatch?.Field ?? ''}" contained value(s) that could not be normalized on "${relatedSpec.EntityName}".`,
                };
            }
            return this.appendRelatedLookupMatches(
                rule,
                extracted,
                relatedFilter.Rows,
                relatedRes,
                primaryRowsById,
                seenNormalizedKeys,
                resolvedAnchors,
                ambiguousCandidates,
                hasQueryFailure
            );
        };

        if (relatedSpec?.PreferOverPrimary) {
            const relatedOutcome = runRelated();
            if (relatedOutcome.Status !== 'unmatched') {
                return relatedOutcome;
            }
            return runPrimary();
        }

        const primaryOutcome = runPrimary();
        const relatedOutcome = runRelated();
        if (primaryOutcome.Status === 'matched' || relatedOutcome.Status === 'matched') {
            return { Status: 'matched' };
        }
        if (primaryOutcome.Status === 'lookup-error' || primaryOutcome.Status === 'key-unresolved') {
            return primaryOutcome;
        }
        if (relatedOutcome.Status === 'lookup-error' || relatedOutcome.Status === 'key-unresolved') {
            return relatedOutcome;
        }
        if (primaryOutcome.Status === 'ambiguous' || relatedOutcome.Status === 'ambiguous') {
            return { Status: 'ambiguous' };
        }
        if (primaryOutcome.Status === 'truncated') {
            return primaryOutcome;
        }
        if (relatedOutcome.Status === 'truncated') {
            return relatedOutcome;
        }
        return { Status: 'unmatched' };
    }

    private indexPrimaryRowsByNormalizedId(
        rows: readonly RowWithPrimaryKey[],
        entityInfo?: EntityInfo
    ): Map<string, BrowserEntityViewRow> {
        const map = new Map<string, BrowserEntityViewRow>();
        for (const entry of rows) {
            const resolved = ResolveRecordKeyFromRow(
                entry.Row,
                entityInfo,
                entry.PrimaryKeyPairs
            );
            if (!resolved) {
                continue;
            }
            const key = NormalizeUUID(resolved.RecordID);
            if (!map.has(key)) {
                map.set(key, entry.Row);
            }
        }
        return map;
    }

    private resolveRowFieldCaseInsensitive(
        row: BrowserEntityViewRow,
        fieldName: string
    ): { Found: boolean; Value: unknown } {
        if (Object.prototype.hasOwnProperty.call(row, fieldName)) {
            const exactValue = row[fieldName];
            return { Found: exactValue !== undefined, Value: exactValue };
        }
        const targetLower = fieldName.toLowerCase();
        for (const key of Object.keys(row)) {
            if (key.toLowerCase() === targetLower) {
                const matchedValue = row[key];
                return { Found: matchedValue !== undefined, Value: matchedValue };
            }
        }
        return { Found: false, Value: undefined };
    }

    private filterRowsByExactSignalMatch(
        rows: readonly RowWithPrimaryKey[],
        spec: BrowserContextExactSignalMatchSpec | undefined,
        extracted: ExtractedPageSignals
    ): ExactSignalFilterResult {
        if (!spec || rows.length === 0) {
            return { Rows: [...rows] };
        }
        const rawExpected = extracted.SignalsByKey[spec.SignalKey];
        if (!rawExpected || !rawExpected.trim()) {
            return { Rows: [] };
        }
        const normalizedExpected = this.normalizeExactMatchValue(rawExpected, spec.Normalizer);
        if (!normalizedExpected) {
            return { Rows: [] };
        }
        const matchedRows: RowWithPrimaryKey[] = [];
        let missingField = false;
        let indeterminateCount = 0;
        for (const entry of rows) {
            const resolved = this.resolveRowFieldCaseInsensitive(entry.Row, spec.Field);
            if (!resolved.Found) {
                missingField = true;
                continue;
            }
            if (resolved.Value === null) {
                continue;
            }
            const rawString = String(resolved.Value).trim();
            if (rawString.length === 0) {
                continue;
            }
            const outcome = this.evaluateExactSignalFieldValue(
                rawString,
                spec.Normalizer,
                normalizedExpected
            );
            if (outcome === 'match') {
                matchedRows.push(entry);
            } else if (outcome === 'indeterminate') {
                indeterminateCount += 1;
            }
        }
        return {
            Rows: matchedRows,
            MissingFieldName: missingField ? spec.Field : undefined,
            IndeterminateCount: indeterminateCount > 0 ? indeterminateCount : undefined,
            IndeterminateFieldName: indeterminateCount > 0 ? spec.Field : undefined,
        };
    }

    private splitDelimitedExactMatchTokens(
        rawTrimmed: string,
        normalizer: BrowserContextExactSignalMatchSpec['Normalizer']
    ): string[] {
        if (normalizer === 'Lowercase') {
            return [rawTrimmed];
        }
        // Preserve a single valid HTTP(S) URL whose query/path contains commas or semicolons
        // (e.g. "https://www.superacme.com/search?tags=a,b") rather than splitting its query.
        if (!/\s/.test(rawTrimmed) && /^https?:\/\//i.test(rawTrimmed)) {
            const schemeCount = rawTrimmed.match(/:\/\//g)?.length ?? 0;
            if (schemeCount === 1) {
                const afterScheme = rawTrimmed.slice(rawTrimmed.indexOf('://') + 3);
                const firstPathSep = afterScheme.search(/[/?#]/);
                const hostPart =
                    firstPathSep >= 0 ? afterScheme.slice(0, firstPathSep) : afterScheme;
                if (!/[,;|]/.test(hostPart)) {
                    return [rawTrimmed];
                }
            }
        }
        return rawTrimmed
            .split(/(?:[,;\r\n|]+|\s+\/\s*|\s*\/\s+)/)
            .map((token) => token.trim())
            .filter((token) => token.length > 0);
    }

    private evaluateExactSignalFieldValue(
        rawTrimmed: string,
        normalizer: BrowserContextExactSignalMatchSpec['Normalizer'],
        normalizedExpected: string
    ): ExactSignalTokenOutcome {
        const tokens = this.splitDelimitedExactMatchTokens(rawTrimmed, normalizer);
        if (tokens.length === 0) {
            return 'indeterminate';
        }
        let hasIndeterminateToken = false;
        for (const token of tokens) {
            if (normalizer !== 'Lowercase' && /\s/.test(token)) {
                hasIndeterminateToken = true;
                continue;
            }
            const normalizedToken = this.normalizeExactMatchValue(token, normalizer);
            if (!normalizedToken) {
                if (normalizer === 'LinkedInHandle' && this.isProvableNonLinkedInUrl(token)) {
                    continue;
                }
                hasIndeterminateToken = true;
                continue;
            }
            if (normalizedToken === normalizedExpected) {
                return 'match';
            }
        }
        return hasIndeterminateToken ? 'indeterminate' : 'mismatch';
    }

    private isProvableNonLinkedInUrl(token: string): boolean {
        if (/\s/.test(token)) {
            return false;
        }
        try {
            let parsed: URL;
            if (token.includes('://')) {
                parsed = new URL(token);
            } else if (token.startsWith('/')) {
                parsed = new URL(`https://www.linkedin.com${token}`);
            } else {
                return false;
            }
            const host = parsed.hostname.toLowerCase();
            if (!host) {
                return false;
            }
            if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
                return true;
            }
            const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
            return (
                segments.length > 0 &&
                segments[0].toLowerCase() !== 'in' &&
                segments[0].toLowerCase() !== 'company'
            );
        } catch {
            return false;
        }
    }

    private normalizeExactMatchValue(
        value: string,
        normalizer: BrowserContextExactSignalMatchSpec['Normalizer']
    ): string {
        const trimmed = value.trim();
        if (!trimmed) {
            return '';
        }
        switch (normalizer) {
            case 'LinkedInHandle': {
                const extracted = ExtractLinkedInHandle(trimmed);
                if (extracted) {
                    return extracted;
                }
                // Bare handle without slashes or host (e.g. signal value 'john' itself)
                if (!trimmed.includes('/') && !trimmed.includes('.') && !trimmed.includes(':')) {
                    return trimmed.toLowerCase();
                }
                return '';
            }
            case 'RegistrableDomain':
                return ExtractRegistrableDomain(trimmed);
            case 'Lowercase':
            default:
                return trimmed.toLowerCase();
        }
    }

    private appendPrimaryLookupMatches(
        rule: BrowserContextRuleSpec,
        extracted: ExtractedPageSignals,
        primaryRows: readonly RowWithPrimaryKey[],
        primaryRes: BrowserEntityViewResult | undefined,
        hasExactPostFilter: boolean,
        targetEntityInfo: EntityInfo | undefined,
        seenNormalizedKeys: Set<string>,
        resolvedAnchors: ResolvedAnchorEntry[],
        ambiguousCandidates: AmbiguousPageEntityMatch[],
        hasQueryFailure: boolean,
        isFallback: boolean
    ): Stage1RuleMatchOutcome {
        const uniqueRows: Array<{ RecordId: string; DedupeKey: string; Row: BrowserEntityViewRow }> = [];
        const localSeen = new Set<string>();
        let unresolvedKeyCount = 0;
        for (const entry of primaryRows) {
            const resolved = ResolveRecordKeyFromRow(
                entry.Row,
                targetEntityInfo,
                entry.PrimaryKeyPairs
            );
            if (!resolved) {
                unresolvedKeyCount += 1;
                continue;
            }
            const recordId = resolved.RecordID;
            const dedupeKey = `${rule.TargetEntityName.toLowerCase()}:${NormalizeUUID(recordId)}`;
            if (seenNormalizedKeys.has(dedupeKey) || localSeen.has(dedupeKey)) {
                continue;
            }
            localSeen.add(dedupeKey);
            uniqueRows.push({ RecordId: recordId, DedupeKey: dedupeKey, Row: entry.Row });
        }

        // Fail closed: if the lookup returned rows whose primary key could not be resolved,
        // never treat the entity as missing or emit an UnmatchedCandidate.
        if (unresolvedKeyCount > 0 && (uniqueRows.length === 0 || rule.RequireUniquePrimaryMatch)) {
            return {
                Status: 'key-unresolved',
                EntityName: rule.TargetEntityName,
                ErrorMessage: `Could not resolve primary key for "${rule.TargetEntityName}" record returned by lookup.`,
            };
        }

        if (uniqueRows.length === 0) {
            return { Status: 'unmatched' };
        }

        if (rule.RequireUniquePrimaryMatch && uniqueRows.length > 1) {
            if (!hasQueryFailure) {
                ambiguousCandidates.push({
                    RuleName: rule.Name,
                    EntityName: rule.TargetEntityName,
                    CandidateCount: Math.max(
                        uniqueRows.length,
                        !hasExactPostFilter && this.isResultTruncated(primaryRes)
                            ? primaryRes!.TotalRowCount
                            : uniqueRows.length
                    ),
                    CandidateDisplayNames: uniqueRows.map((item) =>
                        this.extractDisplayNameFromRow(item.Row, item.RecordId)
                    ),
                });
            }
            return { Status: 'ambiguous' };
        }

        // Fail closed when RequireUniquePrimaryMatch is enabled and the backend returned a
        // truncated page (TotalRowCount > Results.length): a single surviving row cannot be
        // proven unique. Without a client-side post-filter every omitted row also matched the
        // SQL predicate (ambiguous); with a post-filter uniqueness is inconclusive (truncated).
        if (rule.RequireUniquePrimaryMatch && this.isResultTruncated(primaryRes)) {
            if (!hasExactPostFilter) {
                if (!hasQueryFailure) {
                    ambiguousCandidates.push({
                        RuleName: rule.Name,
                        EntityName: rule.TargetEntityName,
                        CandidateCount: Math.max(primaryRes!.TotalRowCount, uniqueRows.length),
                        CandidateDisplayNames: uniqueRows.map((item) =>
                            this.extractDisplayNameFromRow(item.Row, item.RecordId)
                        ),
                    });
                }
                return { Status: 'ambiguous' };
            }
            return {
                Status: 'truncated',
                Truncation: {
                    RuleName: rule.Name,
                    EntityName: rule.TargetEntityName,
                    ReturnedCount: primaryRes!.Results.length,
                    TotalRowCount: primaryRes!.TotalRowCount,
                },
            };
        }

        const confidence: BrowserAnchorMatchConfidence = isFallback
            ? (rule.FallbackMatchConfidence ?? rule.PrimaryMatchConfidence ?? 'identity')
            : (rule.PrimaryMatchConfidence ?? 'identity');
        for (const item of uniqueRows) {
            seenNormalizedKeys.add(item.DedupeKey);
            const displayName = this.extractDisplayNameFromRow(item.Row, item.RecordId);
            const recordFields = this.normalizeRowToStringMap(item.Row);
            const anchor: BrowserAnchorEntityMatch = {
                RuleName: rule.Name,
                EntityName: rule.TargetEntityName,
                RecordID: item.RecordId,
                RecordDisplayName: displayName,
                RecordFields: recordFields,
                ExtractedPageSignals: extracted.CandidateEntityFields,
                MatchConfidence: confidence,
            };
            const diffs = this.ComputeFieldDiffs(extracted.CandidateEntityFields, recordFields);
            resolvedAnchors.push({ Anchor: anchor, Diffs: diffs });
        }
        return { Status: 'matched' };
    }

    private appendRelatedLookupMatches(
        rule: BrowserContextRuleSpec,
        extracted: ExtractedPageSignals,
        relatedRows: readonly RowWithPrimaryKey[],
        relatedRes: BrowserEntityViewResult | undefined,
        primaryRowsById: ReadonlyMap<string, BrowserEntityViewRow>,
        seenNormalizedKeys: Set<string>,
        resolvedAnchors: ResolvedAnchorEntry[],
        ambiguousCandidates: AmbiguousPageEntityMatch[],
        hasQueryFailure: boolean
    ): Stage1RuleMatchOutcome {
        const relatedSpec = rule.RelatedLookup;
        if (!relatedSpec || relatedRows.length === 0) {
            return { Status: 'unmatched' };
        }

        const uniqueRelated: Array<{
            RecordId: string;
            DedupeKey: string;
            MatchingPrimaryRow: BrowserEntityViewRow | undefined;
            DisplayName: string;
        }> = [];
        const localSeen = new Set<string>();
        let unresolvedAnchorIdCount = 0;
        for (const entry of relatedRows) {
            const row = entry.Row;
            const rawAnchorId = row[relatedSpec.AnchorIdField];
            const recordId = rawAnchorId != null ? String(rawAnchorId).trim() : '';
            if (!recordId) {
                unresolvedAnchorIdCount += 1;
                continue;
            }
            const normalizedId = NormalizeUUID(recordId);
            const dedupeKey = `${rule.TargetEntityName.toLowerCase()}:${normalizedId}`;
            if (localSeen.has(dedupeKey)) {
                continue;
            }
            localSeen.add(dedupeKey);

            const matchingPrimaryRow = primaryRowsById.get(normalizedId);
            const displayFromPrimary = matchingPrimaryRow
                ? this.extractDisplayNameFromRow(matchingPrimaryRow, '')
                : '';
            const displayFromRow =
                relatedSpec.DisplayNameField && row[relatedSpec.DisplayNameField] != null
                    ? String(row[relatedSpec.DisplayNameField]).trim()
                    : '';
            const displayName =
                displayFromPrimary ||
                displayFromRow ||
                extracted.CandidateEntityFields['DisplayName'] ||
                extracted.CandidateEntityFields['Name'] ||
                recordId;

            uniqueRelated.push({
                RecordId: recordId,
                DedupeKey: dedupeKey,
                MatchingPrimaryRow: matchingPrimaryRow,
                DisplayName: displayName,
            });
        }

        if (
            unresolvedAnchorIdCount > 0 &&
            (uniqueRelated.length === 0 || rule.RequireUniquePrimaryMatch)
        ) {
            return {
                Status: 'key-unresolved',
                EntityName: relatedSpec.EntityName,
                ErrorMessage: `Could not resolve anchor key field "${relatedSpec.AnchorIdField}" for "${rule.TargetEntityName}" related lookup.`,
            };
        }

        if (uniqueRelated.length === 0) {
            return { Status: 'unmatched' };
        }

        if (rule.RequireUniquePrimaryMatch && uniqueRelated.length > 1) {
            if (!hasQueryFailure) {
                ambiguousCandidates.push({
                    RuleName: rule.Name,
                    EntityName: rule.TargetEntityName,
                    CandidateCount: uniqueRelated.length,
                    CandidateDisplayNames: uniqueRelated.map((item) => item.DisplayName),
                });
            }
            return { Status: 'ambiguous' };
        }

        if (rule.RequireUniquePrimaryMatch && this.isResultTruncated(relatedRes)) {
            return {
                Status: 'truncated',
                Truncation: {
                    RuleName: rule.Name,
                    EntityName: relatedSpec.EntityName,
                    ReturnedCount: relatedRes!.Results.length,
                    TotalRowCount: relatedRes!.TotalRowCount,
                },
            };
        }

        let matchedAny = false;
        for (const item of uniqueRelated) {
            if (seenNormalizedKeys.has(item.DedupeKey)) {
                continue;
            }
            seenNormalizedKeys.add(item.DedupeKey);
            // Never leak junction/related-lookup row columns into the target anchor's RecordFields.
            // When matchingPrimaryRow is absent, defer target-row hydration to the batched Stage 2 load.
            const recordFields = item.MatchingPrimaryRow
                ? this.normalizeRowToStringMap(item.MatchingPrimaryRow)
                : {};
            const anchor: BrowserAnchorEntityMatch = {
                RuleName: rule.Name,
                EntityName: rule.TargetEntityName,
                RecordID: item.RecordId,
                RecordDisplayName: item.DisplayName,
                RecordFields: recordFields,
                ExtractedPageSignals: extracted.CandidateEntityFields,
                MatchConfidence: 'identity',
            };
            const diffs = item.MatchingPrimaryRow
                ? this.ComputeFieldDiffs(extracted.CandidateEntityFields, recordFields)
                : [];
            resolvedAnchors.push({
                Anchor: anchor,
                Diffs: diffs,
                PendingTargetHydration: item.MatchingPrimaryRow
                    ? undefined
                    : {
                          EntityName: rule.TargetEntityName,
                          RecordID: item.RecordId,
                          ExtractedFields: extracted.CandidateEntityFields,
                      },
            });
            matchedAny = true;
        }
        return { Status: matchedAny ? 'matched' : 'unmatched' };
    }

    private buildTargetHydrationPlan(
        resolvedAnchors: readonly ResolvedAnchorEntry[],
        resolveEntity: (entityName: string) => EntityInfo | undefined
    ): Array<{
        EntityName: string;
        AnchorIndices: number[];
        Params: RunViewParams;
    }> {
        const groupedByEntity = new Map<string, { EntityName: string; AnchorIndices: number[]; RecordIDs: string[] }>();
        resolvedAnchors.forEach((entry, idx) => {
            const pending = entry.PendingTargetHydration;
            if (!pending) {
                return;
            }
            const entityKey = pending.EntityName.toLowerCase();
            let bucket = groupedByEntity.get(entityKey);
            if (!bucket) {
                bucket = { EntityName: pending.EntityName, AnchorIndices: [], RecordIDs: [] };
                groupedByEntity.set(entityKey, bucket);
            }
            bucket.AnchorIndices.push(idx);
            bucket.RecordIDs.push(pending.RecordID);
        });

        const plan: Array<{ EntityName: string; AnchorIndices: number[]; Params: RunViewParams }> = [];
        for (const bucket of groupedByEntity.values()) {
            const entityInfo = resolveEntity(bucket.EntityName);
            const seenIds = new Set<string>();
            const uniqueIds: string[] = [];
            for (const rawId of bucket.RecordIDs) {
                const norm = NormalizeUUID(rawId);
                if (!seenIds.has(norm)) {
                    seenIds.add(norm);
                    uniqueIds.push(rawId);
                }
            }
            if (uniqueIds.length === 0) {
                continue;
            }
            const hasDelimitedSegment = uniqueIds.some((id) =>
                id.includes(CompositeKey.DefaultValueDelimiter)
            );
            let extraFilter: string;
            if (entityInfo && entityInfo.PrimaryKeys.length === 1 && !hasDelimitedSegment) {
                const pkField = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded by entityInfo.PrimaryKeys.length === 1
                const escapedIds = uniqueIds.map((id) => EscapeSQLString(id));
                extraFilter =
                    escapedIds.length === 1
                        ? `${pkField} = '${escapedIds[0]}'`
                        : `${pkField} IN (${escapedIds.map((id) => `'${id}'`).join(', ')})`;
            } else {
                const clauses = uniqueIds.map((id) =>
                    CompositeKey.FromURLSegment(entityInfo, id).ToWhereClause()
                );
                extraFilter =
                    clauses.length === 1 ? clauses[0] : clauses.map((c) => `(${c})`).join(' OR ');
            }
            plan.push({
                EntityName: bucket.EntityName,
                AnchorIndices: bucket.AnchorIndices,
                Params: {
                    EntityName: bucket.EntityName,
                    ExtraFilter: extraFilter,
                    MaxRows: uniqueIds.length,
                    ResultType: 'simple',
                },
            });
        }
        return plan;
    }

    private applyTargetHydrationResults(
        resolvedAnchors: ResolvedAnchorEntry[],
        plan: ReadonlyArray<{ EntityName: string; AnchorIndices: number[]; Params: RunViewParams }>,
        results: readonly BrowserEntityViewResult[],
        resolveEntity: (entityName: string) => EntityInfo | undefined
    ): void {
        plan.forEach((planItem, idx) => {
            const res = results[idx];
            if (!res?.Success || res.Results.length === 0) {
                // Target row could not be loaded -> keep RecordFields empty and FieldDiffs empty
                return;
            }
            const targetEntityInfo = resolveEntity(planItem.EntityName);
            const rowsById = this.indexPrimaryRowsByNormalizedId(
                this.pairRowsWithPrimaryKeys(res),
                targetEntityInfo
            );
            for (const anchorIdx of planItem.AnchorIndices) {
                const entry = resolvedAnchors[anchorIdx];
                const pending = entry?.PendingTargetHydration;
                if (!entry || !pending) {
                    continue;
                }
                const targetRow = rowsById.get(NormalizeUUID(pending.RecordID));
                if (!targetRow) {
                    continue;
                }
                const hydratedFields = this.normalizeRowToStringMap(targetRow);
                entry.Anchor.RecordFields = hydratedFields;
                entry.Anchor.RecordDisplayName = this.extractDisplayNameFromRow(
                    targetRow,
                    entry.Anchor.RecordDisplayName
                );
                entry.Diffs = this.ComputeFieldDiffs(pending.ExtractedFields, hydratedFields);
            }
        });
    }

    private extractDisplayNameFromRow(row: BrowserEntityViewRow, fallback: string): string {
        const candidate =
            row['DisplayName'] ??
            row['Name'] ??
            row['FullName'] ??
            row['Title'] ??
            row['Email'];
        const str = candidate != null ? String(candidate).trim() : '';
        return str || fallback;
    }

    private isResultTruncated(res: BrowserEntityViewResult | undefined): boolean {
        return Boolean(res && res.Success && res.TotalRowCount > res.Results.length);
    }

    private detectStage1Truncation(
        rule: BrowserContextRuleSpec,
        primaryRes: BrowserEntityViewResult | undefined,
        relatedRes: BrowserEntityViewResult | undefined
    ): TruncatedPageEntityLookup | null {
        if (this.isResultTruncated(relatedRes) && rule.RelatedLookup) {
            return {
                RuleName: rule.Name,
                EntityName: rule.RelatedLookup.EntityName,
                ReturnedCount: relatedRes!.Results.length,
                TotalRowCount: relatedRes!.TotalRowCount,
            };
        }
        if (this.isResultTruncated(primaryRes)) {
            return {
                RuleName: rule.Name,
                EntityName: rule.TargetEntityName,
                ReturnedCount: primaryRes!.Results.length,
                TotalRowCount: primaryRes!.TotalRowCount,
            };
        }
        return null;
    }

    private recordUnmatchedCandidateIfAllowed(
        rule: BrowserContextRuleSpec,
        extracted: ExtractedPageSignals,
        unmatchedCandidates: UnmatchedPageEntityCandidate[]
    ): void {
        if (!rule.AllowCreateIfUnmatched) {
            return;
        }
        const diffs = this.ComputeFieldDiffs(extracted.CandidateEntityFields, {});
        if (diffs.length > 0) {
            unmatchedCandidates.push({
                RuleName: rule.Name,
                TargetEntityName: rule.TargetEntityName,
                ProposedFields: diffs,
            });
        }
    }

    private findMatchingRules(url: string): BrowserContextRuleSpec[] {
        if (!url) {
            return [];
        }
        return this.rules.filter((rule) => MatchesBrowserContextRuleUrl(url, rule));
    }

    private resolveExtractor(customClass?: string, ruleName?: string): BaseBrowserPageExtractor {
        if (ruleName && this.customExtractorsByRuleName[ruleName]) {
            return this.customExtractorsByRuleName[ruleName];
        }
        if (!customClass) {
            return this.defaultExtractor;
        }
        try {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseBrowserPageExtractor>(
                BaseBrowserPageExtractor,
                customClass
            );
            return instance ?? this.defaultExtractor;
        } catch {
            return this.defaultExtractor;
        }
    }

    /**
     * Safely interpolates `{{signal_0}}` / `{{HostnameRoot}}` placeholders in `LookupFilterTemplate`
     * with SQL-escaped values. Placeholders inside `LIKE '...'` clauses also have SQL `LIKE`
     * wildcards (`\`, `%`, `_`, `[`) escaped and `ESCAPE '\'` appended. Returns `null` if any
     * referenced placeholder is missing or empty.
     */
    private interpolateFilterTemplate(
        template: string,
        signalsByKey: Record<string, string>
    ): string | null {
        let missingSignal = false;
        const replacePlaceholders = (segment: string, isLikeClause: boolean): string =>
            segment.replace(/\{\{([^}]{1,80})\}\}/g, (_match, rawKey: string) => {
                const key = rawKey.trim();
                const val = signalsByKey[key];
                if (!val || val.trim().length === 0) {
                    missingSignal = true;
                    return '';
                }
                const trimmedVal = val.trim();
                return isLikeClause ? this.escapeLikeLiteral(trimmedVal) : EscapeSQLString(trimmedVal);
            });

        // Handle LIKE '...' clauses containing placeholders first so wildcards (%, _, [, \) are escaped
        const afterLike = template.replace(
            /\bLIKE\s+'((?:[^']|'')*)'(\s+ESCAPE\s+'(?:[^']|'')*')?/gi,
            (fullMatch, patternBody: string, existingEscape: string | undefined) => {
                if (!patternBody.includes('{{')) {
                    return fullMatch;
                }
                const escapedBody = replacePlaceholders(patternBody, true);
                const escapeSuffix = existingEscape ?? " ESCAPE '\\'";
                return `LIKE '${escapedBody}'${escapeSuffix}`;
            }
        );

        const interpolated = replacePlaceholders(afterLike, false);

        if (missingSignal || !interpolated.trim()) {
            return null;
        }
        return interpolated;
    }

    private escapeLikeLiteral(val: string): string {
        const escapedWildcards = val
            .replace(/\\/g, '\\\\')
            .replace(/%/g, '\\%')
            .replace(/_/g, '\\_')
            .replace(/\[/g, '\\[');
        return EscapeSQLString(escapedWildcards);
    }

    private normalizeRowToStringMap(
        row: BrowserEntityViewRow
    ): Record<string, string | number | boolean | null> {
        const out: Record<string, string | number | boolean | null> = {};
        for (const [k, v] of Object.entries(row)) {
            out[k] = v === undefined ? null : v;
        }
        return out;
    }

    private async resolveFacetTitleLookups(
        preparedFacets: Array<{
            planItem: { FacetSpec: BrowserEntityFacetSpec };
            failed: boolean;
            visibleRows: RowWithPrimaryKey[];
        }>,
        shouldQueryEntity?: (entityName: string) => boolean
    ): Promise<Map<number, Map<string, string>>> {
        const resultByFacetIdx = new Map<number, Map<string, string>>();
        interface BatchedLookupGroup {
            EntityName: string;
            LookupKeyField: string;
            LookupTitleField: string;
            Keys: Set<string>;
            FacetIndices: number[];
        }
        const groupsBySignature = new Map<string, BatchedLookupGroup>();

        preparedFacets.forEach((entry, facetIdx) => {
            const lookup = entry.planItem.FacetSpec.TitleLookup;
            if (entry.failed || !lookup || entry.visibleRows.length === 0) {
                return;
            }
            if (shouldQueryEntity && !shouldQueryEntity(lookup.EntityName)) {
                return;
            }
            const sig = `${lookup.EntityName.toLowerCase()}|${lookup.LookupKeyField.toLowerCase()}|${lookup.LookupTitleField.toLowerCase()}`;
            let group = groupsBySignature.get(sig);
            for (const rowEntry of entry.visibleRows) {
                const rawKey = rowEntry.Row[lookup.RowForeignKeyField];
                const strKey = rawKey != null ? String(rawKey).trim() : '';
                if (!strKey) {
                    continue;
                }
                if (!group) {
                    group = {
                        EntityName: lookup.EntityName,
                        LookupKeyField: lookup.LookupKeyField,
                        LookupTitleField: lookup.LookupTitleField,
                        Keys: new Set<string>(),
                        FacetIndices: [],
                    };
                    groupsBySignature.set(sig, group);
                }
                group.Keys.add(strKey);
            }
            if (group && !group.FacetIndices.includes(facetIdx)) {
                group.FacetIndices.push(facetIdx);
            }
        });

        const groups = Array.from(groupsBySignature.values()).filter((g) => g.Keys.size > 0);
        if (groups.length === 0) {
            return resultByFacetIdx;
        }

        const params: RunViewParams[] = groups.map((g) => {
            const keyList = Array.from(g.Keys);
            const inClause = keyList.map((k) => `'${EscapeSQLString(k)}'`).join(', ');
            return {
                EntityName: g.EntityName,
                ExtraFilter: `${g.LookupKeyField} IN (${inClause})`,
                Fields: [g.LookupKeyField, g.LookupTitleField],
                MaxRows: keyList.length,
                ResultType: 'simple',
            };
        });

        try {
            const lookupResults = await this.viewRunner.RunViews(params);
            groups.forEach((g, idx) => {
                const res = lookupResults[idx];
                if (!res?.Success || !Array.isArray(res.Results)) {
                    return;
                }
                const titleMap = new Map<string, string>();
                for (const row of res.Results) {
                    const keyRaw = row[g.LookupKeyField];
                    const titleRaw = row[g.LookupTitleField];
                    const normKey = keyRaw != null ? String(keyRaw).trim().toLowerCase() : '';
                    const cleanTitle = titleRaw != null ? String(titleRaw).trim() : '';
                    if (normKey && cleanTitle) {
                        titleMap.set(normKey, cleanTitle);
                    }
                }
                for (const facetIdx of g.FacetIndices) {
                    resultByFacetIdx.set(facetIdx, titleMap);
                }
            });
        } catch {
            // Degrade gracefully to CardTemplate.FallbackTitle when title lookup fails
        }
        return resultByFacetIdx;
    }

    private mapRowsToFacetResult(
        facet: BrowserEntityFacetSpec,
        rows: readonly RowWithPrimaryKey[],
        totalCount: number,
        errorMessage?: string,
        resolvedTitles?: ReadonlyMap<string, string>,
        facetEntityInfo?: EntityInfo
    ): BraidedEntityFacetResult {
        const items: BraidedEntityFacetItem[] = rows.map((entry) => {
            const row = entry.Row;
            const resolvedKey = ResolveRecordKeyFromRow(
                row,
                facetEntityInfo,
                entry.PrimaryKeyPairs
            );
            const recordId = resolvedKey?.RecordID ?? '';
            const lookupFkVal =
                facet.TitleLookup && row[facet.TitleLookup.RowForeignKeyField] != null
                    ? String(row[facet.TitleLookup.RowForeignKeyField]).trim().toLowerCase()
                    : '';
            const lookedUpTitle =
                lookupFkVal && resolvedTitles ? resolvedTitles.get(lookupFkVal)?.trim() : undefined;
            const rawFieldTitle = facet.CardTemplate.TitleField
                ? row[facet.CardTemplate.TitleField]
                : undefined;
            const fieldTitle =
                rawFieldTitle != null && String(rawFieldTitle).trim().length > 0
                    ? String(rawFieldTitle).trim()
                    : undefined;
            const fallbackTitle = facet.CardTemplate.FallbackTitle?.trim() || recordId;
            const title = lookedUpTitle || fieldTitle || fallbackTitle;
            const subtitleField = facet.CardTemplate.SubtitleField;
            const subtitle =
                subtitleField && row[subtitleField] != null
                    ? FormatBrowserFacetFieldValue(
                          row[subtitleField],
                          facet.CardTemplate.SubtitleFormat,
                          subtitleField,
                          row
                      )
                    : undefined;
            const badgeField = facet.CardTemplate.BadgeField;
            const badge =
                badgeField && row[badgeField] != null
                    ? FormatBrowserFacetFieldValue(
                          row[badgeField],
                          facet.CardTemplate.BadgeFormat,
                          badgeField,
                          row
                      )
                    : undefined;

            const summaryValues: Record<string, string> = {};
            for (const sf of facet.CardTemplate.SummaryFields ?? []) {
                if (row[sf] != null) {
                    summaryValues[sf] = FormatBrowserFacetFieldValue(
                        row[sf],
                        facet.CardTemplate.SummaryFieldFormats?.[sf],
                        sf,
                        row
                    );
                }
            }

            return {
                RecordID: recordId,
                Title: title,
                Subtitle: subtitle,
                Badge: badge,
                SummaryValues: summaryValues,
            };
        });

        return {
            AnchorEntityName: facet.AnchorEntityName,
            EntityName: facet.FacetEntityName,
            HeaderTitle: facet.CardTemplate.HeaderTitle,
            Icon: facet.CardTemplate.Icon,
            ProviderKey: facet.ProviderKey,
            OpenAppSlug: facet.OpenAppSlug,
            TotalCount: totalCount,
            Items: items,
            ...(errorMessage ? { ErrorMessage: errorMessage } : {}),
        };
    }

    private formatFieldLabel(fieldName: string): string {
        return fieldName
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/_/g, ' ')
            .trim();
    }
}

const FACET_ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const FACET_ISO_TIMESTAMP_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
const FACET_PLAIN_NUMERIC_PATTERN = /^-?\d+(?:\.\d+)?$/;
const FACET_CURRENCY_FIELD_PATTERN = /(?:Amount|Revenue|Price|Cost)$/i;
const FACET_ISO_CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const FACET_UTC_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
});

function formatFacetDateUtc(rawValue: unknown): string | null {
    if (rawValue instanceof Date) {
        return Number.isFinite(rawValue.getTime()) ? FACET_UTC_DATE_FORMATTER.format(rawValue) : null;
    }
    if (typeof rawValue !== 'string') {
        return null;
    }
    const trimmed = rawValue.trim();
    const dateOnlyMatch = FACET_ISO_DATE_PATTERN.exec(trimmed);
    if (dateOnlyMatch) {
        const utcMs = Date.UTC(
            Number(dateOnlyMatch[1]),
            Number(dateOnlyMatch[2]) - 1,
            Number(dateOnlyMatch[3])
        );
        return Number.isFinite(utcMs) ? FACET_UTC_DATE_FORMATTER.format(new Date(utcMs)) : null;
    }
    if (FACET_ISO_TIMESTAMP_PATTERN.test(trimmed)) {
        const parsedMs = Date.parse(trimmed);
        return Number.isFinite(parsedMs) ? FACET_UTC_DATE_FORMATTER.format(new Date(parsedMs)) : null;
    }
    return null;
}

function resolveFacetCurrencyCode(row?: BrowserEntityViewRow): string | null {
    const candidate = row?.['CurrencyCode'] ?? row?.['Currency'];
    if (typeof candidate === 'string') {
        const upper = candidate.trim().toUpperCase();
        if (FACET_ISO_CURRENCY_CODE_PATTERN.test(upper)) {
            return upper;
        }
        if (upper.length > 0) {
            return null;
        }
    } else if (candidate !== undefined && candidate !== null) {
        return null;
    }
    const currencyId = row?.['CurrencyID'];
    if (currencyId !== undefined && currencyId !== null && String(currencyId).trim().length > 0) {
        return null;
    }
    return 'USD';
}

function formatGroupedFacetNumber(numeric: number): string {
    const isWhole = Number.isInteger(numeric);
    return new Intl.NumberFormat('en-US', {
        style: 'decimal',
        minimumFractionDigits: isWhole ? 0 : 2,
        maximumFractionDigits: 2,
    }).format(numeric);
}

function formatFacetCurrency(rawValue: unknown, row?: BrowserEntityViewRow): string | null {
    let numeric: number | null = null;
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
        numeric = rawValue;
    } else if (typeof rawValue === 'string') {
        const trimmed = rawValue.trim();
        if (FACET_PLAIN_NUMERIC_PATTERN.test(trimmed)) {
            const parsed = Number(trimmed);
            if (Number.isFinite(parsed)) {
                numeric = parsed;
            }
        }
    }
    if (numeric === null) {
        return null;
    }
    const currency = resolveFacetCurrencyCode(row);
    if (!currency) {
        return formatGroupedFacetNumber(numeric);
    }
    const isWhole = Number.isInteger(numeric);
    try {
        return new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency,
            minimumFractionDigits: isWhole ? 0 : 2,
            maximumFractionDigits: 2,
        }).format(numeric);
    } catch {
        return formatGroupedFacetNumber(numeric);
    }
}

function resolveEffectiveFacetFieldFormat(
    rawValue: unknown,
    formatHint: BrowserFacetCardFieldFormat | undefined,
    fieldName: string | undefined
): BrowserFacetCardFieldFormat {
    if (formatHint) {
        return formatHint;
    }
    if (
        rawValue instanceof Date ||
        (typeof rawValue === 'string' &&
            (FACET_ISO_DATE_PATTERN.test(rawValue.trim()) ||
                FACET_ISO_TIMESTAMP_PATTERN.test(rawValue.trim())))
    ) {
        return 'date';
    }
    if (
        fieldName &&
        FACET_CURRENCY_FIELD_PATTERN.test(fieldName) &&
        (typeof rawValue === 'number' ||
            (typeof rawValue === 'string' && FACET_PLAIN_NUMERIC_PATTERN.test(rawValue.trim())))
    ) {
        return 'currency';
    }
    return 'text';
}

/**
 * Formats a Stage 2 facet card field value for plain-English end-user display.
 * Formats ISO dates and timestamps in UTC (preventing timezone day shifts) and formats
 * numeric currency values (e.g. `45000` -> `$45,000`) while leaving already-formatted text intact.
 */
export function FormatBrowserFacetFieldValue(
    rawValue: unknown,
    formatHint?: BrowserFacetCardFieldFormat,
    fieldName?: string,
    row?: BrowserEntityViewRow
): string {
    if (rawValue === null || rawValue === undefined) {
        return '';
    }
    const effectiveFormat = resolveEffectiveFacetFieldFormat(rawValue, formatHint, fieldName);
    if (effectiveFormat === 'date') {
        return formatFacetDateUtc(rawValue) ?? String(rawValue);
    }
    if (effectiveFormat === 'currency') {
        return formatFacetCurrency(rawValue, row) ?? String(rawValue);
    }
    return String(rawValue);
}
