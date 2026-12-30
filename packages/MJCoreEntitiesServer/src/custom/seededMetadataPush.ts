/**
 * @fileoverview The explicit server operation that marks a metadata push (`mj sync push`).
 *
 * Content a metadata push writes is seeded content under D55, not an edit: an `Approved` row with no
 * stored fingerprint that a push changes is not recorded before the write (the run gate records the
 * pushed definition the first time the row is evaluated). Writes made for a user — a client's own
 * request, or an agent's action — are still recorded before the write.
 *
 * The push is identified by this operation frame, never by the acting user. The check reads only the
 * effective authority frames, so a client CRUD boundary entered inside the push masks it.
 */
import { BaseEntity, ServerOperationScopeManager } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';

/** Operation key of the frame {@link RunAsMetadataPush} enters. No entity policy allows it, so it grants no write authority. */
export const METADATA_PUSH_OPERATION_KEY = 'MetadataSync.Push';

/** Runs `fn` as a metadata push: saves it makes (and work it awaits) read {@link IsMetadataPushInProgress} as true. */
export function RunAsMetadataPush<T>(fn: () => T): T {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: METADATA_PUSH_OPERATION_KEY, source: 'ServerEngine', allowedEntities: [] },
        fn,
    );
}

/** True when the code running now is inside {@link RunAsMetadataPush} and not inside a client CRUD boundary entered since. */
export function IsMetadataPushInProgress(): boolean {
    return ServerOperationScopeManager.Instance.GetEffectiveAuthorityFrames().some((frame) => frame.operationKey === METADATA_PUSH_OPERATION_KEY);
}

/** The fields each record's metadata file states, held per entity object for the save push makes of it. */
class MetadataPushStatedFields extends BaseSingleton<MetadataPushStatedFields> {
    private readonly fieldsByEntity = new WeakMap<BaseEntity, ReadonlySet<string>>();

    protected constructor() {
        super();
    }

    public static get Instance(): MetadataPushStatedFields {
        return super.getInstance<MetadataPushStatedFields>();
    }

    public Set(entity: BaseEntity, fieldNames: Iterable<string>): void {
        this.fieldsByEntity.set(entity, new Set(Array.from(fieldNames, (name) => name.trim().toLowerCase())));
    }

    public Get(entity: BaseEntity): ReadonlySet<string> | undefined {
        return this.fieldsByEntity.get(entity);
    }
}

/**
 * Records which fields the metadata file states for `entity`, before push saves it. `EntityField.Dirty`
 * cannot tell a field the file states with its stored value from a field the file leaves out.
 */
export function SetMetadataPushStatedFields(entity: BaseEntity, fieldNames: Iterable<string>): void {
    MetadataPushStatedFields.Instance.Set(entity, fieldNames);
}

/** True when a metadata push is saving `entity` now and its file states `fieldName` (matched without case). */
export function IsStatedByMetadataPush(entity: BaseEntity, fieldName: string): boolean {
    return IsMetadataPushInProgress() && MetadataPushStatedFields.Instance.Get(entity)?.has(fieldName.trim().toLowerCase()) === true;
}
