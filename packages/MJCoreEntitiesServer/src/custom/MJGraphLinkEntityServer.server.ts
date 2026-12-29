import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntityInfo,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    PermissionAction,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDSet } from '@memberjunction/global';
import {
    GraphAccessPolicyRegistry,
    GraphEngine,
    GetGraphPermissionProvider,
    type GraphPermissionProvider,
    MJGraphLinkEntity,
    NeutralGraphNodeLabel,
} from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { HasDirectUserGraphDeny, IsGraphOwnerUser } from './graphPermissionGuard';
import { IsGraphLinkMetadataProvider } from './graphRlsCacheInvalidation';
export { IsGraphLinkMetadataProvider };

/** Maximum character length permitted for `MJ: Graph Links.RecordID` (Finding 262). */
export const MAX_GRAPH_LINK_RECORD_ID_LENGTH = 700;

/**
 * Neutral refusal message returned whenever a caller lacks graph rights or target-record read
 * rights to create, update, or delete a `MJ: Graph Links` row. Identical whether the graph does
 * not exist, has no grant, is read-only, has an explicit `'None'` deny, or the linked target
 * record does not exist or is unreadable, so callers cannot probe hidden graphs or records (D70).
 */
export const GRAPH_LINK_ACCESS_DENIED_MESSAGE =
    'You do not have permission to create, modify, or remove links on this graph.';

const GRAPH_ADMIN_ROLE_NAMES = new Set([
    'system administrator',
    'administrator',
    'admin',
    'administration',
]);

/**
 * Returns true when `user` is an Owner or holds an Administrator role, matching the
 * `UI: Accessible Graphs` and `UI: Accessible Graph Links` RLS predicates.
 */
export function IsGraphLinkAdminUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    return (user.UserRoles ?? []).some((ur) => {
        const name = ur.Role?.trim().toLowerCase();
        return name != null && GRAPH_ADMIN_ROLE_NAMES.has(name);
    });
}

/** Input snapshot validated by {@link ValidateGraphLinkInvariants}. */
export interface GraphLinkValidationInput {
    readonly GraphID: string | null | undefined;
    readonly EntityID: string | null | undefined;
    readonly RecordID: string | null | undefined;
    readonly Metadata: string | null | undefined;
}

/**
 * Pure row-level invariant checks for `MJ: Graph Links`:
 * 1. `RecordID` is non-blank and at most {@link MAX_GRAPH_LINK_RECORD_ID_LENGTH} characters.
 * 2. `EntityID`, when a metadata provider is supplied, resolves to an existing entity.
 * 3. `Metadata`, when non-blank, parses as valid JSON.
 */
export function ValidateGraphLinkInvariants(
    input: GraphLinkValidationInput,
    provider?: IMetadataProvider | null,
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];

    const recordId = input.RecordID ?? '';
    if (recordId.trim().length === 0) {
        errors.push(
            new ValidationErrorInfo(
                'RecordID',
                'RecordID is required and cannot be blank.',
                input.RecordID,
                ValidationErrorType.Failure,
            ),
        );
    } else if (recordId.length > MAX_GRAPH_LINK_RECORD_ID_LENGTH) {
        errors.push(
            new ValidationErrorInfo(
                'RecordID',
                `RecordID cannot exceed ${MAX_GRAPH_LINK_RECORD_ID_LENGTH} characters.`,
                input.RecordID,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (provider && input.EntityID && !provider.EntityByID(input.EntityID)) {
        errors.push(
            new ValidationErrorInfo(
                'EntityID',
                `EntityID '${input.EntityID}' does not match a registered entity.`,
                input.EntityID,
                ValidationErrorType.Failure,
            ),
        );
    }

    if (input.Metadata != null && input.Metadata.trim().length > 0) {
        try {
            JSON.parse(input.Metadata);
        } catch {
            errors.push(
                new ValidationErrorInfo(
                    'Metadata',
                    'Metadata must be valid JSON when provided.',
                    input.Metadata,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    return errors;
}

/** Callback signature matching {@link GraphPermissionProvider.CheckPermission}. */
export type GraphLinkPermissionChecker = (
    user: UserInfo,
    graphId: string,
    action: PermissionAction,
    provider?: IMetadataProvider,
) => Promise<boolean>;

async function defaultCheckGraphPermission(
    user: UserInfo,
    graphId: string,
    action: PermissionAction,
    provider?: IMetadataProvider,
): Promise<boolean> {
    try {
        const permProvider = GetGraphPermissionProvider();
        const res = await permProvider.CheckPermission(user, 'Graphs', graphId, action, provider);
        return res.Allowed;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`MJGraphLinkEntityServer: graph permission check failed closed for user '${user.ID}' on graph '${graphId}' (${action}): ${msg}`);
        return false;
    }
}

/** Callback verifying that the linked target record exists and is readable by `user`. */
export type LinkedRecordReadabilityChecker = (
    entity: EntityInfo,
    compositeKey: CompositeKey,
    user: UserInfo,
    provider: IMetadataProvider,
) => Promise<boolean>;

/**
 * Builds the `ExtraFilter` predicate matching `compositeKey` against `entity.PrimaryKeys`
 * (Findings 294, 337, 338). Rejects any non-primary-key field name (`null`), normalizes column
 * names from entity metadata, escapes string values via `EscapeSQLString`, and uses Unicode `N'...'`
 * literals on SQL Server so non-ASCII keys are never coerced.
 */
export function BuildGraphLinkTargetFilter(
    entity: EntityInfo,
    compositeKey: CompositeKey,
    platformKey?: string,
): string | null {
    const pkNameByLower = new Map<string, string>();
    for (const pk of entity.PrimaryKeys) {
        pkNameByLower.set(pk.Name.trim().toLowerCase(), pk.Name);
    }
    // SQL Server needs N'...' so Unicode keys are never coerced; PostgreSQL also accepts N'...'
    // literals, so defaulting to 'N' when a custom provider omits PlatformKey is safe on both (Finding 349).
    const literalPrefix = platformKey === 'postgresql' ? '' : 'N';
    const predicates: string[] = [];
    for (const kv of compositeKey.KeyValuePairs) {
        const canonicalName = pkNameByLower.get(kv.FieldName.trim().toLowerCase());
        if (!canonicalName) {
            return null;
        }
        predicates.push(`[${canonicalName}] = ${literalPrefix}'${EscapeSQLString(String(kv.Value))}'`);
    }
    return predicates.length > 0 ? predicates.join(' AND ') : null;
}

/**
 * Verifies in one `RunView` call (`MaxRows: 1`, `ResultType: 'simple'`) that the linked record
 * exists and is readable by `user`. Using `RunView` enforces entity-level Read permissions,
 * Read RLS filters, and PostRunView row-level ACL hooks without invoking subclass Load hooks.
 * When the target entity also has a graph node access policy (e.g. `MJ: AI Agents`, `MJ: AI Skills`
 * whose ACLs live in permission tables rather than RLS), verifies that policy too (Finding 336).
 */
async function defaultCheckLinkedRecordReadable(
    entity: EntityInfo,
    compositeKey: CompositeKey,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const platformKey = 'PlatformKey' in provider && typeof provider.PlatformKey === 'string'
        ? provider.PlatformKey
        : undefined;
    const extraFilter = BuildGraphLinkTargetFilter(entity, compositeKey, platformKey);
    if (!extraFilter) {
        return false;
    }

    const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, string | number | boolean | null>>(
        {
            EntityName: entity.Name,
            ExtraFilter: extraFilter,
            Fields: entity.PrimaryKeys.map((pk) => pk.Name),
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (res.Success !== true) {
        LogError(
            `MJGraphLinkEntityServer: target readability RunView failed for entity '${entity.Name}' (${entity.ID}): ${res.ErrorMessage ?? 'unknown error'}`,
        );
        return false;
    }
    if (!Array.isArray(res.Results) || res.Results.length !== 1) {
        return false;
    }

    // Finding 336: entities with table-backed node access policies (such as AI Agents and AI Skills)
    // must also pass the caller's graph visibility check so hidden records cannot be linked.
    if (GraphAccessPolicyRegistry.GetNodePolicy(entity.Name)) {
        const recordId = compositeKey.KeyValuePairs.length === 1
            ? String(compositeKey.KeyValuePairs[0].Value)
            : compositeKey.ToConcatenatedString();
        const visible = await GraphEngine.Instance.FilterNodesForUser(
            [{ EntityName: entity.Name, EntityID: entity.ID, RecordID: recordId }],
            user,
            undefined,
            { Provider: provider },
        );
        if (visible.size === 0) {
            return false;
        }
        // Also refuse when the node policy redacted the target (neutral label) so redacted records
        // cannot be linked regardless of whether Description is null or non-null (Finding 336 / Wave 2 Review 18 note #2).
        for (const view of visible.values()) {
            if (view.Label === NeutralGraphNodeLabel(view.EntityName, view.RecordID)) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Verifies that `(entityId, recordId)` names a real record that `user` is permitted to read
 * (entity Read permission + Read RLS filter + PostRunView ACL hooks + graph node policy,
 * Findings 294, 333, 336).
 *
 * Parses both scalar and composite `RecordID` values via {@link CompositeKey.FromRecordID}.
 * Every failure (unknown entity, invalid key shape, nonexistent record, unreadable record, or
 * provider error) fails closed with {@link GRAPH_LINK_ACCESS_DENIED_MESSAGE} so callers can never
 * probe whether a hidden record exists, while operational faults are logged via `LogError`.
 */
export async function VerifyGraphLinkTargetReadable(
    user: UserInfo | null | undefined,
    entityId: string | null | undefined,
    recordId: string | null | undefined,
    provider: IMetadataProvider | null | undefined,
    checkReadable: LinkedRecordReadabilityChecker = defaultCheckLinkedRecordReadable,
): Promise<{ Allowed: boolean; Reason?: string }> {
    const trimmedRecordId = recordId?.trim() ?? '';
    if (!user || !user.ID || user.IsActive === false || !provider || !entityId || trimmedRecordId.length === 0) {
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }

    const targetEntity = provider.EntityByID(entityId);
    if (!targetEntity || targetEntity.PrimaryKeys.length === 0) {
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }

    let compositeKey: CompositeKey;
    try {
        compositeKey = CompositeKey.FromRecordID(targetEntity, trimmedRecordId);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(
            `MJGraphLinkEntityServer: failed parsing RecordID '${trimmedRecordId}' for entity '${targetEntity.Name}' (${targetEntity.ID}): ${msg}`,
        );
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }

    if (
        compositeKey.KeyValuePairs.length !== targetEntity.PrimaryKeys.length ||
        compositeKey.KeyValuePairs.some((kv) => kv.Value == null || String(kv.Value).trim().length === 0)
    ) {
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }

    try {
        const readable = await checkReadable(targetEntity, compositeKey, user, provider);
        if (!readable) {
            return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
        }
        return { Allowed: true };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(
            `MJGraphLinkEntityServer: target readability check threw for entity '${targetEntity.Name}' (${targetEntity.ID}), RecordID '${trimmedRecordId}': ${msg}`,
        );
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }
}

/**
 * Evaluates whether `user` may mutate (create, update, or delete) a `MJ: Graph Links` row
 * referencing `graphIds` (on update where `GraphID` changes, pass BOTH the previous and new
 * `GraphID` so a caller cannot steal a link from an unreadable graph or move one into an
 * unreadable graph).
 *
 * Requires Owner/Admin OR `Use` / `Approve` (`'Execute'`) permission on every referenced graph
 * via `GraphPermissionProvider` (D70 / Finding 265). A caller with no grant, `'None'` deny, or
 * `'Read'`-only access is refused with a neutral message that never reveals graph existence.
 */
export async function EvaluateGraphLinkWriteAccess(
    user: UserInfo | null | undefined,
    graphIds: readonly (string | null | undefined)[],
    provider?: IMetadataProvider,
    checkPermission: GraphLinkPermissionChecker = defaultCheckGraphPermission,
): Promise<{ Allowed: boolean; Reason?: string }> {
    if (!user || !user.ID || user.IsActive === false) {
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }
    const nonEmptyGraphIds = graphIds.filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
    );
    if (nonEmptyGraphIds.length === 0) {
        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
    }
    if (IsGraphOwnerUser(user)) {
        return { Allowed: true };
    }
    if (IsGraphLinkAdminUser(user)) {
        // A26 / Finding 362: only Owner is exempt from explicit user-direct 'None' denies.
        if (provider && checkPermission === defaultCheckGraphPermission) {
            const checkedAdmin = new UUIDSet();
            for (const graphId of nonEmptyGraphIds) {
                if (checkedAdmin.Has(graphId)) {
                    continue;
                }
                checkedAdmin.Add(graphId);
                try {
                    if (await HasDirectUserGraphDeny(user, graphId, provider)) {
                        return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
                    }
                } catch (err: unknown) {
                    LogError(`EvaluateGraphLinkWriteAccess direct-deny check failed for user '${user.ID}': ${err instanceof Error ? err.message : String(err)}`);
                    return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
                }
            }
        }
        return { Allowed: true };
    }

    const checked = new UUIDSet();
    for (const graphId of nonEmptyGraphIds) {
        if (checked.Has(graphId)) {
            continue;
        }
        checked.Add(graphId);
        const allowed = await checkPermission(user, graphId, 'Execute', provider);
        if (!allowed) {
            return { Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE };
        }
    }
    return { Allowed: true };
}

/**
 * Server-side entity class for `MJ: Graph Links` (D70, Findings 265, 294, 295).
 *
 * Enforces:
 * 1. Row invariants (`RecordID` non-blank <= 700 chars, valid `EntityID`, valid JSON `Metadata`).
 * 2. Graph write authorization on `Save()` and `Delete()` via `GraphPermissionProvider`:
 *    - Owner/Admin or caller with `Use` / `Approve` (`Execute`) on `GraphID` (and old `GraphID`
 *      when reparenting a link) may create, update, or delete links.
 *    - Callers with no grant, `'None'` deny, or `'Read'`-only access are refused with a neutral
 *      message that never leaks whether the target graph exists.
 * 3. Target-record existence & caller readability on `Save()` (create or `EntityID`/`RecordID`
 *    change): verifies in a single `RunView` (`MaxRows: 1`) as `ContextCurrentUser` that the
 *    linked record exists and passes Read permissions, Read RLS, and PostRunView ACL hooks.
 * 4. Multi-provider fail-closed: uses `this.ProviderToUse` directly (never falls back to the
 *    global metadata provider); refuses writes if `ProviderToUse` is not an `IMetadataProvider`.
 * 5. Read isolation is enforced at the database layer via the `UI: Accessible Graph Links` RLS
 *    filter on `MJ: Graph Links`.
 */
@RegisterClass(BaseEntity, 'MJ: Graph Links')
export class MJGraphLinkEntityServer extends MJGraphLinkEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    private resolveMetadataProvider(): IMetadataProvider | null {
        return IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        const provider = this.resolveMetadataProvider();
        if (!provider) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    GRAPH_LINK_ACCESS_DENIED_MESSAGE,
                    this.GraphID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return result;
        }
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    'GraphID on MJ: Graph Links cannot be bound via transaction variables.',
                    this.GraphID,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return result;
        }
        const errors = ValidateGraphLinkInvariants(
            {
                GraphID: this.GraphID,
                EntityID: this.EntityID,
                RecordID: this.RecordID,
                Metadata: this.Metadata,
            },
            provider,
        );
        if (errors.length > 0) {
            result.Errors.push(...errors);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const opType: BaseEntityResult['Type'] = this.IsSaved ? 'update' : 'create';
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            return this.refuseOperation(opType, 'GraphID on MJ: Graph Links cannot be bound via transaction variables.');
        }
        const provider = this.resolveMetadataProvider();
        if (!provider) {
            return this.refuseOperation(opType, GRAPH_LINK_ACCESS_DENIED_MESSAGE);
        }

        const graphIdsToCheck: Array<string | null | undefined> = [this.GraphID];
        const graphIdField = this.GetFieldByName('GraphID');
        if (this.IsSaved && graphIdField?.Dirty && typeof graphIdField.OldValue === 'string') {
            graphIdsToCheck.push(graphIdField.OldValue);
        }

        const access = await EvaluateGraphLinkWriteAccess(
            this.ContextCurrentUser,
            graphIdsToCheck,
            provider,
        );
        if (!access.Allowed) {
            return this.refuseOperation(
                opType,
                access.Reason ?? GRAPH_LINK_ACCESS_DENIED_MESSAGE,
            );
        }

        const entityIdField = this.GetFieldByName('EntityID');
        const recordIdField = this.GetFieldByName('RecordID');
        // Finding 336: also re-check target readability when moving a link to another graph.
        const targetChanged =
            !this.IsSaved ||
            entityIdField?.Dirty === true ||
            recordIdField?.Dirty === true ||
            graphIdField?.Dirty === true;
        if (targetChanged) {
            const targetCheck = await VerifyGraphLinkTargetReadable(
                this.ContextCurrentUser,
                this.EntityID,
                this.RecordID,
                provider,
            );
            if (!targetCheck.Allowed) {
                return this.refuseOperation(
                    opType,
                    targetCheck.Reason ?? GRAPH_LINK_ACCESS_DENIED_MESSAGE,
                );
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = this.resolveMetadataProvider();
        if (!provider) {
            return this.refuseOperation('delete', GRAPH_LINK_ACCESS_DENIED_MESSAGE);
        }

        const graphIdField = this.GetFieldByName('GraphID');
        const originalGraphId =
            typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0
                ? graphIdField.OldValue
                : this.GraphID;

        const access = await EvaluateGraphLinkWriteAccess(
            this.ContextCurrentUser,
            [originalGraphId],
            provider,
        );
        if (!access.Allowed) {
            return this.refuseOperation(
                'delete',
                access.Reason ?? GRAPH_LINK_ACCESS_DENIED_MESSAGE,
            );
        }

        return super.Delete(options);
    }
}
