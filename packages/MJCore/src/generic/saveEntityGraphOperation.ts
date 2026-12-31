/**
 * @fileoverview `MJ.SaveEntityGraph` — the remote operation that lets a client save a parent record
 * and its companion-contributed children as one atomic unit of work.
 *
 * ## Why a remote operation rather than a wire change
 *
 * A client provider has no transaction to open, so it cannot make several round trips atomic. The
 * options were:
 *
 * 1. Add a `Companions___` field to every generated Create/Update GraphQL input type. That is a
 *    CodeGen change touching every entity's published input schema across 100+ packages.
 * 2. Ship **one** framework-level remote operation that carries the whole graph.
 *
 * This is (2). `BaseRemotableOperation` already provides a typed RPC whose `Execute()` is identical
 * on both tiers — marshalled over GraphQL from the browser, dispatched in-process on the server —
 * so a single registration covers every entity, forever, with **zero changes to any generated
 * GraphQL type**. Under MemberJunction's publish-then-no-breaking-changes policy, adding nothing to
 * a published schema is worth a great deal.
 *
 * ## What happens server-side
 *
 * The operation rebuilds the root record through `provider.GetEntityObject()`, so it resolves to
 * whatever subclass is registered **on the server**. Companions are deserialised onto it, and then
 * plain `entity.Save()` runs, which takes the ordinary local graph path inside a real transaction.
 * Server-side business logic, `PreSave` hooks, Record Changes, entity actions and events all run
 * exactly as they would for a save initiated on the server.
 *
 * ## Security
 *
 * - **Hard-locked Internal:** `ExposureTier` returns `'Internal'` at the code floor so
 *   `MJ.SaveEntityGraph` can never be exposed on external surfaces (`/graphql/ops`, `/api/v1/ops`),
 *   regardless of database metadata or overrides.
 * - **Per-entity API-key scopes:** {@link SaveEntityGraphOperation.GetRequiredScopes} inspects both
 *   the root entity (`IsExistingRecord ? 'entity:update' : 'entity:create'`) and every companion
 *   payload (creates, updates, and deletes across child collections and embedded records), requiring
 *   the exact per-entity `entity:create` / `entity:update` / `entity:delete` scope for every entity
 *   touched by the graph.
 * - **No elevated write authority:** `GrantsServerWriteAuthority` returns `false`, so clients cannot
 *   bypass `ServerOperationOnly` entity lifecycle policies.
 * - **Entity permissions & FLS:** Every node's `Save()` enforces entity permissions and
 *   `AssertClientInputWritableForUser` gates client-supplied fields.
 *
 * @module @memberjunction/core
 */

import { RegisterClass, SerializeValidationErrors, type SerializedValidationError } from '@memberjunction/global';
import { BaseRemotableOperation } from './baseRemotableOperation';
import { PublicRemoteOperationError } from './remoteOperationGovernance';
import type { RemoteOpServerContext } from './baseRemotableOperation';
import { BaseEntity } from './baseEntity';
import { CompositeKey, KeyValuePair } from './compositeKey';
import { AssertClientInputWritableForUser } from './entityValueFieldSecurity';
import type { EntityCompanionPayload } from './entityCompanion';
import type {
    IMetadataProvider,
    RemoteOpExposureTier,
    RemoteOpScopeRequirement,
    RemoteOpSideEffectClass,
} from './interfaces';
import type { WriteConstraintViolation } from './constraintViolationMessages';
import { LogError } from './logging';
import type { UserInfo } from './securityInfo';

/** The stable registry key and wire token for this operation. */
export const SAVE_ENTITY_GRAPH_OPERATION_KEY = 'MJ.SaveEntityGraph';

/**
 * Input payload for {@link SaveEntityGraphOperation}.
 */
export type SaveEntityGraphInput = {
    /** The root record's entity name, e.g. `'MJ_BizApps_Orders: Orders'`. */
    EntityName: string;
    /** The root record's field values, as produced by `BaseEntity.GetAll()`. */
    Fields: Record<string, unknown>;
    /** Serialised companion payloads to attach to the rebuilt root. */
    Companions: EntityCompanionPayload[];
    /**
     * Whether the root already exists. Drives whether the server loads the record before applying
     * field values (an update) or starts a new one (a create).
     */
    IsExistingRecord: boolean;
};

/**
 * Output payload for {@link SaveEntityGraphOperation}.
 */
export type SaveEntityGraphOutput = {
    /** True when the whole graph committed. */
    Success: boolean;
    /** Failure detail when `Success` is false. */
    ErrorMessage?: string;
    /**
     * The refusal's structured errors when `Success` is false and validation is what refused —
     * `root.LatestResult.Errors` flattened by `SerializeValidationErrors`, one entry per offending
     * field.
     */
    ValidationErrors?: SerializedValidationError[];
    /**
     * The constraint the save broke, when `Success` is false because of a unique-key or
     * foreign-key violation (`root.LatestResult.ConstraintViolation`).
     */
    ConstraintViolation?: WriteConstraintViolation | null;
    /**
     * The root record's field values **after** the save — server-assigned primary keys, computed
     * columns, sequence numbers, trigger-populated fields.
     */
    Fields: Record<string, unknown>;
    /**
     * The companions re-serialised after the save, so the client can adopt server-assigned child
     * primary keys and computed values.
     */
    Companions: EntityCompanionPayload[];
};

interface CompanionWireItemLike {
    EntityName?: string | null;
    IsNew?: boolean;
    Companions?: EntityCompanionPayload[] | null;
}

interface CompanionWireLike {
    EntityName?: string | null;
    IsNew?: boolean;
    Cleared?: boolean;
    Items?: CompanionWireItemLike[];
    Removed?: unknown[];
    Companions?: EntityCompanionPayload[] | null;
}

interface CompanionDescriptorLike {
    RelatedEntityName?: string;
    OnRemove?: string;
    OnClear?: string;
}

/**
 * Saves a parent record and its companion-contributed children atomically, server-side.
 *
 * Invoked automatically by `BaseEntity.Save()` when the entity has companion work to do and the
 * active provider cannot open a local transaction.
 */
@RegisterClass(BaseRemotableOperation, SAVE_ENTITY_GRAPH_OPERATION_KEY)
export class SaveEntityGraphOperation extends BaseRemotableOperation<SaveEntityGraphInput, SaveEntityGraphOutput> {
    /** @inheritdoc */
    public readonly OperationKey = SAVE_ENTITY_GRAPH_OPERATION_KEY;

    /**
     * Default API-key scope fallback; authoritative per-entity create/update/delete scopes are
     * returned by {@link GetRequiredScopes}.
     */
    public override readonly RequiredScope = 'entity:update';

    /**
     * Hard-locked to `'Internal'` at the code floor: generic multi-entity graph CRUD must never
     * be published on external Remote Operation surfaces.
     */
    public override readonly ExposureTier = 'Internal' as const;

    /** Graph mutations always write entity records. */
    public override readonly SideEffectClass = 'Write' as const;

    /**
     * Generic client entity-graph CRUD MUST NOT grant `ServerOperationOnly` write authority —
     * otherwise a client could bypass `WriteAuthority: 'ServerOperationOnly'` by sending direct
     * entity mutations through `MJ.SaveEntityGraph`.
     */
    public override get GrantsServerWriteAuthority(): boolean {
        return false;
    }

    /**
     * Declares exact per-entity `entity:create`, `entity:update`, and `entity:delete` API-key scope
     * requirements for the root record and every companion child mutation in the graph.
     */
    public override async GetRequiredScopes(
        input: SaveEntityGraphInput,
        context?: { provider?: IMetadataProvider; user?: UserInfo },
    ): Promise<RemoteOpScopeRequirement[]> {
        const rootEntityName = input?.EntityName?.trim();
        if (!rootEntityName) {
            return [{ Scope: 'entity:update', ResourceIds: [] }];
        }

        const byScope = new Map<string, Set<string>>();
        const recordScope = (scope: 'entity:create' | 'entity:update' | 'entity:delete', entityName: string): void => {
            const trimmed = entityName.trim();
            if (!trimmed) {
                return;
            }
            const set = byScope.get(scope) ?? new Set<string>();
            set.add(trimmed);
            byScope.set(scope, set);
        };

        recordScope(input.IsExistingRecord ? 'entity:update' : 'entity:create', rootEntityName);

        if (Array.isArray(input.Companions) && input.Companions.length > 0) {
            await this.collectCompanionScopes(
                rootEntityName,
                input.Companions,
                context?.provider,
                context?.user,
                recordScope,
            );
        }

        return Array.from(byScope.entries()).map(([Scope, ids]) => ({
            Scope,
            ResourceIds: Array.from(ids),
        }));
    }

    /**
     * Validates the shape of the incoming payload. Per-entity API-key scopes are enforced by the
     * central dispatcher via {@link GetRequiredScopes}, and entity/field permissions are enforced
     * per node inside `BaseEntity.Save()` and `AssertClientInputWritableForUser`.
     */
    protected override async Authorize(input: SaveEntityGraphInput, _user: UserInfo): Promise<boolean> {
        return !!input?.EntityName && !!input.Fields;
    }

    /**
     * Rebuilds the graph server-side and saves it.
     */
    protected override async InternalExecute(
        input: SaveEntityGraphInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<SaveEntityGraphOutput> {
        const root = await this.rebuildRoot(input, provider, user);

        const saved = await root.Save();
        if (!saved) {
            const detail = root.LatestResult?.CompleteMessage ?? 'unknown error';
            LogError(`${SAVE_ENTITY_GRAPH_OPERATION_KEY} failed for ${input.EntityName}: ${detail}`);
            return {
                Success: false,
                ErrorMessage: detail,
                ValidationErrors: SerializeValidationErrors(root.LatestResult?.Errors),
                ConstraintViolation: root.LatestResult?.ConstraintViolation ?? null,
                Fields: root.GetAll(),
                Companions: await root.SerializeCompanions(),
            };
        }

        return {
            Success: true,
            Fields: root.GetAll(),
            Companions: await root.SerializeCompanions('result'),
        };
    }

    /**
     * Walks serialized companion payloads recursively to collect `entity:create`, `entity:update`,
     * and `entity:delete` requirements for every child entity referenced in the graph.
     */
    private async collectCompanionScopes(
        ownerEntityName: string,
        companions: ReadonlyArray<EntityCompanionPayload>,
        provider: IMetadataProvider | undefined,
        user: UserInfo | undefined,
        recordScope: (scope: 'entity:create' | 'entity:update' | 'entity:delete', entityName: string) => void,
    ): Promise<void> {
        let ownerEntity: BaseEntity | null = null;
        if (provider && user) {
            // Propagate entity-factory failures rather than silently substituting ownerEntityName,
            // which would evaluate scopes against the wrong entity.
            ownerEntity = await provider.GetEntityObject<BaseEntity>(ownerEntityName, user);
        }

        for (const companionPayload of companions) {
            if (!companionPayload?.Data || typeof companionPayload.Data !== 'object') {
                continue;
            }
            const wire = companionPayload.Data as CompanionWireLike;
            const companionObj = ownerEntity?.GetCompanion(companionPayload.Name) as CompanionDescriptorLike | undefined;
            const declaredChildEntity = companionObj?.RelatedEntityName?.trim();

            if (Array.isArray(wire.Items) || Array.isArray(wire.Removed)) {
                for (const item of wire.Items ?? []) {
                    const childEntityName = item?.EntityName?.trim() || declaredChildEntity;
                    if (!childEntityName) {
                        throw new PublicRemoteOperationError(
                            'INVALID_INPUT',
                            `Cannot determine target entity for companion '${companionPayload.Name}' on '${ownerEntityName}'.`,
                        );
                    }
                    recordScope(item?.IsNew ? 'entity:create' : 'entity:update', childEntityName);
                    if (Array.isArray(item?.Companions) && item.Companions.length > 0) {
                        await this.collectCompanionScopes(childEntityName, item.Companions, provider, user, recordScope);
                    }
                }
                if (Array.isArray(wire.Removed) && wire.Removed.length > 0) {
                    const validOnRemove = companionObj?.OnRemove === 'delete' || companionObj?.OnRemove === 'orphan';
                    if (ownerEntity && (!companionObj || !declaredChildEntity || !validOnRemove)) {
                        throw new PublicRemoteOperationError(
                            'INVALID_INPUT',
                            `Authoritative companion descriptor '${companionPayload.Name}' with RelatedEntityName and OnRemove semantics is required on '${ownerEntityName}' to authorize child removals.`,
                        );
                    }
                    const removedEntityName = declaredChildEntity || wire.Items?.[0]?.EntityName?.trim();
                    if (!removedEntityName) {
                        throw new PublicRemoteOperationError(
                            'INVALID_INPUT',
                            `Cannot determine target entity for removals in companion '${companionPayload.Name}' on '${ownerEntityName}'.`,
                        );
                    }
                    const removeScope = companionObj?.OnRemove === 'orphan' ? 'entity:update' : 'entity:delete';
                    recordScope(removeScope, removedEntityName);
                }
                continue;
            }

            if (wire.Cleared === true) {
                const validOnClear = companionObj?.OnClear === 'delete' || companionObj?.OnClear === 'orphan';
                if (ownerEntity && (!companionObj || !declaredChildEntity || !validOnClear)) {
                    throw new PublicRemoteOperationError(
                        'INVALID_INPUT',
                        `Authoritative companion descriptor '${companionPayload.Name}' with RelatedEntityName and OnClear semantics is required on '${ownerEntityName}' to authorize clearing embedded companion.`,
                    );
                }
            }
            const embeddedEntityName = declaredChildEntity || wire.EntityName?.trim();
            if (!embeddedEntityName) {
                throw new PublicRemoteOperationError(
                    'INVALID_INPUT',
                    `Cannot determine target entity for embedded companion '${companionPayload.Name}' on '${ownerEntityName}'.`,
                );
            }
            if (wire.Cleared === true) {
                const clearScope = companionObj?.OnClear === 'orphan' ? 'entity:update' : 'entity:delete';
                recordScope(clearScope, embeddedEntityName);
            } else {
                recordScope(wire.IsNew ? 'entity:create' : 'entity:update', embeddedEntityName);
                if (Array.isArray(wire.Companions) && wire.Companions.length > 0) {
                    await this.collectCompanionScopes(embeddedEntityName, wire.Companions, provider, user, recordScope);
                }
            }
        }
    }

    /**
     * Reconstructs the root entity on the server, resolved to its server-side registered subclass.
     */
    private async rebuildRoot(
        input: SaveEntityGraphInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<BaseEntity> {
        const root = await provider.GetEntityObject<BaseEntity>(input.EntityName, user);

        if (input.IsExistingRecord) {
            const key = new CompositeKey(
                root.EntityInfo.PrimaryKeys.map(pk => new KeyValuePair(pk.Name, input.Fields[pk.Name])),
            );
            const loaded = await root.InnerLoad(key);
            if (!loaded) {
                throw new Error(
                    `${SAVE_ENTITY_GRAPH_OPERATION_KEY}: could not load existing ${input.EntityName} ` +
                    `record for update.`,
                );
            }
        } else {
            root.NewRecord();
        }

        // Client input: a caller with any field denial may send only fields they can read.
        AssertClientInputWritableForUser(root.EntityInfo, input.Fields, user);
        root.SetMany(input.Fields, true);
        await root.DeserializeCompanions(input.Companions ?? []);
        return root;
    }
}
