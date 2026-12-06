import { ChangeDetectorRef, Component, Input, OnInit, inject } from '@angular/core';
import { IMetadataProvider, Metadata, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { RegisterClassEx, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import {
    IsGraphBuildingEnabled,
    MJContentSourceEntity,
    MJContentSourceEntity_IContentSourceConfiguration,
    MJContentSourceEntity_IContentSourceGraphOverlayConfig,
    MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig,
    ValidateGraphOverlayConfigShape,
} from '@memberjunction/core-entities';

/** Concept taxonomy modes supported by the model-backed Graph stage (excludes deprecated 'free-flow'). */
export type GraphTargetTaxonomyMode = NonNullable<
    MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig['ConceptTaxonomyMode']
>;

/** Metadata grounding depth for a target graph. */
export type GraphTargetGroundingMode = NonNullable<
    MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig['GroundingMode']
>;

/** @deprecated Use `MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig` from `@memberjunction/core-entities`. */
export type GraphTargetConfig = MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig;

/** @deprecated Use `MJContentSourceEntity_IContentSourceGraphOverlayConfig` from `@memberjunction/core-entities`. */
export type GraphOverlayWithTargets = MJContentSourceEntity_IContentSourceGraphOverlayConfig;

/** @deprecated Use `MJContentSourceEntity_IContentSourceConfiguration` from `@memberjunction/core-entities`. */
export type ContentSourceConfigWithGraphTargets = MJContentSourceEntity_IContentSourceConfiguration;

/** Lightweight projection of an active `MJ: Graphs` row for the target-graph picker. */
export interface GraphLookupOption {
    ID: string;
    Name: string;
    Status: string;
}

/** Lightweight projection of an active `MJ: Graph Authority Tiers` row for per-target overrides. */
export interface AuthorityTierLookupOption {
    ID: string;
    Name: string;
    Rank: number;
    Status: string;
}

interface ModeSelectOption<T extends string> {
    readonly value: T;
    readonly label: string;
    readonly description: string;
}

interface DropdownOption {
    readonly value: string;
    readonly label: string;
}

/** Default minimum similarity score when a target omits `ConceptMatchThreshold`. */
const DEFAULT_CONCEPT_MATCH_THRESHOLD = 0.82; // Matches GraphOverlay.types.ts pipeline default
/** Lower bound of the normalized similarity score interval [0, 1]. */
const MIN_MATCH_THRESHOLD = 0; // Normalized cosine similarity floor
/** Upper bound of the normalized similarity score interval [0, 1]. */
const MAX_MATCH_THRESHOLD = 1; // Normalized cosine similarity ceiling
/** Default USD spend ceiling per content source run shown as input placeholder. */
const DEFAULT_MAX_COST_PER_RUN_USD = 5.0; // Matches DEFAULT_GRAPH_OVERLAY_MAX_COST_USD in GraphOverlay.types.ts

/**
 * Graph Overlay Configuration panel — admin UI for per-source semantic graph settings (D60):
 *   - Graph building on/off toggle (`GraphOverlay.Enabled`, default `false`),
 *   - Ordered target graphs list synchronized with `ContentSource.GraphID` (index 0) and
 *     `GraphOverlay.TargetGraphs` (per-target authority tier, taxonomy mode, grounding mode,
 *     and concept match threshold),
 *   - Per-source run spend cap (`GraphOverlay.MaxCostPerRunUSD`).
 *
 * Self-registers into the `after-fields` slot for `MJ: Content Sources` (sortKey 150, above
 * Tag Pipeline Configuration at 100).
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'content-sources:graph-overlay-configuration',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: Content Sources',
        slot: 'after-fields',
        sortKey: 150,
    },
})
@Component({
    standalone: false,
    selector: 'mj-graph-overlay-configuration-panel',
    templateUrl: './graph-overlay-configuration.panel.html',
    styleUrls: ['./graph-overlay-configuration.panel.css'],
})
export class GraphOverlayConfigurationPanel extends BaseFormPanel<MJContentSourceEntity> implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef, { optional: true });

    /** Optional explicit provider override when embedded outside a `BaseFormComponent` host. */
    @Input() Provider: IMetadataProvider | null = null;

    /** Active `MJ: Graphs` options loaded via `RunView`. */
    public AvailableGraphs: GraphLookupOption[] = [];
    /** Active `MJ: Graph Authority Tiers` options loaded via `RunView`. */
    public AvailableAuthorityTiers: AuthorityTierLookupOption[] = [];
    /** Currently selected graph ID in the "Add target graph" dropdown. */
    public SelectedGraphToAddID = '';
    /** True while loading available graphs and authority tiers. */
    public LoadingLookups = false;
    /** Non-null when loading lookup lists fails. */
    public LookupError: string | null = null;

    public readonly DefaultMatchThreshold = DEFAULT_CONCEPT_MATCH_THRESHOLD;
    public readonly DefaultMaxCostPerRunUSD = DEFAULT_MAX_COST_PER_RUN_USD;
    public readonly GraphTypeDefaultOption: DropdownOption = { value: '', label: 'Graph type default' };

    public readonly TaxonomyModeOptions: ReadonlyArray<ModeSelectOption<GraphTargetTaxonomyMode>> = [
        { value: 'constrained', label: 'Constrained', description: 'Link only to existing concepts; propose no new concepts.' },
        { value: 'propose-only', label: 'Propose Only', description: 'Match existing concepts and propose new concepts for review.' },
        { value: 'auto-grow', label: 'Auto-Grow', description: 'Propose new concepts and edges in a growing non-Canon graph.' },
    ];

    public readonly GroundingModeOptions: ReadonlyArray<ModeSelectOption<GraphTargetGroundingMode>> = [
        { value: 'none', label: 'None (Documents Only)', description: 'Extract concepts and provenance edges from documents only.' },
        { value: 'schema-and-queries', label: 'Schema & Queries', description: 'Ground concepts against Entities, Fields, Views, and Queries.' },
        { value: 'full-canon', label: 'Full Canon', description: 'Ground against Entities, Queries, Actions, Skills, and Workflows.' },
    ];

    /** Provider scoped to this panel (explicit input, else host form provider, else global fallback). */
    public get ProviderToUse(): IMetadataProvider {
        return this.Provider ?? this.FormComponent?.ProviderToUse ?? Metadata.Provider;
    }

    public async ngOnInit(): Promise<void> {
        await this.LoadLookups();
    }

    public override OnRecordRefreshed(_record: MJContentSourceEntity): void {
        this.cdr?.markForCheck();
    }

    /**
     * Loads active `MJ: Graphs` and `MJ: Graph Authority Tiers` in a single batched `RunViews` call
     * using `ResultType: 'simple'`, scoped to `ProviderToUse`.
     */
    public async LoadLookups(): Promise<void> {
        this.LoadingLookups = true;
        this.LookupError = null;
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const results = await rv.RunViews([
                {
                    EntityName: 'MJ: Graphs',
                    Fields: ['ID', 'Name', 'Status'],
                    ExtraFilter: "Status='Active'",
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Graph Authority Tiers',
                    Fields: ['ID', 'Name', 'Rank', 'Status'],
                    ExtraFilter: "Status='Active'",
                    OrderBy: 'Rank DESC, Name ASC',
                    ResultType: 'simple',
                },
            ]);

            const graphsResult = results[0];
            const tiersResult = results[1];
            const errors: string[] = [];

            if (graphsResult?.Success) {
                this.AvailableGraphs = (graphsResult.Results as GraphLookupOption[]).filter(
                    (g) => typeof g.ID === 'string' && g.ID.trim().length > 0,
                );
            } else {
                this.AvailableGraphs = [];
                errors.push(graphsResult?.ErrorMessage ? `graphs (${graphsResult.ErrorMessage})` : 'graphs');
            }

            if (tiersResult?.Success) {
                this.AvailableAuthorityTiers = (tiersResult.Results as AuthorityTierLookupOption[]).filter(
                    (t) => typeof t.ID === 'string' && t.ID.trim().length > 0,
                );
            } else {
                this.AvailableAuthorityTiers = [];
                errors.push(tiersResult?.ErrorMessage ? `authority tiers (${tiersResult.ErrorMessage})` : 'authority tiers');
            }

            if (errors.length > 0) {
                this.LookupError = `Could not load ${errors.join(' and ')}.`;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.LookupError = `Failed to load graph configuration options: ${message}`;
        } finally {
            this.LoadingLookups = false;
            this.cdr?.markForCheck();
        }
    }

    // ---------- Typed Configuration Helpers --------------------------------

    private get fullConfig(): MJContentSourceEntity_IContentSourceConfiguration {
        return this.Record?.ConfigurationObject ?? {};
    }

    public get OverlayConfig(): MJContentSourceEntity_IContentSourceGraphOverlayConfig {
        return this.fullConfig.GraphOverlay ?? {};
    }

    private patchOverlay(
        patch: Partial<MJContentSourceEntity_IContentSourceGraphOverlayConfig>,
        stripKeys?: readonly string[],
    ): void {
        if (!this.Record) return;
        const currentConfig = this.fullConfig;
        const nextOverlay: MJContentSourceEntity_IContentSourceGraphOverlayConfig = {
            ...(currentConfig.GraphOverlay ?? {}),
            ...patch,
        };
        for (const key of Object.keys(patch) as Array<keyof MJContentSourceEntity_IContentSourceGraphOverlayConfig>) {
            if (patch[key] === undefined) {
                delete nextOverlay[key];
            }
        }
        if (stripKeys && stripKeys.length > 0) {
            const mutableOverlay = nextOverlay as Record<string, unknown>;
            for (const key of stripKeys) {
                delete mutableOverlay[key];
            }
        }
        this.Record.ConfigurationObject = {
            ...currentConfig,
            GraphOverlay: nextOverlay,
        };
        this.cdr?.markForCheck();
    }

    // ---------- Graph Building On/Off Toggle -------------------------------

    /**
     * Whether graph building is enabled for this source, computed strictly by the single canonical
     * {@link IsGraphBuildingEnabled} function (`GraphOverlay.Enabled === true`, Finding 141).
     */
    public get GraphBuildingEnabled(): boolean {
        const rawConfig = this.Record?.ConfigurationObject as Readonly<Record<string, unknown>> | null | undefined;
        return IsGraphBuildingEnabled(rawConfig);
    }

    public set GraphBuildingEnabled(enabled: boolean) {
        // Persist strictly canonical `GraphOverlay.Enabled` and strip legacy keys so the
        // configuration conforms to the single validated shape (Findings 141, 155).
        if (this.Record) {
            const current = this.fullConfig as Record<string, unknown>;
            if ('EnableGraphOverlay' in current) {
                const { EnableGraphOverlay: _removed, ...rest } = current;
                this.Record.ConfigurationObject = rest as MJContentSourceEntity_IContentSourceConfiguration;
            }
        }
        this.patchOverlay({ Enabled: enabled }, ['EnableGraphOverlay']);
    }

    /** Validation warnings/errors for invalid or legacy `GraphOverlay` shapes on the current record (Findings 141, 155). */
    public get ConfigurationValidationErrors(): readonly string[] {
        const raw =
            (this.Record?.ConfigurationObject as Readonly<Record<string, unknown>> | null | undefined) ??
            this.Record?.Configuration;
        const errors = [...ValidateGraphOverlayConfigShape(raw).Errors];
        if (errors.length > 0) {
            errors.push(
                'Legacy GraphOverlay configuration shapes are not read by Canon. ' +
                    'Toggle "Build semantic graphs from this source" and select at least one target graph to save canonical GraphOverlay ({ "GraphOverlay": { "Enabled": true, "GraphID": "<graph-uuid>" } }).',
            );
            return errors;
        }
        if (this.GraphBuildingEnabled && this.OrderedTargetGraphs.length === 0) {
            errors.push('Select at least one target graph when graph building is enabled.');
        }
        return errors;
    }

    /**
     * Rejects invalid or legacy `GraphOverlay` shapes on new records or dirty `Configuration` edits
     * (and `Enabled: true` with no target graph) while allowing unrelated edits on existing rows
     * holding untouched legacy `Configuration` values (Findings 141, 155).
     */
    public override Validate(): ValidationResult {
        const result = new ValidationResult();
        const raw =
            (this.Record?.ConfigurationObject as Readonly<Record<string, unknown>> | null | undefined) ??
            this.Record?.Configuration;
        const isUnchangedExistingConfig =
            this.Record?.IsSaved === true &&
            typeof this.Record.GetFieldByName === 'function' &&
            this.Record.GetFieldByName('Configuration')?.Dirty === false;
        if (!isUnchangedExistingConfig) {
            const shapeCheck = ValidateGraphOverlayConfigShape(raw);
            if (!shapeCheck.Valid) {
                result.Success = false;
                for (const message of shapeCheck.Errors) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'Configuration',
                            `${message} Legacy GraphOverlay configuration shapes are not read by Canon.`,
                            raw,
                            ValidationErrorType.Failure,
                        ),
                    );
                }
                return result;
            }
        }
        if (this.GraphBuildingEnabled && this.OrderedTargetGraphs.length === 0) {
            result.Success = false;
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    'Select at least one target graph when graph building is enabled.',
                    this.Record?.GraphID ?? null,
                    ValidationErrorType.Failure,
                ),
            );
            return result;
        }
        result.Success = true;
        return result;
    }

    public ToggleGraphBuilding(): void {
        if (!this.EditMode) return;
        this.GraphBuildingEnabled = !this.GraphBuildingEnabled;
    }

    // ---------- Ordered Target Graphs --------------------------------------

    /**
     * Effective ordered list of target graphs. `ContentSource.GraphID` is always placed first
     * (preserving any matching per-target overrides from `TargetGraphs`), followed by remaining
     * unique entries from `GraphOverlay.TargetGraphs` deduplicated case-insensitively via `UUIDSet`.
     */
    public get OrderedTargetGraphs(): MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig[] {
        const result: MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig[] = [];
        const seen = new UUIDSet();
        const storedTargets = Array.isArray(this.OverlayConfig.TargetGraphs)
            ? this.OverlayConfig.TargetGraphs
            : [];

        const primaryId = this.Record?.GraphID?.trim() ?? '';
        if (primaryId) {
            const matchingStored = storedTargets.find(
                (t) => typeof t.GraphID === 'string' && UUIDsEqual(t.GraphID, primaryId),
            );
            result.push(matchingStored ? { ...matchingStored, GraphID: primaryId } : { GraphID: primaryId });
            seen.Add(primaryId);
        }

        for (const target of storedTargets) {
            const id = typeof target?.GraphID === 'string' ? target.GraphID.trim() : '';
            if (!id || seen.Has(id)) continue;
            result.push({ ...target, GraphID: id });
            seen.Add(id);
        }

        return result;
    }

    /** Active graphs that are not already in `OrderedTargetGraphs`. */
    public get AvailableGraphsToAdd(): GraphLookupOption[] {
        const existing = new UUIDSet(this.OrderedTargetGraphs.map((t) => t.GraphID));
        return this.AvailableGraphs.filter((g) => !existing.Has(g.ID));
    }

    /** Placeholder label for the "Add target graph" `<mj-dropdown>`. */
    public get AddGraphPlaceholder(): string {
        if (this.LoadingLookups) return 'Loading graphs...';
        if (this.AvailableGraphsToAdd.length === 0) return 'All active graphs are already added';
        return 'Select a graph to add...';
    }

    /** Formatted authority tier options for `<mj-dropdown>`. */
    public get AuthorityTierDropdownOptions(): DropdownOption[] {
        return this.AvailableAuthorityTiers.map((tier) => ({
            value: tier.ID,
            label: `${tier.Name} (Rank ${tier.Rank})`,
        }));
    }

    /** Display name for a graph ID, falling back to the raw ID when not present in loaded options. */
    public GetGraphName(graphId: string): string {
        const match = this.AvailableGraphs.find((g) => UUIDsEqual(g.ID, graphId));
        return match ? match.Name : graphId;
    }

    /** Display name for an authority tier ID, falling back to stored `AuthorityTier` or `'Graph Type Default'`. */
    public GetAuthorityTierLabel(target: MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig): string {
        if (target.AuthorityTierID) {
            const match = this.AvailableAuthorityTiers.find((t) => UUIDsEqual(t.ID, target.AuthorityTierID));
            if (match) return match.Name;
        }
        return target.AuthorityTier?.trim() || 'Graph Type Default';
    }

    /**
     * Adds a target graph to the ordered list (no-op if blank or already present via case-insensitive
     * UUID comparison). The first graph added also becomes `Record.GraphID`.
     */
    public AddTargetGraph(graphId?: string): void {
        if (!this.Record) return;
        const candidate = (graphId ?? this.SelectedGraphToAddID).trim();
        if (!candidate) return;

        const current = this.OrderedTargetGraphs;
        if (current.some((t) => UUIDsEqual(t.GraphID, candidate))) {
            this.SelectedGraphToAddID = '';
            return;
        }

        this.commitTargetGraphs([...current, { GraphID: candidate }]);
        this.SelectedGraphToAddID = '';
    }

    /** Removes the target graph at `index`, promoting the new index-0 graph (or `null`) to `Record.GraphID`. */
    public RemoveTargetGraph(index: number): void {
        if (!this.Record) return;
        const current = this.OrderedTargetGraphs;
        if (index < 0 || index >= current.length) return;
        const next = current.filter((_, i) => i !== index);
        this.commitTargetGraphs(next);
    }

    /** Moves the target graph at `index` up one slot; moving to index 0 updates `Record.GraphID`. */
    public MoveTargetGraphUp(index: number): void {
        if (!this.Record || index <= 0) return;
        const current = this.OrderedTargetGraphs;
        if (index >= current.length) return;
        const next = [...current];
        const [item] = next.splice(index, 1);
        next.splice(index - 1, 0, item);
        this.commitTargetGraphs(next);
    }

    /** Moves the target graph at `index` down one slot; moving index 0 down promotes index 1 to `Record.GraphID`. */
    public MoveTargetGraphDown(index: number): void {
        if (!this.Record || index < 0) return;
        const current = this.OrderedTargetGraphs;
        if (index >= current.length - 1) return;
        const next = [...current];
        const [item] = next.splice(index, 1);
        next.splice(index + 1, 0, item);
        this.commitTargetGraphs(next);
    }

    /** Updates per-target overrides on `TargetGraphs[index]` cleanly without mutating other targets. */
    public UpdateTargetGraph(
        index: number,
        patch: Partial<Omit<MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig, 'GraphID'>>,
    ): void {
        if (!this.Record) return;
        const current = this.OrderedTargetGraphs;
        if (index < 0 || index >= current.length) return;

        const updated: MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig = { ...current[index], ...patch };
        for (const key of Object.keys(patch) as Array<
            keyof Omit<MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig, 'GraphID'>
        >) {
            if (patch[key] === undefined) {
                delete updated[key];
            }
        }

        const next = [...current];
        next[index] = updated;
        this.commitTargetGraphs(next);
    }

    public SetTargetAuthorityTier(index: number, tierId: string | null | undefined): void {
        const trimmed = (tierId ?? '').trim();
        if (!trimmed) {
            this.UpdateTargetGraph(index, { AuthorityTierID: undefined, AuthorityTier: undefined });
            return;
        }
        const matched = this.AvailableAuthorityTiers.find((t) => UUIDsEqual(t.ID, trimmed));
        this.UpdateTargetGraph(index, {
            AuthorityTierID: trimmed,
            AuthorityTier: matched ? matched.Name : undefined,
        });
    }

    public SetTargetTaxonomyMode(index: number, mode: string | null | undefined): void {
        const trimmed = (mode ?? '').trim();
        if (trimmed === 'constrained' || trimmed === 'propose-only' || trimmed === 'auto-grow') {
            this.UpdateTargetGraph(index, { ConceptTaxonomyMode: trimmed });
            return;
        }
        this.UpdateTargetGraph(index, { ConceptTaxonomyMode: undefined });
    }

    public SetTargetGroundingMode(index: number, mode: string | null | undefined): void {
        const trimmed = (mode ?? '').trim();
        if (trimmed === 'none' || trimmed === 'schema-and-queries' || trimmed === 'full-canon') {
            this.UpdateTargetGraph(index, { GroundingMode: trimmed });
            return;
        }
        this.UpdateTargetGraph(index, { GroundingMode: undefined });
    }

    public SetTargetMatchThreshold(index: number, value: number | string | null | undefined): void {
        const parsed = this.normalizeNullableNumber(value);
        if (parsed === undefined) {
            this.UpdateTargetGraph(index, { ConceptMatchThreshold: undefined });
            return;
        }
        const clamped = Math.max(MIN_MATCH_THRESHOLD, Math.min(MAX_MATCH_THRESHOLD, parsed));
        this.UpdateTargetGraph(index, { ConceptMatchThreshold: clamped });
    }

    private commitTargetGraphs(targets: MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig[]): void {
        if (!this.Record) return;
        const deduped: MJContentSourceEntity_IContentSourceGraphOverlayTargetConfig[] = [];
        const seen = new UUIDSet();

        for (const target of targets) {
            const id = target.GraphID.trim();
            if (!id || seen.Has(id)) continue;
            deduped.push({ ...target, GraphID: id });
            seen.Add(id);
        }

        this.Record.GraphID = deduped.length > 0 ? deduped[0].GraphID : null;
        this.patchOverlay({
            TargetGraphs: deduped.length > 0 ? deduped : undefined,
        });
    }

    // ---------- Per-Source Run Spend Cap -----------------------------------

    public get MaxCostPerRunUSDValue(): number | null {
        const value = this.OverlayConfig.MaxCostPerRunUSD;
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    public set MaxCostPerRunUSDValue(value: number | string | null | undefined) {
        const parsed = this.normalizeNullableNumber(value);
        if (parsed === undefined || parsed <= 0) {
            this.patchOverlay({ MaxCostPerRunUSD: undefined });
            return;
        }
        this.patchOverlay({ MaxCostPerRunUSD: parsed });
    }

    private normalizeNullableNumber(value: number | string | null | undefined): number | undefined {
        if (value == null) return undefined;
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (trimmed === '') return undefined;
            const n = Number(trimmed);
            return Number.isFinite(n) ? n : undefined;
        }
        return Number.isFinite(value) ? value : undefined;
    }
}

/** Tree-shake guard — call this from the consuming module's loader. */
export function LoadGraphOverlayConfigurationPanel(): void { /* no-op marker */ }
