import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    PermissionAction,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDSet } from '@memberjunction/global';
import { GraphPermissionProvider, IsGraphDataProvider, MJGraphLinkEntity } from '@memberjunction/core-entities';

/** Maximum character length permitted for `MJ: Graph Links.RecordID` (Finding 262). */
export const MAX_GRAPH_LINK_RECORD_ID_LENGTH = 700;

/**
 * Neutral refusal message returned whenever a caller lacks graph rights to create, update, or
 * delete a `MJ: Graph Links` row. Identical whether the graph does not exist, has no grant, is
 * read-only, or has an explicit `'None'` deny so callers cannot probe hidden graphs (D70).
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
    const permProvider = new GraphPermissionProvider();
    const res = await permProvider.CheckPermission(user, 'Graphs', graphId, action, provider);
    return res.Allowed;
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
    if (IsGraphLinkAdminUser(user)) {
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
 * Server-side entity class for `MJ: Graph Links` (D70, Finding 265).
 *
 * Enforces:
 * 1. Row invariants (`RecordID` non-blank <= 700 chars, valid `EntityID`, valid JSON `Metadata`).
 * 2. Graph write authorization on `Save()` and `Delete()` via `GraphPermissionProvider`:
 *    - Owner/Admin or caller with `Use` / `Approve` (`Execute`) on `GraphID` (and old `GraphID`
 *      when reparenting a link) may create, update, or delete links.
 *    - Callers with no grant, `'None'` deny, or `'Read'`-only access are refused with a neutral
 *      message that never leaks whether the target graph exists.
 * 3. Read isolation is enforced at the database layer via the `UI: Accessible Graph Links` RLS
 *    filter on `MJ: Graph Links`.
 */
@RegisterClass(BaseEntity, 'MJ: Graph Links')
export class MJGraphLinkEntityServer extends MJGraphLinkEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    private resolveMetadataProvider(): IMetadataProvider | undefined {
        return IsGraphDataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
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
        const errors = ValidateGraphLinkInvariants(
            {
                GraphID: this.GraphID,
                EntityID: this.EntityID,
                RecordID: this.RecordID,
                Metadata: this.Metadata,
            },
            this.resolveMetadataProvider(),
        );
        if (errors.length > 0) {
            result.Errors.push(...errors);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const graphIdsToCheck: Array<string | null | undefined> = [this.GraphID];
        const graphIdField = this.GetFieldByName('GraphID');
        if (this.IsSaved && graphIdField?.Dirty && typeof graphIdField.OldValue === 'string') {
            graphIdsToCheck.push(graphIdField.OldValue);
        }

        const access = await EvaluateGraphLinkWriteAccess(
            this.ContextCurrentUser,
            graphIdsToCheck,
            this.resolveMetadataProvider(),
        );
        if (!access.Allowed) {
            return this.refuseOperation(
                this.IsSaved ? 'update' : 'create',
                access.Reason ?? GRAPH_LINK_ACCESS_DENIED_MESSAGE,
            );
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const graphIdField = this.GetFieldByName('GraphID');
        const originalGraphId =
            typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0
                ? graphIdField.OldValue
                : this.GraphID;

        const access = await EvaluateGraphLinkWriteAccess(
            this.ContextCurrentUser,
            [originalGraphId],
            this.resolveMetadataProvider(),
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
