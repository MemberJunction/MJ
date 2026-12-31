/**
 * Multi-tenant data separation framework.
 *
 * Provides factory functions that create Express middleware and provider hooks
 * based on the `multiTenancy` section of mj.config.cjs. All functions return
 * standard hook/middleware types from WS2 so they integrate seamlessly with
 * the MJServer extensibility system.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import type { EntityInfo, IMetadataProvider, RunViewParams, PreRunViewHook, BaseEntity } from '@memberjunction/core';
import { DatabaseProviderBase, Metadata, RunView, RLSSessionContext, WellKnownUserSource, type UserInfo, type TenantContext } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { IsBalancedSQLFragment } from '@memberjunction/sql-parser';
import type { UserPayload } from '../types.js';
import type { MultiTenancyConfig } from '../config.js';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { CloneUserForSessionContext } from '../auth/sessionUserClone.js';

/**
 * Allowlist for tenant identifiers arriving from a request header: GUIDs and
 * conservative identifiers only. Anything else is rejected AT THE BOUNDARY with
 * a 400 — never silently dropped, because a dropped tenant header degrades to an
 * UNSCOPED session, which is the fail-open case validation exists to prevent.
 * Escaping at predicate construction is defense in depth behind this, not a
 * substitute: `x' OR '1'='1` previously survived to the WHERE clause because the
 * downstream keyword blocklist strips string literals before matching and has no
 * rule for OR.
 */
const TENANT_ID_PATTERN = /^[A-Za-z0-9_.\-]{1,128}$/;

/** True when the value is acceptable as a tenant identifier. Exported for tests. */
export function IsValidTenantId(tenantId: string): boolean {
  return typeof tenantId === 'string' && TENANT_ID_PATTERN.test(tenantId);
}

/** Only the server's service identity may operate without an assigned tenant. */
export function HasValidTenantContext(user: UserInfo | undefined, config: MultiTenancyConfig): boolean {
  if (!config.enabled) return true;
  if (!user) return false;
  const tenant = user.TenantContext;
  if (!tenant) return WellKnownUserSource.Instance.IsSystemUser(user);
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
 *
 * This middleware runs in the post-auth slot (after `createUnifiedAuthMiddleware`)
 * so `req.userPayload` is available. It reads the tenant ID from the configured
 * source and attaches it directly to `userPayload.userRecord.TenantContext`.
 *
 * By the time GraphQL resolvers or REST handlers run, the contextUser already
 * has TenantContext set — no deferred pickup via `req['__mj_tenantId']` needed.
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
      // A repeated header arrives as string[] — ambiguous which value is authoritative, so
      // reject rather than silently pick one (Array.prototype's coercion to a comma-joined
      // string would otherwise sail past IsValidTenantId's regex unnoticed for some inputs).
      if (Array.isArray(rawHeader)) {
        res.status(400).json({ error: `Malformed ${config.tenantHeader} header: expected a single value.` });
        return;
      }
      const tenantId = rawHeader;
      if (!tenantId) {
        if (WellKnownUserSource.Instance.IsSystemUser(user)) {
          next();
          return;
        }
        res.status(400).json({
          error: `Missing ${config.tenantHeader} header: multi-tenancy is enabled with header context, so every request must identify its tenant.`,
        });
        return;
      }
      if (!IsValidTenantId(tenantId)) {
        // Reject the REQUEST, never degrade to an unscoped session: a malformed
        // tenant header that silently attaches nothing produces a session with NO
        // tenant filter at all — strictly worse than failing loudly.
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
      if ('mjUser' in req) {
        req.mjUser = sessionUser;
      }
      // Authentication bound the original user. SQL calls that use ambient identity need the same clone as REST and GraphQL.
      RLSSessionContext.Instance.RunWithUser(sessionUser, () => next());
      return;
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
 * Attaches TenantContext to a UserInfo object.
 * Called from the GraphQL context function after authentication.
 *
 * The caller is responsible for two invariants (createTenantMiddleware shows both):
 * validate untrusted tenant ids with {@link IsValidTenantId} BEFORE calling, and
 * never pass the shared cached UserInfo — clone it first
 * (CloneUserForSessionContext). This function still validates as defense in depth
 * so a future caller from a different source ('linkedEntity', 'custom') cannot
 * reintroduce the injection path.
 */
export function AttachTenantContext(
  user: UserInfo,
  tenantId: string,
  source: TenantContext['Source']
): void {
  if (!IsValidTenantId(tenantId)) {
    throw new Error(`Invalid tenant identifier (must match ${TENANT_ID_PATTERN})`);
  }
  user.TenantContext = { TenantID: tenantId, Source: source };
}

/** @deprecated Use {@link AttachTenantContext}. */
export function attachTenantContext(
  user: UserInfo,
  tenantId: string,
  source: TenantContext['Source']
): void {
  return AttachTenantContext(user, tenantId, source);
}

/**
 * Determines whether a given entity name should have tenant filtering applied.
 */
function isEntityScoped(entityName: string, schema: string | undefined, config: MultiTenancyConfig): boolean {
  if (config.autoExcludeCoreEntities && schema === '__mj') return false;

  const normalizedName = entityName.trim().toLowerCase();
  const normalizedScoped = config.scopedEntities.map(e => e.trim().toLowerCase());

  if (config.scopingStrategy === 'allowlist') {
    // Only entities explicitly listed are scoped
    return normalizedScoped.includes(normalizedName);
  }

  // Denylist: all entities are scoped EXCEPT those listed
  return !normalizedScoped.includes(normalizedName);
}

/** Scoped writes need the stored tenant even when change tracking is disabled. */
export function IsTenantWriteScoped(entityInfo: EntityInfo, config: MultiTenancyConfig | undefined = CurrentTenantWritePolicy()): boolean {
  return !!config?.enabled && config.writeProtection !== 'off' && isEntityScoped(entityInfo.Name, entityInfo.SchemaName, config);
}

/**
 * Checks if a user has an admin role that bypasses tenant filtering.
 */
function isAdminUser(user: UserInfo, adminRoles: string[]): boolean {
  if (!user.UserRoles || user.UserRoles.length === 0) return false;
  const normalizedAdmin = adminRoles.map(r => r.trim().toLowerCase());
  return user.UserRoles.some(
    ur => normalizedAdmin.includes(ur.Role?.trim().toLowerCase() ?? '')
  );
}

/** Dialects to read an ExtraFilter with when the active provider's dialect cannot be resolved. */
const ALL_FILTER_DIALECTS: SQLParserDialect[] = [new SQLServerDialect(), new PostgreSQLDialect()];

/**
 * Throws unless the caller's ExtraFilter stays inside the parentheses the tenant predicate is
 * ANDed after. A filter such as `1=1) OR (1=1` would close them early and leave the tenant
 * predicate on one side of an OR the caller controls.
 */
function assertExtraFilterBalanced(extraFilter: string, provider: IMetadataProvider): void {
  const dialects = provider instanceof DatabaseProviderBase ? [provider.Dialect] : ALL_FILTER_DIALECTS;
  for (const dialect of dialects) {
    const check = IsBalancedSQLFragment(extraFilter, dialect);
    if (!check.IsBalanced) {
      throw new Error(`[MultiTenancy] Invalid ExtraFilter: ${check.Reason}`);
    }
  }
}

/**
 * Creates a PreRunViewHook that auto-injects tenant WHERE clauses
 * into RunView queries for scoped entities.
 */
export function CreateTenantPreRunViewHook(config: MultiTenancyConfig): PreRunViewHook {
  return (params, contextUser, requestProvider) => {
    if (!config.enabled) return params;

    const provider = requestProvider ?? Metadata.Provider;
    const hasTenant = HasValidTenantContext(contextUser, config);

    // If the caller has no valid tenant context, check whether the target entity is actually
    // tenant-scoped before refusing. Shared/core unscoped entities (e.g. MJ: AI Models) remain
    // readable for background jobs and non-tenant work.
    if (!hasTenant) {
      if (!provider) {
        throw new Error('[MultiTenancy] A valid tenant context is required.');
      }
      if (params.ViewID || params.ViewName || params.ViewEntity) {
        return RunView.GetEntityNameFromRunViewParams({ ...params, EntityName: undefined }, provider, contextUser)
          .then(name => {
            const entity = name && provider.EntityByName(name);
            if (!entity || (params.EntityName && params.EntityName.trim().toLowerCase() !== entity.Name.toLowerCase())) {
              throw new Error('[MultiTenancy] A valid tenant context is required.');
            }
            if (!isEntityScoped(entity.Name, entity.SchemaName, config)) {
              return params;
            }
            throw new Error('[MultiTenancy] A valid tenant context is required.');
          });
      }
      if (params.EntityName) {
        const entityInfo = provider.EntityByName(params.EntityName);
        if (entityInfo && !isEntityScoped(entityInfo.Name, entityInfo.SchemaName, config)) {
          return params;
        }
      }
      throw new Error('[MultiTenancy] A valid tenant context is required.');
    }

    if (!contextUser?.TenantContext) return params; // System service account

    // Admin users bypass tenant filtering
    if (isAdminUser(contextUser, config.adminRoles)) return params;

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

    // Determine which column holds the tenant ID. The column is operator config, not
    // user input — but it is interpolated into an identifier position, so it must
    // resolve to a real, non-virtual field on the entity (rejecting typos AND ruling
    // out identifier injection through a compromised config), and it is quoted through
    // the platform-appropriate helper rather than hardcoded T-SQL brackets, which are
    // invalid on PostgreSQL.
    const tenantColumn = config.entityColumnMappings[entityInfo?.Name ?? entityName] ?? config.defaultTenantColumn;
    const field = entityInfo?.Fields.find(
      f => !f.IsVirtual && f.Name.trim().toLowerCase() === tenantColumn.trim().toLowerCase()
    );
    if (!field) {
      throw new Error(
        `Multi-tenancy misconfiguration: tenant column '${tenantColumn}' does not resolve to a stored field on entity '${entityName}'`
      );
    }

    // Escape the value at construction even though the boundary validated it —
    // defense in depth for future callers that attach TenantContext from sources
    // other than the validated header path.
    const safeTenantId = EscapeSQLString(tenantID);
    const tenantFilter = `${QuoteFilterIdentifier(field.Name, provider)} = '${safeTenantId}'`;

    // Inject the tenant filter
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
 * Quotes an identifier for use in a tenant predicate via the active provider's
 * QuoteIdentifier (DatabaseProviderBase always exposes one server-side, yielding [x]
 * on SQL Server and "x" on PostgreSQL). Throws — never falls back to hardcoded T-SQL
 * bracket quoting — when no provider is available: a silent fallback would emit
 * invalid SQL on PostgreSQL, and "fails to build a query" is a worse failure mode to
 * debug than "refused to build one." A tenant filter must fail closed, loudly, at the
 * point where it can no longer guarantee platform-correct SQL. Exported for tests.
 */
export function QuoteFilterIdentifier(name: string, requestProvider?: IMetadataProvider): string {
  const provider = requestProvider ?? Metadata.Provider; // global-provider-ok: preserve single-argument callers without a request provider.
  if (!provider || !('QuoteIdentifier' in provider) || typeof provider.QuoteIdentifier !== 'function') {
    throw new Error(
      `[MultiTenancy] Cannot quote identifier '${name}': no database provider available to quote it — refusing to fall back to hardcoded bracket syntax, which is invalid on PostgreSQL.`
    );
  }
  return provider.QuoteIdentifier(name);
}

function matchesTenant(value: string | number | null | undefined, tenant: string): boolean {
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

/** All write modes require a valid request context for tenant-scoped entities, even when field validation is off. */
function validateTenantWrite(config: MultiTenancyConfig, entity: BaseEntity, contextUser: UserInfo | undefined,
    provider: IMetadataProvider | undefined, operation: 'Save' | 'Delete'): boolean | string {
    if (!config.enabled) return true;
    if (operation === 'Delete' && contextUser && WellKnownUserSource.Instance.IsSystemUser(contextUser)) return true;

    const name = entity.EntityInfo?.Name;
    const info = provider && name ? provider.EntityByName(name) : entity.EntityInfo;
    const entityName = info?.Name;
    // Unscoped/shared entities (e.g. auto-excluded __mj core entities or non-scoped shared entities)
    // do not belong to a tenant, so work without a tenant context may still save or delete them.
    if (info && entityName && !isEntityScoped(entityName, info.SchemaName, config)) {
        return true;
    }

    if (!HasValidTenantContext(contextUser, config)) {
      return `${operation} rejected: a valid tenant context is required.`;
    }
    const tenant = contextUser?.TenantContext;
    if (!tenant || config.writeProtection === 'off' || isAdminUser(contextUser, config.adminRoles)) return true;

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
