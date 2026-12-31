import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, inject, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { IMetadataProvider, LogError } from '@memberjunction/core';
import { MJBrandEntity, MJBrandKitAssetEntity, MJBrandKitEntity, MJBrandKitVersionEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MintBrandKitFilePreviewUrl } from '@memberjunction/ng-brand-kits';
import { MJButtonDirective, MJEmptyStateComponent, MJStatBadgeComponent } from '@memberjunction/ng-ui-components';
import {
    AssetsForKit,
    BrandKitAssetCard,
    BrandKitPinCounts,
    BuildPaletteAudit,
    BuildPolicyCells,
    BuildTypographyScale,
    BuildVersionBadge,
    EffectiveGenerationPolicyFor,
    IsSafeAssetUrl,
    NeedsDarkPreview,
    NeverInventRules,
    PaletteAudit,
    PolicyCell,
    SafeAssetConfiguration,
    SafeStyleObject,
    SafeWebTokens,
    TypographyRow,
    VersionBadge,
} from '../brand-kit-view-model';

/**
 * The collapsible cards of `<mj-brand-kit-overview>`: `palette` (Palette · WCAG audit),
 * `typography` (Typography scale), `assets` (Logo assets) and `guardrails` (NeverInvent rules +
 * the effective GenerationPolicy grid, which share one card).
 */
export type BrandKitOverviewSection = 'palette' | 'typography' | 'assets' | 'guardrails';

/** Every collapsible section, in render order. */
export const BRAND_KIT_OVERVIEW_SECTIONS: ReadonlyArray<BrandKitOverviewSection> = ['palette', 'typography', 'assets', 'guardrails'];

/** Monotonic per-page counter so each widget instance gets unique `aria-controls` target ids. */
let nextOverviewInstanceId = 0;

/**
 * `<mj-brand-kit-overview>` — the rich visual preview + governance grid for one `MJ: Brand Kits`
 * record (L2 widget): live WCAG 2.1 AA palette audit, typography scale, logo assets, NeverInvent
 * guardrails and the effective GenerationPolicy, plus an optional usage summary strip (version,
 * brand, pin counts, WCAG status).
 *
 * Every JSON column is read through never-throwing accessors, so a host can bind a kit that the
 * user is editing live (bump `RefreshToken` after each edit) and the preview degrades gracefully
 * while the JSON is malformed. Never navigates: "Open kit" emits `OpenKitRequested`.
 */
@Component({
    standalone: true,
    selector: 'mj-brand-kit-overview',
    imports: [MJButtonDirective, MJEmptyStateComponent, MJStatBadgeComponent],
    templateUrl: './brand-kit-overview-widget.component.html',
    styleUrls: ['./brand-kit-overview-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrandKitOverviewWidgetComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    private _brandKit: MJBrandKitEntity | null = null;
    private _assets: MJBrandKitAssetEntity[] = [];
    private _brand: MJBrandEntity | null = null;
    private _versions: MJBrandKitVersionEntity[] = [];
    private _pinCounts: BrandKitPinCounts | null = null;
    private _refreshToken: number | string = 0;
    private initialized = false;
    private destroyed = false;

    /**
     * Successfully minted, safe signed preview URLs keyed by {@link previewKeyOf} (asset + file), so
     * replacing an asset's file never shows the old file's preview. Failed mints are never stored
     * here — they are tracked in `failedMints` and retried on the next refresh.
     */
    private previewUrls = new Map<string, string>();
    /** Preview keys whose mint returned nothing safe during the current refresh (not retried until the next one). */
    private failedMints = new Set<string>();
    /** Preview keys with a mint request in flight, so live-edit recomputes never re-request them. */
    private minting = new Set<string>();
    /** Bumped whenever the preview cache is invalidated (kit / provider change, explicit refresh, destroy); stale mints are discarded. */
    private mintGeneration = 0;
    /** The provider the cached previews were minted through — a different provider invalidates them. */
    private mintProvider: IMetadataProvider | null = null;

    /** Emitted when the user clicks "Open kit" (only shown when `ShowOpenKitButton`). */
    @Output() OpenKitRequested = new EventEmitter<void>();
    /** Emitted after every recompute with the palette audit (null without a kit). */
    @Output() AuditComputed = new EventEmitter<PaletteAudit | null>();

    /** Emitted with the new collapsed-section list whenever the user toggles a card (the input is never mutated). */
    @Output() CollapsedSectionsChange = new EventEmitter<BrandKitOverviewSection[]>();

    /** Unique prefix for this instance's card-body element ids (`aria-controls` targets). */
    public readonly InstanceId = `bk-overview-${++nextOverviewInstanceId}`;

    private _collapsedSections: ReadonlyArray<BrandKitOverviewSection> = [];

    /** Cards rendered collapsed (header only). Bind two-way with `CollapsedSectionsChange` to persist. */
    @Input()
    set CollapsedSections(value: ReadonlyArray<BrandKitOverviewSection> | null) {
        this._collapsedSections = value ?? [];
        this.cdr.markForCheck();
    }
    get CollapsedSections(): ReadonlyArray<BrandKitOverviewSection> {
        return this._collapsedSections;
    }

    /** Show the "Open kit" button in the Logo assets card header. */
    @Input() ShowOpenKitButton = false;
    /** Show the compact summary strip (version, brand, pins, WCAG) above the grid. */
    @Input() ShowUsageSummary = false;

    public Audit: PaletteAudit | null = null;
    public Typography: TypographyRow[] = [];
    public AssetCards: BrandKitAssetCard[] = [];
    public Rules: string[] = [];
    public PolicyCells: PolicyCell[] = [];
    public Badge: VersionBadge = { Label: 'Unpublished', Variant: 'default', VersionNumber: null };

    /** The kit to preview. The widget reads it live — bump `RefreshToken` after mutating it. */
    @Input()
    set BrandKit(value: MJBrandKitEntity | null) {
        if (!UUIDsEqual(value?.ID ?? '', this._brandKit?.ID ?? '')) {
            this.invalidatePreviews();
        }
        this._brandKit = value;
        this.recomputeIfReady();
    }
    get BrandKit(): MJBrandKitEntity | null {
        return this._brandKit;
    }

    /** The kit's `MJ: Brand Kit Assets` (rows of other kits are ignored). */
    @Input()
    set Assets(value: MJBrandKitAssetEntity[] | null) {
        this._assets = value ?? [];
        this.recomputeIfReady();
    }
    get Assets(): MJBrandKitAssetEntity[] {
        return this._assets;
    }

    /** The kit's `MJ: Brands` row, shown in the usage summary. */
    @Input()
    set Brand(value: MJBrandEntity | null) {
        this._brand = value;
        this.recomputeIfReady();
    }
    get Brand(): MJBrandEntity | null {
        return this._brand;
    }

    /** The kit's `MJ: Brand Kit Versions` — drives the usage-summary version badge. */
    @Input()
    set Versions(value: MJBrandKitVersionEntity[] | null) {
        this._versions = value ?? [];
        this.recomputeIfReady();
    }
    get Versions(): MJBrandKitVersionEntity[] {
        return this._versions;
    }

    /** Pages / split tests pinning this kit, shown in the usage summary. */
    @Input()
    set PinCounts(value: BrandKitPinCounts | null) {
        this._pinCounts = value;
        this.cdr.markForCheck();
    }
    get PinCounts(): BrandKitPinCounts | null {
        return this._pinCounts;
    }

    /** Change this (e.g. increment) to recompute from the mutable `BrandKit` after a live edit. */
    @Input()
    set RefreshToken(value: number | string) {
        if (value === this._refreshToken) return;
        this._refreshToken = value;
        // A refresh retries mints that failed before; successful (still valid) previews are kept.
        this.failedMints.clear();
        this.recomputeIfReady();
    }
    get RefreshToken(): number | string {
        return this._refreshToken;
    }

    ngOnInit(): void {
        this.initialized = true;
        this.recompute();
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.mintGeneration++;
    }

    /**
     * Explicit refresh: drops every cached / failed preview URL (signed URLs expire) and recomputes
     * every derived view from the current inputs.
     */
    public Recompute(): void {
        this.invalidatePreviews();
        this.recompute();
    }

    // ── Derivation ───────────────────────────────────────────────────────────────────────────

    private recompute(): void {
        if (this.destroyed) return;
        const kit = this._brandKit;
        if (!kit) {
            this.clearDerived();
        } else {
            this.computeFor(kit);
        }
        this.AuditComputed.emit(this.Audit);
        this.cdr.markForCheck();
        if (kit) {
            void this.mintMissingPreviews();
        }
    }

    public get PinnedLabel(): string {
        const p = this._pinCounts;
        if (!p) return '';
        return `Pinned by ${p.PinnedPageCount} page${p.PinnedPageCount === 1 ? '' : 's'} · ${p.SplitTestCount} test${p.SplitTestCount === 1 ? '' : 's'}`;
    }

    public get WcagLabel(): string {
        if (!this.Audit) return 'No palette';
        const failing = this.Audit.FailingChecks.length;
        return this.Audit.PassesAA ? 'WCAG AA · pass' : `WCAG AA · ${failing} failing pair${failing === 1 ? '' : 's'}`;
    }

    public FontLabel(row: TypographyRow): string {
        return row.FromKit ? row.FontFamily.split(',')[0] : 'System';
    }

    /** True when `section`'s card body is collapsed. */
    public IsSectionCollapsed(section: BrandKitOverviewSection): boolean {
        return this._collapsedSections.includes(section);
    }

    /** Flips `section` and emits the new collapsed list (in render order) via `CollapsedSectionsChange`. */
    public ToggleSection(section: BrandKitOverviewSection): void {
        const collapse = !this.IsSectionCollapsed(section);
        const next = BRAND_KIT_OVERVIEW_SECTIONS.filter((s) => (s === section ? collapse : this.IsSectionCollapsed(s)));
        this._collapsedSections = next;
        this.CollapsedSectionsChange.emit([...next]);
        this.cdr.markForCheck();
    }

    /** The DOM id of `section`'s collapsible body (the toggle button's `aria-controls` target). */
    public SectionBodyId(section: BrandKitOverviewSection): string {
        return `${this.InstanceId}-${section}-body`;
    }

    public OnOpenKit(): void {
        this.OpenKitRequested.emit();
    }

    private recomputeIfReady(): void {
        if (this.initialized) {
            this.recompute();
        }
    }

    /** Forgets every minted / failed / in-flight preview; mints still in flight are discarded when they land. */
    private invalidatePreviews(): void {
        this.mintGeneration++;
        this.previewUrls = new Map<string, string>();
        this.failedMints = new Set<string>();
        this.minting = new Set<string>();
        this.mintProvider = null;
    }

    /** Invalidates the preview cache when the provider it was minted through is no longer the one in use. */
    private syncMintProvider(): void {
        const provider = this.ProviderToUse;
        if (this.mintProvider && this.mintProvider !== provider) {
            this.invalidatePreviews();
        }
        this.mintProvider = provider;
    }

    private computeFor(kit: MJBrandKitEntity): void {
        this.syncMintProvider();
        const style = SafeStyleObject(kit);
        this.Audit = BuildPaletteAudit(style, SafeWebTokens(kit));
        this.Typography = BuildTypographyScale(style);
        this.Rules = NeverInventRules(kit);
        this.PolicyCells = BuildPolicyCells(EffectiveGenerationPolicyFor(kit));
        this.Badge = BuildVersionBadge(kit, this._versions);
        this.AssetCards = AssetsForKit(this._assets, kit.ID).map((a) => this.toAssetCard(a));
    }

    private clearDerived(): void {
        this.Audit = null;
        this.Typography = [];
        this.AssetCards = [];
        this.Rules = [];
        this.PolicyCells = [];
        this.Badge = { Label: 'Unpublished', Variant: 'default', VersionNumber: null };
    }

    private toAssetCard(asset: MJBrandKitAssetEntity): BrandKitAssetCard {
        const config = SafeAssetConfiguration(asset);
        const publicUrl = config?.PublicURL ?? asset.ExternalURL;
        const url = IsSafeAssetUrl(publicUrl) ? publicUrl.trim() : (this.previewUrls.get(previewKeyOf(asset)) ?? null);
        return { Asset: asset, PreviewUrl: url, DarkPreview: NeedsDarkPreview(asset), AltText: config?.AltText || asset.Name };
    }

    /** Mints signed preview URLs for stored assets without a safe public URL (GraphQL providers only). */
    private async mintMissingPreviews(): Promise<void> {
        const pending = this.AssetCards
            .map((c) => c.Asset)
            .filter((a): a is MJBrandKitAssetEntity & { FileID: string } => this.needsMint(a));
        if (pending.length === 0) return;
        const generation = this.mintGeneration;
        const provider = this.ProviderToUse;
        const minting = this.minting;
        const keys = pending.map(previewKeyOf);
        keys.forEach((k) => minting.add(k));
        try {
            const urls = await Promise.all(pending.map((a) => MintBrandKitFilePreviewUrl(provider, a.FileID)));
            if (this.destroyed || generation !== this.mintGeneration) return;
            urls.forEach((url, i) => this.recordMint(keys[i], url));
            this.AssetCards = this.AssetCards.map((c) => (c.PreviewUrl ? c : this.toAssetCard(c.Asset)));
            this.cdr.markForCheck();
        } catch (err) {
            if (this.destroyed || generation !== this.mintGeneration) return;
            keys.forEach((k) => this.failedMints.add(k));
            LogError(`BrandKitOverviewWidget: preview minting failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            keys.forEach((k) => minting.delete(k));
        }
    }

    /** True for a stored asset with no public URL whose preview is not cached, failed this refresh, or in flight. */
    private needsMint(asset: MJBrandKitAssetEntity): asset is MJBrandKitAssetEntity & { FileID: string } {
        if (!asset.FileID || IsSafeAssetUrl(SafeAssetConfiguration(asset)?.PublicURL ?? asset.ExternalURL)) return false;
        const key = previewKeyOf(asset);
        return !this.previewUrls.has(key) && !this.failedMints.has(key) && !this.minting.has(key);
    }

    private recordMint(key: string, url: string | null): void {
        if (url && IsSafeAssetUrl(url)) {
            this.previewUrls.set(key, url);
        } else {
            this.failedMints.add(key);
        }
    }
}

/** Preview-cache key: the asset AND its file (case-normalized UUIDs), so a replaced file re-mints. */
function previewKeyOf(asset: Pick<MJBrandKitAssetEntity, 'ID' | 'FileID'>): string {
    return `${asset.ID.toLowerCase()}::${(asset.FileID ?? '').toLowerCase()}`;
}
