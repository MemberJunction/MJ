/**
 * Multi-tenant data separation framework.
 *
 * Provides factory functions that create Express middleware and provider hooks
 * based on the `multiTenancy` section of mj.config.cjs. All functions return
 * standard hook/middleware types from WS2 so they integrate seamlessly with
 * the MJServer extensibility system.
 */

import type { RequestHandler } from 'express';
import type { PreRunQueryHook, PreRunViewHook, PreSaveHook, RunQueryParams } from '@memberjunction/core';
import { DatabaseProviderBase, Metadata, type UserInfo, type TenantContext } from '@memberjunction/core';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';
import { GroupByUUID, IndexByUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import { PostgreSQLDialect, SQLServerDialect, type ParserDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { IsBalancedSQLFragment, MatchCompositionPath, QueryTemplate } from '@memberjunction/sql-parser';
import type { MultiTenancyConfig } from '../config.js';
import type { UserPayload } from '../types.js';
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
  return TENANT_ID_PATTERN.test(tenantId);
}

/** Custom tenant context extractor signature */
export type TenantContextExtractor = (
  user: UserInfo,
  req: Express.Request
) => Promise<{ TenantID: string } | null>;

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
  return (req, res, next) => {
    const userPayload = (req as { userPayload?: UserPayload }).userPayload;
    if (!userPayload?.userRecord) {
      // No authenticated user — skip tenant resolution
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
        // An ABSENT header is the same fail-open case as a malformed one: the tenant
        // hooks treat a user with no TenantContext as unscoped, so a client that simply
        // omits the header would see every tenant's rows. With multi-tenancy enabled and
        // header context configured, every non-admin request must name its tenant.
        // Admin-role users are exempt because the hooks already bypass filtering for them, and
        // so is the system user: the system API key is the server-to-server credential (jobs,
        // callbacks) and belongs to no tenant.
        if (userPayload.isSystemUser || isAdminUser(userPayload.userRecord as UserInfo, config.adminRoles)) {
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
      const sessionUser = CloneUserForSessionContext(userPayload.userRecord as UserInfo);
      AttachTenantContext(sessionUser, tenantId, 'header');
      userPayload.userRecord = sessionUser;
      // The auth middleware also exposed the user as req['mjUser'], which the REST routes read
      // directly. Point it at the stamped copy too, or REST would run with no tenant context.
      const reqRecord = req as unknown as Record<string, unknown>;
      if (reqRecord['mjUser'] !== undefined) {
        reqRecord['mjUser'] = sessionUser;
      }
    }
    next();
  };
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
function isEntityScoped(entityName: string, config: MultiTenancyConfig): boolean {
  // Auto-exclude core MJ entities (entities in the __mj schema)
  if (config.autoExcludeCoreEntities) {
    const md = new Metadata(); // global-provider-ok: read-only schema check. Hooks (PreRunViewHook/PreSaveHook) don't carry per-request provider; reading the constant `__mj` schema flag is identical across every provider's catalog.
    const entity = md.Entities.find(
      e => e.Name.trim().toLowerCase() === entityName.trim().toLowerCase()
    );
    if (entity && entity.SchemaName === '__mj') {
      return false;
    }
  }

  const normalizedName = entityName.trim().toLowerCase();
  const normalizedScoped = config.scopedEntities.map(e => e.trim().toLowerCase());

  if (config.scopingStrategy === 'allowlist') {
    // Only entities explicitly listed are scoped
    return normalizedScoped.includes(normalizedName);
  }

  // Denylist: all entities are scoped EXCEPT those listed
  return !normalizedScoped.includes(normalizedName);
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
function assertExtraFilterBalanced(extraFilter: string): void {
  const provider = Metadata.Provider; // global-provider-ok: same rationale as isEntityScoped above — hooks carry no per-request provider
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
  return (params, contextUser) => {
    // No tenant context → no filtering
    if (!contextUser?.TenantContext) return params;

    // Admin users bypass tenant filtering
    if (isAdminUser(contextUser, config.adminRoles)) return params;

    // Resolve entity name from params
    const entityName = params.EntityName;
    if (!entityName) return params; // Can't filter without knowing the entity

    // Check if this entity should be scoped
    if (!isEntityScoped(entityName, config)) return params;

    // Determine which column holds the tenant ID. The column is operator config, not
    // user input — but it is interpolated into an identifier position, so it must
    // resolve to a real, non-virtual field on the entity (rejecting typos AND ruling
    // out identifier injection through a compromised config), and it is quoted through
    // the platform-appropriate helper rather than hardcoded T-SQL brackets, which are
    // invalid on PostgreSQL.
    const tenantColumn = config.entityColumnMappings[entityName] ?? config.defaultTenantColumn;
    const md = new Metadata(); // global-provider-ok: same rationale as isEntityScoped above — hooks carry no per-request provider
    const entityInfo = md.EntityByName(entityName);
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
    const safeTenantId = contextUser.TenantContext.TenantID.replace(/'/g, "''");
    const tenantFilter = `${QuoteFilterIdentifier(field.Name)} = '${safeTenantId}'`;

    // Inject the tenant filter
    if (params.ExtraFilter && typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0) {
      assertExtraFilterBalanced(params.ExtraFilter);
      params.ExtraFilter = `(${params.ExtraFilter}) AND (${tenantFilter})`;
    } else {
      params.ExtraFilter = tenantFilter;
    }

    return params;
  };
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
export function QuoteFilterIdentifier(name: string): string {
  const provider = Metadata.Provider as unknown as { QuoteIdentifier?: (id: string) => string }; // global-provider-ok: hook-level code, single server provider
  if (!provider || typeof provider.QuoteIdentifier !== 'function') {
    throw new Error(
      `[MultiTenancy] Cannot quote identifier '${name}': no database provider available to quote it — refusing to fall back to hardcoded bracket syntax, which is invalid on PostgreSQL.`
    );
  }
  return provider.QuoteIdentifier(name);
}

/**
 * Creates a PreSaveHook that validates the tenant column on writes.
 *
 * In 'strict' mode, rejects saves where the tenant column value doesn't
 * match the user's TenantContext. In 'log' mode, warns but allows. In
 * 'off' mode, this hook is a no-op.
 */
export function CreateTenantPreSaveHook(config: MultiTenancyConfig): PreSaveHook {
  return (entity, contextUser) => {
    // No validation needed if write protection is off
    if (config.writeProtection === 'off') return true;

    // No tenant context → no validation
    if (!contextUser?.TenantContext) return true;

    // Admin users bypass write validation
    if (isAdminUser(contextUser, config.adminRoles)) return true;

    // Check if this entity should be scoped
    const entityName = entity.EntityInfo?.Name;
    if (!entityName) return true;
    if (!isEntityScoped(entityName, config)) return true;

    // Determine which column holds the tenant ID
    const tenantColumn = config.entityColumnMappings[entityName] ?? config.defaultTenantColumn;

    // Get the value of the tenant column from the entity
    const tenantFieldValue = entity.Get(tenantColumn);

    // For new records without the tenant column set, auto-assign the tenant ID
    if (!entity.IsSaved && (tenantFieldValue === null || tenantFieldValue === undefined)) {
      entity.Set(tenantColumn, contextUser.TenantContext.TenantID);
      return true;
    }

    // Validate the tenant column matches
    if (tenantFieldValue && String(tenantFieldValue) !== contextUser.TenantContext.TenantID) {
      const message = `Save rejected: ${entityName} record belongs to tenant '${tenantFieldValue}' but user is in tenant '${contextUser.TenantContext.TenantID}'`;
      if (config.writeProtection === 'strict') {
        return message; // Reject with error message
      }
      // 'log' mode — warn but allow
      console.warn(`[MultiTenancy] ${message}`);
    }

    return true;
  };
}

/** @deprecated Use {@link CreateTenantPreSaveHook}. */
export function createTenantPreSaveHook(config: MultiTenancyConfig): PreSaveHook {
  return CreateTenantPreSaveHook(config);
}

function resolveSavedQueryForMultiTenancy(params: RunQueryParams): MJQueryEntityExtended | undefined {
  return QueryEngine.Instance?.ResolveQuery(params);
}

function querySecurityModeOf(query: MJQueryEntityExtended): 'Invoker' | 'Definer' {
  return query.SecurityMode === 'Definer' ? 'Definer' : 'Invoker';
}

const MT_DEFAULT_SQL_DIALECT = new SQLServerDialect();
const MT_POSTGRES_DIALECT = new PostgreSQLDialect();

interface TenantCompositionIndexes {
  readonly allQueries: ReadonlyArray<MJQueryEntityExtended>;
  readonly depsByQueryID: UUIDMap<Array<{ QueryID: string; DependsOnQueryID: string }>>;
  readonly querySQLsByQueryID: UUIDMap<Array<{ QueryID: string; SQL: string | null; SQLDialectID?: string | null }>>;
  readonly dialectsByID: UUIDMap<{ ID: string; PlatformKey?: string | null }>;
  readonly queriesByID: UUIDMap<MJQueryEntityExtended>;
}

function buildTenantCompositionIndexes(): TenantCompositionIndexes {
  const engine = QueryEngine.Instance;
  const allQueries = engine.Queries ?? [];
  return {
    allQueries,
    depsByQueryID: GroupByUUID(engine.Dependencies ?? [], d => d.QueryID),
    querySQLsByQueryID: GroupByUUID(engine.QuerySQLs ?? [], s => s.QueryID),
    dialectsByID: IndexByUUID(engine.SQLDialects ?? []),
    queriesByID: IndexByUUID(allQueries),
  };
}

function collectDirectComposedDependencies(
  current: MJQueryEntityExtended,
  indexes: TenantCompositionIndexes,
  visited: UUIDSet,
  strictDefiner: boolean
): MJQueryEntityExtended[] {
  const nextDeps: MJQueryEntityExtended[] = [];

  for (const dep of indexes.depsByQueryID.Get(current.ID) ?? []) {
    if (!dep.DependsOnQueryID || visited.Has(dep.DependsOnQueryID)) continue;
    const depQuery = indexes.queriesByID.Get(dep.DependsOnQueryID);
    if (!depQuery) {
      if (strictDefiner) {
        throw new Error(
          `[MultiTenancy] SecurityMode = 'Definer' query '${current.Name}' references unresolved dependency '${dep.DependsOnQueryID}' and cannot execute in a tenant-scoped session.`
        );
      }
      continue;
    }
    nextDeps.push(depQuery);
  }

  const sqlEntries: Array<{ sql: string; dialect: ParserDialect }> = [];
  if (current.SQL) {
    const baseDialectPlatform = current.SQLDialectID
      ? indexes.dialectsByID.Get(current.SQLDialectID)?.PlatformKey?.toLowerCase()
      : undefined;
    sqlEntries.push({
      sql: current.SQL,
      dialect: baseDialectPlatform === 'postgresql' ? MT_POSTGRES_DIALECT : MT_DEFAULT_SQL_DIALECT,
    });
  }
  for (const qSql of indexes.querySQLsByQueryID.Get(current.ID) ?? []) {
    if (qSql.SQL) {
      const variantPlatform = qSql.SQLDialectID
        ? indexes.dialectsByID.Get(qSql.SQLDialectID)?.PlatformKey?.toLowerCase()
        : undefined;
      sqlEntries.push({
        sql: qSql.SQL,
        dialect: variantPlatform === 'postgresql' ? MT_POSTGRES_DIALECT : MT_DEFAULT_SQL_DIALECT,
      });
    }
  }

  for (const { sql, dialect } of sqlEntries) {
    if (!sql.includes('{{')) continue;
    const compAnalysis = QueryTemplate.Parse(sql, dialect).CompositionReferences();
    if (!compAnalysis.Complete) {
      if (strictDefiner) {
        throw new Error(
          `[MultiTenancy] SecurityMode = 'Definer' query '${current.Name}' contains an unparsed template or composition tag and cannot execute in a tenant-scoped session.`
        );
      }
      continue;
    }
    for (const ref of compAnalysis.Value) {
      const match = MatchCompositionPath(ref.CategoryPath, ref.Name, indexes.allQueries);
      if (match.Kind !== 'Exact' && match.Kind !== 'PartialPath') {
        if (strictDefiner) {
          throw new Error(
            `[MultiTenancy] SecurityMode = 'Definer' query '${current.Name}' composes unresolved or ambiguous query '${ref.FullPath}' and cannot execute in a tenant-scoped session.`
          );
        }
        continue;
      }
      nextDeps.push(match.Target);
    }
  }

  return nextDeps;
}

/**
 * Validates that a `SecurityMode = 'Definer'` query AND every transitively composed dependency
 * (from both `QueryEngine.Dependencies` metadata and SQL `{{query:"..."}}` tokens) explicitly
 * enforce tenant scoping via `UsesTemplate = 1` and a required server-set parameter
 * (`IsServerSet = 1`, `IsRequired = 1`) matching `tenantKeyLower`.
 *
 * Returns the exact declared parameter names (preserving each query's original casing) so
 * `ServerParameters` is populated under every exact casing expected by case-sensitive lookups
 * in `QueryParameterProcessor` and `CompositionRender`.
 */
function validateDefinerTenantScopingGraph(
  rootQuery: MJQueryEntityExtended,
  tenantKey: string,
  tenantKeyLower: string
): Set<string> {
  const engine = QueryEngine.Instance;
  const indexes = buildTenantCompositionIndexes();
  const visited = new UUIDSet([rootQuery.ID]);
  const queue: MJQueryEntityExtended[] = [rootQuery];
  const matchedParamNames = new Set<string>([tenantKey]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const engineParams = engine?.GetQueryParameters(current.ID) ?? [];
    const queryParams = engineParams.length > 0 ? engineParams : (current.QueryParameters ?? []);
    const matchingRequiredServerParams = queryParams.filter(
      p => p.Name.trim().toLowerCase() === tenantKeyLower && p.IsServerSet === true && p.IsRequired === true
    );
    if (!current.UsesTemplate || matchingRequiredServerParams.length === 0) {
      throw new Error(
        `[MultiTenancy] SecurityMode = 'Definer' query '${current.Name}' cannot execute in a tenant-scoped session without UsesTemplate = 1 and a required server-set '${tenantKey}' parameter (IsServerSet = 1, IsRequired = 1).`
      );
    }
    for (const p of queryParams) {
      if (p.Name.trim().toLowerCase() === tenantKeyLower) {
        matchedParamNames.add(p.Name);
      }
    }

    const nextDeps = collectDirectComposedDependencies(current, indexes, visited, true);
    for (const depQuery of nextDeps) {
      if (visited.Has(depQuery.ID)) continue;
      visited.Add(depQuery.ID);
      if (querySecurityModeOf(depQuery) !== 'Definer') {
        throw new Error(
          `[MultiTenancy] SecurityMode = 'Definer' query '${current.Name}' cannot compose non-Definer query '${depQuery.Name}' in a tenant-scoped session.`
        );
      }
      queue.push(depQuery);
    }
  }

  return matchedParamNames;
}

/**
 * Walks an Invoker query and all transitively composed dependencies (metadata + SQL composition
 * tokens) to collect the exact declared casing of every parameter matching `tenantKeyLower`
 * (whether `IsServerSet` or ordinary, required or optional). Stripping the caller's parameter
 * case-insensitively and stamping every declared casing into `ServerParameters` ensures
 * case-sensitive `QueryParameterProcessor` lookups always receive the authoritative tenant ID
 * rather than throwing a missing-parameter error or dropping an optional tenant filter.
 */
function collectInvokerTenantParamNames(
  rootQuery: MJQueryEntityExtended,
  tenantKey: string,
  tenantKeyLower: string
): Set<string> {
  const engine = QueryEngine.Instance;
  const indexes = buildTenantCompositionIndexes();
  const visited = new UUIDSet([rootQuery.ID]);
  const queue: MJQueryEntityExtended[] = [rootQuery];
  const matchedParamNames = new Set<string>([tenantKey]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const engineParams = engine?.GetQueryParameters(current.ID) ?? [];
    const queryParams = engineParams.length > 0 ? engineParams : (current.QueryParameters ?? []);
    for (const p of queryParams) {
      if (p.Name.trim().toLowerCase() === tenantKeyLower) {
        matchedParamNames.add(p.Name);
      }
    }

    const nextDeps = collectDirectComposedDependencies(current, indexes, visited, false);
    for (const depQuery of nextDeps) {
      if (visited.Has(depQuery.ID)) continue;
      visited.Add(depQuery.ID);
      queue.push(depQuery);
    }
  }

  return matchedParamNames;
}

/**
 * Creates a PreRunQueryHook that enforces tenant isolation on queries for non-admin
 * tenant-scoped sessions:
 * - Refuses ad-hoc SQL (`params.SQL`) because arbitrary SQL cannot be automatically tenant-scoped.
 * - For `SecurityMode = 'Definer'` queries (which execute as `SystemUser`, bypassing native DB
 *   tenant RLS), refuses execution unless the query AND every transitively composed dependency
 *   has `UsesTemplate = 1` AND declares a required server-set parameter (`IsServerSet = 1`,
 *   `IsRequired = 1`) matching `config.defaultTenantColumn`, preventing unscoped Definer queries
 *   or composed helpers from returning cross-tenant data.
 * - Strips any caller-supplied parameter matching `config.defaultTenantColumn` (case-insensitively)
 *   and stamps the verified `contextUser.TenantContext.TenantID` into `params.ServerParameters`
 *   under both `config.defaultTenantColumn` and every query's (and composed dependency's) exact
 *   declared parameter casing — whether `IsServerSet` or ordinary, required or optional — so
 *   case-sensitive template/composition lookups always receive the authoritative tenant ID.
 */
export function CreateTenantPreRunQueryHook(config: MultiTenancyConfig): PreRunQueryHook {
  return (params, contextUser) => {
    if (!contextUser?.TenantContext) return params;

    const isAdmin = isAdminUser(contextUser, config.adminRoles);
    const targetQuery = resolveSavedQueryForMultiTenancy(params);
    const isDefiner = targetQuery != null && querySecurityModeOf(targetQuery) === 'Definer';

    // Admin users remain unrestricted on ad-hoc SQL and Invoker queries, but when carrying an
    // active TenantContext on a Definer query they still receive stamped ServerParameters so
    // non-Owner admins stay scoped to their active tenant and satisfy GenericDatabaseProvider's
    // fail-closed Definer tenant-scoping precondition.
    if (isAdmin && !isDefiner) return params;

    if (!isAdmin && params.SQL) {
      throw new Error('[MultiTenancy] Ad-hoc SQL queries are not permitted for tenant-scoped sessions.');
    }

    const tenantKey = config.defaultTenantColumn;
    const tenantKeyLower = tenantKey.trim().toLowerCase();

    let serverParamKeys = new Set<string>([tenantKey]);
    if (targetQuery) {
      if (isDefiner) {
        serverParamKeys = validateDefinerTenantScopingGraph(targetQuery, tenantKey, tenantKeyLower);
      } else {
        serverParamKeys = collectInvokerTenantParamNames(targetQuery, tenantKey, tenantKeyLower);
      }
    }

    let cleanedParams = params.Parameters;
    if (cleanedParams) {
      const filtered: Record<string, string> = {};
      for (const [key, value] of Object.entries(cleanedParams)) {
        if (key.trim().toLowerCase() !== tenantKeyLower) {
          filtered[key] = value;
        }
      }
      cleanedParams = filtered;
    }

    const stampedServerParameters: Record<string, unknown> = {};
    if (params.ServerParameters) {
      for (const [key, value] of Object.entries(params.ServerParameters)) {
        if (key.trim().toLowerCase() !== tenantKeyLower) {
          stampedServerParameters[key] = value;
        }
      }
    }
    for (const key of serverParamKeys) {
      stampedServerParameters[key] = contextUser.TenantContext.TenantID;
    }

    return {
      ...params,
      ...(cleanedParams !== undefined ? { Parameters: cleanedParams } : {}),
      ServerParameters: stampedServerParameters,
    };
  };
}
