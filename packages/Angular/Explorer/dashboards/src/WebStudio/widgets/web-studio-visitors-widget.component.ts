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
import { IMetadataProvider, RunView, RunViewParams, RunViewResult } from '@memberjunction/core';
import type { MJVisitorEntity } from '@memberjunction/core-entities';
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
import {
    BuildStreamRows,
    ComputeVisitorKpis,
    PageLookupRow,
    StreamEventRow,
    StreamRow,
    UserLookupRow,
    VariantLookupRow,
    VisitorRow,
} from '../visitors-view-model';
import { OpenInWebStudio, ResolveMaxSetting, WidgetErrorMessage } from './web-studio-widget-helpers';

/** Registered ClassFactory key for {@link WebStudioVisitorsWidgetComponent}. */
export const WEB_STUDIO_VISITORS_WIDGET_CLASS = 'WebStudioVisitorsWidget';

/** Default maximum number of engagement events listed inside {@link WebStudioVisitorsWidgetComponent}. */
const DEFAULT_MAX_EVENTS = 5; // Keeps the widget compact on Home and Dashboard half-width cards

/** Most recently seen visitors sampled for the identity KPIs and the stream's name lookup. */
const VISITOR_SAMPLE_LIMIT = 200; // A Home summary, not the full Visitors surface (which keyset-scans every row)

/** Newest engagement events sampled for the event KPI and the stream. */
const EVENT_SAMPLE_LIMIT = 100; // Enough recent traffic for a glanceable stream without scanning the event log

/** Event fields the stream resolver reads (`simple` projection). */
const EVENT_FIELDS: Array<keyof StreamEventRow> = [
    'ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntity', 'SourceRecordID', 'SplitTestVariantID', 'IsMachineEvent', 'OccurredAt', 'PageURL', 'UTMSource', 'UTMCampaign',
];

/** Display model for one stream row rendered in {@link WebStudioVisitorsWidgetComponent}. */
export interface WebStudioVisitorStreamItem {
    EventID: string;
    VisitorID: string | null;
    VisitorName: string;
    EventType: StreamRow['EventType'];
    Location: string | null;
    Identity: StreamRow['Identity'];
    IdentityTone: 'success' | 'info' | 'warning' | 'neutral';
    Traffic: StreamRow['Traffic'];
}

/** Lookup slots of the batched load (in request order after visitors + events). */
type LookupSlot = 'MJ: Pages' | 'MJ: Split Test Variants' | 'MJ: Users';

/**
 * Standalone compiled dashboard widget summarizing Web Studio visitor traffic — visitor, identified
 * and event counts plus the newest engagement events — on Home and Dashboard surfaces.
 */
@RegisterClass(BaseDashboardPart, 'WebStudioVisitorsWidget')
@Component({
    standalone: true,
    selector: 'mj-web-studio-visitors-widget',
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
    templateUrl: './web-studio-visitors-widget.component.html',
    styleUrls: ['./web-studio-visitors-widget.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WebStudioVisitorsWidgetComponent extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        WEB_STUDIO_VISITORS_WIDGET_CLASS,
        {
            Title: 'Visitors',
            Description: 'Visitor, identified-visitor, and engagement-event counts with the latest engagement stream.',
            Icon: 'fa-solid fa-users',
            SupportedSurfaces: ['home', 'dashboard'],
            Category: 'Web Studio',
            SelfHeaded: false,
            DefaultSizeClass: 'md',
            DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
            DefaultRowSpan: 2, // Fits the KPI strip plus up to 5 stream rows
            Properties: [
                {
                    name: 'maxEvents',
                    type: 'number',
                    required: false,
                    defaultValue: DEFAULT_MAX_EVENTS,
                    description: 'Maximum number of engagement events displayed.',
                },
            ],
            SettingsSchema: {
                type: 'object',
                title: 'Visitors Settings',
                properties: {
                    maxEvents: { type: 'number', title: 'Maximum events shown', default: DEFAULT_MAX_EVENTS },
                },
                additionalProperties: false,
            },
        },
    );

    @Input() WidgetHostProps: WidgetHostProps | null = null;
    @Input() UserStateScope: string | null = null;
    @Input() MaxEvents: number = DEFAULT_MAX_EVENTS;
    @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

    public VisitorCount = 0;
    public IdentifiedCount = 0;
    public EventCount = 0;
    public Stream: WebStudioVisitorStreamItem[] = [];

    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly appManager = inject(ApplicationManager, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public get EffectiveMaxEvents(): number {
        return ResolveMaxSetting(this, this.WidgetHostProps, 'maxEvents', this.MaxEvents);
    }

    protected override initialize(): void {
        queueMicrotask(() => {
            void this.loadContent();
        });
    }

    public async loadContent(): Promise<void> {
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName('MJ: Visitors')) {
            this.resetVisitors();
            return;
        }
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.loadVisitors(provider);
        } catch (err) {
            this.ErrorMessage = WidgetErrorMessage(err instanceof Error ? err : String(err), 'Unable to load visitors.');
            this.resetVisitors();
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public OnOpenEvent(item: WebStudioVisitorStreamItem): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Visitors', QueryParams: { q: item.VisitorName }, EntityName: 'MJ: Visitors', RecordID: item.VisitorID },
        );
    }

    /** One batched `RunViews`: visitors, plus the optional events and name / page / variant lookups. */
    private async loadVisitors(provider: IMetadataProvider): Promise<void> {
        const hasEvents = Boolean(provider.EntityByName('MJ: Engagement Events'));
        const lookups = (['MJ: Pages', 'MJ: Split Test Variants', 'MJ: Users'] as const).filter(name => Boolean(provider.EntityByName(name)));
        const queries: RunViewParams[] = [
            // entity_object so VisitorDisplayName can read the typed EnrichmentProfileObject
            { EntityName: 'MJ: Visitors', OrderBy: 'LastSeenAt DESC', MaxRows: VISITOR_SAMPLE_LIMIT, ResultType: 'entity_object' },
            ...(hasEvents
                ? [{ EntityName: 'MJ: Engagement Events', Fields: EVENT_FIELDS, OrderBy: 'OccurredAt DESC', MaxRows: EVENT_SAMPLE_LIMIT, ResultType: 'simple' as const }]
                : []),
            ...lookups.map(lookupQuery),
        ];
        const results = await RunView.FromMetadataProvider(provider).RunViews(queries, provider.CurrentUser);
        const visitors = RowsOf<MJVisitorEntity>(results[0], 'MJ: Visitors');
        const events = hasEvents ? RowsOf<StreamEventRow>(results[1], 'MJ: Engagement Events') : [];
        const lookupResults = results.slice(hasEvents ? 2 : 1);
        const slot = <T>(name: LookupSlot): T[] => {
            const index = lookups.indexOf(name);
            return index >= 0 ? RowsOf<T>(lookupResults[index], name) : [];
        };
        this.applyVisitors(visitors, events, slot<PageLookupRow>('MJ: Pages'), slot<VariantLookupRow>('MJ: Split Test Variants'), slot<UserLookupRow>('MJ: Users'), results);
    }

    private applyVisitors(
        visitors: readonly VisitorRow[],
        events: readonly StreamEventRow[],
        pages: readonly PageLookupRow[],
        variants: readonly VariantLookupRow[],
        users: readonly UserLookupRow[],
        results: readonly RunViewResult[],
    ): void {
        const kpis = ComputeVisitorKpis(visitors, events);
        this.VisitorCount = Math.max(kpis.VisitorCount, results[0]?.TotalRowCount ?? 0);
        this.IdentifiedCount = kpis.IdentifiedCount;
        this.EventCount = events.length > 0 ? Math.max(kpis.EventCount, results[1]?.TotalRowCount ?? 0) : 0;
        const rows = BuildStreamRows(events, { Visitors: visitors, Pages: pages, Variants: variants, Users: users });
        this.Stream = rows.slice(0, this.EffectiveMaxEvents).map(toStreamItem);
    }

    private resetVisitors(): void {
        this.VisitorCount = 0;
        this.IdentifiedCount = 0;
        this.EventCount = 0;
        this.Stream = [];
        this.cdr.markForCheck();
    }
}

function lookupQuery(name: LookupSlot): RunViewParams {
    switch (name) {
        case 'MJ: Pages':
            return { EntityName: name, Fields: ['ID', 'Name', 'Slug', 'ParentPageID'], ResultType: 'simple' };
        case 'MJ: Split Test Variants':
            return { EntityName: name, Fields: ['ID', 'VariantKey', 'Name'], ResultType: 'simple' };
        default:
            return { EntityName: name, Fields: ['ID', 'Name'], ResultType: 'simple' };
    }
}

function identityTone(identity: StreamRow['Identity']): WebStudioVisitorStreamItem['IdentityTone'] {
    switch (identity) {
        case 'Verified':
            return 'success';
        case 'Self Asserted':
            return 'info';
        case 'Enrichment Inferred':
            return 'warning';
        default:
            return 'neutral';
    }
}

function toStreamItem(row: StreamRow): WebStudioVisitorStreamItem {
    const location = [row.PagePath, row.VariantKey ? `variant ${row.VariantKey}` : null].filter((v): v is string => !!v).join(' · ');
    return {
        EventID: row.EventID,
        VisitorID: row.VisitorID,
        VisitorName: row.VisitorName,
        EventType: row.EventType,
        Location: location || null,
        Identity: row.Identity,
        IdentityTone: identityTone(row.Identity),
        Traffic: row.Traffic,
    };
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'WebStudioVisitorsWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadWebStudioVisitorsWidget(): void {
    void WebStudioVisitorsWidgetComponent;
}
