import { ActionParam } from '@memberjunction/actions-base';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseAccountingAction } from '../../base/base-accounting-action';
import {
    EntityPermissionType,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    Metadata,
    UserInfo,
} from '@memberjunction/core';
import { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { CredentialEngine, ResolvedCredential } from '@memberjunction/credentials';
import { BaseAction } from '@memberjunction/actions';
import { ERP_INTEGRATION } from '../../constants';
import {
    BusinessCentralTokenURL,
    ConfigurationHasConnectorSettings,
    GetBusinessCentralTokenManager,
    JSONObject,
    ParseJSONObject,
    ResolveBusinessCentralConnectorConfig
} from './business-central-connection';

/** Subsystem recorded on the credential access-audit row for Business Central actions. */
const BC_CREDENTIAL_SUBSYSTEM = 'Accounting: Business Central';

/** Credential types permitted when resolving a Business Central connector credential. */
export const BUSINESS_CENTRAL_ALLOWED_CREDENTIAL_TYPES: ReadonlyArray<string> = Object.freeze([
    'Azure Service Principal',
    'OAuth2 Client Credentials',
    'Business Central',
    'Microsoft Dynamics 365 Business Central',
]);

/** Default OData page size when scanning Business Central resources for post-read filtering, matching default MaxResults. */
export const DEFAULT_BC_SCAN_PAGE_SIZE = 1000;

interface BCODataPage<T> {
    value?: T[];
    '@odata.nextLink'?: string;
}

interface BCPagedQueryOptions<TRaw extends { id?: string; number?: string }, TMapped> {
    Resource: string;
    Filters?: string[];
    Select?: string[];
    Expand?: string[];
    OrderBy?: string;
    MaxResults: number;
    PageSize: number;
    ContextUser: UserInfo;
    MapRecord: (raw: TRaw) => TMapped;
    Predicate?: (mapped: TMapped) => boolean;
}

/**
 * Everything a Business Central API call needs, however the connection stores it.
 */
export interface BusinessCentralConnection {
    /** Bearer token for the Business Central API. */
    AccessToken: string;
    /** Entra ID tenant (GUID or domain). */
    TenantId: string;
    /** Business Central environment name. */
    Environment: string;
    /** Business Central company ID. */
    CompanyId: string;
}

/**
 * Base class for all Microsoft Dynamics 365 Business Central actions.
 * Handles BC-specific authentication and API interaction patterns.
 */
@RegisterClass(BaseAction, 'BusinessCentralBaseAction')
export abstract class BusinessCentralBaseAction extends BaseAccountingAction {
    protected accountingProvider = 'Business Central';
    protected integrationName: string = ERP_INTEGRATION.BusinessCentral;

    /**
     * Business Central API version
     */
    protected apiVersion = 'v2.0';

    /**
     * Makes an authenticated request to Business Central API
     */
    protected async makeBCRequest<T = any>(
        endpoint: string,
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET',
        body?: any,
        contextUser?: UserInfo
    ): Promise<T> {
        if (!contextUser) {
            throw new Error('Context user is required for Business Central API calls');
        }
        if (!contextUser.ID?.trim() || IsAnonymousPrincipal(contextUser) || this.isImpersonatedCaller(contextUser)) {
            throw new Error('Authenticated non-impersonated context user is required for Business Central API calls');
        }

        // Get company ID from action params
        const companyId = this.getParamValue(this.params, 'CompanyID');
        if (!companyId) {
            throw new Error('CompanyID parameter is required');
        }

        // Get the connection: the one named by CompanyIntegrationID, or the company's only active one
        const companyIntegrationId = this.getOptionalStringParam(this.params, 'CompanyIntegrationID');
        const integration = await this.getCompanyIntegration(companyId, contextUser, companyIntegrationId);

        // Token, tenant, environment and BC company, from the connector's settings or the legacy fields
        const connection = await this.resolveBCConnection(integration, companyId, contextUser);

        // Build the full URL
        const baseUrl = await this.getBusinessCentralAPIUrl(integration, connection.TenantId, connection.Environment);
        const fullUrl = `${baseUrl}/companies(${encodeURIComponent(connection.CompanyId)})/${endpoint}`;

        // Prepare headers
        const headers: Record<string, string> = {
            'Authorization': `Bearer ${connection.AccessToken}`,
            'Accept': 'application/json',
            'Content-Type': 'application/json'
        };

        // Add API version header
        headers['api-version'] = this.apiVersion;

        try {
            const response = await fetch(fullUrl, {
                method,
                headers,
                body: body ? JSON.stringify(body) : undefined
            });

            if (!response.ok) {
                const errorText = await response.text();
                let errorMessage = `Business Central API error: ${response.status} ${response.statusText}`;
                
                try {
                    const errorJson = JSON.parse(errorText);
                    if (errorJson.error) {
                        errorMessage = `Business Central API error: ${errorJson.error.message} (Code: ${errorJson.error.code})`;
                    }
                } catch {
                    errorMessage += ` - ${errorText}`;
                }

                throw new Error(errorMessage);
            }

            // Bound actions such as Microsoft.NAV.post return 204 with an empty body.
            const text = await response.text();
            if (!text || !text.trim()) {
                return undefined as T;
            }
            return JSON.parse(text) as T;
        } catch (error) {
            if (error instanceof Error) {
                throw error;
            }
            throw new Error(`Business Central API request failed: ${error}`);
        }
    }

    /**
     * Resolves the token, tenant, environment and Business Central company for a connection.
     *
     * A connection made by MJ's Integrations connector (it has a `CredentialID`, or a
     * `Configuration` carrying a tenant or environment) is resolved the way the connector does it,
     * with a client-credentials token. Any other connection uses the legacy fields, unchanged.
     */
    protected async resolveBCConnection(
        integration: MJCompanyIntegrationEntity,
        companyId: string,
        contextUser: UserInfo
    ): Promise<BusinessCentralConnection> {
        if (this.usesConnectorAuth(integration)) {
            return this.resolveConnectorBCConnection(integration, contextUser);
        }
        return this.resolveLegacyBCConnection(integration, companyId);
    }

    /**
     * True when the connection carries the connector's settings: a `CredentialID`, or a
     * `Configuration` with a tenant or environment key. A `Configuration` that is not valid JSON
     * is logged and ignored here, so a legacy connection keeps working.
     */
    protected usesConnectorAuth(integration: MJCompanyIntegrationEntity): boolean {
        if (integration.CredentialID) {
            return true;
        }
        try {
            return ConfigurationHasConnectorSettings(
                ParseJSONObject(integration.Configuration, `Configuration of CompanyIntegration ${integration.ID}`)
            );
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`Business Central: ${msg} Ignoring it and using the legacy connection fields.`);
            return false;
        }
    }

    /**
     * Connector-style resolution: merges `Configuration` with the connection's Credential values,
     * then gets a client-credentials token from Entra ID (cached per CompanyIntegration).
     */
    protected async resolveConnectorBCConnection(
        integration: MJCompanyIntegrationEntity,
        contextUser: UserInfo
    ): Promise<BusinessCentralConnection> {
        const configuration = ParseJSONObject(integration.Configuration, `Configuration of CompanyIntegration ${integration.ID}`);
        const credentialValues = integration.CredentialID
            ? await this.loadCredentialValues(integration.CredentialID, integration.ID, contextUser, integration.CompanyID)
            : {};
        const config = ResolveBusinessCentralConnectorConfig(integration, configuration, credentialValues);

        const token = await GetBusinessCentralTokenManager(integration.ID, config).GetAccessToken({
            TokenURL: BusinessCentralTokenURL(config),
            ClientId: config.ClientId,
            ClientSecret: config.ClientSecret,
            Scopes: config.Scope,
        }, 'client_credentials');

        return {
            AccessToken: token.AccessToken,
            TenantId: config.TenantId,
            Environment: config.Environment,
            CompanyId: config.CompanyId,
        };
    }

    /**
     * Loads and parses the `Values` JSON of the MJ Credential a connection points at.
     *
     * Security boundary (F-35):
     * - Enforces authenticated, non-anonymous, non-impersonated `contextUser` and caller
     *   `MJ: Company Integrations` read permission (strictly under `contextUser`, never `systemUser`).
     * - Enforces strict `CredentialType` matching ({@link BUSINESS_CENTRAL_ALLOWED_CREDENTIAL_TYPES})
     *   and `requireCallerAuthorization: true` through `CredentialEngine.GetCredential`.
     * - Verifies active status and rejects personal credentials owned by another user.
     *
     * @throws Error when the caller is unauthorized, or when the Credential cannot be loaded,
     *               has an incompatible type, is inactive, or its Values are not a JSON object.
     */
    protected async loadCredentialValues(
        credentialId: string,
        companyIntegrationId: string,
        contextUser: UserInfo,
        companyId?: string
    ): Promise<JSONObject> {
        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || this.isImpersonatedCaller(contextUser)) {
            throw new Error('Authenticated non-impersonated context user is required to load Business Central credentials.');
        }
        const { queryUser, elevatedViaCompanyRead } = await this.resolveCompanyIntegrationReadContext(
            companyId ?? '',
            contextUser
        );

        const md = this.requestProvider ?? Metadata.Provider;
        const credEntity = typeof md?.EntityByName === 'function' ? md.EntityByName('MJ: Credentials') : undefined;
        const callerExplicitlyDeniedCredentials =
            !IsOwnerOrSystemUser(contextUser) &&
            Boolean(
                credEntity &&
                typeof credEntity.CheckPermissions === 'function' &&
                !credEntity.CheckPermissions(contextUser, EntityPermissionType.Read, false)
            );
        const requireCallerAuthorization = !elevatedViaCompanyRead && !callerExplicitlyDeniedCredentials;

        // Through CredentialEngine (#4928), so the read writes its access-audit row and LastUsedAt like
        // every other credential consumer, instead of a bare entity Load.
        const engine = CredentialEngine.Instance;
        await engine.Config(false, elevatedViaCompanyRead ? queryUser : contextUser, this.requestProvider);
        let resolved: ResolvedCredential;
        try {
            resolved = await engine.GetCredential('', {
                credentialId,
                contextUser,
                subsystem: BC_CREDENTIAL_SUBSYSTEM,
                expectedCredentialTypes: BUSINESS_CENTRAL_ALLOWED_CREDENTIAL_TYPES,
                requireCallerAuthorization,
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            throw new Error(`Credential ${credentialId} for CompanyIntegration ${companyIntegrationId} could not be loaded: ${msg}`);
        }
        const credential = resolved.credential;
        if (!credential) {
            throw new Error(`Credential ${credentialId} for CompanyIntegration ${companyIntegrationId} could not be loaded.`);
        }
        if (!credential.IsActive) {
            throw new Error(`Credential ${credentialId} for CompanyIntegration ${companyIntegrationId} is not active.`);
        }

        const credentialTypeName = this.resolveCredentialTypeName(engine, credential);
        if (credentialTypeName && !this.isAllowedBusinessCentralCredentialType(credentialTypeName)) {
            throw new Error(
                `Credential ${credentialId} for CompanyIntegration ${companyIntegrationId} has type '${credentialTypeName}', which is not permitted for Business Central.`
            );
        }

        // Parsed here rather than taken from `resolved.values`: the engine maps unparseable Values to
        // an empty object, and this connection must refuse them instead.
        const parsed = ParseJSONObject(credential.Values, `Values of Credential ${credentialId}`);
        const ownerUserId = typeof parsed['ownerUserId'] === 'string' ? parsed['ownerUserId'].trim() : '';
        if (ownerUserId && !UUIDsEqual(ownerUserId, contextUser.ID)) {
            throw new Error(`Credential ${credentialId} belongs to another user and cannot be used for CompanyIntegration ${companyIntegrationId}.`);
        }
        return parsed;
    }

    private resolveCredentialTypeName(
        engine: CredentialEngine,
        credential: { CredentialTypeID?: string | null; CredentialType?: string | null }
    ): string | null {
        const types = engine.CredentialTypes;
        if (credential.CredentialTypeID && Array.isArray(types)) {
            const matched = types.find(t => UUIDsEqual(t.ID, credential.CredentialTypeID));
            if (matched?.Name?.trim()) {
                return matched.Name.trim();
            }
        }
        return credential.CredentialType?.trim() || null;
    }

    private isAllowedBusinessCentralCredentialType(typeName: string): boolean {
        const lower = typeName.trim().toLowerCase();
        return BUSINESS_CENTRAL_ALLOWED_CREDENTIAL_TYPES.some(allowed => allowed.toLowerCase() === lower);
    }

    /**
     * The original resolution, kept exactly for connections without the connector's settings:
     * token from `BIZAPPS_BUSINESS_CENTRAL_<companyId>_ACCESS_TOKEN` or `AccessToken`, environment
     * and tenant from `CustomAttribute1`, BC company from `ExternalSystemID`.
     */
    protected async resolveLegacyBCConnection(
        integration: MJCompanyIntegrationEntity,
        companyId: string
    ): Promise<BusinessCentralConnection> {
        // Get OAuth tokens (from env vars or database)
        const { accessToken } = await this.getOAuthTokens(integration);

        // Get Business Central environment and company info
        const environment = integration.CustomAttribute1 || 'production';
        const bcCompanyId = integration.ExternalSystemID;
        const tenantId = integration.CustomAttribute1 || this.getCredentialFromEnv(companyId, 'TENANT_ID');

        if (!bcCompanyId) {
            throw new Error('Business Central Company ID not found. Set in CompanyIntegration.ExternalSystemID');
        }

        if (!tenantId) {
            throw new Error('Tenant ID not found. Set in CompanyIntegration.CustomAttribute1 or environment variable');
        }

        return {
            AccessToken: accessToken,
            TenantId: tenantId,
            Environment: environment,
            CompanyId: bcCompanyId,
        };
    }

    /**
     * Handles Business Central OData queries
     */
    protected async queryBC<T = any>(
        resource: string,
        filters?: string[],
        select?: string[],
        expand?: string[],
        orderBy?: string,
        top?: number,
        contextUser?: UserInfo,
        skip?: number
    ): Promise<T> {
        const queryParams: string[] = [];
        
        if (filters && filters.length > 0) {
            queryParams.push(`$filter=${filters.join(' and ')}`);
        }
        
        if (select && select.length > 0) {
            queryParams.push(`$select=${select.join(',')}`);
        }
        
        if (expand && expand.length > 0) {
            queryParams.push(`$expand=${expand.join(',')}`);
        }
        
        if (orderBy) {
            queryParams.push(`$orderby=${orderBy}`);
        }
        
        if (top) {
            queryParams.push(`$top=${top}`);
        }

        if (skip && skip > 0) {
            queryParams.push(`$skip=${skip}`);
        }

        const queryString = queryParams.length > 0 ? `?${queryParams.join('&')}` : '';
        return this.makeBCRequest<T>(`${resource}${queryString}`, 'GET', undefined, contextUser);
    }

    /**
     * Pages through a Business Central OData collection, mapping and optionally filtering records
     * post-read, until `MaxResults` matching records are collected or the collection is exhausted.
     *
     * Follows `@odata.nextLink` when returned by Business Central, and falls back to `$skip`
     * offsets when a full page is returned without a next link.
     */
    protected async QueryBCPages<TRaw extends { id?: string; number?: string }, TMapped>(
        options: BCPagedQueryOptions<TRaw, TMapped>
    ): Promise<TMapped[]> {
        const results: TMapped[] = [];
        const seenKeys = new Set<string>();
        let nextEndpoint: string | undefined;
        let skip = 0;

        while (results.length < options.MaxResults) {
            const response = nextEndpoint
                ? await this.makeBCRequest<BCODataPage<TRaw>>(nextEndpoint, 'GET', undefined, options.ContextUser)
                : await this.queryBC<BCODataPage<TRaw>>(
                    options.Resource,
                    options.Filters,
                    options.Select,
                    options.Expand,
                    options.OrderBy,
                    options.PageSize,
                    options.ContextUser,
                    skip > 0 ? skip : undefined
                );

            const page = response?.value || [];
            if (page.length === 0) {
                break;
            }

            const addedNewCount = this.collectMatchingPageRecords(page, seenKeys, results, options);
            if (results.length >= options.MaxResults || addedNewCount === 0) {
                break;
            }

            const nextPage = this.resolveNextPage(response?.['@odata.nextLink'], options.Resource, page.length, options.PageSize, skip);
            if (!nextPage) {
                break;
            }
            nextEndpoint = nextPage.NextEndpoint;
            skip = nextPage.NextSkip;
        }

        return results;
    }

    /**
     * Returns a param's value as a finite number, or `undefined` when it is absent, blank, or not numeric.
     */
    protected GetOptionalNumberParam(params: ActionParam[], name: string): number | undefined {
        const text = this.getOptionalStringParam(params, name);
        if (text === undefined) {
            return undefined;
        }
        const value = Number(text);
        return Number.isFinite(value) ? value : undefined;
    }

    /**
     * Returns a positive integer MaxResults limit, falling back to `defaultMax` when omitted or non-positive.
     */
    protected ResolveMaxResults(params: ActionParam[], defaultMax: number): number {
        const value = this.GetOptionalNumberParam(params, 'MaxResults');
        if (value === undefined || value <= 0) {
            return defaultMax;
        }
        return Math.floor(value);
    }

    private collectMatchingPageRecords<TRaw extends { id?: string; number?: string }, TMapped>(
        page: TRaw[],
        seenKeys: Set<string>,
        results: TMapped[],
        options: BCPagedQueryOptions<TRaw, TMapped>
    ): number {
        let addedNewCount = 0;
        for (const raw of page) {
            const dedupKey = raw.id?.toLowerCase() ?? raw.number?.toLowerCase();
            if (dedupKey) {
                if (seenKeys.has(dedupKey)) {
                    continue;
                }
                seenKeys.add(dedupKey);
            }
            addedNewCount++;

            const mapped = options.MapRecord(raw);
            if (!options.Predicate || options.Predicate(mapped)) {
                results.push(mapped);
                if (results.length >= options.MaxResults) {
                    break;
                }
            }
        }
        return addedNewCount;
    }

    private resolveNextPage(
        nextLink: string | undefined,
        resource: string,
        pageLength: number,
        pageSize: number,
        currentSkip: number
    ): { NextEndpoint?: string; NextSkip: number } | null {
        if (nextLink) {
            const relativeEndpoint = this.extractRelativeBCEndpoint(nextLink, resource);
            if (relativeEndpoint) {
                return { NextEndpoint: relativeEndpoint, NextSkip: currentSkip + pageLength };
            }
            return { NextSkip: currentSkip + pageLength };
        }
        if (pageLength >= pageSize) {
            return { NextSkip: currentSkip + pageLength };
        }
        return null;
    }

    private extractRelativeBCEndpoint(nextLink: string, resource: string): string | undefined {
        let relative: string | undefined;
        const companiesMarker = '/companies(';
        const markerIndex = nextLink.indexOf(companiesMarker);
        if (markerIndex !== -1) {
            const endCompanyIndex = nextLink.indexOf(')/', markerIndex + companiesMarker.length);
            if (endCompanyIndex !== -1) {
                relative = nextLink.slice(endCompanyIndex + 2);
            }
        } else if (!nextLink.includes('://')) {
            relative = nextLink.replace(/^\/+/, '');
        }

        if (relative && (relative === resource || relative.startsWith(`${resource}?`))) {
            return relative;
        }
        return undefined;
    }

    /**
     * Formats date for Business Central API (ISO 8601)
     */
    protected formatBCDate(date: Date): string {
        return date.toISOString().split('T')[0];
    }

    /**
     * Parses Business Central date format
     */
    protected parseBCDate(dateString: string): Date {
        return new Date(dateString);
    }

    /**
     * Decodes OData/XML hex-escaped enum tokens (`_xHHHH_`, e.g. `_x0020_` -> space,
     * `_x002D_` -> hyphen) emitted by Business Central API v2.0 `EnumType` properties
     * while leaving plain captions untouched.
     */
    protected DecodeBCODataEnumValue(value: string): string {
        return value.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) =>
            String.fromCharCode(parseInt(hex, 16))
        );
    }

    /**
     * Encodes plain or already-encoded Business Central enum values for OData `$filter`
     * literals by decoding `_x0020_` / `_x002D_` tokens first (preventing double-encoding
     * and normalizing hex case while preserving other pre-encoded `_xHHHH_` tokens) and
     * then encoding spaces as `_x0020_` and hyphens as `_x002D_`.
     */
    protected EncodeBCODataEnumValue(value: string): string {
        const decoded = value.replace(/_x(0020|002[dD])_/g, token =>
            this.DecodeBCODataEnumValue(token)
        );
        return decoded
            .replace(/ /g, '_x0020_')
            .replace(/-/g, '_x002D_');
    }

    /**
     * Normalizes and encodes a Business Central `accountType` filter value for OData `$filter`
     * literals. In Business Central `APIV2 - Accounts` (`G/L Account."API Account Type"` ->
     * `Enum 16 "G/L Account Type"`), subtotal members are `Begin-Total` and `End-Total`
     * (`Begin_x002D_Total` / `End_x002D_Total` on the wire), while Microsoft's REST docs list
     * spaced `Begin Total` / `End Total`; accepts both spellings and already-encoded forms.
     */
    protected EncodeBCAccountTypeEnumValue(value: string): string {
        const aliasKey = this.DecodeBCODataEnumValue(value).trim().toLowerCase();
        if (aliasKey === 'begin total' || aliasKey === 'begin-total') {
            return this.EncodeBCODataEnumValue('Begin-Total');
        }
        if (aliasKey === 'end total' || aliasKey === 'end-total') {
            return this.EncodeBCODataEnumValue('End-Total');
        }
        return this.EncodeBCODataEnumValue(value);
    }

    /**
     * Maps Business Central account types to standard categories.
     * Handles both plain captions and OData/XML-encoded enum names (e.g. `Begin-Total`,
     * `Begin Total`, `Begin_x002D_Total`, `Begin_x0020_Total`).
     */
    protected mapAccountType(bcAccountType: string): string {
        const normalized = this.DecodeBCODataEnumValue(bcAccountType || '').trim();
        const typeMap: Record<string, string> = {
            'Posting': 'Posting',
            'Heading': 'Header',
            'Total': 'Total',
            'Begin-Total': 'Subtotal',
            'Begin Total': 'Subtotal',
            'End-Total': 'Subtotal',
            'End Total': 'Subtotal'
        };

        return typeMap[normalized] || 'Other';
    }

    /**
     * Maps Business Central account category to standard type.
     * Handles both plain captions (e.g. `Cost of Goods Sold`) and OData/XML-encoded
     * enum names (e.g. `Cost_x0020_of_x0020_Goods_x0020_Sold`).
     */
    protected mapAccountCategory(category: string): string {
        const normalized = this.DecodeBCODataEnumValue(category || '').trim();
        const categoryMap: Record<string, string> = {
            'Assets': 'Asset',
            'Liabilities': 'Liability',
            'Equity': 'Equity',
            'Income': 'Revenue',
            'Cost of Goods Sold': 'Expense',
            'Expense': 'Expense'
        };

        return categoryMap[normalized] || 'Other';
    }

    /**
     * Gets the appropriate Business Central API URL
     */
    protected async getBusinessCentralAPIUrl(
        integration: MJCompanyIntegrationEntity,
        tenantId: string,
        environment: string
    ): Promise<string> {
        // Default Business Central API URL pattern
        // Format: https://api.businesscentral.dynamics.com/v2.0/{tenant-id}/{environment}/api/v2.0
        return `https://api.businesscentral.dynamics.com/v2.0/${encodeURIComponent(tenantId)}/${encodeURIComponent(environment)}/api/${this.apiVersion}`;
    }

    /**
     * Helper to build OData filter expressions
     */
    protected buildFilterExpression(field: string, operator: string, value: any): string {
        if (typeof value === 'string') {
            return `${field} ${operator} '${value}'`;
        } else if (value instanceof Date) {
            return `${field} ${operator} ${value.toISOString()}`;
        } else {
            return `${field} ${operator} ${value}`;
        }
    }

    /**
     * Current action parameters (set by the framework)
     */
    protected params: any;
}