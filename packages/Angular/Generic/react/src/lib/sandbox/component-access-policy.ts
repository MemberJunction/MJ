/**
 * @fileoverview Fail-closed runtime access policy enforcing `ComponentDataRequirements`
 * for sandboxed interactive components across entity CRUD, stored queries, and
 * `utilities.ops` remote operations (P11).
 * @module @memberjunction/ng-react/sandbox
 */

import {
  ComponentDataRequirements,
  ComponentEntityDataRequirement,
  ComponentEntitySimplePermission,
  ComponentOperationDataRequirement,
  ComponentQueryDataRequirement,
  ComponentViewDataRequirement,
  IsNonEmptyString,
  IsOperationAllowed,
  IsValidOperationKey,
  IsValidViewIdentifier,
  IsViewAllowed,
  ResolveAllowedOperations,
  ResolveAllowedViews,
} from '@memberjunction/interactive-component-types';

/**
 * Duration of the rolling rate-limit window used when `maxCallsPerMinute`
 * is configured on a {@link ComponentOperationDataRequirement}.
 */
export const OPERATION_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding window matching ComponentOperationDataRequirement.maxCallsPerMinute

/**
 * Machine-readable policy denial reason codes.
 */
export type AccessPolicyDenialCode =
  | 'POLICY_UNDECLARED_REQUIREMENTS'
  | 'ENTITY_INVALID_NAME'
  | 'ENTITY_NOT_DECLARED'
  | 'ENTITY_PERMISSION_DENIED'
  | 'QUERY_INVALID_NAME'
  | 'QUERY_NOT_DECLARED'
  | 'QUERY_EXECUTE_DENIED'
  | 'OPERATION_INVALID_KEY'
  | 'OPERATION_NOT_ALLOWED'
  | 'OPERATION_RATE_LIMIT_EXCEEDED'
  | 'VIEW_INVALID_SELECTOR'
  | 'VIEW_NOT_DECLARED'
  | 'VIEW_EXECUTE_DENIED';

/**
 * Target resource category evaluated by {@link ComponentAccessPolicy}.
 */
export type AccessPolicyResourceType = 'entity' | 'query' | 'operation' | 'view';

/**
 * Structured outcome returned by {@link ComponentAccessPolicy} check methods.
 */
export interface AccessPolicyDecision {
  Allowed: boolean;
  ResourceType: AccessPolicyResourceType;
  ResourceName: string;
  Permission?: ComponentEntitySimplePermission;
  Code?: AccessPolicyDenialCode;
  Reason?: string;
}

/**
 * Error thrown by `Assert*` methods on {@link ComponentAccessPolicy} when access is denied.
 */
export class ComponentAccessPolicyError extends Error {
  public readonly Code: AccessPolicyDenialCode;
  public readonly ResourceType: AccessPolicyResourceType;
  public readonly ResourceName: string;

  constructor(code: AccessPolicyDenialCode, resourceType: AccessPolicyResourceType, resourceName: string, message: string) {
    super(message);
    this.name = 'ComponentAccessPolicyError';
    this.Code = code;
    this.ResourceType = resourceType;
    this.ResourceName = resourceName;
  }
}

interface NormalizedEntityEntry {
  OriginalName: string;
  Permissions: ReadonlySet<ComponentEntitySimplePermission>;
  AllowedFields: ReadonlySet<string>;
}

interface NormalizedQueryEntry {
  OriginalName: string;
  NormalizedCategoryPath?: string;
  NormalizedQueryId?: string;
  AllowExecute: boolean;
}

function normalizeIdentifier(value: string): string {
  return value.trim().toLowerCase();
}

function hasWildcardToken(value: string): boolean {
  return value.includes('*') || value.includes('?');
}

function collectEntityFields(entry: ComponentEntityDataRequirement): ReadonlySet<string> {
  const fields = new Set<string>();
  const addList = (items?: readonly string[]): void => {
    if (!Array.isArray(items)) {
      return;
    }
    for (const item of items) {
      if (IsNonEmptyString(item)) {
        fields.add(normalizeIdentifier(item));
      }
    }
  };
  addList(entry.displayFields);
  addList(entry.filterFields);
  addList(entry.sortFields);
  if (Array.isArray(entry.fieldMetadata)) {
    for (const meta of entry.fieldMetadata) {
      if (meta && IsNonEmptyString(meta.Name)) {
        fields.add(normalizeIdentifier(meta.Name));
      }
    }
  }
  return fields;
}

/**
 * Fail-closed runtime policy derived from a component's declared {@link ComponentDataRequirements}.
 *
 * Security model:
 * - Default-deny: missing/null/empty `ComponentDataRequirements` denies ALL entity, query, and operation access.
 * - Immutable snapshot: allowlist indexes are copied at construction time so later spec mutation cannot widen access.
 * - Exact operation allowlisting (P11): `utilities.ops` rejects wildcards and requires explicit membership in `operations`.
 */
export class ComponentAccessPolicy {
  private readonly hasRequirements: boolean;
  private readonly entityMap = new Map<string, NormalizedEntityEntry>();
  private readonly queriesByName = new Map<string, NormalizedQueryEntry[]>();
  private readonly operationsByKey = new Map<string, ComponentOperationDataRequirement>();
  private readonly requirementsSnapshot: ComponentDataRequirements | null;
  private readonly operationCallTimestamps = new Map<string, number[]>();

  constructor(requirements?: ComponentDataRequirements | null) {
    if (!requirements) {
      this.hasRequirements = false;
      this.requirementsSnapshot = null;
      return;
    }

    this.hasRequirements = true;
    const allowedOperations = ResolveAllowedOperations(requirements);
    const allowedViews = ResolveAllowedViews(requirements);
    const clonedEntities = Array.isArray(requirements.entities)
      ? requirements.entities.map((entry) => ({
          ...entry,
          displayFields: [...(entry.displayFields ?? [])],
          filterFields: entry.filterFields ? [...entry.filterFields] : undefined,
          sortFields: entry.sortFields ? [...entry.sortFields] : undefined,
          fieldMetadata: [...(entry.fieldMetadata ?? [])],
          permissionLevelNeeded: [...(entry.permissionLevelNeeded ?? [])],
        }))
      : [];
    const clonedQueries = Array.isArray(requirements.queries)
      ? requirements.queries.map((entry) => ({
          ...entry,
          fields: [...(entry.fields ?? [])],
          entityNames: [...(entry.entityNames ?? [])],
        }))
      : [];

    this.requirementsSnapshot = {
      mode: requirements.mode,
      entities: clonedEntities,
      queries: clonedQueries,
      operations: allowedOperations.map((op) => ({ ...op })),
      views: allowedViews.map((v) => ({ ...v })),
      description: requirements.description,
    };

    this.indexEntities(clonedEntities);
    this.indexQueries(clonedQueries);
    this.indexOperations(allowedOperations);
  }

  /**
   * Evaluates whether an entity operation (`read`, `create`, `update`, `delete`) is permitted.
   */
  public CheckEntityAccess(entityName: string | null | undefined, permission: ComponentEntitySimplePermission = 'read'): AccessPolicyDecision {
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'entity',
        entityName ?? '',
        `Entity "${entityName ?? ''}" denied: component declares no dataRequirements.`,
        permission,
      );
    }
    if (!IsNonEmptyString(entityName) || hasWildcardToken(entityName)) {
      return this.deny('ENTITY_INVALID_NAME', 'entity', entityName ?? '', 'Entity access denied: EntityName must be a non-empty exact identifier.', permission);
    }

    const key = normalizeIdentifier(entityName);
    const declared = this.entityMap.get(key);
    if (!declared) {
      return this.deny(
        'ENTITY_NOT_DECLARED',
        'entity',
        entityName.trim(),
        `Entity "${entityName.trim()}" is not declared in component dataRequirements.entities.`,
        permission,
      );
    }

    if (!declared.Permissions.has(permission)) {
      return this.deny(
        'ENTITY_PERMISSION_DENIED',
        'entity',
        declared.OriginalName,
        `Entity "${declared.OriginalName}" does not grant "${permission}" permission in dataRequirements.`,
        permission,
      );
    }

    return {
      Allowed: true,
      ResourceType: 'entity',
      ResourceName: declared.OriginalName,
      Permission: permission,
    };
  }

  /**
   * Asserts entity access, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertEntityAccess(entityName: string | null | undefined, permission: ComponentEntitySimplePermission = 'read'): void {
    const decision = this.CheckEntityAccess(entityName, permission);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'ENTITY_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'Entity access denied.',
      );
    }
  }

  /**
   * Evaluates whether executing a stored query by `queryName` (and optional `categoryPath` or `queryId`) is permitted.
   */
  public CheckQueryAccess(
    queryName: string | null | undefined,
    categoryPath?: string | null,
    options?: { queryId?: string | null; requireExecute?: boolean },
  ): AccessPolicyDecision {
    const queryId = options?.queryId ?? undefined;
    const requireExecute = options?.requireExecute ?? false;
    const displayLabel = queryName?.trim() || queryId?.trim() || '';
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'query',
        displayLabel,
        `Query "${displayLabel}" denied: component declares no dataRequirements.`,
      );
    }

    if (queryId !== undefined && (!IsNonEmptyString(queryId) || hasWildcardToken(queryId))) {
      return this.deny('QUERY_INVALID_NAME', 'query', queryId, 'Query access denied: QueryID must be a non-empty exact identifier.');
    }

    if (queryName !== undefined && queryName !== null && (!IsNonEmptyString(queryName) || hasWildcardToken(queryName))) {
      return this.deny('QUERY_INVALID_NAME', 'query', queryName, 'Query access denied: QueryName must be a non-empty exact identifier.');
    }

    if (!IsNonEmptyString(queryName) && !IsNonEmptyString(queryId)) {
      return this.deny('QUERY_INVALID_NAME', 'query', '', 'Query access denied: QueryName or QueryID must be provided.');
    }

    let match: NormalizedQueryEntry | undefined;
    if (IsNonEmptyString(queryName)) {
      const key = normalizeIdentifier(queryName);
      const matches = this.queriesByName.get(key);
      if (matches && matches.length > 0) {
        if (IsNonEmptyString(categoryPath)) {
          const wantedCat = normalizeIdentifier(categoryPath);
          match = matches.find((entry) => entry.NormalizedCategoryPath === undefined || entry.NormalizedCategoryPath === wantedCat);
        } else {
          match = matches[0];
        }
      }
    }

    if (!match && IsNonEmptyString(queryId)) {
      const wantedId = normalizeIdentifier(queryId);
      for (const entries of this.queriesByName.values()) {
        const byId = entries.find((entry) => entry.NormalizedQueryId === wantedId);
        if (byId) {
          match = byId;
          break;
        }
      }
    }

    if (!match) {
      return this.deny('QUERY_NOT_DECLARED', 'query', displayLabel, `Query "${displayLabel}" is not declared in component dataRequirements.queries.`);
    }

    if (requireExecute && !match.AllowExecute) {
      return this.deny(
        'QUERY_EXECUTE_DENIED',
        'query',
        match.OriginalName,
        `Execution denied for query "${match.OriginalName}": allowlist entry sets allowExecute: false.`,
      );
    }

    return {
      Allowed: true,
      ResourceType: 'query',
      ResourceName: match.OriginalName,
    };
  }

  /**
   * Asserts stored query access, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertQueryAccess(
    queryName: string | null | undefined,
    categoryPath?: string | null,
    options?: { queryId?: string | null; requireExecute?: boolean },
  ): void {
    const decision = this.CheckQueryAccess(queryName, categoryPath, options);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'QUERY_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'Query access denied.',
      );
    }
  }

  /**
   * Evaluates whether listing/searching declared queries is permitted.
   */
  public CheckQueryListAccess(): AccessPolicyDecision {
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'query',
        '',
        'Query listing denied: component declares no dataRequirements.',
      );
    }
    if (this.queriesByName.size === 0) {
      return this.deny(
        'QUERY_NOT_DECLARED',
        'query',
        '',
        'Query listing denied: component declares no dataRequirements.queries.',
      );
    }
    return {
      Allowed: true,
      ResourceType: 'query',
      ResourceName: '*',
    };
  }

  /**
   * Asserts listing/searching queries is permitted, throwing on denial.
   */
  public AssertQueryListAccess(): void {
    const decision = this.CheckQueryListAccess();
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'QUERY_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'Query listing denied.',
      );
    }
  }

  /**
   * Evaluates whether a `utilities.ops` remote operation key is explicitly permitted (P11).
   * Enforces exact-key allowlist matching and optional per-minute rate limits without mutating counters.
   */
  public CheckOperationAccess(operationKey: string | null | undefined, nowMs: number = Date.now()): AccessPolicyDecision {
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'operation',
        operationKey ?? '',
        `Operation "${operationKey ?? ''}" denied: component declares no dataRequirements.`,
      );
    }
    if (!IsNonEmptyString(operationKey) || !IsValidOperationKey(operationKey)) {
      return this.deny(
        'OPERATION_INVALID_KEY',
        'operation',
        operationKey ?? '',
        `Operation "${operationKey ?? ''}" denied: operationKey must be a valid non-wildcard key.`,
      );
    }

    if (!IsOperationAllowed(this.requirementsSnapshot, operationKey)) {
      return this.deny(
        'OPERATION_NOT_ALLOWED',
        'operation',
        operationKey,
        `Operation "${operationKey}" is not declared in component dataRequirements.operations.`,
      );
    }

    const req = this.operationsByKey.get(operationKey);
    if (req?.maxCallsPerMinute !== undefined && this.isRateLimitExceeded(operationKey, req.maxCallsPerMinute, nowMs)) {
      return this.deny(
        'OPERATION_RATE_LIMIT_EXCEEDED',
        'operation',
        operationKey,
        `Operation "${operationKey}" exceeded maxCallsPerMinute (${req.maxCallsPerMinute}).`,
      );
    }

    return {
      Allowed: true,
      ResourceType: 'operation',
      ResourceName: operationKey,
    };
  }

  /**
   * Asserts `utilities.ops` access and records the invocation timestamp for rate-limited operations.
   */
  public AssertOperationAccess(operationKey: string | null | undefined, nowMs: number = Date.now()): void {
    const decision = this.CheckOperationAccess(operationKey, nowMs);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'OPERATION_NOT_ALLOWED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'Operation access denied.',
      );
    }
    if (typeof operationKey === 'string') {
      const req = this.operationsByKey.get(operationKey);
      if (req?.maxCallsPerMinute !== undefined) {
        this.recordOperationCall(operationKey, nowMs);
      }
    }
  }

  /**
   * Returns the declared {@link ComponentOperationDataRequirement} for an allowed operation key.
   */
  public GetOperationRequirement(operationKey: string): ComponentOperationDataRequirement | undefined {
    return this.operationsByKey.get(operationKey);
  }

  /**
   * Returns all declared entity names preserved in canonical casing.
   */
  public GetAllowedEntityNames(): string[] {
    return Array.from(this.entityMap.values()).map((entry) => entry.OriginalName);
  }

  /**
   * Returns declared lowercase field names for a permitted entity, or an empty set if undeclared.
   */
  public GetDeclaredEntityFields(entityName: string): ReadonlySet<string> {
    if (!IsNonEmptyString(entityName)) {
      return new Set<string>();
    }
    return this.entityMap.get(normalizeIdentifier(entityName))?.AllowedFields ?? new Set<string>();
  }

  /**
   * Returns all declared query names preserved in canonical casing.
   */
  public GetAllowedQueryNames(): string[] {
    const names: string[] = [];
    for (const entries of this.queriesByName.values()) {
      for (const entry of entries) {
        names.push(entry.OriginalName);
      }
    }
    return names;
  }

  /**
   * Returns all explicitly allowlisted `utilities.ops` operation keys.
   */
  public GetAllowedOperationKeys(): string[] {
    return Array.from(this.operationsByKey.keys());
  }

  /**
   * Returns a shallow clone of all explicitly allowlisted `dataRequirements.views` entries.
   */
  public GetAllowedViews(): ComponentViewDataRequirement[] {
    return (this.requirementsSnapshot?.views ?? []).map((v) => ({ ...v }));
  }

  /**
   * Evaluates whether accessing or executing a saved User View is permitted (default-deny).
   */
  public CheckViewAccess(target: {
    viewId?: string | null;
    viewName?: string | null;
    entityName?: string | null;
    requireExecute?: boolean;
  }): AccessPolicyDecision {
    const label = target.viewId ?? target.viewName ?? target.entityName ?? '';
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'view',
        label,
        `View access "${label}" denied: component declares no dataRequirements.`,
      );
    }

    const viewId = target.viewId ?? undefined;
    const viewName = target.viewName ?? undefined;
    const entityName = target.entityName ?? undefined;

    if (
      (viewId !== undefined && !IsValidViewIdentifier(viewId)) ||
      (viewName !== undefined && !IsValidViewIdentifier(viewName)) ||
      (entityName !== undefined && !IsValidViewIdentifier(entityName)) ||
      (viewId === undefined && viewName === undefined && entityName === undefined)
    ) {
      return this.deny(
        'VIEW_INVALID_SELECTOR',
        'view',
        label,
        'View access denied: viewId, viewName, or entityName must be non-empty without wildcards.',
      );
    }

    if (IsViewAllowed(this.requirementsSnapshot, { viewId, viewName, entityName, requireExecute: target.requireExecute })) {
      return {
        Allowed: true,
        ResourceType: 'view',
        ResourceName: label,
      };
    }

    if (
      target.requireExecute &&
      IsViewAllowed(this.requirementsSnapshot, { viewId, viewName, entityName, requireExecute: false })
    ) {
      return this.deny(
        'VIEW_EXECUTE_DENIED',
        'view',
        label,
        `Execution denied for view "${label}": allowlist entry sets allowExecute: false.`,
      );
    }

    return this.deny(
      'VIEW_NOT_DECLARED',
      'view',
      label,
      `View "${label}" is not declared in component dataRequirements.views.`,
    );
  }

  /**
   * Asserts saved User View access, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertViewAccess(target: {
    viewId?: string | null;
    viewName?: string | null;
    entityName?: string | null;
    requireExecute?: boolean;
  }): void {
    const decision = this.CheckViewAccess(target);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'VIEW_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'View access denied.',
      );
    }
  }

  /**
   * Evaluates whether listing accessible views for `entityName` is permitted.
   * Requires declared `dataRequirements.views` to contain at least one entry matching
   * `entityName` (either entity-scoped or view-scoped), while individual returned rows
   * are still filtered through {@link CheckViewAccess}.
   */
  public CheckViewListForEntity(entityName: string | null | undefined): AccessPolicyDecision {
    const label = entityName ?? '';
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'view',
        label,
        `View list "${label}" denied: component declares no dataRequirements.`,
      );
    }
    if (!IsValidViewIdentifier(entityName)) {
      return this.deny(
        'VIEW_INVALID_SELECTOR',
        'view',
        label,
        'View list denied: entityName must be a non-empty identifier without wildcards.',
      );
    }
    const allowedViews = this.requirementsSnapshot?.views ?? [];
    if (allowedViews.length === 0) {
      return this.deny(
        'VIEW_NOT_DECLARED',
        'view',
        label,
        `View list for entity "${label}" is not declared in component dataRequirements.views.`,
      );
    }
    const normEntity = entityName.trim().toLowerCase();
    const hasMatchOrUnscoped = allowedViews.some(
      (entry) => !entry.entityName || entry.entityName.trim().toLowerCase() === normEntity,
    );
    if (!hasMatchOrUnscoped) {
      return this.deny(
        'VIEW_NOT_DECLARED',
        'view',
        label,
        `Entity "${label}" has no permitted views in component dataRequirements.views.`,
      );
    }
    return {
      Allowed: true,
      ResourceType: 'view',
      ResourceName: entityName.trim(),
    };
  }

  /**
   * Asserts listing views for `entityName`, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertViewListForEntity(entityName: string | null | undefined): void {
    const decision = this.CheckViewListForEntity(entityName);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'VIEW_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'View list access denied.',
      );
    }
  }

  /**
   * Evaluates whether searching views is permitted (optional `entityName` scoping).
   */
  public CheckViewSearchAccess(entityName?: string | null): AccessPolicyDecision {
    if (IsNonEmptyString(entityName)) {
      return this.CheckViewListForEntity(entityName);
    }
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'view',
        '',
        'View search denied: component declares no dataRequirements.',
      );
    }
    const allowedViews = this.requirementsSnapshot?.views ?? [];
    if (allowedViews.length === 0) {
      return this.deny(
        'VIEW_NOT_DECLARED',
        'view',
        '',
        'View search denied: component declares no dataRequirements.views.',
      );
    }
    return {
      Allowed: true,
      ResourceType: 'view',
      ResourceName: '*',
    };
  }

  /**
   * Asserts searching views is permitted, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertViewSearchAccess(entityName?: string | null): void {
    const decision = this.CheckViewSearchAccess(entityName);
    if (!decision.Allowed) {
      throw new ComponentAccessPolicyError(
        decision.Code ?? 'VIEW_NOT_DECLARED',
        decision.ResourceType,
        decision.ResourceName,
        decision.Reason ?? 'View search access denied.',
      );
    }
  }

  private indexEntities(entities: readonly ComponentEntityDataRequirement[]): void {
    for (const entity of entities) {
      if (!entity || !IsNonEmptyString(entity.name) || hasWildcardToken(entity.name)) {
        continue;
      }
      const key = normalizeIdentifier(entity.name);
      const permissions = new Set<ComponentEntitySimplePermission>();
      if (Array.isArray(entity.permissionLevelNeeded)) {
        for (const perm of entity.permissionLevelNeeded) {
          if (perm === 'read' || perm === 'create' || perm === 'update' || perm === 'delete') {
            permissions.add(perm);
          }
        }
      }
      const fields = collectEntityFields(entity);
      const existing = this.entityMap.get(key);
      if (existing) {
        const mergedPerms = new Set([...existing.Permissions, ...permissions]);
        const mergedFields = new Set([...existing.AllowedFields, ...fields]);
        this.entityMap.set(key, {
          OriginalName: existing.OriginalName,
          Permissions: mergedPerms,
          AllowedFields: mergedFields,
        });
      } else {
        this.entityMap.set(key, {
          OriginalName: entity.name.trim(),
          Permissions: permissions,
          AllowedFields: fields,
        });
      }
    }
  }

  private indexQueries(queries: readonly ComponentQueryDataRequirement[]): void {
    for (const query of queries) {
      if (!query || !IsNonEmptyString(query.name) || hasWildcardToken(query.name)) {
        continue;
      }
      const key = normalizeIdentifier(query.name);
      const list = this.queriesByName.get(key) ?? [];
      list.push({
        OriginalName: query.name.trim(),
        NormalizedCategoryPath: IsNonEmptyString(query.categoryPath) ? normalizeIdentifier(query.categoryPath) : undefined,
        NormalizedQueryId: IsNonEmptyString(query.queryId) ? normalizeIdentifier(query.queryId) : undefined,
        AllowExecute: query.allowExecute !== false,
      });
      this.queriesByName.set(key, list);
    }
  }

  private indexOperations(operations: readonly ComponentOperationDataRequirement[]): void {
    for (const op of operations) {
      this.operationsByKey.set(op.operationKey, op);
    }
  }

  private isRateLimitExceeded(operationKey: string, maxCallsPerMinute: number, nowMs: number): boolean {
    const cutoff = nowMs - OPERATION_RATE_LIMIT_WINDOW_MS;
    const recent = (this.operationCallTimestamps.get(operationKey) ?? []).filter((ts) => ts > cutoff);
    this.operationCallTimestamps.set(operationKey, recent);
    return recent.length >= maxCallsPerMinute;
  }

  private recordOperationCall(operationKey: string, nowMs: number): void {
    const cutoff = nowMs - OPERATION_RATE_LIMIT_WINDOW_MS;
    const recent = (this.operationCallTimestamps.get(operationKey) ?? []).filter((ts) => ts > cutoff);
    recent.push(nowMs);
    this.operationCallTimestamps.set(operationKey, recent);
  }

  private deny(
    code: AccessPolicyDenialCode,
    resourceType: AccessPolicyResourceType,
    resourceName: string,
    reason: string,
    permission?: ComponentEntitySimplePermission,
  ): AccessPolicyDecision {
    return {
      Allowed: false,
      ResourceType: resourceType,
      ResourceName: resourceName,
      Permission: permission,
      Code: code,
      Reason: reason,
    };
  }
}
