/**
 * Multi-tenancy middleware and data hooks for MemberJunction.
 *
 * Provides opt-in row-level tenant isolation via Express middleware (context resolution),
 * PreRunView hooks (query filtering), PreSave hooks (write validation), and PreDelete hooks
 * (delete validation). Can be replaced by higher-priority middleware (e.g., BCSaaS) via
 * the MJServer extensibility system.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type { BaseEntity, EntityInfo, IMetadataProvider, PreRunViewHook, RunViewParams, TenantContext, UserInfo } from '@memberjunction/core';
import { DatabaseProviderBase, GetSystemUserLookup, Metadata, RunView } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { IsBalancedSQLFragment } from '@memberjunction/sql-parser';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { UserPayload } from '../types.js';
import type { MultiTenancyConfig } from '../config.js';
import { CloneUserForSessionContext } from '../auth/sessionUserClone.js';

/**
 * Valid tenant ID characters when resolved from an HTTP header: ASCII letters, digits,
 * hyphens, underscores, and dots, 1–128 chars. Rejects quotes, whitespace, SQL operators,
 * control characters, and anything that could alter a predicate even if unescaped.
 */
const TENANT_ID_PATTERN = /^[A-Za-z0-9_.\-]{1,128}$/;

function isSystemUser(user: UserInfo | undefined): boolean {
    if (!user?.ID) return false;
    const lookedUp = GetSystemUserLookup()?.();
    return Boolean(lookedUp && !(lookedUp instanceof Promise) && lookedUp.ID && UUIDsEqual(lookedUp.ID, user.ID));
}

/** True when the value is acceptable as a tenant identifier. Exported for tests. */
export function IsValidTenantId(tenantId: string): boolean {
  return typeof tenantId === 'string' && TENANT_ID_PATTERN.test(tenantId);
}

/** Only the server's service identity may operate without an assigned tenant. */
export function HasValidTenantContext(user: UserInfo | undefined, config: MultiTenancyConfig): boolean {
  if (!config.enabled) return true;
  if (!user) return false;
  const tenant = user.TenantContext;
  if (!tenant) return isSystemUser(user);
  return tenant.Source === config.contextSource && IsValidTenantId(tenant.TenantID);
}

/** Custom tenant context extractor signature */
export type TenantContextExtractor = (
  user: UserInfo,
  req: Express.Request
) => Promise<{ TenantID: string } | null>;

// Keep the host's validated policy with the request, without loading database configuration
// when a resolver is imported or sharing a mutable default between server instances.
const tenantWritePolicy = new AsyncLocalStorage<MultiTenancyConfig>();

/** Active policy for the current middleware chain, including its asynchronous writes. */
export function CurrentTenantWritePolicy(): MultiTenancyConfig | undefined {
  return tenantWritePolicy.getStore();
}

/**
 * Creates Express middleware that resolves and attaches TenantContext
 * to the authenticated user's UserInfo for each request.
 */
export function CreateTenantMiddleware(config: MultiTenancyConfig): RequestHandler {
  return (req, res, next) => tenantWritePolicy.run(config, () => {
    const userPayload = (req as { userPayload?: UserPayload }).userPayload;
    const user: UserInfo | undefined = userPayload?.userRecord;
    if (!config.enabled || !userPayload || !user) {
      next();
      return;
    }

    if (config.contextSource === 'header') {
      const rawHeader = req.headers[config.tenantHeader.toLowerCase()];
      if (Array.isArray(rawHeader)) {
        res.status(400).json({ error: `Duplicate ${config.tenantHeader} header is not permitted` });
        return;
      }
      const tenantId = rawHeader;
      if (!tenantId) {
        if (userPayload.isSystemUser || isSystemUser(user)) {
          next();
          return;
        }
        res.status(400).json({ error: `Missing ${config.tenantHeader} header: multi-tenancy is enabled with header context, so every request must identify its tenant.` });
        return;
      }
      if (!IsValidTenantId(tenantId)) {
        res.status(400).json({ error: 'Invalid tenant identifier' });
        return;
      }
      // Clone before stamping: userRecord is very often the SHARED UserCache
      // instance, and stamping it in place races concurrent requests for the
      // same user (one request's tenant becomes another's, same-instant).
      const sessionUser = CloneUserForSessionContext(user);
      AttachTenantContext(sessionUser, tenantId, 'header');
      userPayload.userRecord = sessionUser;
      // The auth middleware also exposed the user as req['mjUser'], which the REST routes read
      // directly. Point it at the stamped copy too, or REST would run with no tenant context.
      const reqRecord = req as unknown as Record<string, unknown>;
      if (reqRecord['mjUser'] !== undefined) {
        reqRecord['mjUser'] = sessionUser;
      }
    } else if (!HasValidTenantContext(user, config)) {
      res.status(400).json({ error: 'A valid tenant context is required.' });
      return;
    }
    next();
  });
}

/** @deprecated Use {@link CreateTenantMiddleware}. */
export function createTenantMiddleware(config: MultiTenancyConfig): RequestHandler {
  return CreateTenantMiddleware(config);
}

/**
 * Helper to attach a TenantContext to a UserInfo instance.
 */
export function AttachTenantContext(
  user: UserInfo,
  tenantID: string,
  source: TenantContext['Source'] = 'custom'
): void {
  if (!IsValidTenantId(tenantID)) {
    throw new Error(`Invalid tenant identifier (must match ${TENANT_ID_PATTERN})`);
  }
  user.TenantContext = {
    TenantID: tenantID,
    Source: source,
  };
}

/** @deprecated Use {@link AttachTenantContext}. */
export function attachTenantContext(
  user: UserInfo,
  tenantID: string,
  source: TenantContext['Source'] = 'custom'
): void {
  AttachTenantContext(user, tenantID, source);
}

/**
 * Determines whether a given entity name should have tenant filtering applied.
 */
function isEntityScoped(entityName: string, schema: string | undefined, config: MultiTenancyConfig): boolean {
  if (config.autoExcludeCoreEntities && schema === '__mj') return false;

  const normalizedName = entityName.trim().toLowerCase();
  const normalizedScoped = config.scopedEntities.map(e => e.trim().toLowerCase());

  if (config.scopingStrategy === 'allowlist') {
    return normalizedScoped.includes(normalizedName);
  }
  return !normalizedScoped.includes(normalizedName);
}

/** Scoped writes need the stored tenant even when change tracking is disabled. */
export function IsTenantWriteScoped(entityInfo: EntityInfo, config: MultiTenancyConfig | undefined = CurrentTenantWritePolicy()): boolean {
  return !!config?.enabled && config.writeProtection !== 'off' && isEntityScoped(entityInfo.Name, entityInfo.SchemaName, config);
}

/**
 * Checks if a user has an admin role that bypasses tenant filtering.
 */
function isAdminUser(user: UserInfo | undefined, adminRoles: string[]): boolean {
  if (!user?.UserRoles || adminRoles.length === 0) return false;
  const normalizedAdmin = adminRoles.map(r => r.trim().toLowerCase());
  return user.UserRoles.some(ur => normalizedAdmin.includes(ur.Role.trim().toLowerCase()));
}

const ALL_FILTER_DIALECTS: SQLParserDialect[] = [new SQLServerDialect(), new PostgreSQLDialect()];

function assertExtraFilterBalanced(extraFilter: string, provider: IMetadataProvider): void {
  const dialects = provider instanceof DatabaseProviderBase ? [provider.Dialect] : ALL_FILTER_DIALECTS;
  for (const dialect of dialects) {
    const check = IsBalancedSQLFragment(extraFilter, dialect);
    if (!check.IsBalanced) {
      throw new Error(`[MultiTenancy] Rejected ExtraFilter (${check.Reason ?? 'unbalanced SQL fragment'})`);
    }
  }
}

/**
 * Creates a PreRunViewHook that automatically injects tenant WHERE clauses
 * into RunView queries for scoped entities.
 */
export function CreateTenantPreRunViewHook(config: MultiTenancyConfig): PreRunViewHook {
  return (params, contextUser, requestProvider) => {
    if (!config.enabled) return params;
    if (!HasValidTenantContext(contextUser, config)) {
      throw new Error('[MultiTenancy] A valid tenant context is required.');
    }
    if (!contextUser?.TenantContext) return params; // System service account

    // Admin users bypass tenant filtering
    if (isAdminUser(contextUser, config.adminRoles)) return params;

    const provider = requestProvider ?? Metadata.Provider; // global-provider-ok: fallback when hook called without explicit provider
    if (!provider) throw new Error('[MultiTenancy] No database provider available for tenant filtering.');
    const tenantID = contextUser.TenantContext.TenantID;
    if (params.ViewID || params.ViewName || params.ViewEntity) {
      // Saved views take precedence over a supplied entity hint.
      return RunView.GetEntityNameFromRunViewParams({ ...params, EntityName: undefined }, provider, contextUser)
        .then(name => {
          const entity = name && provider.EntityByName(name);
          if (!entity || (params.EntityName && params.EntityName.trim().toLowerCase() !== entity.Name.toLowerCase())) {
            throw new Error('[MultiTenancy] Unable to resolve the view entity.');
          }
          return filterEntity(params, entity.Name, tenantID, provider);
        });
    }
    if (!params.EntityName) throw new Error('[MultiTenancy] Entity name is required.');
    return filterEntity(params, params.EntityName, tenantID, provider);
  };

  function filterEntity(params: RunViewParams, entityName: string, tenantID: string, provider: IMetadataProvider): RunViewParams {
    const entityInfo = provider.EntityByName(entityName);
    if (!isEntityScoped(entityName, entityInfo?.SchemaName, config)) return params;

    const tenantColumn = config.entityColumnMappings[entityInfo?.Name ?? entityName] ?? config.defaultTenantColumn;
    const field = entityInfo?.Fields.find(
      f => !f.IsVirtual && f.Name.trim().toLowerCase() === tenantColumn.trim().toLowerCase()
    );
    if (!field) {
      throw new Error(
        `[MultiTenancy] Scoped entity '${entityName}' has no non-virtual field matching configured tenant column '${tenantColumn}'`
      );
    }

    const safeTenantId = EscapeSQLString(tenantID);
    const tenantFilter = `${QuoteFilterIdentifier(field.Name, provider)} = '${safeTenantId}'`;

    if (params.ExtraFilter && typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0) {
      assertExtraFilterBalanced(params.ExtraFilter, provider);
      params.ExtraFilter = `(${params.ExtraFilter}) AND (${tenantFilter})`;
    } else {
      params.ExtraFilter = tenantFilter;
    }

    return params;
  }
}

/** @deprecated Use {@link CreateTenantPreRunViewHook}. */
export function createTenantPreRunViewHook(config: MultiTenancyConfig): PreRunViewHook {
  return CreateTenantPreRunViewHook(config);
}

/**
 * Quotes a SQL column identifier using the active database provider's platform quoting
 * (`[Name]` on SQL Server, `"Name"` on PostgreSQL).
 */
export function QuoteFilterIdentifier(name: string, requestProvider?: IMetadataProvider): string {
  const provider = requestProvider ?? Metadata.Provider; // global-provider-ok: preserve single-argument callers without a request provider.
  if (!provider || !('QuoteIdentifier' in provider) || typeof (provider as { QuoteIdentifier?: unknown }).QuoteIdentifier !== 'function') {
    throw new Error(
      `[MultiTenancy] Cannot quote identifier '${name}': no database provider available to quote it — refusing to fall back to hardcoded bracket syntax, which is invalid on PostgreSQL.`
    );
  }
  return (provider as { QuoteIdentifier: (id: string) => string }).QuoteIdentifier(name);
}

function matchesTenant(value: unknown, tenant: string): boolean {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const stored = String(value);
  return IsValidUUID(tenant) ? UUIDsEqual(stored, tenant) : stored === tenant;
}

type TenantWriteHook<T> = (entity: BaseEntity, user?: UserInfo, provider?: IMetadataProvider) => T;

export function CreateTenantPreSaveHook(config: MultiTenancyConfig): TenantWriteHook<boolean | string> {
  return (entity, user, provider) => validateTenantWrite(config, entity, user, provider, 'Save');
}

export function CreateTenantPreDeleteHook(config: MultiTenancyConfig): TenantWriteHook<boolean> {
  return (entity, user, provider) => validateTenantWrite(config, entity, user, provider, 'Delete') === true;
}

/** All write modes require a valid request context, even when field validation is off. */
function validateTenantWrite(
  config: MultiTenancyConfig,
  entity: BaseEntity,
  contextUser: UserInfo | undefined,
  provider: IMetadataProvider | undefined,
  operation: 'Save' | 'Delete'
): boolean | string {
  if (!config.enabled) return true;
  if (operation === 'Delete' && isSystemUser(contextUser)) return true;
  if (!HasValidTenantContext(contextUser, config)) {
    return `${operation} rejected: a valid tenant context is required.`;
  }
  const tenant = contextUser?.TenantContext;
  if (!tenant || config.writeProtection === 'off' || isAdminUser(contextUser, config.adminRoles)) return true;

  const name = entity.EntityInfo?.Name;
  const info = provider && name ? provider.EntityByName(name) : entity.EntityInfo;
  const entityName = info?.Name;
  if (!entityName) return `${operation} rejected: entity metadata is required for tenant validation.`;
  if (!IsTenantWriteScoped(info, config)) return true;

  const column = config.entityColumnMappings[entityName] ?? config.defaultTenantColumn;
  const field = entity.GetFieldByName(column.trim());
  if (!field?.EntityFieldInfo || field.EntityFieldInfo.IsVirtual) {
    return `${operation} rejected: the tenant column must be a stored field.`;
  }

  if (operation === 'Save' && !entity.IsSaved && field.Value == null) {
    field.Value = tenant.TenantID;
  }
  // An update must belong to the caller both before and after applying the submitted values.
  if ((operation === 'Save' && !matchesTenant(field.Value, tenant.TenantID)) ||
      ((operation === 'Delete' || entity.IsSaved) && !matchesTenant(field.OldValue, tenant.TenantID))) {
    const message = `${operation} rejected: the record does not belong to the current tenant.`;
    if (config.writeProtection === 'strict') return message;
    console.warn(`[MultiTenancy] Tenant mismatch on ${entityName}.`);
  }
  return true;
}

/** @deprecated Use {@link CreateTenantPreSaveHook}. */
export function createTenantPreSaveHook(config: MultiTenancyConfig): TenantWriteHook<boolean | string> {
  return CreateTenantPreSaveHook(config);
}
