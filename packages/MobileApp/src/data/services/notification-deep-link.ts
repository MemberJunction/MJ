/**
 * @fileoverview Pure notification tap deep-link parser & Expo Router target resolver.
 *
 * Bridges both the L0 {@link OSNotificationDeepLink} contract (`@memberjunction/interactive-component-types`)
 * and `NotificationEngine.buildPushMessage`'s flat push `data` payload to MobileApp's Expo Router routes:
 *   - `/chat/[id]`
 *   - `/explorer/record/[id]` (with `entity` param when known)
 *   - `/explorer/dashboard/[id]`
 *   - `/apps/[appId]`
 *
 * Validates all routes/URLs through `IsOSNotificationDeepLink` so unsafe schemes (`javascript:`,
 * `data:`, `file:`, protocol-relative URLs, control chars) are rejected fail-closed.
 */

import {
    IsJsonObject,
    IsNonEmptyString,
    IsOSNotificationDeepLink,
    IsPlainObject,
    type JsonObject,
    type OSNotificationDeepLink,
    type RuntimeValue,
} from '@memberjunction/interactive-component-types';

/** Typed Expo Router navigation destination produced from an OS notification tap. */
export type MobileDeepLinkTarget =
    | { readonly Pathname: '/chat/[id]'; readonly Params: { readonly Id: string } }
    | { readonly Pathname: '/explorer/dashboard/[id]'; readonly Params: { readonly Id: string } }
    | { readonly Pathname: '/explorer/record/[id]'; readonly Params: { readonly Id: string; readonly Entity?: string } }
    | { readonly Pathname: '/apps/[appId]'; readonly Params: { readonly AppId: string } };

function readStringField(obj: object, key: string): string | undefined {
    const val = Reflect.get(obj, key);
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function parseConfigObject(raw: RuntimeValue): JsonObject | undefined {
    if (IsJsonObject(raw)) {
        return raw;
    }
    if (typeof raw === 'string' && raw.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(raw) as RuntimeValue;
            return IsJsonObject(parsed) ? parsed : undefined;
        } catch {
            return undefined;
        }
    }
    return undefined;
}

/**
 * Extracts a validated {@link OSNotificationDeepLink} from a push notification's `data` bag.
 * Accepts either a nested `DeepLink`/`deepLink` object or the flat fields emitted by
 * `NotificationEngine.buildPushMessage` (`resourceEntityName`, `resourceRecordId`,
 * `resourceTypeId`, `resourceConfiguration`, `route`, `url`).
 */
export function ExtractDeepLinkFromNotificationData(
    data: RuntimeValue,
): OSNotificationDeepLink | null {
    if (!IsPlainObject(data)) {
        return null;
    }

    const nested = Reflect.get(data, 'DeepLink') ?? Reflect.get(data, 'deepLink');
    if (nested !== undefined) {
        return IsOSNotificationDeepLink(nested as RuntimeValue) ? nested : null;
    }

    const entityName = readStringField(data, 'EntityName') ?? readStringField(data, 'resourceEntityName');
    const resourceTypeId = readStringField(data, 'ResourceTypeId') ?? readStringField(data, 'resourceTypeId');
    const resourceRecordId = readStringField(data, 'ResourceRecordId') ?? readStringField(data, 'resourceRecordId');
    const route = readStringField(data, 'Route') ?? readStringField(data, 'route');
    const url = readStringField(data, 'Url') ?? readStringField(data, 'url');
    const config = parseConfigObject(
        (Reflect.get(data, 'Config') ?? Reflect.get(data, 'resourceConfiguration')) as RuntimeValue,
    );

    if (!entityName && !resourceTypeId && !resourceRecordId && !route && !url && !config) {
        return null;
    }

    const candidate: OSNotificationDeepLink = {
        ...(entityName ? { EntityName: entityName } : {}),
        ...(resourceTypeId ? { ResourceTypeId: resourceTypeId } : {}),
        ...(resourceRecordId ? { ResourceRecordId: resourceRecordId } : {}),
        ...(route ? { Route: route } : {}),
        ...(url ? { Url: url } : {}),
        ...(config ? { Config: config } : {}),
    };

    return IsOSNotificationDeepLink(candidate as RuntimeValue) ? candidate : null;
}

function normalizePathAndQuery(rawPathOrUrl: string): { Path: string; Query: URLSearchParams } | null {
    const trimmed = rawPathOrUrl.trim();
    if (!trimmed) return null;

    if (trimmed.includes('://')) {
        try {
            const parsed = new URL(trimmed);
            // Custom schemes like `memberjunction://chat/123` place `chat` in `host` and `/123` in `pathname`.
            const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
            const combined = isHttp
                ? parsed.pathname
                : `/${[parsed.host, parsed.pathname.replace(/^\/+/, '')].filter(Boolean).join('/')}`;
            return { Path: combined, Query: parsed.searchParams };
        } catch {
            return null;
        }
    }

    const [pathPart, queryPart = ''] = trimmed.split('?');
    const normalizedPath = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
    return { Path: normalizedPath, Query: new URLSearchParams(queryPart) };
}

function matchPathRoute(
    pathAndQuery: { Path: string; Query: URLSearchParams },
    fallbackEntity?: string,
): MobileDeepLinkTarget | null {
    const segments = pathAndQuery.Path.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
    if (segments.length < 2) {
        return null;
    }

    // Strip optional leading `/app` or `/explorer` prefix for canonical matching.
    let offset = 0;
    if (segments[0].toLowerCase() === 'app' || segments[0].toLowerCase() === 'explorer') {
        offset = 1;
    }

    const head = segments[offset]?.toLowerCase();
    const id = segments[offset + 1];
    if (!head || !IsNonEmptyString(id)) {
        return null;
    }

    if (head === 'chat' || head === 'conversations' || head === 'conversation') {
        return { Pathname: '/chat/[id]', Params: { Id: id } };
    }
    if (head === 'dashboard' || head === 'dashboards') {
        return { Pathname: '/explorer/dashboard/[id]', Params: { Id: id } };
    }
    if (head === 'record' || head === 'records') {
        const entity = pathAndQuery.Query.get('entity')?.trim() || fallbackEntity;
        return {
            Pathname: '/explorer/record/[id]',
            Params: entity ? { Id: id, Entity: entity } : { Id: id },
        };
    }
    if (head === 'apps' || head === 'app') {
        return { Pathname: '/apps/[appId]', Params: { AppId: id } };
    }

    return null;
}

function resolveFromEntityAndRecord(
    entityName: string | undefined,
    recordId: string | undefined,
    config: JsonObject | undefined,
): MobileDeepLinkTarget | null {
    const cleanEntity = entityName?.trim().toLowerCase() ?? '';
    const configConvId = config && typeof config['conversationId'] === 'string' ? config['conversationId'].trim() : undefined;
    const configDashId = config && typeof config['dashboardId'] === 'string' ? config['dashboardId'].trim() : undefined;
    const configAppId = config && typeof config['appId'] === 'string' ? config['appId'].trim() : undefined;
    const configEntity = config && typeof config['entityName'] === 'string' ? config['entityName'].trim() : undefined;

    if (cleanEntity === 'mj: conversations' || cleanEntity === 'conversations') {
        const id = recordId ?? configConvId;
        return id ? { Pathname: '/chat/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: conversation details' || cleanEntity === 'conversation details') {
        const id = configConvId ?? recordId;
        return id ? { Pathname: '/chat/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: dashboards' || cleanEntity === 'dashboards') {
        const id = recordId ?? configDashId;
        return id ? { Pathname: '/explorer/dashboard/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: applications' || cleanEntity === 'applications') {
        const appId = recordId ?? configAppId;
        return appId ? { Pathname: '/apps/[appId]', Params: { AppId: appId } } : null;
    }

    if (configConvId) {
        return { Pathname: '/chat/[id]', Params: { Id: configConvId } };
    }
    if (configDashId) {
        return { Pathname: '/explorer/dashboard/[id]', Params: { Id: configDashId } };
    }
    if (configAppId) {
        return { Pathname: '/apps/[appId]', Params: { AppId: configAppId } };
    }

    if (recordId) {
        const effectiveEntity = entityName?.trim() || configEntity;
        return {
            Pathname: '/explorer/record/[id]',
            Params: effectiveEntity ? { Id: recordId, Entity: effectiveEntity } : { Id: recordId },
        };
    }

    return null;
}

/**
 * Resolves a validated {@link OSNotificationDeepLink} into a strongly typed Expo Router
 * {@link MobileDeepLinkTarget}, or `null` if invalid or unrecognized.
 */
export function ResolveMobileRouteFromDeepLink(
    deepLink: OSNotificationDeepLink | null | undefined,
): MobileDeepLinkTarget | null {
    if (!deepLink || !IsOSNotificationDeepLink(deepLink as RuntimeValue)) {
        return null;
    }

    const fallbackEntity =
        deepLink.EntityName ??
        (deepLink.Config && typeof deepLink.Config['entityName'] === 'string'
            ? deepLink.Config['entityName'].trim()
            : undefined);

    if (deepLink.Route) {
        const parsed = normalizePathAndQuery(deepLink.Route);
        const target = parsed ? matchPathRoute(parsed, fallbackEntity) : null;
        if (target) return target;
    }

    if (deepLink.Url) {
        const parsed = normalizePathAndQuery(deepLink.Url);
        const target = parsed ? matchPathRoute(parsed, fallbackEntity) : null;
        if (target) return target;
    }

    return resolveFromEntityAndRecord(deepLink.EntityName, deepLink.ResourceRecordId, deepLink.Config);
}
