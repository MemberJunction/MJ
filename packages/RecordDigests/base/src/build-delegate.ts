/**
 * @fileoverview Generic per-record build authorization delegate for Record Digests.
 *
 * Mirrors `BaseArtifactPermissionDelegate` (`@memberjunction/core-entities`): downstream
 * entities opt into per-record build authorization by extending `BaseRecordDigestBuildDelegate`
 * and decorating with `@RegisterClass(BaseRecordDigestBuildDelegate, '<TargetEntityName>')`.
 *
 * Key space is strictly `TargetEntityName` (one unambiguous registration per entity);
 * delegates receive `context.DigestType` when per-digest-type rules are needed.
 *
 * @module @memberjunction/record-digests-base
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJRecordDigestTypeEntity } from '@memberjunction/core-entities';
import { MJGlobal, OptionalKeyedSpecialization } from '@memberjunction/global';

/** Reason why a non-forced Record Digest build was skipped and a stored digest returned instead. */
export type RecordDigestBuildSkippedReason = 'InsufficientBuilderAuthorization';

/** Decision returned by a `BaseRecordDigestBuildDelegate.CanBuild` implementation. */
export type DigestBuildAuthDecision = 'Allow' | 'Deny' | 'Defer';

/** Context supplied to `BaseRecordDigestBuildDelegate.CanBuild`. */
export interface RecordDigestBuildAuthContext {
    DigestType: MJRecordDigestTypeEntity;
    TargetEntityName: string;
    TargetRecordID: string;
    ForceRefresh: boolean;
    TriggerSource: 'Interactive' | 'Process';
    Provider: IMetadataProvider;
}

/**
 * Abstract base class for entity-scoped Record Digest build authorization delegates.
 * Register concrete subclasses with `@RegisterClass(BaseRecordDigestBuildDelegate, '<TargetEntityName>')`.
 *
 * Semantics relative to `RecordDigestType.BuilderRoleID`:
 * - Layer 1 (`BuilderRoleID`) is ALWAYS evaluated first by `RecordDigestSecurityService`.
 * - Layer 2 (`BaseRecordDigestBuildDelegate`) authorizes record-level scope only and can
 *   never override a missing `BuilderRoleID`.
 * - Returning `'Deny'` or throwing an error refuses the build (fail-closed).
 * - **Class manifest requirement:** Because an unregistered entity resolves to `null` (Layer 2
 *   open), every concrete delegate MUST be retained in the server class manifest / bootstrap
 *   imports so it cannot be tree-shaken away at runtime.
 */
@OptionalKeyedSpecialization()
export abstract class BaseRecordDigestBuildDelegate {
    public abstract CanBuild(
        context: RecordDigestBuildAuthContext,
        user: UserInfo,
    ): Promise<DigestBuildAuthDecision>;
}

/**
 * Resolves the highest-priority registered `BaseRecordDigestBuildDelegate` for `targetEntityName`,
 * or `null` when no delegate is registered for that entity.
 *
 * Callers registering a delegate must retain the class in the server class manifest / bootstrap
 * imports; if the class is not loaded into `MJGlobal.Instance.ClassFactory`, this returns `null`
 * and Layer 2 allows the build.
 */
export function ResolveRecordDigestBuildDelegate(
    targetEntityName: string,
): BaseRecordDigestBuildDelegate | null {
    const key = (targetEntityName ?? '').trim();
    if (!key) {
        return null;
    }
    const factory = MJGlobal.Instance.ClassFactory;
    const reg = factory.GetRegistration(BaseRecordDigestBuildDelegate, key);
    if (!reg) {
        return null;
    }
    return factory.CreateInstance<BaseRecordDigestBuildDelegate>(BaseRecordDigestBuildDelegate, key) ?? null;
}
