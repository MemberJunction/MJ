import { Component, OnDestroy, OnInit } from '@angular/core';
import { LogError, RunView, type RunViewParams } from '@memberjunction/core';
import {
    MJBrandEntity,
    MJBrandKitAssetEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
    MJPageEntity,
    MJSplitTestEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, RegisterClassEx } from '@memberjunction/global';
import { BaseFormComponent, BaseFormPolicy, FormChromeContext, FormChromeSpec } from '@memberjunction/ng-base-forms';
import { BrandKitPinCounts, CountKitPins } from '@memberjunction/ng-pages';
import { Subscription } from 'rxjs';
import { MJBrandKitFormComponent } from '../../generated/Entities/MJBrandKit/mjbrandkit.form.component';

/** Page projection used for pin counts. */
type PagePinRow = Pick<MJPageEntity, 'ID' | 'BrandKitID' | 'SplitTestID' | 'Status'>;
/** Split-test projection used for pin counts. */
type SplitTestPinRow = Pick<MJSplitTestEntity, 'ID' | 'Status'>;

/** Lead-panel section key (also targeted by {@link MJBrandKitFormPolicy}). */
const VISUAL_PREVIEW_SECTION = 'visualPreview';

/**
 * Custom form for `MJ: Brand Kits` (priority 100). Leads with a live visual preview — the reusable
 * `<mj-brand-kit-overview>` widget from `@memberjunction/ng-pages` (palette + WCAG 2.1 AA audit,
 * typography, logos, NeverInvent, GenerationPolicy, usage summary) — that re-renders as the user
 * edits `Name`, `Style`, `NeverInvent`, `GenerationPolicy` or `Configuration` below it. The Details
 * fields, every related grid and the `before-fields` / `after-fields` / `after-related` panel slots
 * (Brand Kit assets + generation-policy panels) are kept exactly as generated.
 */
@RegisterClass(BaseFormComponent, 'MJ: Brand Kits', 100)
@Component({
    standalone: false,
    selector: 'mj-brand-kit-form-extended',
    templateUrl: './brand-kit-form.component.html',
    styleUrls: ['./brand-kit-form.component.css'],
})
export class MJBrandKitFormComponentExtended extends MJBrandKitFormComponent implements OnInit, OnDestroy {
    public override record!: MJBrandKitEntity;

    public KitAssets: MJBrandKitAssetEntity[] = [];
    public KitVersions: MJBrandKitVersionEntity[] = [];
    public LinkedBrand: MJBrandEntity | null = null;
    public PinCounts: BrandKitPinCounts | null = null;
    /** Bumped on every preview-relevant edit so `<mj-brand-kit-overview>` recomputes from `record`. */
    public PreviewRefreshToken = 0;

    private linkedLoadGeneration = 0;
    private destroyed = false;
    private eventSubscriptions = new Subscription();

    override async ngOnInit(): Promise<void> {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: VISUAL_PREVIEW_SECTION, sectionName: 'Brand Kit Preview', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJBrandKitAssets', sectionName: 'Brand Kit Assets', isExpanded: false },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false },
            { sectionKey: 'mJThemes', sectionName: 'Themes', isExpanded: false },
            { sectionKey: 'mJBrandKitVersions', sectionName: 'Brand Kit Versions', isExpanded: false },
            { sectionKey: 'mJCommunicationSenders', sectionName: 'Communication Senders', isExpanded: false },
        ]);
        this.eventSubscriptions.add(this.RecordSaved.subscribe(() => void this.LoadLinkedData()));
        this.eventSubscriptions.add(this.RecordRefreshed.subscribe(() => void this.LoadLinkedData()));
        // Entering / leaving edit mode (save, cancel, toolbar toggles) can change the record under the preview.
        this.eventSubscriptions.add(this.EditModeChanged.subscribe(() => this.OnPreviewFieldChanged()));
        if (this.destroyed) return;
        await this.LoadLinkedData();
    }

    override ngOnDestroy(): void {
        this.destroyed = true;
        this.linkedLoadGeneration++;
        this.eventSubscriptions.unsubscribe();
        super.ngOnDestroy();
    }

    /** Reverts the edit, then re-renders the preview from the reverted record. */
    public override CancelEdit(): void {
        super.CancelEdit();
        this.OnPreviewFieldChanged();
    }

    /** A preview-relevant field changed — re-render the preview from the live record. */
    public OnPreviewFieldChanged(): void {
        if (this.destroyed) return;
        this.PreviewRefreshToken++;
        this.cdr.markForCheck();
    }

    /**
     * Loads the kit's assets, versions, brand and pin counts in one batched `RunViews` through
     * `ProviderToUse` (as its `CurrentUser`). An unsaved kit has none, so nothing is loaded.
     */
    public async LoadLinkedData(): Promise<void> {
        const kit = this.record;
        if (this.destroyed) return;
        const generation = ++this.linkedLoadGeneration;
        if (!kit?.IsSaved) {
            this.clearLinked();
            return;
        }
        try {
            const p = this.ProviderToUse;
            const results = await RunView.FromMetadataProvider(p).RunViews(this.linkedViews(kit), p.CurrentUser);
            if (this.destroyed || generation !== this.linkedLoadGeneration) return;
            const failed = results.find((r) => !r.Success);
            if (failed) {
                LogError(`MJBrandKitFormComponentExtended: loading linked data failed: ${failed.ErrorMessage}`);
            }
            this.applyLinked(kit, results.map((r) => (r.Success ? r.Results ?? [] : [])));
        } catch (err) {
            if (this.destroyed || generation !== this.linkedLoadGeneration) return;
            LogError(`MJBrandKitFormComponentExtended: loading linked data failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.PreviewRefreshToken++;
        this.cdr.markForCheck();
    }

    /** Assets, versions, pinning pages, split tests and (when linked) the brand, in that order. */
    private linkedViews(kit: MJBrandKitEntity): RunViewParams[] {
        const kitFilter = `BrandKitID='${EscapeSQLString(kit.ID)}'`;
        const views: RunViewParams[] = [
            { EntityName: 'MJ: Brand Kit Assets', ExtraFilter: kitFilter, OrderBy: 'Sequence', ResultType: 'entity_object' },
            { EntityName: 'MJ: Brand Kit Versions', ExtraFilter: kitFilter, OrderBy: 'VersionNumber DESC', ResultType: 'entity_object' },
            { EntityName: 'MJ: Pages', ExtraFilter: kitFilter, Fields: ['ID', 'BrandKitID', 'SplitTestID', 'Status'], ResultType: 'simple' },
            { EntityName: 'MJ: Split Tests', Fields: ['ID', 'Status'], ResultType: 'simple' },
        ];
        if (kit.BrandID) {
            views.push({ EntityName: 'MJ: Brands', ExtraFilter: `ID='${EscapeSQLString(kit.BrandID)}'`, ResultType: 'entity_object' });
        }
        return views;
    }

    // Each slot's RunViewParams (EntityName + ResultType/Fields) above decide its row shape; the
    // single-generic RunViews batch returns them untyped, so the shapes are asserted here only.
    private applyLinked(kit: MJBrandKitEntity, rows: object[][]): void {
        const [assets = [], versions = [], pages = [], tests = [], brands = []] = rows;
        this.KitAssets = assets as MJBrandKitAssetEntity[];
        this.KitVersions = versions as MJBrandKitVersionEntity[];
        this.PinCounts = CountKitPins(kit.ID, pages as PagePinRow[], tests as SplitTestPinRow[]);
        this.LinkedBrand = (brands as MJBrandEntity[])[0] ?? null;
    }

    private clearLinked(): void {
        this.KitAssets = [];
        this.KitVersions = [];
        this.LinkedBrand = null;
        this.PinCounts = null;
    }
}

/** Places the Brand Kit Preview panel as the lead group, ahead of Details, on the left-nav rail. */
@RegisterClassEx(BaseFormPolicy, { key: 'MJ: Brand Kits', metadata: { entity: 'MJ: Brand Kits' } })
export class MJBrandKitFormPolicy extends BaseFormPolicy {
    public override DecorateChrome(spec: FormChromeSpec, _ctx: FormChromeContext): FormChromeSpec {
        const preview = spec.Groups.find((g) => g.Key === VISUAL_PREVIEW_SECTION);
        if (!preview) return spec;
        preview.IsLead = true;
        return { ...spec, Groups: [preview, ...spec.Groups.filter((g) => g.Key !== VISUAL_PREVIEW_SECTION)] };
    }
}

/** Tree-shaking guard so the override and policy register with the ClassFactory. */
export function LoadMJBrandKitFormComponentExtended(): void {
    void MJBrandKitFormComponentExtended;
    void MJBrandKitFormPolicy;
}
