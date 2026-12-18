import { Field, InputType } from "type-graphql";
import { LogError } from "@memberjunction/core";

/**
 * GraphQL InputType for entity delete operations.
 *
 * SYNC REQUIREMENTS - Changes here require updates to:
 * 1. @memberjunction/core - EntityDeleteOptions class in interfaces.ts
 * 2. @memberjunction/graphql-dataprovider - Delete method default options in graphQLDataProvider.ts
 * 3. @memberjunction/graphql-dataprovider - DeleteQueryOptionsInput interface in graphQLSystemUserClient.ts
 *
 * TESTING: Schema sync tests in GraphQLDataProvider will fail if these files drift out of sync.
 * Run: cd packages/GraphQLDataProvider && npm run test
 *
 * @see packages/MJCore/src/generic/interfaces.ts - EntityDeleteOptions class
 * @see packages/GraphQLDataProvider/src/__tests__/schema-sync.test.ts - Automated sync verification
 */
@InputType()
export class DeleteOptionsInput {
    @Field(() => Boolean)
    SkipEntityAIActions: boolean;

    @Field(() => Boolean)
    SkipEntityActions: boolean;

    /**
     * When set to true, the delete operation will BYPASS Validate() and the actual
     * process of deleting the record from the database but WILL invoke any associated
     * actions (AI Actions, Entity Actions, etc...).
     *
     * **NOT honoured over the wire.** {@link DeleteOptionsInput.SanitizeFromWire} forces it
     * back to false on every GraphQL request so a wire caller cannot bypass delete permission /
     * RLS checks (`DeleteRLSFilterID`) or trigger `OnAfterDeleteExecute` cache evictions.
     */
    @Field(() => Boolean)
    ReplayOnly: boolean;

    /**
     * When true, this entity is being deleted as part of an IS-A parent chain
     * initiated by a child entity. The child deletes itself first (FK constraint),
     * then cascades deletion to its parent.
     *
     * **NOT honoured over the wire.** {@link DeleteOptionsInput.SanitizeFromWire} forces it
     * back to false on every GraphQL request so a wire caller cannot skip IS-A downward
     * cascade checks on a parent delete. `GraphQLDataProvider.Delete` already short-circuits
     * without a wire call when `IsParentEntityDelete` is set (MJ#4864).
     */
    @Field(() => Boolean)
    IsParentEntityDelete: boolean;

    /**
     * When true, the delete skips writing its Record Change (audit) row even when the entity
     * has `TrackRecordChanges` on. Set by high-volume MACHINE writers (an integration sync
     * applying tens of thousands of records), never by interactive deletes — the suppression is
     * a property of the WRITER, not of the entity, so a human deleting the same record is still
     * audited.
     *
     * **NOT honoured over the wire.** This field exists on the InputType only because the
     * schema-sync gate requires `DeleteOptionsInput` to carry every `EntityDeleteOptions` field;
     * {@link DeleteOptionsInput.SanitizeFromWire} forces it back to false on every request. See
     * that method for why.
     *
     * **Optional on the wire, on purpose.** This field did not exist in 5.51.x, and every other
     * field here is required, so making it required too turned a 6.1 upgrade into a hard failure
     * for every client that spells out `options___` on a delete (`Field
     * "DeleteOptionsInput.SkipRecordChanges" of required type "Boolean!" was not provided`). A
     * 5.51 client that omits it and a 6.1 client that sends `false` mean the same thing, and the
     * server forces it to `false` regardless, so `null`/absent defaults to `false` here.
     */
    @Field(() => Boolean, { nullable: true, defaultValue: false })
    SkipRecordChanges?: boolean;

    /**
     * When true, this entity is being deleted as part of a downward IS-A cascade
     * initiated by its parent entity.
     *
     * **NOT honoured over the wire.** {@link DeleteOptionsInput.SanitizeFromWire} forces it
     * back to false on every GraphQL request so a wire caller cannot bypass required-subtype
     * parent cascade rules. Optional on the wire for backward compatibility with older clients.
     */
    @Field(() => Boolean, { nullable: true, defaultValue: false })
    IsChildCascadeDelete?: boolean;

    /**
     * Strips wire-unreachable capabilities from client-supplied delete options.
     *
     * - `SkipRecordChanges` suppresses an audit row, which is a strictly higher privilege than
     *   "may delete" — and the only authorization a delete mutation performs is `entity:delete`.
     *   Honouring the flag from the wire would let ANY caller permitted to delete override an
     *   administrator's entity-level `TrackRecordChanges` decision, per call.
     * - `ReplayOnly` skips `CheckWritePermissionGate` and `CheckRecordRLS(..., Delete)` while still
     *   firing `OnAfterDeleteExecute` (which broadcasts `BaseEntityEventType.Delete` and evicts
     *   cached rows from in-process engines such as `ApplicationSettingEngine`). Matching REST's
     *   `EntityCRUDHandler.deleteEntity`, `ReplayOnly` is an in-process capability only and is
     *   never honoured over the wire.
     * - `IsParentEntityDelete` is an internal in-process flag set only by child-initiated IS-A
     *   upward parent deletes (`GraphQLDataProvider.Delete` returns early without a wire call when
     *   it is set, MJ#4864); honouring it from the wire would let a caller delete a parent while
     *   skipping downward IS-A cascade checks.
     * - `IsChildCascadeDelete` is an internal in-process flag set only by parent-initiated IS-A
     *   downward cascades; it is never honoured over the wire.
     *
     * These fields remain on this InputType because the schema-sync gate mirrors every
     * `EntityDeleteOptions` field onto it, not because a client was ever meant to set them.
     * This also restores parity with the save path, which has no `SaveOptionsInput` at all.
     *
     * Downgrades rather than throws, deliberately: the delete proceeds through normal permission
     * and RLS checks with audit logging intact, and the attempt is logged.
     *
     * Call this at EVERY wire entry point that accepts a `DeleteOptionsInput` — currently
     * `ResolverBase.DeleteRecord` (which every generated `DeleteX` mutation routes through) and
     * `FileCategoryResolver.DeleteFileCategory` (which builds its own delete and does not).
     */
    public static SanitizeFromWire(options: DeleteOptionsInput, entityName: string, userEmail?: string): DeleteOptionsInput {
        const stripSkipRecordChanges = Boolean(options?.SkipRecordChanges);
        const stripReplayOnly = Boolean(options?.ReplayOnly);
        const stripIsParentEntityDelete = Boolean(options?.IsParentEntityDelete);
        const stripIsChildCascadeDelete = Boolean(options?.IsChildCascadeDelete);
        if (!stripSkipRecordChanges && !stripReplayOnly && !stripIsParentEntityDelete && !stripIsChildCascadeDelete) {
            return options;
        }
        const caller = userEmail ?? 'an unidentified caller';
        if (stripSkipRecordChanges) {
            LogError(
                `Ignoring SkipRecordChanges on a ${entityName} delete requested by ${caller}: ` +
                `the Record Change (audit) row cannot be suppressed over the wire.`
            );
        }
        if (stripReplayOnly) {
            LogError(
                `Ignoring ReplayOnly on a ${entityName} delete requested by ${caller}: ` +
                `ReplayOnly cannot bypass delete permission/RLS checks or trigger post-delete hooks over the wire.`
            );
        }
        if (stripIsParentEntityDelete) {
            LogError(
                `Ignoring IsParentEntityDelete on a ${entityName} delete requested by ${caller}: ` +
                `IS-A upward parent-delete flags are server-internal and cannot be set over the wire.`
            );
        }
        if (stripIsChildCascadeDelete) {
            LogError(
                `Ignoring IsChildCascadeDelete on a ${entityName} delete requested by ${caller}: ` +
                `IS-A downward cascade flags are server-internal and cannot be set over the wire.`
            );
        }
        return {
            ...options,
            ...(stripSkipRecordChanges ? { SkipRecordChanges: false } : {}),
            ...(stripReplayOnly ? { ReplayOnly: false } : {}),
            ...(stripIsParentEntityDelete ? { IsParentEntityDelete: false } : {}),
            ...(stripIsChildCascadeDelete ? { IsChildCascadeDelete: false } : {}),
        };
    }
}