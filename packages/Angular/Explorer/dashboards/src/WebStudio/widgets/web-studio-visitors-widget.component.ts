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
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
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
    PageLookupRow,
    StreamEventRow,
    StreamRow,
    UserLookupRow,
    VariantLookupRow,
    VisitorRow,
} from '../visitors-view-model';
import { WebStudioWidgetBase } from './web-studio-widget-base';
import { OpenInWebStudio, ResolveMaxSetting } from './web-studio-widget-helpers';
import { ReferencedVisitorIDs } from './web-studio-widget-summaries';

/** Registered ClassFactory key for {@link WebStudioVisitorsWidgetComponent}. */
export const WEB_STUDIO_VISITORS_WIDGET_CLASS = 'WebStudioVisitorsWidget';

/** Default maximum number of engagement events listed inside {@link WebStudioVisitorsWidgetComponent}. */
const DEFAULT_MAX_EVENTS = 5; // Keeps the widget compact on Home and Dashboard half-width cards

/** Visitors whose identity is resolved to anyone (`IdentityConfidence` other than Anonymous). */
const IDENTIFIED_VISITOR_FILTER = "IdentityConfidence <> 'Anonymous'";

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

/** Lookup slots of the batched load (in request order after the counts + events). */
type LookupSlot = 'MJ: Pages' | 'MJ: Split Test Variants' | 'MJ: Users';

/** Everything one load resolves: global counts plus the newest events with their lookups. */
interface VisitorsWidgetData {
    VisitorCount: number;
    IdentifiedCount: number;
    EventCount: number;
    Stream: StreamRow[];
}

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
export class WebStudioVisitorsWidgetComponent extends WebStudioWidgetBase {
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

    public async loadContent(): Promise<void> {
        await this.RunLoad({
            RequiredEntity: 'MJ: Visitors',
            Fetch: provider => this.fetchVisitors(provider, this.EffectiveMaxEvents),
            Apply: data => this.applyVisitors(data),
            Reset: () => this.resetVisitors(),
            ErrorFallback: 'Unable to load visitors.',
        });
    }

    /**
     * Opens the Visitors surface on this row's visitor by its opaque ID. The resolved display name
     * (a linked user, enrichment name or key hash) is personal data and never enters a URL; a row
     * with no visitor opens Visitors with any previously targeted visitor cleared.
     */
    public OnOpenEvent(item: WebStudioVisitorStreamItem): void {
        OpenInWebStudio(
            { Part: this, HostProps: this.WidgetHostProps, Navigation: this.navigationService, AppManager: this.appManager },
            { Section: 'Visitors', QueryParams: { visitor: item.VisitorID ?? null }, EntityName: 'MJ: Visitors', RecordID: item.VisitorID },
        );
    }

    /**
     * Two round trips: (1) global visitor + identified counts (`count_only`), the newest `maxEvents`
     * events and the page / variant / user lookups in one `RunViews`; (2) exactly the visitors those
     * events reference, so every displayed row resolves its identity regardless of how many visitors exist.
     */
    private async fetchVisitors(provider: IMetadataProvider, maxEvents: number): Promise<VisitorsWidgetData> {
        const hasEvents = Boolean(provider.EntityByName('MJ: Engagement Events'));
        const lookups = (['MJ: Pages', 'MJ: Split Test Variants', 'MJ: Users'] as const).filter(name => Boolean(provider.EntityByName(name)));
        const queries: RunViewParams[] = [
            { EntityName: 'MJ: Visitors', ResultType: 'count_only' },
            { EntityName: 'MJ: Visitors', ExtraFilter: IDENTIFIED_VISITOR_FILTER, ResultType: 'count_only' },
            ...(hasEvents
                ? [{ EntityName: 'MJ: Engagement Events', Fields: EVENT_FIELDS, OrderBy: 'OccurredAt DESC', MaxRows: maxEvents, ResultType: 'simple' as const }]
                : []),
            ...lookups.map(lookupQuery),
        ];
        const rv = RunView.FromMetadataProvider(provider);
        const results = await rv.RunViews(queries, provider.CurrentUser);
        const events = hasEvents ? RowsOf<StreamEventRow>(results[2], 'MJ: Engagement Events').slice(0, maxEvents) : [];
        const lookupResults = results.slice(hasEvents ? 3 : 2);
        const slot = <T>(name: LookupSlot): T[] => {
            const index = lookups.indexOf(name);
            return index >= 0 ? RowsOf<T>(lookupResults[index], name) : [];
        };
        const visitors = await this.fetchReferencedVisitors(rv, provider, events);
        return {
            VisitorCount: countOf(results[0], 'MJ: Visitors'),
            IdentifiedCount: countOf(results[1], 'MJ: Visitors'),
            EventCount: hasEvents ? Math.max(events.length, results[2]?.TotalRowCount ?? 0) : 0,
            Stream: BuildStreamRows(events, { Visitors: visitors, Pages: slot<PageLookupRow>('MJ: Pages'), Variants: slot<VariantLookupRow>('MJ: Split Test Variants'), Users: slot<UserLookupRow>('MJ: Users') }),
        };
    }

    /** Loads exactly the visitors the displayed events reference (entity_object: `VisitorDisplayName` reads the typed enrichment profile). */
    private async fetchReferencedVisitors(rv: RunView, provider: IMetadataProvider, events: readonly StreamEventRow[]): Promise<VisitorRow[]> {
        const ids = ReferencedVisitorIDs(events);
        if (ids.length === 0) return [];
        const result = await rv.RunView<MJVisitorEntity>(
            { EntityName: 'MJ: Visitors', ExtraFilter: `ID IN (${ids.map(id => `'${EscapeSQLString(id)}'`).join(', ')})`, ResultType: 'entity_object' },
            provider.CurrentUser,
        );
        return RowsOf<MJVisitorEntity>(result, 'MJ: Visitors');
    }

    private applyVisitors(data: VisitorsWidgetData): void {
        this.VisitorCount = data.VisitorCount;
        this.IdentifiedCount = data.IdentifiedCount;
        this.EventCount = data.EventCount;
        this.Stream = data.Stream.map(toStreamItem);
    }

    private resetVisitors(): void {
        this.VisitorCount = 0;
        this.IdentifiedCount = 0;
        this.EventCount = 0;
        this.Stream = [];
    }
}

/** Total matching rows of a `count_only` slot. Throws when the slot failed. */
function countOf(result: RunViewResult | undefined, entityName: string): number {
    if (!result || !result.Success) {
        throw new Error(`Counting ${entityName} failed: ${result?.ErrorMessage || 'no result returned'}`);
    }
    return result.TotalRowCount ?? 0;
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
