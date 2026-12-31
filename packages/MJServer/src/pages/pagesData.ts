/**
 * @fileoverview Request-scoped data access for MJ Pages. Every read and write goes through the
 * per-request provider and explicit context user handed in by the router — never the global
 * `Metadata.Provider`.
 * @module @memberjunction/server/pages
 */
import type { SnapshotRow } from '../artifactHosting/ArtifactSnapshotSigner.js';
import { NormalizeUUID, IsValidUUID } from '@memberjunction/global';
import { randomUUID } from 'node:crypto';
import { LogError, RunView, WellKnownUserSource, type EntityTransactionScope, type IMetadataProvider, type IRunViewProvider, type UserInfo } from '@memberjunction/core';
import type {
    MJEngagementEventEntity,
    MJPageDomainEntity,
    MJPageEntity,
    MJPageVersionEntity,
    MJPageWidgetTypeEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import { RunWithPagePasswordHashRead } from '@memberjunction/core-entities-server';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    BlockRegistry,
    BuildBlockRegistryWithWidgets,
    type PageWidgetTypeDefinition,
} from '@memberjunction/public-pages-core';
import type { PublicEndpointRowProjection } from '../publicEdge/PublicEndpointResolver.js';
import { InvalidateDirectSqlEntityCaches } from '../visitors/CoreVisitorService.js';
import { EmitDirectEngagementEventCreated } from '../visitors/EngagementEventService.js';
import { ClampEngagementColumn } from './pagesRequest.js';

interface WidgetLookupOptions {
    BypassCache?: boolean;
    CacheTtlMs?: number;
    Now?: Date;
    IncludeDeprecated?: boolean;
    /** Authorization sweeps must distinguish a failed registry load from an empty registry. */
    RequireFresh?: boolean;
}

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

/** Columns read for active external widget types (`MJ: Page Widget Types`). */
const PAGE_WIDGET_TYPE_FIELDS: readonly (keyof MJPageWidgetTypeEntity)[] = [
    'ID', 'Code', 'DisplayName', 'Description', 'Category', 'Icon', 'IslandKind',
    'IslandScriptPath', 'CustomElementTag', 'PropsSchemaJSON', 'DefaultPropsJSON',
    'ConfigDriverClass', 'ConversionEventType', 'Aliases', 'PackageName', 'Status',
];

/** Projection of one `MJ: Page Widget Types` row returned by `ResultType: 'simple'`. */
type PageWidgetTypeRowProjection = Pick<
    MJPageWidgetTypeEntity,
    | 'ID'
    | 'Code'
    | 'DisplayName'
    | 'Description'
    | 'Category'
    | 'Icon'
    | 'IslandKind'
    | 'IslandScriptPath'
    | 'CustomElementTag'
    | 'PropsSchemaJSON'
    | 'DefaultPropsJSON'
    | 'ConfigDriverClass'
    | 'ConversionEventType'
    | 'Aliases'
    | 'PackageName'
    | 'Status'
>;

interface CachedWidgetTypesEntry {
    Epoch: number;
    ProviderGeneration: number;
    ExpiresAt: number;
    Widgets: readonly Readonly<PageWidgetTypeDefinition>[];
}

interface ProviderWidgetTypesCache {
    Generation: number;
    Active?: CachedWidgetTypesEntry;
    Renderable?: CachedWidgetTypesEntry;
}

/** Per-provider WeakMap cache for `MJ: Page Widget Types` rows (GC'd with per-request providers). */
const widgetTypesCacheByProvider = new WeakMap<PagesDataProvider, ProviderWidgetTypesCache>();
let widgetTypesCacheEpoch = 0;

function getOrCreateProviderWidgetCache(provider: PagesDataProvider): ProviderWidgetTypesCache {
    let entry = widgetTypesCacheByProvider.get(provider);
    if (!entry) {
        entry = { Generation: 0 };
        widgetTypesCacheByProvider.set(provider, entry);
    }
    return entry;
}

function cloneWidgetDefinitions(widgets: readonly Readonly<PageWidgetTypeDefinition>[]): PageWidgetTypeDefinition[] {
    return widgets.map((w) => ({ ...w }));
}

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
    /** Short TTL for cached active `MJ: Page Widget Types` rows. */
    public static readonly DEFAULT_WIDGET_TYPES_CACHE_TTL_MS = 60_000; // 60s TTL keeps SSR hot while picking up newly registered widgets quickly

    /** Clears cached `MJ: Page Widget Types` for one provider, or across all providers when omitted. */
    public static InvalidateWidgetTypesCache(provider?: PagesDataProvider): void {
        if (provider) {
            const cache = getOrCreateProviderWidgetCache(provider);
            cache.Generation += 1;
            cache.Active = undefined;
            cache.Renderable = undefined;
        } else {
            widgetTypesCacheEpoch += 1;
        }
    }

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
                BypassCache: true,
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
                BypassCache: true,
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
        return this.loadCurrent<MJPageEntity>('MJ: Pages', pageID);
    }

    /**
     * Loads a page's password-protection columns inside the server-only trusted hash-read scope
     * (`BypassCache: true`) so password rotation/removal invalidates unlock cookies immediately.
     * Callers MUST NEVER serialize `PasswordHash` to any client response or log.
     */
    public async LoadPagePasswordState(pageID: string): Promise<{
        IsPasswordProtected: boolean;
        PasswordHash: string | null;
        PasswordHint: string | null;
        PasswordUpdatedAt: Date | string | null;
    } | null> {
        return RunWithPagePasswordHashRead(async () => {
            const result = await this.runView.RunView<{
                ID: string;
                IsPasswordProtected: boolean;
                PasswordHash: string | null;
                PasswordHint: string | null;
                PasswordUpdatedAt: Date | string | null;
            }>(
                {
                    EntityName: 'MJ: Pages',
                    ExtraFilter: `ID='${EscapeSQLString(pageID)}'`, // pk-filter-ok: MJ: Pages has single PK ID
                    Fields: ['ID', 'IsPasswordProtected', 'PasswordHash', 'PasswordHint', 'PasswordUpdatedAt'],
                    BypassCache: true,
                    ResultType: 'simple',
                    MaxRows: 1,
                },
                this.ContextUser,
            );
            if (!result.Success || result.Results.length === 0) {
                return null;
            }
            const row = result.Results[0];
            return {
                IsPasswordProtected: Boolean(row.IsPasswordProtected),
                PasswordHash: row.PasswordHash ?? null,
                PasswordHint: row.PasswordHint ?? null,
                PasswordUpdatedAt: row.PasswordUpdatedAt ?? null,
            };
        });
    }

    private async loadCurrent<T extends MJPageEntity | MJPageVersionEntity>(name: 'MJ: Pages' | 'MJ: Page Versions', id: string): Promise<T | null> {
        const result = await this.runView.RunView<T>({
            EntityName: name, ExtraFilter: "ID='" + EscapeSQLString(id) + "'", BypassCache: true, ResultType: 'entity_object', MaxRows: 1 // pk-filter-ok: MJ Pages and Page Versions both have ID keys
        }, this.ContextUser);
        return this.firstOrNull(result.Success, result.Results, result.ErrorMessage, name);
    }

    public async LoadPageEmbedRenditions(pageVersionID: string): Promise<SnapshotRow[]> {
        if (!IsValidUUID(pageVersionID)) return [];
        const prefix = 'page-embed:' + NormalizeUUID(pageVersionID) + ':';
        const system = await WellKnownUserSource.Instance.GetSystemUser(this.Provider);
        if (!system?.IsActive) throw new Error('Snapshot storage is unavailable.');
        // fls-guard: Internal Page evidence only. VerifiedPageModels checks the signature, version, audience and freshness before rendering.
        const result = await this.runView.RunView<SnapshotRow>({
            EntityName: 'MJ: Artifact Renditions', ExtraFilter: "RecipeKey LIKE '" + EscapeSQLString(prefix) + "%'",
            Fields: ['ID', 'RecipeKey', 'Status', 'SourceArtifactVersionID', 'InputDigest', 'EvidenceJSON'],
            ResultType: 'simple', BypassCache: true
        }, system);
        if (!result.Success) throw new Error('Unable to load page approvals.');
        return result.Results.filter(row => row.RecipeKey?.startsWith(prefix));
    }

    /** Every version of a page, newest first. */
    public async ListVersions(pageID: string): Promise<MJPageVersionEntity[]> {
        const result = await this.runView.RunView<MJPageVersionEntity>(
            {
                EntityName: 'MJ: Page Versions',
                BypassCache: true,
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
        return this.loadCurrent<MJPageVersionEntity>('MJ: Page Versions', versionID);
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

    /**
     * Loads `MJ: Page Widget Types` rows from the database (cached per provider with a short TTL).
     * When `IncludeDeprecated` is true, both `Active` and `Deprecated` rows are returned so
     * already-published pages keep rendering and validating after a widget type is deprecated.
     * Transient lookup failures are never cached as empty results; when a prior good snapshot
     * exists for the same provider and cache generation, it is retained.
     */
    public async LoadActiveWidgetTypes(
        options: WidgetLookupOptions = {},
    ): Promise<PageWidgetTypeDefinition[]> {
        const ttlMs = options.CacheTtlMs ?? PagesDataAccess.DEFAULT_WIDGET_TYPES_CACHE_TTL_MS;
        const nowMs = (options.Now ?? new Date()).getTime();
        const includeDeprecated = options.IncludeDeprecated === true;
        const slotKey: 'Active' | 'Renderable' = includeDeprecated ? 'Renderable' : 'Active';
        const providerCache = getOrCreateProviderWidgetCache(this.Provider);
        const startEpoch = widgetTypesCacheEpoch;
        const startGen = providerCache.Generation;
        const existing = providerCache[slotKey];

        const bypass = options.RequireFresh || options.BypassCache;
        if (!bypass && ttlMs > 0 && existing && existing.Epoch === startEpoch && existing.ProviderGeneration === startGen && nowMs < existing.ExpiresAt) {
            return cloneWidgetDefinitions(existing.Widgets);
        }

        const extraFilter = includeDeprecated ? "Status IN ('Active', 'Deprecated')" : "Status='Active'";
        try {
            const result = await this.runView.RunView<PageWidgetTypeRowProjection>(
                {
                    EntityName: 'MJ: Page Widget Types',
                    ExtraFilter: extraFilter,
                    OrderBy: 'DisplayName ASC',
                    Fields: [...PAGE_WIDGET_TYPE_FIELDS],
                    ResultType: 'simple',
                    ...(bypass ? { BypassCache: true } : {}),
                },
                this.ContextUser,
            );
            if (!result.Success) {
                if (options.RequireFresh) throw new Error('Page widget registry unavailable.');
                LogError(`[Pages] MJ: Page Widget Types lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
                return existing && existing.Epoch === startEpoch && existing.ProviderGeneration === startGen
                    ? cloneWidgetDefinitions(existing.Widgets)
                    : [];
            }
            const frozenSnapshot: readonly Readonly<PageWidgetTypeDefinition>[] = Object.freeze(
                result.Results.map((row) =>
                    Object.freeze({
                        ID: row.ID,
                        Code: row.Code,
                        DisplayName: row.DisplayName,
                        Description: row.Description,
                        Category: row.Category,
                        Icon: row.Icon,
                        IslandKind: row.IslandKind,
                        IslandScriptPath: row.IslandScriptPath,
                        CustomElementTag: row.CustomElementTag,
                        PropsSchemaJSON: row.PropsSchemaJSON,
                        DefaultPropsJSON: row.DefaultPropsJSON,
                        ConfigDriverClass: row.ConfigDriverClass,
                        ConversionEventType: row.ConversionEventType,
                        Aliases: row.Aliases,
                        PackageName: row.PackageName,
                        Status: row.Status,
                    }),
                ),
            );
            if (ttlMs > 0 && widgetTypesCacheEpoch === startEpoch && providerCache.Generation === startGen) {
                providerCache[slotKey] = {
                    Epoch: startEpoch,
                    ProviderGeneration: startGen,
                    ExpiresAt: nowMs + ttlMs,
                    Widgets: frozenSnapshot,
                };
            }
            return cloneWidgetDefinitions(frozenSnapshot);
        } catch (error) {
            if (options.RequireFresh) throw error;
            LogError(`[Pages] MJ: Page Widget Types lookup threw: ${error instanceof Error ? error.message : String(error)}`);
            return existing && existing.Epoch === startEpoch && existing.ProviderGeneration === startGen
                ? cloneWidgetDefinitions(existing.Widgets)
                : [];
        }
    }

    /** Builds a {@link BlockRegistry} hydrated with registered `MJ: Page Widget Types` rows. */
    public async BuildHydratedBlockRegistry(
        baseRegistry: BlockRegistry = BlockRegistry.Default,
        options: WidgetLookupOptions = {},
    ): Promise<BlockRegistry> {
        const widgets = await this.LoadActiveWidgetTypes(options);
        return widgets.length > 0
            ? BuildBlockRegistryWithWidgets(widgets, baseRegistry, { IncludeDeprecated: options.IncludeDeprecated === true })
            : baseRegistry;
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
                await InvalidateDirectSqlEntityCaches('MJ: Engagement Events', this.Provider);
                EmitDirectEngagementEventCreated(event, eventID, this.Provider);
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
