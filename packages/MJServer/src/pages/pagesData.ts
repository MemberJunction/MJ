/**
 * @fileoverview Request-scoped data access for MJ Pages. Every read and write goes through the
 * per-request provider and explicit context user handed in by the router — never the global
 * `Metadata.Provider`.
 * @module @memberjunction/server/pages
 */
import { randomUUID } from 'node:crypto';
import { BaseEntity, LogError, RunView, type EntityTransactionScope, type IMetadataProvider, type IRunViewProvider, type UserInfo } from '@memberjunction/core';
import type {
    MJEngagementEventEntity,
    MJPageDomainEntity,
    MJPageEntity,
    MJPageVersionEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import type { PublicEndpointRowProjection } from '../publicEdge/PublicEndpointResolver.js';
import { ClampEngagementColumn } from './pagesRequest.js';

/** Optional entity-transaction capability (present on SQL Server / PostgreSQL providers). */
export interface PagesDirectSqlCapability {
    ExecuteSQL?(sql: string, params?: unknown[], options?: { isMutation?: boolean }, contextUser?: UserInfo): Promise<unknown>;
    QuoteIdentifier?(name: string): string;
    QuoteSchemaAndView?(schema: string, name: string): string;
    BuildParameterPlaceholder?(index: number): string;
}

export interface PagesTransactionCapability {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?(): Promise<EntityTransactionScope>;
}

/** A provider that can build entity objects, run views, and (usually) open entity transactions. */
export type PagesDataProvider = IMetadataProvider & IRunViewProvider & PagesTransactionCapability & PagesDirectSqlCapability;

/** Domain statuses that serve pages. */
export const SERVING_DOMAIN_STATUSES: readonly MJPageDomainEntity['Status'][] = ['Active', 'Verified'];

/** Columns read for a public endpoint row (matches {@link PublicEndpointRowProjection}). */
const PUBLIC_ENDPOINT_FIELDS = [
    'ID', 'PublicKey', 'Slug', 'ResourceType', 'ResourceTypeDetails', 'ResourceEntityID', 'ResourceRecordID',
    'Status', 'AllowAnyOrigin', 'AllowedOrigins', 'AllowedFrameDomains', 'RequireTurnstile', 'Configuration',
];

/** Fields written for one engagement event. */
export interface PageEngagementEventInput {
    EventType: MJEngagementEventEntity['EventType'];
    Channel: MJEngagementEventEntity['Channel'];
    VisitorID: string | null;
    SourceEntityID: string | null;
    SourceRecordID: string;
    SplitTestID: string | null;
    SplitTestVariantID: string | null;
    CampaignCode: string | null;
    UTMSource: string | null;
    UTMMedium: string | null;
    UTMCampaign: string | null;
    UTMTerm: string | null;
    UTMContent: string | null;
    ClickID: string | null;
    ReferrerHost: string | null;
    PageURL: string | null;
    SessionID: string | null;
    IsMachineEvent: boolean;
    Properties: string | null;
    OccurredAt: Date;
}

/** Data access bound to one request's provider and principal. */
export class PagesDataAccess {
    constructor(
        public readonly Provider: PagesDataProvider,
        public readonly ContextUser: UserInfo,
    ) {}

    private get runView(): RunView {
        return new RunView(this.Provider);
    }

    /** The serving (Active/Verified) domain for a hostname, or null. */
    public async FindServingDomain(hostname: string): Promise<MJPageDomainEntity | null> {
        const statuses = SERVING_DOMAIN_STATUSES.map((s) => `'${s}'`).join(', ');
        const result = await this.runView.RunView<MJPageDomainEntity>(
            {
                EntityName: 'MJ: Page Domains',
                ExtraFilter: `Hostname='${EscapeSQLString(hostname)}' AND Status IN (${statuses})`,
                ResultType: 'entity_object',
                MaxRows: 1,
            },
            this.ContextUser,
        );
        return this.firstOrNull(result.Success, result.Results, result.ErrorMessage, 'MJ: Page Domains');
    }

    /** A page by slug within a domain (or among domain-less pages when `domainID` is null). */
    public async FindPageBySlug(slug: string, domainID: string | null): Promise<MJPageEntity | null> {
        const domainFilter = domainID ? `PageDomainID='${EscapeSQLString(domainID)}'` : 'PageDomainID IS NULL';
        const result = await this.runView.RunView<MJPageEntity>(
            {
                EntityName: 'MJ: Pages',
                ExtraFilter: `Slug='${EscapeSQLString(slug)}' AND ${domainFilter}`,
                ResultType: 'entity_object',
                MaxRows: 1,
            },
            this.ContextUser,
        );
        return this.firstOrNull(result.Success, result.Results, result.ErrorMessage, 'MJ: Pages');
    }

    /** A page by ID, or null. */
    public async LoadPage(pageID: string): Promise<MJPageEntity | null> {
        const page = await this.Provider.GetEntityObject<MJPageEntity>('MJ: Pages', this.ContextUser);
        return (await page.Load(pageID)) ? page : null;
    }

    /** Every version of a page, newest first. */
    public async ListVersions(pageID: string): Promise<MJPageVersionEntity[]> {
        const result = await this.runView.RunView<MJPageVersionEntity>(
            {
                EntityName: 'MJ: Page Versions',
                ExtraFilter: `PageID='${EscapeSQLString(pageID)}'`,
                OrderBy: 'VersionNumber DESC',
                ResultType: 'entity_object',
            },
            this.ContextUser,
        );
        if (!result.Success) {
            throw new Error(`MJ: Page Versions lookup failed: ${result.ErrorMessage}`);
        }
        return [...result.Results].sort((a, b) => b.VersionNumber - a.VersionNumber);
    }

    /** A page version by ID, or null. */
    public async LoadVersion(versionID: string): Promise<MJPageVersionEntity | null> {
        const version = await this.Provider.GetEntityObject<MJPageVersionEntity>('MJ: Page Versions', this.ContextUser);
        return (await version.Load(versionID)) ? version : null;
    }

    /**
     * The `MJ: Public Endpoints` row governing a page, preferring one bound to the page itself
     * over one bound to its custom domain.
     */
    public async FindPublicEndpoint(pageID: string, domainID: string | null): Promise<PublicEndpointRowProjection | null> {
        const ids = [pageID, domainID].filter((id): id is string => Boolean(id)).map((id) => `'${EscapeSQLString(id)}'`);
        const result = await this.runView.RunView<PublicEndpointRowProjection>(
            {
                EntityName: 'MJ: Public Endpoints',
                ExtraFilter: `ResourceType='Page' AND ResourceRecordID IN (${ids.join(', ')})`,
                Fields: PUBLIC_ENDPOINT_FIELDS,
                ResultType: 'simple',
            },
            this.ContextUser,
        );
        if (!result.Success) {
            throw new Error(`Public endpoint lookup failed: ${result.ErrorMessage}`);
        }
        return result.Results.find((row) => UUIDsEqual(row.ResourceRecordID, pageID)) ?? result.Results[0] ?? null;
    }

    /** The `MJ: Split Test Variants` ID for a variant key, or null. */
    public async FindVariantID(splitTestID: string, variantKey: string): Promise<string | null> {
        const result = await this.runView.RunView<Pick<MJSplitTestVariantEntity, 'ID'>>(
            {
                EntityName: 'MJ: Split Test Variants',
                ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestID)}' AND VariantKey='${EscapeSQLString(variantKey)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            this.ContextUser,
        );
        return result.Success ? result.Results[0]?.ID ?? null : null;
    }

    /** Entity ID for an entity name (used as `SourceEntityID`), or null. */
    public EntityID(entityName: string): string | null {
        return this.Provider.EntityByName(entityName)?.ID ?? null;
    }

    /**
     * Persists one engagement event; returns false (and logs) on failure. Bounded text columns are
     * truncated to their schema widths, so enricher-supplied values can never fail the insert.
     */
    public async SaveEngagementEvent(input: PageEngagementEventInput): Promise<boolean> {
        const event = await this.Provider.GetEntityObject<MJEngagementEventEntity>('MJ: Engagement Events', this.ContextUser);
        event.NewRecord();
        event.EventType = input.EventType;
        event.Channel = input.Channel;
        event.VisitorID = input.VisitorID;
        event.SourceEntityID = input.SourceEntityID;
        event.SourceRecordID = input.SourceRecordID;
        event.SplitTestID = input.SplitTestID;
        event.SplitTestVariantID = input.SplitTestVariantID;
        event.CampaignCode = ClampEngagementColumn('CampaignCode', input.CampaignCode);
        event.UTMSource = ClampEngagementColumn('UTMSource', input.UTMSource);
        event.UTMMedium = ClampEngagementColumn('UTMMedium', input.UTMMedium);
        event.UTMCampaign = ClampEngagementColumn('UTMCampaign', input.UTMCampaign);
        event.UTMTerm = ClampEngagementColumn('UTMTerm', input.UTMTerm);
        event.UTMContent = ClampEngagementColumn('UTMContent', input.UTMContent);
        event.ClickID = ClampEngagementColumn('ClickID', input.ClickID);
        event.ReferrerHost = ClampEngagementColumn('ReferrerHost', input.ReferrerHost);
        event.PageURL = ClampEngagementColumn('PageURL', input.PageURL);
        event.SessionID = ClampEngagementColumn('SessionID', input.SessionID);
        event.IsMachineEvent = input.IsMachineEvent;
        event.Properties = input.Properties;
        event.OccurredAt = input.OccurredAt;
        if (
            event.EntityInfo?.AllowCreateAPI === false &&
            typeof this.Provider.ExecuteSQL === 'function' &&
            typeof this.Provider.QuoteIdentifier === 'function' &&
            typeof this.Provider.QuoteSchemaAndView === 'function' &&
            typeof this.Provider.BuildParameterPlaceholder === 'function'
        ) {
            if (typeof event.Validate === 'function') {
                const validation = event.Validate();
                if (!validation.Success) {
                    const details = validation.Errors.map((e) => e.Message).join('; ') || 'validation failed';
                    LogError(`[Pages] Engagement event validation failed: ${details}`);
                    return false;
                }
            }
            const eventID = event.ID?.trim() || randomUUID();
            const schemaName = event.EntityInfo.SchemaName || '__mj';
            const baseTable = event.EntityInfo.BaseTable || 'EngagementEvent';
            const tableRef = this.Provider.QuoteSchemaAndView(schemaName, baseTable);
            const columns: ReadonlyArray<readonly [string, string | boolean | Date | null]> = [
                ['ID', eventID],
                ['EventType', event.EventType],
                ['Channel', event.Channel],
                ['VisitorID', event.VisitorID ?? null],
                ['SourceEntityID', event.SourceEntityID ?? null],
                ['SourceRecordID', event.SourceRecordID ?? null],
                ['SplitTestID', event.SplitTestID ?? null],
                ['SplitTestVariantID', event.SplitTestVariantID ?? null],
                ['CampaignCode', event.CampaignCode ?? null],
                ['UTMSource', event.UTMSource ?? null],
                ['UTMMedium', event.UTMMedium ?? null],
                ['UTMCampaign', event.UTMCampaign ?? null],
                ['UTMTerm', event.UTMTerm ?? null],
                ['UTMContent', event.UTMContent ?? null],
                ['ClickID', event.ClickID ?? null],
                ['ReferrerHost', event.ReferrerHost ?? null],
                ['PageURL', event.PageURL ?? null],
                ['SessionID', event.SessionID ?? null],
                ['IsMachineEvent', Boolean(event.IsMachineEvent)],
                ['Properties', event.Properties ?? null],
                ['OccurredAt', event.OccurredAt instanceof Date ? event.OccurredAt : new Date(event.OccurredAt)],
            ];
            const colSql = columns.map(([name]) => this.Provider.QuoteIdentifier!(name)).join(', ');
            const placeholders = columns.map((_, idx) => this.Provider.BuildParameterPlaceholder!(idx)).join(', ');
            const params = columns.map(([, value]) => value);
            try {
                await this.Provider.ExecuteSQL(`INSERT INTO ${tableRef} (${colSql}) VALUES (${placeholders})`, params, { isMutation: true }, this.ContextUser);
                if (!event.ID?.trim()) {
                    event.ID = eventID;
                }
                MJGlobal.Instance.RaiseEvent({
                    component: event,
                    event: MJEventType.ComponentEvent,
                    eventCode: BaseEntity.BaseEventCode,
                    args: { type: 'save', saveSubType: 'create', baseEntity: event },
                });
                return true;
            } catch (err) {
                LogError(`[Pages] Engagement event direct insert failed: ${err instanceof Error ? err.message : String(err)}`);
                return false;
            }
        }
        const saved = await event.Save();
        if (!saved) {
            LogError(`[Pages] Engagement event save failed: ${event.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return saved;
    }

    private firstOrNull<T>(success: boolean, results: T[], errorMessage: string | undefined, entityName: string): T | null {
        if (!success) {
            throw new Error(`${entityName} lookup failed: ${errorMessage ?? 'unknown error'}`);
        }
        return results[0] ?? null;
    }
}
