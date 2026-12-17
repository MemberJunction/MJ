import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import {
    BrandKitEngine,
    MJBrandEntity,
    MJBrandKitAssetEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
    MJPageEntity,
    MJSplitTestEntity,
    ResourceData,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
    AssetsForKit,
    BrandKitOverviewSection,
    BrandKitPinCounts,
    BuildPaletteAudit,
    BuildVersionBadge,
    CountKitPins,
    EffectiveGenerationPolicyFor,
    FormatCssTokens,
    NeverInventRules,
    PaletteAudit,
    SafeStyleObject,
    SafeWebTokens,
    VersionBadge,
    VersionsForKit,
} from '@memberjunction/ng-pages';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { AgentToolResult, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildWebStudioBrandKitsAgentContext } from './brand-kits-agent-context';
import { NamedAgentRow, ResolveNamedRow } from './web-studio-agent-helpers';
import { RowsOf } from './web-studio-data';
import { BRAND_KITS_PREFS_KEY, BrandKitsPrefs, DefaultBrandKitsPrefs, NormalizeBrandKitSections, NormalizeBrandKitsPrefs, PrefsRestoreGate } from './web-studio-prefs';

/** Page projection used for pin counts. */
type PagePinRow = Pick<MJPageEntity, 'ID' | 'BrandID' | 'BrandKitID' | 'SplitTestID' | 'Status'>;
/** Split-test projection used for pin counts. */
type SplitTestPinRow = Pick<MJSplitTestEntity, 'ID' | 'Status'>;

/**
 * Web Studio → Brand Kits. Thin L3 host over real `MJ: Brands`, `MJ: Brand Kits`, `MJ: Brand Kit
 * Versions`, `MJ: Brand Kit Assets`, `MJ: Pages` and `MJ: Split Tests` rows. The visual preview /
 * governance grid (palette + WCAG audit, typography, assets, NeverInvent, GenerationPolicy) is the
 * reusable `<mj-brand-kit-overview>` widget from `@memberjunction/ng-pages`; this host owns the
 * header badges, the version history and CSS token export dialogs, and a confirmed Publish.
 *
 * 🚨 SAFETY BOUNDARY 🚨 (full statement in brand-kits-agent-context.ts) — agent tools are
 * refresh / select / open-close dialogs only; publishing and every kit edit stay human-driven.
 */
@RegisterClass(BaseResourceComponent, 'BrandKitsResource')
@Component({
    standalone: false,
    selector: 'mj-brand-kits-resource',
    templateUrl: './brand-kits-resource.component.html',
    styleUrls: ['./brand-kits-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrandKitsResourceComponent extends BaseResourceComponent implements AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly confirm = inject(MJConfirmService);

    public IsLoading = false;
    public IsPublishing = false;
    public ErrorMessage: string | null = null;
    public VersionsDialogOpen = false;
    public ExportTokensDialogOpen = false;
    public TokensCopied = false;

    public Brands: MJBrandEntity[] = [];
    public Kits: MJBrandKitEntity[] = [];
    public Versions: MJBrandKitVersionEntity[] = [];
    public Assets: MJBrandKitAssetEntity[] = [];
    private pages: PagePinRow[] = [];
    private splitTests: SplitTestPinRow[] = [];

    public SelectedKitID: string | null = null;
    public SelectedKit: MJBrandKitEntity | null = null;
    public SelectedBrand: MJBrandEntity | null = null;
    /** Header / publish-confirm / agent-context audit (the widget renders its own from the same kit). */
    public Audit: PaletteAudit | null = null;
    /** The selected kit's assets, ordered primary first — bound into `<mj-brand-kit-overview>`. */
    public SelectedKitAssets: MJBrandKitAssetEntity[] = [];
    public Rules: string[] = [];
    public Badge: VersionBadge = { Label: 'Unpublished', Variant: 'default', VersionNumber: null };
    public Pins: BrandKitPinCounts = { PinnedPageCount: 0, PublishedPageCount: 0, SplitTestCount: 0, RunningSplitTestCount: 0 };
    public KitVersions: MJBrandKitVersionEntity[] = [];
    public CssTokens = '';
    /** Overview cards the user collapsed — persisted with the last viewed kit. */
    public CollapsedSections: BrandKitOverviewSection[] = [];

    /** Restored `MJ: User Settings` prefs; `LastKitID` is only honoured when no `?kit=` deep link is present. */
    private prefs: BrandKitsPrefs = DefaultBrandKitsPrefs();
    /** Stages query params delivered before the saved prefs are restored (see {@link PrefsRestoreGate}). */
    private readonly prefsGate = new PrefsRestoreGate();

    private policyFlags = { AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false };
    private loadGeneration = 0;
    private viewReady = false;

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.prefs = ReadUserJsonSetting(BRAND_KITS_PREFS_KEY, DefaultBrandKitsPrefs(), NormalizeBrandKitsPrefs);
        this.CollapsedSections = [...this.prefs.CollapsedSections];
        // Params delivered synchronously by super.ngOnInit() were staged; apply them over the restored prefs.
        this.SelectedKitID = this.prefsGate.Open(this.GetQueryParams())['kit'] || null;
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    override ngOnDestroy(): void {
        super.ngOnDestroy();
        FlushPendingUserJsonSetting(BRAND_KITS_PREFS_KEY).catch((err) => LogError(`BrandKitsResource: flushing prefs failed: ${err}`));
    }

    ngAfterViewInit(): void {
        this.viewReady = true;
        this.registerAgentTools();
        this.publishAgentContext();
    }

    override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Brand Kits';
    }

    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-palette';
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (!this.prefsGate.Accept(params)) return;
        const kitID = params['kit'] || null;
        if (kitID) {
            if (!UUIDsEqual(kitID, this.SelectedKitID)) {
                this.applySelection(kitID);
                this.persistPrefs();
            }
            return;
        }
        const defaultID = this.Kits.find((k) => k.IsDefault)?.ID ?? this.Kits[0]?.ID ?? null;
        if (defaultID && !UUIDsEqual(defaultID, this.SelectedKitID)) {
            this.applySelection(defaultID);
        }
    }

    public get KitOptions(): Array<{ ID: string; Name: string }> {
        return this.Kits.map((k) => ({ ID: k.ID, Name: k.Name }));
    }

    // ── Loading ──────────────────────────────────────────────────────────────────────────────

    /** Loads every Brand Kit surface entity in one batched `RunViews` call. */
    public async LoadData(): Promise<void> {
        const generation = ++this.loadGeneration;
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const p = this.ProviderToUse;
            const [brands, kits, versions, assets, pages, tests] = await RunView.FromMetadataProvider(p).RunViews(
                [
                    { EntityName: 'MJ: Brands', OrderBy: 'Name', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Brand Kits', OrderBy: 'Name', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Brand Kit Versions', OrderBy: 'VersionNumber DESC', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Brand Kit Assets', OrderBy: 'Sequence', ResultType: 'entity_object' },
                    { EntityName: 'MJ: Pages', Fields: ['ID', 'BrandID', 'BrandKitID', 'SplitTestID', 'Status'], ResultType: 'simple' },
                    { EntityName: 'MJ: Split Tests', Fields: ['ID', 'Status'], ResultType: 'simple' },
                ],
                p.CurrentUser,
            );
            if (generation !== this.loadGeneration) return;
            this.Brands = RowsOf<MJBrandEntity>(brands, 'MJ: Brands');
            this.Kits = RowsOf<MJBrandKitEntity>(kits, 'MJ: Brand Kits');
            this.Versions = RowsOf<MJBrandKitVersionEntity>(versions, 'MJ: Brand Kit Versions');
            this.Assets = RowsOf<MJBrandKitAssetEntity>(assets, 'MJ: Brand Kit Assets');
            this.pages = RowsOf<PagePinRow>(pages, 'MJ: Pages');
            this.splitTests = RowsOf<SplitTestPinRow>(tests, 'MJ: Split Tests');
            this.applySelection(this.resolveInitialKitID());
        } catch (err) {
            // A stale failed load must never overwrite the state of a newer (possibly successful) one.
            if (generation !== this.loadGeneration) return;
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            LogError(`BrandKitsResource: ${this.ErrorMessage}`);
        } finally {
            if (generation === this.loadGeneration) {
                this.IsLoading = false;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    /**
     * The deep-linked (or current) kit when it exists, else the user's last viewed kit when it still
     * exists, else the default kit, else the first.
     */
    private resolveInitialKitID(): string | null {
        const find = (id: string | null) => (id ? this.Kits.find((k) => UUIDsEqual(k.ID, id)) : undefined);
        const kit = find(this.SelectedKitID) ?? find(this.prefs.LastKitID) ?? this.Kits.find((k) => k.IsDefault) ?? this.Kits[0];
        return kit?.ID ?? null;
    }

    // ── Selection + derived view state ───────────────────────────────────────────────────────

    public OnKitSelected(value: unknown): void {
        const kitID = typeof value === 'string' && value ? value : null;
        if (!kitID || UUIDsEqual(kitID, this.SelectedKitID)) return;
        // Select first: a synchronous query-param delivery then sees the kit as already selected.
        this.applySelection(kitID);
        this.UpdateQueryParams({ kit: kitID });
        this.persistPrefs();
    }

    /** Two-way partner of `<mj-brand-kit-overview [CollapsedSections]>`; persists the new set. */
    public OnCollapsedSectionsChange(sections: ReadonlyArray<string>): void {
        this.CollapsedSections = NormalizeBrandKitSections(sections);
        this.persistPrefs();
        this.cdr.markForCheck();
    }

    private persistPrefs(): void {
        if (!this.prefsGate.IsOpen) return; // never serialize a partially initialized state
        this.prefs = { LastKitID: this.SelectedKitID, CollapsedSections: [...this.CollapsedSections] };
        WriteUserJsonSettingDebounced(BRAND_KITS_PREFS_KEY, this.prefs);
    }

    private applySelection(kitID: string | null): void {
        this.SelectedKitID = kitID;
        this.SelectedKit = kitID ? (this.Kits.find((k) => UUIDsEqual(k.ID, kitID)) ?? null) : null;
        this.recompute();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private recompute(): void {
        const kit = this.SelectedKit;
        if (!kit) {
            this.clearDerived();
            return;
        }
        this.SelectedBrand = kit.BrandID ? (this.Brands.find((b) => UUIDsEqual(b.ID, kit.BrandID)) ?? null) : null;
        this.Audit = BuildPaletteAudit(SafeStyleObject(kit), SafeWebTokens(kit));
        this.CssTokens = FormatCssTokens(this.Audit.Compiled);
        this.Rules = NeverInventRules(kit);
        const policy = EffectiveGenerationPolicyFor(kit);
        this.policyFlags = { AllowGeneratedImages: policy.AllowGeneratedImages, AllowGeneratedVideo: policy.AllowGeneratedVideo, AllowSyntheticPeople: policy.AllowSyntheticPeople };
        this.Badge = BuildVersionBadge(kit, this.Versions);
        this.KitVersions = VersionsForKit(this.Versions, kit.ID);
        this.Pins = CountKitPins(kit.ID, this.pages, this.splitTests);
        this.SelectedKitAssets = AssetsForKit(this.Assets, kit.ID);
    }

    private clearDerived(): void {
        this.SelectedBrand = null;
        this.Audit = null;
        this.CssTokens = '';
        this.Rules = [];
        this.policyFlags = { AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false };
        this.Badge = { Label: 'Unpublished', Variant: 'default', VersionNumber: null };
        this.KitVersions = [];
        this.Pins = { PinnedPageCount: 0, PublishedPageCount: 0, SplitTestCount: 0, RunningSplitTestCount: 0 };
        this.SelectedKitAssets = [];
    }

    // ── Actions ──────────────────────────────────────────────────────────────────────────────

    public ToggleVersionsDialog(open: boolean): void {
        this.VersionsDialogOpen = open;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public ToggleExportTokensDialog(open: boolean): void {
        this.ExportTokensDialogOpen = open;
        this.TokensCopied = false;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public async CopyTokens(): Promise<void> {
        try {
            await navigator.clipboard.writeText(this.CssTokens);
            this.TokensCopied = true;
        } catch (err) {
            MJNotificationService.Instance.CreateSimpleNotification('Could not copy to the clipboard. Select the text and copy it instead.', 'warning', 4000);
            LogError(`BrandKitsResource: clipboard write failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.cdr.markForCheck();
    }

    public OpenKitRecord(): void {
        if (this.SelectedKit) {
            this.navigationService.OpenEntityRecord('MJ: Brand Kits', CompositeKey.FromID(this.SelectedKit.ID));
        }
    }

    /** Publishes the inspected live kit configuration as a new immutable version, after a confirm. */
    public async Publish(): Promise<void> {
        const kit = this.SelectedKit;
        if (!kit || this.IsPublishing) return;
        const ok = await this.confirm.Confirm({
            title: `Publish ${kit.Name}?`,
            message: `This creates a new immutable version from the live Brand Kit configuration and supersedes ${this.Badge.VersionNumber ? `v${this.Badge.VersionNumber}` : 'nothing yet'}.`,
            detail: `${this.Pins.PinnedPageCount} page(s) pin this kit.${this.Audit && !this.Audit.PassesAA ? ' Warning: some text pairs fail WCAG AA.' : ''}`,
            confirmText: 'Publish',
        });
        if (!ok || this.SelectedKit !== kit || this.IsPublishing) return;
        await this.runPublish(kit);
    }

    private async runPublish(kit: MJBrandKitEntity): Promise<void> {
        this.IsPublishing = true;
        this.cdr.markForCheck();
        try {
            const p = this.ProviderToUse;
            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: kit.ID, provider: p, publishedByUser: p.CurrentUser, sourceDraftVersionId: null });
            if (!result.Success) {
                MJNotificationService.Instance.CreateSimpleNotification(result.ErrorMessage || 'Publishing failed.', 'error', 5000);
                return;
            }
            MJNotificationService.Instance.CreateSimpleNotification(`Published ${kit.Name} v${result.Version?.VersionNumber ?? ''}.`, 'success', 3000);
            await this.LoadData();
        } catch (err) {
            MJNotificationService.Instance.CreateSimpleNotification(`Publishing failed: ${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
        } finally {
            this.IsPublishing = false;
            this.cdr.markForCheck();
        }
    }

    // ── Agent context + tools (read-only / navigational — see SAFETY BOUNDARY) ──────────────

    private publishAgentContext(): void {
        if (!this.viewReady) return;
        this.navigationService.SetAgentContext(
            this,
            BuildWebStudioBrandKitsAgentContext({
                Kits: this.Kits,
                SelectedKitID: this.SelectedKit?.ID ?? null,
                SelectedKitName: this.SelectedKit?.Name ?? null,
                BrandName: this.SelectedBrand?.Name ?? null,
                VersionLabel: this.Badge.Label,
                PinnedPageCount: this.Pins.PinnedPageCount,
                SplitTestCount: this.Pins.SplitTestCount,
                PaletteColorCount: this.Audit?.Swatches.length ?? 0,
                PassesAA: this.Audit?.PassesAA ?? false,
                FailingPairCount: this.Audit?.FailingChecks.length ?? 0,
                AssetCount: this.SelectedKitAssets.length,
                NeverInventRuleCount: this.Rules.length,
                AllowGeneratedImages: this.policyFlags.AllowGeneratedImages,
                AllowGeneratedVideo: this.policyFlags.AllowGeneratedVideo,
                AllowSyntheticPeople: this.policyFlags.AllowSyntheticPeople,
                VersionsDialogOpen: this.VersionsDialogOpen,
                ExportTokensDialogOpen: this.ExportTokensDialogOpen,
                IsLoading: this.IsLoading,
            }),
        );
    }

    // SAFETY BOUNDARY: refresh / select / dialog toggles only. Publish and kit edits are NOT exposed.
    private registerAgentTools(): void {
        const openParam = { type: 'object', properties: { open: { type: 'boolean', description: 'true to open, false to close' } }, required: ['open'] };
        this.navigationService.SetAgentClientTools(this, [
            { Name: 'RefreshBrandKits', Description: 'Reload brand kits, versions, assets and pin counts from the server.', ParameterSchema: { type: 'object', properties: {} }, Handler: async () => this.handleRefresh() },
            {
                Name: 'SelectBrandKit',
                Description: 'Show a brand kit by ID or name (partial, case-insensitive name match accepted).',
                ParameterSchema: { type: 'object', properties: { kit: { type: 'string', description: 'Brand kit ID or name.' } }, required: ['kit'] },
                Handler: async (params) => this.handleSelect(params),
            },
            { Name: 'ToggleVersionsDialog', Description: 'Open or close the version history dialog.', ParameterSchema: openParam, Handler: async (params) => this.handleToggle(params, (open) => this.ToggleVersionsDialog(open)) },
            { Name: 'ToggleExportTokensDialog', Description: 'Open or close the compiled CSS design-token export dialog.', ParameterSchema: openParam, Handler: async (params) => this.handleToggle(params, (open) => this.ToggleExportTokensDialog(open)) },
        ]);
    }

    private async handleRefresh(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        await this.LoadData();
        return this.ErrorMessage ? { Success: false, ErrorMessage: this.ErrorMessage } : { Success: true, Data: { KitCount: this.Kits.length } };
    }

    private async handleSelect(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateStringParam(params['kit'], 'kit');
        if (!check.ok) return check.result;
        const rows: NamedAgentRow[] = this.Kits.map((k) => ({ ID: k.ID, Name: k.Name }));
        const resolved = ResolveNamedRow(rows, check.value, 'brand kit');
        if (!resolved.Ok) return { Success: false, ErrorMessage: resolved.Error };
        this.OnKitSelected(resolved.Row.ID);
        return { Success: true, Data: { KitID: resolved.Row.ID, KitName: resolved.Row.Name } };
    }

    private async handleToggle(params: Record<string, unknown>, apply: (open: boolean) => void): Promise<AgentToolResult> {
        if (typeof params['open'] !== 'boolean') return { Success: false, ErrorMessage: 'open must be true or false.' };
        apply(params['open']);
        return { Success: true };
    }
}

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadBrandKitsResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
