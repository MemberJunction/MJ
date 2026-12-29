import type { ComponentType } from 'react';
import { BaseSingleton, MJGlobal, RequiresSubclass } from '@memberjunction/global';
import type { Icons } from '@/components/Icon';

/**
 * @fileoverview Extensible Mobile Module Plugin SDK built directly on `BaseMobileResource`
 * and `MJGlobal.ClassFactory`.
 *
 * Allows both first-party MJ companion modules (`MJInbox`, `MJApprovals`) and custom
 * OpenApp / vertical modules (`BizAppsEvents`) to contribute bottom tabs, compact Home
 * cards, deep-link handlers, and session-ready hooks without modifying shell chrome.
 */

/** Icon key supported by the mobile shell's inline SVG icon set. */
export type MobileTabIconName = keyof typeof Icons;

/** One bottom-tab or hosted-surface tab contributed by a {@link BaseMobileModulePlugin}. */
export interface MobileTabContribution {
    /** URL-safe route slug, e.g. `'inbox'` or `'events-agenda'`. */
    readonly RouteSlug: string;
    /** Short label displayed under the tab icon. */
    readonly Label: string;
    /** Icon key from `Icons`. */
    readonly Icon: MobileTabIconName;
    /** Ascending tab ordering hint. */
    readonly Order: number;
    /** Optional reactive hook returning a badge count for this tab (0 hides badge). */
    readonly UseBadgeCount?: () => number;
    /** `BaseMobileResource` driver class resolved through `MJGlobal.ClassFactory`. */
    readonly ResourceDriverClass: string;
}

/** Props passed to every plugin-contributed Home card component. */
export interface MobileHomeCardProps {
    readonly BrandDisplayName: string;
    readonly ActiveServerUrl: string;
    readonly OnNavigate: (route: string) => void;
}

/** One compact Home card contributed by a {@link BaseMobileModulePlugin}. */
export interface MobileHomeCardContribution {
    /** Stable identifier for React keys and deduplication. */
    readonly CardID: string;
    /** Human-readable card title. */
    readonly Title: string;
    /** Ascending display priority (lower renders higher on Home). */
    readonly Priority: number;
    /** React component rendering the compact card body. */
    readonly Component: ComponentType<MobileHomeCardProps>;
}

/** Resolved navigation target emitted by a {@link MobileDeepLinkHandler}. */
export interface MobileDeepLinkResolution {
    /** Expo Router pathname (e.g. `'/inbox'`, `'/explorer/record/[id]'`, `'/plugin/[slug]'`). */
    readonly Route: string;
    /** Optional route/query parameters extracted from the URL. */
    readonly Params?: Readonly<Record<string, string>>;
    /** Optional `BaseMobileResource` driver class to host directly. */
    readonly DriverClass?: string;
}

/** One deep-link pattern and route resolver contributed by a {@link BaseMobileModulePlugin}. */
export interface MobileDeepLinkHandler {
    /**
     * Pattern string with `:param` segments (e.g. `'inbox/:threadKey'`, `'approval/:id'`)
     * or a `RegExp` matched against the normalized slash-separated path without leading `/`.
     */
    readonly Pattern: string | RegExp;
    /** Produces a navigation target from extracted path params, or `null` to decline. */
    readonly ResolveRoute: (
        params: Readonly<Record<string, string>>,
        rawUrl: string,
    ) => MobileDeepLinkResolution | null;
}

/** Result of matching an incoming URL against active plugins in {@link MobileModulePluginRegistry}. */
export interface MobileDeepLinkMatch {
    readonly PluginModuleKey: string;
    readonly Resolution: MobileDeepLinkResolution;
}

/** Session context handed to {@link BaseMobileModulePlugin.OnSessionReady}. */
export interface MobilePluginSessionContext {
    readonly UserID: string | null;
    readonly UserDisplayName: string | null;
    readonly BrandSlug: string;
    readonly BrandDisplayName: string;
    readonly ActiveServerUrl: string;
    readonly EnabledModules?: readonly string[];
}

/**
 * Abstract base class for every extensible Mobile Module Plugin.
 *
 * Register concrete subclasses with `@RegisterClass(BaseMobileModulePlugin, '<ModuleKey>')`
 * and reference them from the build-time manifest (`src/host/registry.ts`).
 */
@RequiresSubclass()
export abstract class BaseMobileModulePlugin {
    /** Unique module key referenced by `BrandManifest.capabilities.enabledModules`. */
    public abstract get ModuleKey(): string;

    /** Human-readable display name for diagnostics and headers. */
    public abstract get DisplayName(): string;

    /** Corresponding MJ Application slug (e.g. `'mj-inbox'`, `'bizapps-events'`). */
    public abstract get ApplicationSlug(): string;

    /**
     * Whether this plugin is enabled in default companion builds when
     * `BrandManifest.capabilities.enabledModules` is unset.
     * Opt-in OpenApp modules override this to `false`.
     */
    public get EnabledByDefault(): boolean {
        return true;
    }

    /** Tabs contributed to the mobile shell by this plugin. */
    public get TabContributions(): readonly MobileTabContribution[] {
        return [];
    }

    /** Compact Home cards contributed to the Home screen by this plugin. */
    public get HomeCardContributions(): readonly MobileHomeCardContribution[] {
        return [];
    }

    /** Deep-link URL patterns handled by this plugin. */
    public get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [];
    }

    /**
     * Optional additional `BaseMobileResource` driver classes (beyond those listed in
     * {@link TabContributions}) that this plugin authorizes deep links to render on `/plugin/[slug]`.
     */
    public get ExtraResourceDriverClasses(): readonly string[] {
        return [];
    }

    /** Lifecycle hook invoked after MJ authentication & provider setup complete. */
    public OnSessionReady(_ctx: MobilePluginSessionContext): void | Promise<void> {
        /* optional lifecycle override */
    }
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function isSafePathSegment(segment: string): boolean {
    if (!segment || segment === '.' || segment === '..') return false;
    return !CONTROL_CHAR_RE.test(segment) && !segment.includes('/') && !segment.includes('\\');
}

function normalizeDeepLinkPath(rawUrl: string): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
        return null;
    }
    let pathCandidate = trimmed;
    if (trimmed.includes('://')) {
        try {
            const parsed = new URL(trimmed);
            const protocol = parsed.protocol.toLowerCase();
            if (protocol === 'javascript:' || protocol === 'data:' || protocol === 'file:') {
                return null;
            }
            const isHttp = protocol === 'http:' || protocol === 'https:';
            pathCandidate = isHttp
                ? parsed.pathname
                : [parsed.host, parsed.pathname.replace(/^\/+/, '')].filter(Boolean).join('/');
        } catch {
            return null;
        }
    } else {
        pathCandidate = trimmed.split(/[?#]/, 1)[0] ?? '';
    }
    const segments = pathCandidate.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
    if (segments.length === 0) {
        return null;
    }
    const decoded: string[] = [];
    for (const seg of segments) {
        if (seg === '.' || seg === '..') return null;
        let value: string;
        try {
            value = decodeURIComponent(seg).trim();
        } catch {
            return null;
        }
        if (!isSafePathSegment(value)) return null;
        decoded.push(value);
    }
    return decoded.join('/');
}

function matchPattern(
    pattern: string | RegExp,
    normalizedPath: string,
): Readonly<Record<string, string>> | null {
    if (pattern instanceof RegExp) {
        const match = pattern.exec(normalizedPath);
        if (!match) return null;
        const params: Record<string, string> = {};
        if (match.groups) {
            for (const [k, v] of Object.entries(match.groups)) {
                if (typeof v === 'string') params[k] = v;
            }
        }
        match.slice(1).forEach((val, idx) => {
            if (typeof val === 'string') params[String(idx)] = val;
        });
        return params;
    }

    const patternSegments = pattern.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
    const pathSegments = normalizedPath.split('/').filter(Boolean);
    if (patternSegments.length !== pathSegments.length) {
        return null;
    }

    const params: Record<string, string> = {};
    for (let i = 0; i < patternSegments.length; i += 1) {
        const expected = patternSegments[i];
        const actual = pathSegments[i];
        if (expected.startsWith(':')) {
            const paramName = expected.slice(1).trim();
            if (!paramName || !actual) return null;
            params[paramName] = actual;
        } else if (expected.toLowerCase() !== actual.toLowerCase()) {
            return null;
        }
    }
    return params;
}

/**
 * Process-wide singleton registry resolving registered {@link BaseMobileModulePlugin}
 * subclasses via `MJGlobal.Instance.ClassFactory`.
 */
export class MobileModulePluginRegistry extends BaseSingleton<MobileModulePluginRegistry> {
    public constructor() {
        super();
    }

    /** Process-wide singleton instance backed by `GetGlobalObjectStore()`. */
    public static get Instance(): MobileModulePluginRegistry {
        return MobileModulePluginRegistry.getInstance<MobileModulePluginRegistry>();
    }

    /**
     * Instantiates all registered {@link BaseMobileModulePlugin} subclasses via
     * `MJGlobal.Instance.ClassFactory`, keeping the highest-priority registration per `ModuleKey`.
     */
    public GetAllRegisteredPlugins(): BaseMobileModulePlugin[] {
        const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseMobileModulePlugin);
        const byModuleKey = new Map<string, BaseMobileModulePlugin>();

        for (const reg of registrations) {
            const key = reg.Key;
            if (!key) continue;
            try {
                const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseMobileModulePlugin>(
                    BaseMobileModulePlugin,
                    key,
                );
                if (!instance || instance.constructor === BaseMobileModulePlugin) continue;
                const moduleKey = instance.ModuleKey.trim();
                if (!moduleKey) continue;
                byModuleKey.set(moduleKey.toLowerCase(), instance);
            } catch {
                // Skip invalid or unconstructable plugin registrations safely.
            }
        }

        return Array.from(byModuleKey.values()).sort((a, b) =>
            a.ModuleKey.localeCompare(b.ModuleKey),
        );
    }

    /**
     * Resolves active plugins for the current brand configuration.
     * - When `enabledModuleKeys` is omitted/null: returns default companion plugins (`EnabledByDefault === true`).
     * - When `enabledModuleKeys` is provided: returns only plugins matching those keys (case-insensitive),
     *   preserving the configured order.
     */
    public ResolveEnabledPlugins(
        enabledModuleKeys?: readonly string[] | null,
    ): BaseMobileModulePlugin[] {
        const all = this.GetAllRegisteredPlugins();
        if (enabledModuleKeys === undefined || enabledModuleKeys === null) {
            return all.filter((plugin) => plugin.EnabledByDefault);
        }
        const byKey = new Map<string, BaseMobileModulePlugin>(
            all.map((plugin) => [plugin.ModuleKey.toLowerCase(), plugin]),
        );
        const resolved: BaseMobileModulePlugin[] = [];
        const seen = new Set<string>();
        for (const rawKey of enabledModuleKeys) {
            const normalized = rawKey.trim().toLowerCase();
            if (!normalized || seen.has(normalized)) continue;
            const matched = byKey.get(normalized);
            if (matched) {
                seen.add(normalized);
                resolved.push(matched);
            }
        }
        return resolved;
    }

    /** Returns all tab contributions from enabled plugins, sorted by `Order` then `RouteSlug`. */
    public GetContributedTabs(
        enabledModuleKeys?: readonly string[] | null,
    ): MobileTabContribution[] {
        const plugins = this.ResolveEnabledPlugins(enabledModuleKeys);
        const bySlug = new Map<string, MobileTabContribution>();
        for (const plugin of plugins) {
            for (const tab of plugin.TabContributions) {
                const slug = tab.RouteSlug.trim().toLowerCase();
                if (!slug || bySlug.has(slug)) continue;
                bySlug.set(slug, tab);
            }
        }
        return Array.from(bySlug.values()).sort(
            (a, b) => a.Order - b.Order || a.RouteSlug.localeCompare(b.RouteSlug),
        );
    }

    /** Looks up a single contributed tab by its `RouteSlug` across enabled plugins. */
    public ResolveTabBySlug(
        routeSlug: string | null | undefined,
        enabledModuleKeys?: readonly string[] | null,
    ): MobileTabContribution | null {
        const target = routeSlug?.trim().toLowerCase();
        if (!target) return null;
        return (
            this.GetContributedTabs(enabledModuleKeys).find(
                (tab) => tab.RouteSlug.trim().toLowerCase() === target,
            ) ?? null
        );
    }

    /**
     * Returns `true` when `driverClass` is declared by an enabled plugin (either on one of its
     * `TabContributions` or in `ExtraResourceDriverClasses`). Used by `/plugin/[slug]` to
     * honor `MobileDeepLinkResolution.DriverClass` fail-closed.
     */
    public IsAuthorizedResourceDriver(
        driverClass: string | null | undefined,
        enabledModuleKeys?: readonly string[] | null,
    ): boolean {
        const target = driverClass?.trim();
        if (!target) return false;
        const plugins = this.ResolveEnabledPlugins(enabledModuleKeys);
        for (const plugin of plugins) {
            if (plugin.TabContributions.some((tab) => tab.ResourceDriverClass.trim() === target)) {
                return true;
            }
            if (plugin.ExtraResourceDriverClasses.some((cls) => cls.trim() === target)) {
                return true;
            }
        }
        return false;
    }

    /** Returns all Home card contributions from enabled plugins, sorted by `Priority` then `CardID`. */
    public GetContributedHomeCards(
        enabledModuleKeys?: readonly string[] | null,
    ): MobileHomeCardContribution[] {
        const plugins = this.ResolveEnabledPlugins(enabledModuleKeys);
        const byCardId = new Map<string, MobileHomeCardContribution>();
        for (const plugin of plugins) {
            for (const card of plugin.HomeCardContributions) {
                const id = card.CardID.trim().toLowerCase();
                if (!id || byCardId.has(id)) continue;
                byCardId.set(id, card);
            }
        }
        return Array.from(byCardId.values()).sort(
            (a, b) => a.Priority - b.Priority || a.CardID.localeCompare(b.CardID),
        );
    }

    /** Matches an incoming deep-link URL against enabled plugins' `DeepLinkHandlers`. */
    public MatchDeepLink(
        url: string,
        enabledModuleKeys?: readonly string[] | null,
    ): MobileDeepLinkMatch | null {
        const normalizedPath = normalizeDeepLinkPath(url);
        if (!normalizedPath) {
            return null;
        }
        const plugins = this.ResolveEnabledPlugins(enabledModuleKeys);
        for (const plugin of plugins) {
            for (const handler of plugin.DeepLinkHandlers) {
                const params = matchPattern(handler.Pattern, normalizedPath);
                if (!params) continue;
                const resolution = handler.ResolveRoute(params, url);
                if (resolution) {
                    return {
                        PluginModuleKey: plugin.ModuleKey,
                        Resolution: resolution,
                    };
                }
            }
        }
        return null;
    }

    /** Invokes `OnSessionReady(ctx)` on every enabled plugin, isolating per-plugin failures. */
    public async NotifySessionReady(ctx: MobilePluginSessionContext): Promise<void> {
        const plugins = this.ResolveEnabledPlugins(ctx.EnabledModules ?? null);
        await Promise.all(
            plugins.map(async (plugin) => {
                try {
                    await plugin.OnSessionReady(ctx);
                } catch {
                    // One plugin failing session bootstrap must not block sibling modules.
                }
            }),
        );
    }
}
