import { LimitsConfigResolver, type UserInfo } from '@memberjunction/core';
import type { UserPayload } from '../types.js';
import { IsScopeLimitedPrincipal } from './scopeLimitedPrincipal.js';

const DEFAULT_VECTOR_BATCH_SIZE = 50; // Preserve the existing list, embedding and upsert batch size.

export function RequireAdministrativeAccess(payload: UserPayload | undefined): UserInfo {
    const user: UserInfo | undefined = payload?.userRecord;
    // Only system-key authentication stamps isSystemUser. Ordinary API key payloads
    // carry no proof of unrestricted access, even when their user is an Owner.
    const payloadFlags = payload as (UserPayload & { isAnonymousGuestMeeting?: boolean }) | undefined;
    const userFlags = user as (UserInfo & { APIKeyRowFilters?: unknown[] }) | undefined;
    if (!payload || !user?.ID?.trim() || user.IsActive === false || IsScopeLimitedPrincipal(user) ||
        payloadFlags?.isAnonymousGuestMeeting === true ||
        (Array.isArray(userFlags?.APIKeyRowFilters) && userFlags.APIKeyRowFilters.length > 0) ||
        payload.ElevatedFrom ||
        payload.apiKeyId != null || payload.apiKeyHash != null ||
        (payload.isSystemUser !== true && (payload.apiKey != null || user.Type?.trim().toLowerCase() !== 'owner'))) {
        throw new Error('Administrative access required.');
    }
    return user;
}

export function ResolveVectorBatchSize(requested: number | null | undefined, maximum = LimitsConfigResolver.Instance.ReadPolicy.MaxVectorBatchSize): number {
    const size = requested ?? DEFAULT_VECTOR_BATCH_SIZE;
    if (!Number.isSafeInteger(maximum) || !Number.isSafeInteger(size) || size <= 0 || size > maximum) {
        throw new Error('Invalid vector batch size.');
    }
    return size;
}
