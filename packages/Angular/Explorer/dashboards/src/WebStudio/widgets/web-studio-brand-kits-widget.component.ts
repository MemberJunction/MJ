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
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import {
    BaseDashboardPart,
    BuildWidgetDiscoveryFromCompiledClass,
    WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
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
import { WebStudioWidgetBase } from './web-studio-widget-base';
import { OpenInWebStudio, ResolveMaxSetting } from './web-studio-widget-helpers';
import {
    BrandKitPagePinRow,
    BrandKitSplitTestPinRow,
    BrandKitSummary,
    BrandKitSummaryItem,
    BrandKitSwatchSummary,
    SummarizeBrandKits,
} from './web-studio-widget-summaries';

/** Registered ClassFactory key for {@link WebStudioBrandKitsWidgetComponent}. */
export const WEB_STUDIO_BRAND_KITS_WIDGET_CLASS = 'WebStudioBrandKitsWidget';

/** Default maximum number of brand kits listed inside {@link WebStudioBrandKitsWidgetComponent}. */
const DEFAULT_MAX_KITS = 5; // Keeps the widget compact on Home and Dashboard half-width cards

/** One palette dot rendered on a kit row (color is bound data, not a stylesheet color). */
export type WebStudioBrandKitSwatch = BrandKitSwatchSummary;

/** Display model for one brand kit row rendered in {@link WebStudioBrandKitsWidgetComponent}. */
export type WebStudioBrandKitItem = BrandKitSummaryItem;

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
export class WebStudioBrandKitsWidgetComponent extends WebStudioWidgetBase {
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

    public async loadContent(): Promise<void> {
        await this.RunLoad({
            RequiredEntity: 'MJ: Brand Kits',
            Fetch: provider => this.fetchKits(provider),
            Apply: summary => this.applyKits(summary),
            Reset: () => this.resetKits(),
            ErrorFallback: 'Unable to load brand kits.',
        });
    }

    public OnOpenKit(item: WebStudioBrandKitItem): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Brand Kits', QueryParams: { kit: item.ID }, EntityName: 'MJ: Brand Kits', RecordID: item.ID },
        );
    }

    /** One batched `RunViews`: kits, plus the optional page / split-test pin projections. */
    private async fetchKits(provider: IMetadataProvider): Promise<BrandKitSummary> {
        const hasPages = Boolean(provider.EntityByName('MJ: Pages'));
        const hasTests = Boolean(provider.EntityByName('MJ: Split Tests'));
        const queries: RunViewParams[] = [{ EntityName: 'MJ: Brand Kits', OrderBy: 'Name', ResultType: 'entity_object' }];
        if (hasPages) queries.push({ EntityName: 'MJ: Pages', Fields: ['ID', 'BrandID', 'BrandKitID', 'SplitTestID', 'Status'], ResultType: 'simple' });
        if (hasTests) queries.push({ EntityName: 'MJ: Split Tests', Fields: ['ID', 'Status'], ResultType: 'simple' });
        const results = await RunView.FromMetadataProvider(provider).RunViews(queries, provider.CurrentUser);
        const kits = RowsOf<MJBrandKitEntity>(results[0], 'MJ: Brand Kits');
        const pages = hasPages ? RowsOf<BrandKitPagePinRow>(results[1], 'MJ: Pages') : [];
        const tests = hasTests ? RowsOf<BrandKitSplitTestPinRow>(results[hasPages ? 2 : 1], 'MJ: Split Tests') : [];
        return SummarizeBrandKits(kits, pages, tests);
    }

    private applyKits(summary: BrandKitSummary): void {
        this.ActiveKitCount = summary.ActiveKitCount;
        this.PassingAACount = summary.PassingAACount;
        this.Kits = summary.Items.slice(0, this.EffectiveMaxKits);
    }

    private resetKits(): void {
        this.ActiveKitCount = 0;
        this.PassingAACount = 0;
        this.Kits = [];
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'WebStudioBrandKitsWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadWebStudioBrandKitsWidget(): void {
    void WebStudioBrandKitsWidgetComponent;
}
