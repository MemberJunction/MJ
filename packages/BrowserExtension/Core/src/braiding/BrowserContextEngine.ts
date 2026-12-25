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
    type IMetadataProvider,
    type IRunViewProvider,
    Metadata,
    RunView,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, MJGlobal } from '@memberjunction/global';
import type {
    BraidedEntityContextMatch,
    BraidedEntityFacetItem,
    BraidedEntityFacetResult,
    BraidedPageContextPayload,
    BrowserAnchorEntityMatch,
    BrowserContextRuleSpec,
    BrowserEntityFacetSpec,
    BrowserEntityFieldDiff,
    BrowserPageStateSnapshot,
    UnmatchedPageEntityCandidate,
} from '../types/extension-types.js';
import { MatchWildcardPattern } from '../security/SensitivePageGuard.js';
import { BaseBrowserPageExtractor, type ExtractedPageSignals } from './BaseBrowserPageExtractor.js';
import { LoadStandardPageExtractor, StandardPageExtractor } from './StandardPageExtractor.js';
import { LoadLinkedInPageExtractor } from './LinkedInPageExtractor.js';
import {
    REFERENCE_BROWSER_CONTEXT_RULES,
    REFERENCE_BROWSER_ENTITY_FACETS,
} from './ReferenceOpenAppConfigs.js';
import {
    BaseExtensionContextProvider,
    ExtensionContextProviderRegistry,
    type ExtensionQuickAction,
    type MergedExtensionBraidingConfig,
} from './BaseExtensionContextProvider.js';
import { LoadReferenceExtensionContextProviders } from './ReferenceContextProviders.js';

// Ensure standard/LinkedIn extractors and reference context providers are registered in ClassFactory
LoadStandardPageExtractor();
LoadLinkedInPageExtractor();
LoadReferenceExtensionContextProviders();

/**
 * Lightweight row returned by a batched view query.
 */
export type BrowserEntityViewRow = Record<string, string | number | boolean | null | undefined>;

/**
 * Result of a single view query within `IBrowserEntityViewRunner.RunViews`.
 */
export interface BrowserEntityViewResult {
    Success: boolean;
    Results: BrowserEntityViewRow[];
    TotalRowCount: number;
    ErrorMessage?: string;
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
        ViewRunner?: IBrowserEntityViewRunner;
        PersistenceAdapter?: IBrowserEntityPersistenceAdapter | null;
    }): MergedExtensionBraidingConfig {
        const merged = ExtensionContextProviderRegistry.Instance.BuildMergedBraidingConfig(
            options?.EnabledProviderKeys
        );
        this.manualRules = [];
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
            if (!provider.MatchesUrl(snapshot.Url)) {
                continue;
            }
            for (const action of provider.GetQuickActions({ Snapshot: snapshot, Match: match })) {
                if (!seenKeys.has(action.ActionKey)) {
                    seenKeys.add(action.ActionKey);
                    actions.push(action);
                }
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
        const rules = provider.GetContextRules().map((rule) => ({
            ...rule,
            Priority: rule.Priority ?? provider.Priority,
        }));
        const facets = provider.GetEntityFacets().map((facet) => ({
            ...facet,
            ProviderKey: facet.ProviderKey ?? provider.ProviderKey,
            OpenAppSlug: facet.OpenAppSlug ?? provider.OpenAppSlug,
            CardTemplate: { ...facet.CardTemplate },
        }));
        return {
            Provider: provider,
            Rules: rules,
            Facets: facets,
            CustomExtractor: provider.GetCustomExtractor(),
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
     */
    public async ResolveBraidedContext(
        snapshot: BrowserPageStateSnapshot
    ): Promise<BraidedPageContextPayload> {
        const matchingRules = this.findMatchingRules(snapshot.Url);
        if (matchingRules.length === 0) {
            return {
                PageSnapshot: snapshot,
                Matches: [],
                UnmatchedCandidates: [],
                ResolvedAtIso: new Date().toISOString(),
            };
        }

        // Prepare Stage 1 queries for all matching rules that produce a non-empty filter
        const stage1Entries: Array<{
            Rule: BrowserContextRuleSpec;
            Extracted: ExtractedPageSignals;
            Filter: string;
        }> = [];

        for (const rule of matchingRules) {
            const extractor = this.resolveExtractor(rule.CustomExtractorClass, rule.Name);
            const extracted = extractor.Extract(snapshot, rule);
            const filter = this.interpolateFilterTemplate(
                rule.LookupFilterTemplate,
                extracted.SignalsByKey
            );
            if (filter) {
                stage1Entries.push({
                    Rule: rule,
                    Extracted: extracted,
                    Filter: filter,
                });
            }
        }

        if (stage1Entries.length === 0) {
            return {
                PageSnapshot: snapshot,
                Matches: [],
                UnmatchedCandidates: [],
                ResolvedAtIso: new Date().toISOString(),
            };
        }

        // Stage 1: Single batched RunViews() call for all candidate Anchor Entities
        const stage1Params: RunViewParams[] = stage1Entries.map((entry) => ({
            EntityName: entry.Rule.TargetEntityName,
            ExtraFilter: entry.Filter,
            MaxRows: 5,
            ResultType: 'simple',
        }));

        const stage1Results = await this.viewRunner.RunViews(stage1Params);

        const resolvedAnchors: Array<{
            Anchor: BrowserAnchorEntityMatch;
            Diffs: BrowserEntityFieldDiff[];
        }> = [];
        const unmatchedCandidates: UnmatchedPageEntityCandidate[] = [];

        stage1Entries.forEach((entry, idx) => {
            const viewRes = stage1Results[idx];
            const rows = viewRes?.Success ? viewRes.Results : [];
            if (rows.length > 0) {
                for (const row of rows) {
                    const recordId = String(row['ID'] ?? row['Id'] ?? row['id'] ?? '');
                    if (!recordId) {
                        continue;
                    }
                    const displayName = String(
                        row['Name'] ??
                        row['FullName'] ??
                        row['Title'] ??
                        row['Email'] ??
                        recordId
                    );
                    const recordFields = this.normalizeRowToStringMap(row);
                    const anchor: BrowserAnchorEntityMatch = {
                        RuleName: entry.Rule.Name,
                        EntityName: entry.Rule.TargetEntityName,
                        RecordID: recordId,
                        RecordDisplayName: displayName,
                        RecordFields: recordFields,
                        ExtractedPageSignals: entry.Extracted.CandidateEntityFields,
                    };
                    const diffs = this.ComputeFieldDiffs(
                        entry.Extracted.CandidateEntityFields,
                        recordFields
                    );
                    resolvedAnchors.push({ Anchor: anchor, Diffs: diffs });
                }
            } else if (entry.Rule.AllowCreateIfUnmatched) {
                const diffs = this.ComputeFieldDiffs(
                    entry.Extracted.CandidateEntityFields,
                    {}
                );
                if (diffs.length > 0) {
                    unmatchedCandidates.push({
                        RuleName: entry.Rule.Name,
                        TargetEntityName: entry.Rule.TargetEntityName,
                        ProposedFields: diffs,
                    });
                }
            }
        });

        // Stage 2: Collect all matching BrowserEntityFacetSpec across all resolved Anchor Entities
        // and execute a single batched RunViews() call
        const stage2Plan: Array<{
            AnchorIndex: number;
            FacetSpec: BrowserEntityFacetSpec;
            Params: RunViewParams;
        }> = [];

        resolvedAnchors.forEach((item, anchorIdx) => {
            const matchingFacets = this.facets.filter(
                (f) => f.AnchorEntityName.toLowerCase() === item.Anchor.EntityName.toLowerCase()
            );
            for (const facet of matchingFacets) {
                const safeId = EscapeSQLString(item.Anchor.RecordID);
                const fkFilter = `${facet.ForeignKeyField} = '${safeId}'`;
                const extraFilter = facet.ExtraFilter
                    ? `(${fkFilter}) AND (${facet.ExtraFilter})`
                    : fkFilter;

                stage2Plan.push({
                    AnchorIndex: anchorIdx,
                    FacetSpec: facet,
                    Params: {
                        EntityName: facet.FacetEntityName,
                        ExtraFilter: extraFilter,
                        OrderBy: facet.OrderBy,
                        MaxRows: facet.MaxRecords ?? 5,
                        ResultType: 'simple',
                    },
                });
            }
        });

        const facetsByAnchorIndex = new Map<number, BraidedEntityFacetResult[]>();
        resolvedAnchors.forEach((_, idx) => facetsByAnchorIndex.set(idx, []));

        if (stage2Plan.length > 0) {
            const stage2Results = await this.viewRunner.RunViews(
                stage2Plan.map((p) => p.Params)
            );
            stage2Plan.forEach((planItem, idx) => {
                const res = stage2Results[idx];
                const rows = res?.Success ? res.Results : [];
                const facetResult = this.mapRowsToFacetResult(
                    planItem.FacetSpec,
                    rows,
                    res?.TotalRowCount ?? rows.length
                );
                facetsByAnchorIndex.get(planItem.AnchorIndex)?.push(facetResult);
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

    private findMatchingRules(url: string): BrowserContextRuleSpec[] {
        if (!url) {
            return [];
        }
        return this.rules.filter((rule) => this.matchesUrlPattern(url, rule.UrlPattern));
    }

    private matchesUrlPattern(url: string, pattern: string): boolean {
        const trimmed = pattern.trim();
        if (!trimmed || trimmed === '*://*/*' || trimmed === '*') {
            return true;
        }
        return MatchWildcardPattern(trimmed, url);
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

    private mapRowsToFacetResult(
        facet: BrowserEntityFacetSpec,
        rows: BrowserEntityViewRow[],
        totalCount: number
    ): BraidedEntityFacetResult {
        const items: BraidedEntityFacetItem[] = rows.map((row) => {
            const recordId = String(row['ID'] ?? row['Id'] ?? row['id'] ?? '');
            const title = String(row[facet.CardTemplate.TitleField] ?? recordId);
            const subtitle = facet.CardTemplate.SubtitleField && row[facet.CardTemplate.SubtitleField] != null
                ? String(row[facet.CardTemplate.SubtitleField])
                : undefined;
            const badge = facet.CardTemplate.BadgeField && row[facet.CardTemplate.BadgeField] != null
                ? String(row[facet.CardTemplate.BadgeField])
                : undefined;

            const summaryValues: Record<string, string> = {};
            for (const sf of facet.CardTemplate.SummaryFields ?? []) {
                if (row[sf] != null) {
                    summaryValues[sf] = String(row[sf]);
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
        };
    }

    private formatFieldLabel(fieldName: string): string {
        return fieldName
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/_/g, ' ')
            .trim();
    }
}
