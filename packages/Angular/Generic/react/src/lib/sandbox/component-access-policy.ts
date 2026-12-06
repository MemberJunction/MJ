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
  IsNonEmptyString,
  IsOperationAllowed,
  IsValidOperationKey,
  ResolveAllowedOperations,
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
  | 'OPERATION_INVALID_KEY'
  | 'OPERATION_NOT_ALLOWED'
  | 'OPERATION_RATE_LIMIT_EXCEEDED';

/**
 * Target resource category evaluated by {@link ComponentAccessPolicy}.
 */
export type AccessPolicyResourceType = 'entity' | 'query' | 'operation';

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
   * Evaluates whether executing a stored query by `queryName` (and optional `categoryPath`) is permitted.
   */
  public CheckQueryAccess(queryName: string | null | undefined, categoryPath?: string | null): AccessPolicyDecision {
    if (!this.hasRequirements) {
      return this.deny(
        'POLICY_UNDECLARED_REQUIREMENTS',
        'query',
        queryName ?? '',
        `Query "${queryName ?? ''}" denied: component declares no dataRequirements.`,
      );
    }
    if (!IsNonEmptyString(queryName) || hasWildcardToken(queryName)) {
      return this.deny('QUERY_INVALID_NAME', 'query', queryName ?? '', 'Query access denied: QueryName must be a non-empty exact identifier.');
    }

    const key = normalizeIdentifier(queryName);
    const matches = this.queriesByName.get(key);
    if (!matches || matches.length === 0) {
      return this.deny('QUERY_NOT_DECLARED', 'query', queryName.trim(), `Query "${queryName.trim()}" is not declared in component dataRequirements.queries.`);
    }

    if (IsNonEmptyString(categoryPath)) {
      const wantedCat = normalizeIdentifier(categoryPath);
      const categoryMatch = matches.find((entry) => entry.NormalizedCategoryPath === undefined || entry.NormalizedCategoryPath === wantedCat);
      if (!categoryMatch) {
        return this.deny(
          'QUERY_NOT_DECLARED',
          'query',
          queryName.trim(),
          `Query "${queryName.trim()}" in category "${categoryPath.trim()}" is not declared in dataRequirements.queries.`,
        );
      }
      return {
        Allowed: true,
        ResourceType: 'query',
        ResourceName: categoryMatch.OriginalName,
      };
    }

    return {
      Allowed: true,
      ResourceType: 'query',
      ResourceName: matches[0].OriginalName,
    };
  }

  /**
   * Asserts stored query access, throwing {@link ComponentAccessPolicyError} on denial.
   */
  public AssertQueryAccess(queryName: string | null | undefined, categoryPath?: string | null): void {
    const decision = this.CheckQueryAccess(queryName, categoryPath);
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
