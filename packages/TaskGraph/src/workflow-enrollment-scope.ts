/**
 * @fileoverview Carries the REQUEST-SPECIFIC authorization scope of an enrollment request across the
 * WorkQueue boundary, so the worker acts with exactly the restrictions the originating request had.
 *
 * MJ stamps per-request restrictions on a CLONED `UserInfo` (see `securityInfo.ts` — API-key
 * `APIKeyRowFilters`, `APIKeyActingContext`, magic-link / support / impersonation / widget-guest /
 * tenant contexts). Only the user ID crosses the queue, and the worker resolves the SHARED cached
 * user for that ID — which carries none of them. Rebuilding the principal from the ID alone would
 * silently widen what the graph may read and do (fail OPEN).
 *
 * The rule, both sides:
 *
 * - **Plain-data API-key scope is carried.** `APIKeyRowFilters` (the key's RLS ceiling) and
 *   `APIKeyActingContext` (the `{{Acting*}}` token values) are plain data; {@link CaptureRequesterScope}
 *   copies them into the chunk, and the worker re-stamps them on a FRESH CLONE of the resolved user
 *   ({@link ApplyRequesterScope}) before anything runs as the requester.
 * - **Everything else fails closed at the request.** A request carrying a context the worker cannot
 *   reconstruct faithfully (magic-link scope, anonymous magic-link session, support-access scope, an
 *   impersonation session, a widget-guest session, a tenant context) is REFUSED by `EnrollAudience`
 *   rather than enrolled with fewer restrictions.
 * - **The wire form is validated strictly.** {@link ParseRequesterScope} accepts only the exact
 *   shape {@link CaptureRequesterScope} produces; an unknown key, a malformed binding or a wrong type
 *   is a tampered / unrecognized scope and the chunk is refused (dead-lettered), never run unscoped.
 *
 * @module @memberjunction/task-graph
 */
import { type APIKeyActingContext, type APIKeyRowFilterBinding, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';

/** The request-specific restrictions an enrollment chunk carries for its requester. */
export interface WorkflowEnrollmentRequesterScope {
    /** The API key's row-filter bindings (`null` = the request was not API-key scoped). */
    APIKeyRowFilters: APIKeyRowFilterBinding[] | null;
    /** The API key's acting context (`null` = none). */
    APIKeyActingContext: APIKeyActingContext | null;
}

/** Permission types an API-key row-filter binding may constrain. */
const BINDING_PERMISSION_TYPES: ReadonlyArray<APIKeyRowFilterBinding['PermissionType']> = ['Read', 'Create', 'Update', 'Delete'];

/** Keys a carried scope may have — anything else is unrecognized and refused. */
const SCOPE_KEYS: ReadonlyArray<keyof WorkflowEnrollmentRequesterScope> = ['APIKeyRowFilters', 'APIKeyActingContext'];

/** Keys a binding may have. */
const BINDING_KEYS: ReadonlyArray<keyof APIKeyRowFilterBinding> = ['EntityID', 'PermissionType', 'FilterID'];

/** Scalar acting-context keys (each a string when present). */
const ACTING_SCALAR_KEYS = ['ActingOrganizationID', 'ActingPersonID', 'ActingScopeID'] as const;

/** List-capable acting-context key (an array of strings when present). */
const ACTING_LIST_KEY = 'ActingCompanyIDs';

/**
 * Captures the requester's carried scope from the REQUEST's `UserInfo`, or explains why the request
 * cannot be enrolled asynchronously (see the module doc for which contexts are refused).
 */
export function CaptureRequesterScope(user: UserInfo): { Scope: WorkflowEnrollmentRequesterScope | null } | { Error: string } {
    const unsupported: string[] = [];
    if (user.MagicLinkScope) unsupported.push('a magic-link resource scope');
    if (user.IsMagicLinkAnonymous) unsupported.push('an anonymous magic-link session');
    if (user.SupportAccessScope) unsupported.push('a support-access scope');
    if (user.ImpersonationContext) unsupported.push('an impersonation session');
    if (user.WidgetGuestContext) unsupported.push('a web-widget guest session');
    if (user.TenantContext) unsupported.push('a tenant context');
    if (unsupported.length > 0) {
        return {
            Error:
                `This request carries ${unsupported.join(', ')}, which an asynchronous workflow enrollment cannot reproduce ` +
                'in its worker; enrolling would run the journey with fewer restrictions than the request had, so it is refused.',
        };
    }
    const filters = user.APIKeyRowFilters;
    const acting = user.APIKeyActingContext;
    if (!filters && !acting) return { Scope: null };
    const scope: WorkflowEnrollmentRequesterScope = {
        APIKeyRowFilters: filters ? filters.map((b) => ({ EntityID: b.EntityID, PermissionType: b.PermissionType, FilterID: b.FilterID })) : null,
        APIKeyActingContext: acting ? copyActingContext(acting) : null,
    };
    // Round-trip through the strict parser so the request side can never emit a scope the worker refuses.
    const reparsed = ParseRequesterScope(scope);
    return 'Error' in reparsed ? { Error: `The request's API-key scope cannot be carried: ${reparsed.Error}` } : reparsed;
}

/**
 * Strictly validates a carried scope off the wire. `null` / `undefined` means "no request-specific
 * restrictions". Anything malformed or unrecognized is an error (the chunk must be refused).
 */
export function ParseRequesterScope(raw: unknown): { Scope: WorkflowEnrollmentRequesterScope | null } | { Error: string } {
    if (raw === null || raw === undefined) return { Scope: null };
    if (!isPlainObject(raw)) return { Error: 'RequesterScope must be a JSON object or null.' };
    const unknownKey = Object.keys(raw).find((k) => !SCOPE_KEYS.some((known) => known === k));
    if (unknownKey) return { Error: `RequesterScope carries an unrecognized key '${unknownKey}'.` };

    const filtersRaw = raw['APIKeyRowFilters'];
    let filters: APIKeyRowFilterBinding[] | null = null;
    if (filtersRaw !== null && filtersRaw !== undefined) {
        if (!Array.isArray(filtersRaw)) return { Error: 'RequesterScope.APIKeyRowFilters must be an array or null.' };
        filters = [];
        for (const [i, entry] of filtersRaw.entries()) {
            const binding = parseBinding(entry);
            if ('Error' in binding) return { Error: `RequesterScope.APIKeyRowFilters[${i}]: ${binding.Error}` };
            filters.push(binding.Binding);
        }
    }

    const actingRaw = raw['APIKeyActingContext'];
    let acting: APIKeyActingContext | null = null;
    if (actingRaw !== null && actingRaw !== undefined) {
        const parsed = parseActingContext(actingRaw);
        if ('Error' in parsed) return { Error: `RequesterScope.APIKeyActingContext: ${parsed.Error}` };
        acting = parsed.Context;
    }
    if (!filters && !acting) return { Scope: null };
    return { Scope: { APIKeyRowFilters: filters, APIKeyActingContext: acting } };
}

/**
 * Returns the principal the worker must act as: the resolved (shared, cached) user when no scope was
 * carried, otherwise a FRESH CLONE with the carried restrictions stamped on — never the shared
 * instance, which every concurrent session of the same user reads.
 */
export function ApplyRequesterScope(user: UserInfo, scope: WorkflowEnrollmentRequesterScope | null, provider: IMetadataProvider | null): UserInfo {
    if (!scope) return user;
    const clone = new UserInfo(provider, { ...user, _UserRoles: undefined, UserRoles: user.UserRoles });
    clone.APIKeyRowFilters = scope.APIKeyRowFilters ? scope.APIKeyRowFilters.map((b) => ({ ...b })) : undefined;
    clone.APIKeyActingContext = scope.APIKeyActingContext ? copyActingContext(scope.APIKeyActingContext) : undefined;
    return clone;
}

function parseBinding(raw: unknown): { Binding: APIKeyRowFilterBinding } | { Error: string } {
    if (!isPlainObject(raw)) return { Error: 'must be a JSON object.' };
    const unknownKey = Object.keys(raw).find((k) => !BINDING_KEYS.some((known) => known === k));
    if (unknownKey) return { Error: `unrecognized key '${unknownKey}'.` };
    const entityID = raw['EntityID'];
    const filterID = raw['FilterID'];
    const permission = BINDING_PERMISSION_TYPES.find((p) => p === raw['PermissionType']);
    if (typeof entityID !== 'string' || !IsValidUUID(entityID)) return { Error: 'EntityID must be a UUID.' };
    if (typeof filterID !== 'string' || !IsValidUUID(filterID)) return { Error: 'FilterID must be a UUID.' };
    if (!permission) return { Error: `PermissionType must be one of ${BINDING_PERMISSION_TYPES.join(', ')}.` };
    return { Binding: { EntityID: entityID, PermissionType: permission, FilterID: filterID } };
}

function parseActingContext(raw: unknown): { Context: APIKeyActingContext } | { Error: string } {
    if (!isPlainObject(raw)) return { Error: 'must be a JSON object.' };
    const context: APIKeyActingContext = {};
    for (const key of Object.keys(raw)) {
        const value = raw[key];
        const scalar = ACTING_SCALAR_KEYS.find((k) => k === key);
        if (scalar) {
            if (value === undefined || value === null) continue;
            if (typeof value !== 'string') return { Error: `${key} must be a string.` };
            context[scalar] = value;
            continue;
        }
        if (key === ACTING_LIST_KEY) {
            if (value === undefined || value === null) continue;
            if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string')) return { Error: `${key} must be an array of strings.` };
            context.ActingCompanyIDs = [...value];
            continue;
        }
        return { Error: `unrecognized key '${key}'.` };
    }
    return { Context: context };
}

function copyActingContext(acting: APIKeyActingContext): APIKeyActingContext {
    const copy: APIKeyActingContext = {};
    for (const key of ACTING_SCALAR_KEYS) {
        const value = acting[key];
        if (value !== undefined) copy[key] = value;
    }
    if (acting.ActingCompanyIDs) copy.ActingCompanyIDs = [...acting.ActingCompanyIDs];
    return copy;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
