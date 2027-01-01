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
import {
    MobileModulePluginRegistry,
    type MobileDeepLinkMatch,
} from '@/host/BaseMobileModulePlugin';
import { BuildExpoRouterHrefForPluginMatch } from '@/navigation/plugin-deep-link-matcher';

/** Typed Expo Router navigation destination produced from an OS notification tap. */
export type MobileDeepLinkTarget =
    | { readonly IsPluginRoute?: false; readonly Pathname: '/chat/[id]'; readonly Params: { readonly Id: string } }
    | { readonly IsPluginRoute?: false; readonly Pathname: '/explorer/dashboard/[id]'; readonly Params: { readonly Id: string } }
    | { readonly IsPluginRoute?: false; readonly Pathname: '/explorer/record/[id]'; readonly Params: { readonly Id: string; readonly Entity?: string } }
    | { readonly IsPluginRoute?: false; readonly Pathname: '/apps/[appId]'; readonly Params: { readonly AppId: string } }
    | {
          readonly IsPluginRoute?: false;
          readonly Pathname: '/(tabs)/(inbox)/inbox';
          readonly Params?: { readonly NotificationId?: string; readonly ThreadKey?: string };
      }
    | { readonly IsPluginRoute: true; readonly Pathname: string; readonly Params?: Readonly<Record<string, string>> };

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
    const inboxUrl = readStringField(data, 'InboxUrl') ?? readStringField(data, 'inboxUrl');
    const notificationId = readStringField(data, 'NotificationID') ?? readStringField(data, 'notificationId');
    const parsedConfig = parseConfigObject(
        (Reflect.get(data, 'Config') ?? Reflect.get(data, 'resourceConfiguration')) as RuntimeValue,
    );
    const configEntries: JsonObject = { ...(parsedConfig ?? {}) };
    if (notificationId) {
        configEntries.notificationId = notificationId;
    }
    if (inboxUrl) {
        configEntries.inboxUrl = inboxUrl;
    }
    const config: JsonObject | undefined =
        Object.keys(configEntries).length > 0 ? configEntries : undefined;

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

function readConfigString(config: JsonObject | undefined, ...keys: string[]): string | undefined {
    if (!config) return undefined;
    for (const key of keys) {
        const val = config[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function isSafeRouteSegment(segment: string): boolean {
    if (!segment || segment === '.' || segment === '..') {
        return false;
    }
    if (CONTROL_CHAR_PATTERN.test(segment) || segment.includes('/') || segment.includes('\\')) {
        return false;
    }
    return true;
}

function decodeSafePathSegments(pathname: string): string[] | null {
    const rawSegments = pathname.split('/').filter(Boolean);
    const decoded: string[] = [];
    for (const raw of rawSegments) {
        if (raw === '.' || raw === '..' || CONTROL_CHAR_PATTERN.test(raw)) {
            return null;
        }
        let value: string;
        try {
            value = decodeURIComponent(raw).trim();
        } catch {
            return null;
        }
        if (!isSafeRouteSegment(value)) {
            return null;
        }
        decoded.push(value);
    }
    return decoded;
}

function readSafeQueryParam(query: URLSearchParams, ...keys: string[]): string | undefined {
    for (const key of keys) {
        const raw = query.get(key)?.trim();
        if (raw && isSafeRouteSegment(raw)) {
            return raw;
        }
    }
    return undefined;
}

const KNOWN_ROUTE_HEADS = new Set([
    'chat',
    'conversations',
    'conversation',
    'dashboard',
    'dashboards',
    'record',
    'records',
    'apps',
    'app',
    'explorer',
    'resource',
    'inbox',
]);

function normalizePathAndQuery(rawPathOrUrl: string): { Path: string; Query: URLSearchParams } | null {
    const trimmed = rawPathOrUrl.trim();
    if (!trimmed || CONTROL_CHAR_PATTERN.test(trimmed)) return null;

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

function unwrapPrefixSegments(segments: string[]): string[] {
    let cursor = segments;
    if (
        cursor.length >= 2 &&
        cursor[0].toLowerCase() === 'app' &&
        cursor[1].toLowerCase() === 'inbox'
    ) {
        return cursor.slice(1);
    }
    if (cursor.length >= 3 && cursor[0].toLowerCase() === 'app' && KNOWN_ROUTE_HEADS.has(cursor[1].toLowerCase())) {
        cursor = cursor.slice(1);
    }
    if (
        cursor.length >= 3 &&
        (cursor[0].toLowerCase() === 'explorer' || cursor[0].toLowerCase() === 'resource') &&
        KNOWN_ROUTE_HEADS.has(cursor[1].toLowerCase())
    ) {
        cursor = cursor.slice(1);
    }
    return cursor;
}

function matchPathRoute(
    pathAndQuery: { Path: string; Query: URLSearchParams },
    fallbackEntity?: string,
): MobileDeepLinkTarget | null {
    const rawSegments = decodeSafePathSegments(pathAndQuery.Path);
    if (!rawSegments || rawSegments.length === 0) {
        return null;
    }

    const segments = unwrapPrefixSegments(rawSegments);
    const head = segments[0]?.toLowerCase();
    const rest = segments.slice(1);
    if (!head) {
        return null;
    }

    if (head === 'inbox') {
        const notificationId = readSafeQueryParam(pathAndQuery.Query, 'notification', 'notificationId', 'NotificationID');
        const threadKey = rest.length === 1 && IsNonEmptyString(rest[0]) ? rest[0] : undefined;
        if (rest.length > 1) {
            return null;
        }
        const params: { readonly NotificationId?: string; readonly ThreadKey?: string } = {
            ...(notificationId ? { NotificationId: notificationId } : {}),
            ...(threadKey ? { ThreadKey: threadKey } : {}),
        };
        return {
            Pathname: '/(tabs)/(inbox)/inbox',
            ...(Object.keys(params).length > 0 ? { Params: params } : {}),
        };
    }
    if (head === 'chat' || head === 'conversations' || head === 'conversation') {
        if (rest.length === 0 || (head === 'chat' && rest.length === 1 && rest[0].toLowerCase() === 'conversations')) {
            const convId = readSafeQueryParam(pathAndQuery.Query, 'conversationId', 'ConversationID');
            return convId ? { Pathname: '/chat/[id]', Params: { Id: convId } } : null;
        }
        return rest.length === 1 && IsNonEmptyString(rest[0])
            ? { Pathname: '/chat/[id]', Params: { Id: rest[0] } }
            : null;
    }
    if (head === 'dashboard' || head === 'dashboards') {
        return rest.length === 1 && IsNonEmptyString(rest[0])
            ? { Pathname: '/explorer/dashboard/[id]', Params: { Id: rest[0] } }
            : null;
    }
    if (head === 'record' || head === 'records') {
        if (rest.length === 2 && IsNonEmptyString(rest[0]) && IsNonEmptyString(rest[1])) {
            return {
                Pathname: '/explorer/record/[id]',
                Params: { Id: rest[1], Entity: rest[0] },
            };
        }
        if (rest.length === 1 && IsNonEmptyString(rest[0])) {
            const entity = readSafeQueryParam(pathAndQuery.Query, 'entity', 'Entity') || fallbackEntity;
            return {
                Pathname: '/explorer/record/[id]',
                Params: entity ? { Id: rest[0], Entity: entity } : { Id: rest[0] },
            };
        }
        return null;
    }
    if (head === 'apps' || head === 'app') {
        return rest.length === 1 && IsNonEmptyString(rest[0])
            ? { Pathname: '/apps/[appId]', Params: { AppId: rest[0] } }
            : null;
    }

    return null;
}

function resolveFromResourceTypeName(
    resourceTypeName: string | undefined,
    recordId: string | undefined,
    entityName: string | undefined,
    configConvId: string | undefined,
    configDashId: string | undefined,
    configAppId: string | undefined,
    configEntity: string | undefined,
): MobileDeepLinkTarget | null {
    const normalized = resourceTypeName?.trim().toLowerCase();
    if (!normalized) {
        return null;
    }
    if (normalized === 'dashboards' || normalized === 'dashboard') {
        const id = recordId ?? configDashId;
        return id ? { Pathname: '/explorer/dashboard/[id]', Params: { Id: id } } : null;
    }
    if (normalized === 'conversations' || normalized === 'conversation') {
        const id = configConvId ?? recordId;
        return id ? { Pathname: '/chat/[id]', Params: { Id: id } } : null;
    }
    if (normalized === 'applications' || normalized === 'application' || normalized === 'apps' || normalized === 'app') {
        const appId = recordId ?? configAppId;
        return appId ? { Pathname: '/apps/[appId]', Params: { AppId: appId } } : null;
    }
    if (normalized === 'lists' || normalized === 'list') {
        return recordId ? { Pathname: '/explorer/record/[id]', Params: { Id: recordId, Entity: 'MJ: Lists' } } : null;
    }
    if (normalized === 'collections' || normalized === 'collection') {
        return recordId ? { Pathname: '/explorer/record/[id]', Params: { Id: recordId, Entity: 'MJ: Collections' } } : null;
    }
    if (normalized === 'records' || normalized === 'record') {
        if (!recordId) return null;
        const effectiveEntity = entityName?.trim() || configEntity;
        return {
            Pathname: '/explorer/record/[id]',
            Params: effectiveEntity ? { Id: recordId, Entity: effectiveEntity } : { Id: recordId },
        };
    }
    return null;
}

function resolveFromEntityAndRecord(
    entityName: string | undefined,
    resourceTypeId: string | undefined,
    recordId: string | undefined,
    config: JsonObject | undefined,
): MobileDeepLinkTarget | null {
    const cleanEntity = entityName?.trim().toLowerCase() ?? '';
    const configConvId = readConfigString(config, 'conversationId', 'ConversationID', 'ConversationId');
    const configDashId = readConfigString(config, 'dashboardId', 'DashboardID', 'DashboardId');
    const configAppId = readConfigString(config, 'appId', 'AppID', 'AppId');
    const configEntity = readConfigString(config, 'Entity', 'entity', 'EntityName', 'entityName');
    const configResourceTypeName = readConfigString(
        config,
        'ResourceTypeName',
        'resourceTypeName',
        'DomainName',
        'domainName',
        'type',
        'Type',
    );
    const effectiveRecordId = recordId ?? readConfigString(config, 'ResourceRecordID', 'resourceRecordId');

    if (cleanEntity === 'mj: conversations' || cleanEntity === 'conversations') {
        const id = effectiveRecordId ?? configConvId;
        return id ? { Pathname: '/chat/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: conversation details' || cleanEntity === 'conversation details') {
        const id = configConvId ?? effectiveRecordId;
        return id ? { Pathname: '/chat/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: dashboards' || cleanEntity === 'dashboards') {
        const id = effectiveRecordId ?? configDashId;
        return id ? { Pathname: '/explorer/dashboard/[id]', Params: { Id: id } } : null;
    }
    if (cleanEntity === 'mj: applications' || cleanEntity === 'applications') {
        const appId = effectiveRecordId ?? configAppId;
        return appId ? { Pathname: '/apps/[appId]', Params: { AppId: appId } } : null;
    }

    const byResourceType = resolveFromResourceTypeName(
        configResourceTypeName,
        effectiveRecordId,
        entityName,
        configConvId,
        configDashId,
        configAppId,
        configEntity,
    );
    if (byResourceType) {
        return byResourceType;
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

    if (effectiveRecordId) {
        const effectiveEntity = entityName?.trim() || configEntity;
        // Fail closed when a non-record ResourceTypeId was supplied without an identifiable entity or resource type.
        if (resourceTypeId && !effectiveEntity) {
            return null;
        }
        return {
            Pathname: '/explorer/record/[id]',
            Params: effectiveEntity ? { Id: effectiveRecordId, Entity: effectiveEntity } : { Id: effectiveRecordId },
        };
    }

    return null;
}

function buildPluginDeepLinkTarget(match: MobileDeepLinkMatch): MobileDeepLinkTarget {
    const href = BuildExpoRouterHrefForPluginMatch(match);
    return {
        Pathname: href.pathname,
        ...(href.params ? { Params: href.params } : {}),
        IsPluginRoute: true,
    };
}

/**
 * Resolves a validated {@link OSNotificationDeepLink} into a strongly typed Expo Router
 * {@link MobileDeepLinkTarget}, or `null` if invalid or unrecognized.
 * Consults built-in companion routes first and falls back to enabled
 * {@link MobileModulePluginRegistry} deep-link handlers.
 */
export function ResolveMobileRouteFromDeepLink(
    deepLink: OSNotificationDeepLink | null | undefined,
    enabledModules?: readonly string[] | null,
): MobileDeepLinkTarget | null {
    if (!deepLink || !IsOSNotificationDeepLink(deepLink as RuntimeValue)) {
        return null;
    }

    const fallbackEntity =
        deepLink.EntityName ??
        readConfigString(deepLink.Config, 'Entity', 'entity', 'EntityName', 'entityName');

    if (deepLink.Route) {
        const parsed = normalizePathAndQuery(deepLink.Route);
        const target = parsed ? matchPathRoute(parsed, fallbackEntity) : null;
        if (target) return target;
        const pluginMatch = MobileModulePluginRegistry.Instance.MatchDeepLink(deepLink.Route, enabledModules);
        if (pluginMatch) {
            return buildPluginDeepLinkTarget(pluginMatch);
        }
    }

    if (deepLink.Url) {
        const parsed = normalizePathAndQuery(deepLink.Url);
        const target = parsed ? matchPathRoute(parsed, fallbackEntity) : null;
        if (target) return target;
        const pluginMatch = MobileModulePluginRegistry.Instance.MatchDeepLink(deepLink.Url, enabledModules);
        if (pluginMatch) {
            return buildPluginDeepLinkTarget(pluginMatch);
        }
    }

    const entityTarget = resolveFromEntityAndRecord(
        deepLink.EntityName,
        deepLink.ResourceTypeId,
        deepLink.ResourceRecordId,
        deepLink.Config,
    );
    if (entityTarget) {
        return entityTarget;
    }

    // Fallback to inboxUrl only after resource entity/record deep-linking returns null
    // (e.g. TitleOnly/Generic privacy pushes or notifications without a resource target).
    const fallbackInboxUrl = readConfigString(deepLink.Config, 'inboxUrl', 'InboxUrl');
    if (fallbackInboxUrl && IsOSNotificationDeepLink({ Url: fallbackInboxUrl })) {
        const parsed = normalizePathAndQuery(fallbackInboxUrl);
        const inboxTarget = parsed ? matchPathRoute(parsed, fallbackEntity) : null;
        if (inboxTarget) {
            return inboxTarget;
        }
    }

    const fallbackNotificationId = readConfigString(deepLink.Config, 'notificationId', 'NotificationID');
    if (fallbackNotificationId && isSafeRouteSegment(fallbackNotificationId)) {
        return {
            Pathname: '/(tabs)/(inbox)/inbox',
            Params: { NotificationId: fallbackNotificationId },
        };
    }

    return null;
}
