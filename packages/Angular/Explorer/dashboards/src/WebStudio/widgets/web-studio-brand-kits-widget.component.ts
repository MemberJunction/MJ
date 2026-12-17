import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import { IMetadataProvider, RunView, RunViewParams } from '@memberjunction/core';
import type { MJBrandKitEntity, MJPageEntity, MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { BuildPaletteAudit, CountKitPins, SafeStyleObject, SafeWebTokens } from '@memberjunction/ng-pages';
import { NavigationService } from '@memberjunction/ng-shared';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
    MJBadgeComponent,
    MJCardComponent,
    MJIconComponent,
    MJRowComponent,
    MJRowContentDirective,
    MJRowLeadingDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';
import { RowsOf } from '../web-studio-data';
import { OpenInWebStudio, ResolveMaxSetting, WidgetErrorMessage } from './web-studio-widget-helpers';

/** Registered ClassFactory key for {@link WebStudioBrandKitsWidgetComponent}. */
export const WEB_STUDIO_BRAND_KITS_WIDGET_CLASS = 'WebStudioBrandKitsWidget';

/** Default maximum number of brand kits listed inside {@link WebStudioBrandKitsWidgetComponent}. */
const DEFAULT_MAX_KITS = 5; // Keeps the widget compact on Home and Dashboard half-width cards

/** Most palette swatch dots drawn per kit row. */
const MAX_SWATCH_DOTS = 5; // Five dots fit beside the kit name in a half-width tile without wrapping

/** Pin projection of `MJ: Pages` (`ResultType: 'simple'`). */
type PagePinRow = Pick<MJPageEntity, 'ID' | 'BrandID' | 'BrandKitID' | 'SplitTestID' | 'Status'>;
/** Pin projection of `MJ: Split Tests` (`ResultType: 'simple'`). */
type SplitTestPinRow = Pick<MJSplitTestEntity, 'ID' | 'Status'>;

/** One palette dot rendered on a kit row (color is bound data, not a stylesheet color). */
export interface WebStudioBrandKitSwatch {
    Name: string;
    Hex: string;
}

/** Display model for one brand kit row rendered in {@link WebStudioBrandKitsWidgetComponent}. */
export interface WebStudioBrandKitItem {
    ID: string;
    Name: string;
    IsDefault: boolean;
    Swatches: WebStudioBrandKitSwatch[];
    PassesAA: boolean;
    PinnedPageCount: number;
    SplitTestCount: number;
}

/**
 * Standalone compiled dashboard widget summarizing active Brand Kits — palette swatches, live
 * WCAG 2.1 AA contrast verdict, and pinned page / split-test counts — on Home and Dashboard surfaces.
 */
@RegisterClass(BaseDashboardPart, 'WebStudioBrandKitsWidget')
@Component({
    standalone: true,
    selector: 'mj-web-studio-brand-kits-widget',
    imports: [
        CommonModule,
        SharedGenericModule,
        MJSurfaceComponent,
        MJCardComponent,
        MJStatTileComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowLeadingDirective,
        MJRowContentDirective,
        MJRowTrailingDirective,
        MJIconComponent,
    ],
    templateUrl: './web-studio-brand-kits-widget.component.html',
    styleUrls: ['./web-studio-brand-kits-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WebStudioBrandKitsWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        WEB_STUDIO_BRAND_KITS_WIDGET_CLASS,
        {
            Title: 'Brand Kits',
            Description: 'Active brand kits with palette swatches, WCAG AA contrast status, and pinned pages and tests.',
            Icon: 'fa-solid fa-palette',
            SupportedSurfaces: ['home', 'dashboard'],
            Category: 'Web Studio',
            SelfHeaded: false,
            DefaultSizeClass: 'md',
            DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
            DefaultRowSpan: 2, // Fits the KPI strip plus up to 5 brand kit rows
            Properties: [
                {
                    name: 'maxKits',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_KITS,
                    description: 'Maximum number of brand kits displayed.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Brand Kits Settings',
                properties: {
                    maxKits: { type: 'number', title: 'Maximum brand kits shown', default: DEFAULT_MAX_KITS },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxKits: number = DEFAULT_MAX_KITS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public ActiveKitCount = 0;
    public PassingAACount = 0;
    public Kits: WebStudioBrandKitItem[] = [];

    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveMaxKits(): number {
        return ResolveMaxSetting(this, this.WidgetHostProps, 'maxKits', this.MaxKits);
    }

    protected override initialize(): void {
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName('MJ: Brand Kits')) {
            this.resetKits();
            return;
        }
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.loadKits(provider);
        } catch (err) {
            this.ErrorMessage = WidgetErrorMessage(err instanceof Error ? err : String(err), 'Unable to load brand kits.');
            this.resetKits();
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OnOpenKit(item: WebStudioBrandKitItem): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Brand Kits', QueryParams: { kit: item.ID }, EntityName: 'MJ: Brand Kits', RecordID: item.ID },
        );
    }

    /** One batched `RunViews`: kits, plus the optional page / split-test pin projections. */
    private async loadKits(provider: IMetadataProvider): Promise<void> {
        const hasPages = Boolean(provider.EntityByName('MJ: Pages'));
        const hasTests = Boolean(provider.EntityByName('MJ: Split Tests'));
        const queries: RunViewParams[] = [{ EntityName: 'MJ: Brand Kits', OrderBy: 'Name', ResultType: 'entity_object' }];
        if (hasPages) queries.push({ EntityName: 'MJ: Pages', Fields: ['ID', 'BrandID', 'BrandKitID', 'SplitTestID', 'Status'], ResultType: 'simple' });
        if (hasTests) queries.push({ EntityName: 'MJ: Split Tests', Fields: ['ID', 'Status'], ResultType: 'simple' });
        const results = await RunView.FromMetadataProvider(provider).RunViews(queries, provider.CurrentUser);
        const kits = RowsOf<MJBrandKitEntity>(results[0], 'MJ: Brand Kits');
        const pages = hasPages ? RowsOf<PagePinRow>(results[1], 'MJ: Pages') : [];
        const tests = hasTests ? RowsOf<SplitTestPinRow>(results[hasPages ? 2 : 1], 'MJ: Split Tests') : [];
        this.applyKits(kits, pages, tests);
    }

    private applyKits(kits: readonly MJBrandKitEntity[], pages: readonly PagePinRow[], tests: readonly SplitTestPinRow[]): void {
        const active = kits
            .filter(k => k.Status === 'Active')
            .sort((a, b) => Number(b.IsDefault) - Number(a.IsDefault) || a.Name.localeCompare(b.Name));
        const items = active.map(kit => toKitItem(kit, pages, tests));
        this.ActiveKitCount = items.length;
        this.PassingAACount = items.filter(k => k.PassesAA).length;
        this.Kits = items.slice(0, this.EffectiveMaxKits);
    }

    private resetKits(): void {
        this.ActiveKitCount = 0;
        this.PassingAACount = 0;
        this.Kits = [];
        this.cdr.markForCheck();
    }
}

function toKitItem(kit: MJBrandKitEntity, pages: readonly PagePinRow[], tests: readonly SplitTestPinRow[]): WebStudioBrandKitItem {
    const audit = BuildPaletteAudit(SafeStyleObject(kit), SafeWebTokens(kit));
    const pins = CountKitPins(kit.ID, pages, tests);
    return {
        ID: kit.ID,
        Name: kit.Name,
        IsDefault: kit.IsDefault,
        Swatches: audit.Swatches.slice(0, MAX_SWATCH_DOTS).map(s => ({ Name: s.Name, Hex: s.Hex })),
        PassesAA: audit.PassesAA,
        PinnedPageCount: pins.PinnedPageCount,
        SplitTestCount: pins.SplitTestCount,
    };
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'WebStudioBrandKitsWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadWebStudioBrandKitsWidget(): void {
    void WebStudioBrandKitsWidgetComponent;
}
