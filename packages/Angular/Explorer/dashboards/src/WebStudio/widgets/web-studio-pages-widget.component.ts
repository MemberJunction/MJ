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
import { RunView } from '@memberjunction/core';
import type { MJPageEntity } from '@memberjunction/core-entities';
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
import { OpenInWebStudio, ResolveMaxSetting, WidgetErrorMessage } from './web-studio-widget-helpers';

/** Registered ClassFactory key for {@link WebStudioPagesWidgetComponent}. */
export const WEB_STUDIO_PAGES_WIDGET_CLASS = 'WebStudioPagesWidget';

/** Default maximum number of recently updated pages listed inside {@link WebStudioPagesWidgetComponent}. */
const DEFAULT_MAX_PAGES = 5; // Keeps the widget compact on Home and Dashboard half-width cards

/** `MJ: Pages` lifecycle status (CodeGen value list). */
export type WebStudioPageStatus = MJPageEntity['Status'];

/** Projected row returned by `RunView` on `MJ: Pages` (`ResultType: 'simple'`). */
type PageSummaryRow = Pick<MJPageEntity, 'ID' | 'Name' | 'Slug' | 'Status' | '__mj_UpdatedAt'>;

/** Display model for one page row rendered in {@link WebStudioPagesWidgetComponent}. */
export interface WebStudioPageItem {
    ID: string;
    Name: string;
    Path: string;
    Status: WebStudioPageStatus;
    Tone: 'success' | 'warning' | 'neutral';
}

/**
 * Standalone compiled dashboard widget summarizing Web Studio pages — published / draft / paused
 * counts plus the most recently updated pages — on Home and Dashboard surfaces.
 */
@RegisterClass(BaseDashboardPart, 'WebStudioPagesWidget')
@Component({
    standalone: true,
    selector: 'mj-web-studio-pages-widget',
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
    templateUrl: './web-studio-pages-widget.component.html',
    styleUrls: ['./web-studio-pages-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WebStudioPagesWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        WEB_STUDIO_PAGES_WIDGET_CLASS,
        {
            Title: 'Web Studio Pages',
            Description: 'Published, draft, and paused page counts with the most recently updated pages.',
            Icon: 'fa-solid fa-file-lines',
            SupportedSurfaces: ['home', 'dashboard'],
            Category: 'Web Studio',
            SelfHeaded: false,
            DefaultSizeClass: 'md',
            DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
            DefaultRowSpan: 2, // Fits the KPI strip plus up to 5 recent page rows
            Properties: [
                {
                    name: 'maxPages',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_PAGES,
                    description: 'Maximum number of recently updated pages displayed.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Web Studio Pages Settings',
                properties: {
                    maxPages: { type: 'number', title: 'Maximum pages shown', default: DEFAULT_MAX_PAGES },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxPages: number = DEFAULT_MAX_PAGES;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public PublishedCount = 0;
    public DraftCount = 0;
    public PausedCount = 0;
    public RecentPages: WebStudioPageItem[] = [];

    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveMaxPages(): number {
        return ResolveMaxSetting(this, this.WidgetHostProps, 'maxPages', this.MaxPages);
    }

    protected override initialize(): void {
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName('MJ: Pages')) {
            this.resetPages();
            return;
        }
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            const result = await RunView.FromMetadataProvider(provider).RunView<PageSummaryRow>({
                EntityName: 'MJ: Pages',
                Fields: ['ID', 'Name', 'Slug', 'Status', '__mj_UpdatedAt'],
                OrderBy: '__mj_UpdatedAt DESC',
                ResultType: 'simple',
            });
            if (!result.Success) throw new Error(result.ErrorMessage || 'Unable to load pages.');
            this.applyPages(result.Results);
        } catch (err) {
            this.ErrorMessage = WidgetErrorMessage(err instanceof Error ? err : String(err), 'Unable to load pages.');
            this.resetPages();
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OnOpenPage(item: WebStudioPageItem): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Pages', QueryParams: { page: item.ID }, EntityName: 'MJ: Pages', RecordID: item.ID },
        );
    }

    private applyPages(rows: readonly PageSummaryRow[]): void {
        this.PublishedCount = rows.filter(r => r.Status === 'Published').length;
        this.DraftCount = rows.filter(r => r.Status === 'Draft').length;
        this.PausedCount = rows.filter(r => r.Status === 'Paused').length;
        this.RecentPages = rows.slice(0, this.EffectiveMaxPages).map(toPageItem);
    }

    private resetPages(): void {
        this.PublishedCount = 0;
        this.DraftCount = 0;
        this.PausedCount = 0;
        this.RecentPages = [];
        this.cdr.markForCheck();
    }
}

function toPageItem(row: PageSummaryRow): WebStudioPageItem {
    return {
        ID: row.ID,
        Name: row.Name?.trim() || 'Untitled page',
        Path: `/${(row.Slug ?? '').replace(/^\/+/, '')}`,
        Status: row.Status,
        Tone: pageStatusTone(row.Status),
    };
}

function pageStatusTone(status: WebStudioPageStatus): WebStudioPageItem['Tone'] {
    switch (status) {
        case 'Published':
            return 'success';
        case 'Paused':
            return 'warning';
        default:
            return 'neutral';
    }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'WebStudioPagesWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadWebStudioPagesWidget(): void {
    void WebStudioPagesWidgetComponent;
}
