/**
 * @fileoverview Native OS notifications (with action buttons, unread badge counting, and
 * Do Not Disturb awareness) plus strict `mj://` deep-link protocol parser & router for
 * `@memberjunction/desktop-app`.
 */

import type {
    ElectronAppHost,
    ElectronNotificationAction,
    ElectronNotificationFactory,
    ElectronShellExternalHost,
} from '../contracts/electron-host.js';

/** Custom URI protocol scheme handled by the desktop shell by default. */
export const MJ_DEEP_LINK_SCHEME = 'mj' as const;

const VALID_PROTOCOL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;
const DEEP_LINK_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const DANGEROUS_OPEN_SCHEME_PATTERN = /(?:javascript|vbscript|data|file):/i;
const OPEN_PATH_VALIDATION_ORIGIN = 'https://mj-open-origin.invalid';

function stripTrailingColons(value: string): string {
    let end = value.length;
    while (end > 0 && value[end - 1] === ':') {
        end--;
    }
    return value.slice(0, end);
}

function normalizeProtocolScheme(rawScheme?: string): string {
    const cleaned = typeof rawScheme === 'string' ? stripTrailingColons(rawScheme.trim().toLowerCase()) : '';
    return cleaned && VALID_PROTOCOL_SCHEME_REGEX.test(cleaned) ? cleaned : MJ_DEEP_LINK_SCHEME;
}

function resolveAllowedSchemes(allowedSchemes?: readonly string[]): readonly string[] {
    if (!allowedSchemes || allowedSchemes.length === 0) {
        return [MJ_DEEP_LINK_SCHEME];
    }
    const normalized = new Set<string>();
    for (const scheme of allowedSchemes) {
        const cleaned = typeof scheme === 'string' ? stripTrailingColons(scheme.trim().toLowerCase()) : '';
        if (cleaned && VALID_PROTOCOL_SCHEME_REGEX.test(cleaned)) {
            normalized.add(cleaned);
        }
    }
    return normalized.size > 0 ? Array.from(normalized) : [MJ_DEEP_LINK_SCHEME];
}

/** Supported `mj://` deep-link route targets. */
export type MjDeepLinkKind =
    | 'chat'
    | 'dashboard'
    | 'record'
    | 'app'
    | 'approval'
    | 'notetaker'
    | 'inbox'
    | 'auth'
    | 'open';

/** Parsed `mj://chat/:id` route. */
export interface MjChatDeepLink {
    readonly Kind: 'chat';
    readonly RawUrl: string;
    readonly ConversationId: string;
}

/** Parsed `mj://dashboard/:id` route. */
export interface MjDashboardDeepLink {
    readonly Kind: 'dashboard';
    readonly RawUrl: string;
    readonly DashboardId: string;
    readonly TearOff: boolean;
}

/** Parsed `mj://record/:entity/:id` route. */
export interface MjRecordDeepLink {
    readonly Kind: 'record';
    readonly RawUrl: string;
    readonly EntityName: string;
    readonly RecordId: string;
}

/** Parsed `mj://app/:slug` route. */
export interface MjAppDeepLink {
    readonly Kind: 'app';
    readonly RawUrl: string;
    readonly AppSlug: string;
}

/** Parsed `mj://approval/:id` route. */
export interface MjApprovalDeepLink {
    readonly Kind: 'approval';
    readonly RawUrl: string;
    readonly ApprovalId: string;
}

/** Parsed `mj://notetaker/:sessionId` route. */
export interface MjNotetakerDeepLink {
    readonly Kind: 'notetaker';
    readonly RawUrl: string;
    readonly SessionId: string;
}

/** Parsed `<scheme>://inbox` or `<scheme>://inbox/:threadKey?notification=:id` Unified Inbox handoff route. */
export interface MjInboxDeepLink {
    readonly Kind: 'inbox';
    readonly RawUrl: string;
    readonly ThreadKey?: string;
    readonly NotificationId?: string;
}

/** Parsed `mj://auth/callback?code=...&state=...` OAuth 2.0 PKCE callback route (main-process only). */
export interface MjAuthCallbackDeepLink {
    readonly Kind: 'auth';
    readonly RawUrl: string;
    readonly Code?: string;
    readonly State?: string;
    readonly Error?: string;
    readonly ErrorDescription?: string;
}

/** Parsed `mj://open/<webPath>` pass-through route targeting an MJ Explorer relative path. */
export interface MjOpenPathDeepLink {
    readonly Kind: 'open';
    readonly RawUrl: string;
    readonly WebPath: string;
}

/** Discriminated union of all valid `mj://` deep-link routes. */
export type ParsedMjDeepLink =
    | MjChatDeepLink
    | MjDashboardDeepLink
    | MjRecordDeepLink
    | MjAppDeepLink
    | MjApprovalDeepLink
    | MjNotetakerDeepLink
    | MjInboxDeepLink
    | MjAuthCallbackDeepLink
    | MjOpenPathDeepLink;

/** Action button declaration attached to a desktop OS notification. */
export interface DesktopNotificationActionItem {
    readonly Label: string;
    readonly DeepLinkUrl?: string;
    readonly ActionId?: string;
}

/** Input options for {@link DesktopNotificationManager.ShowNotification}. */
export interface DesktopNotificationInput {
    readonly Title: string;
    readonly Body: string;
    readonly Tag?: string;
    readonly Urgent?: boolean;
    readonly Silent?: boolean;
    readonly IncrementBadge?: boolean;
    readonly ClickDeepLinkUrl?: string;
    readonly Actions?: readonly DesktopNotificationActionItem[];
}

/** Outcome returned by {@link DesktopNotificationManager.ShowNotification}. */
export interface DesktopNotificationDispatchResult {
    readonly Delivered: boolean;
    readonly SuppressedReason?: 'unsupported' | 'do-not-disturb' | 'screen-share' | 'paused';
    readonly BadgeCount: number;
}

/** Event emitted when a user clicks a notification or one of its action buttons. */
export interface DesktopNotificationActionEvent {
    readonly Tag?: string;
    readonly ActionIndex?: number;
    readonly ActionItem?: DesktopNotificationActionItem;
    readonly DeepLinkUrl?: string;
}

/** Maximum user-configurable desktop notification pause horizon (7 days) preventing indefinite muting. */
export const MAX_NOTIFICATION_PAUSE_MS = 7 * 24 * 60 * 60 * 1000; // Caps snooze/pause duration at 7 days for safety

/** Configuration options for {@link DesktopNotificationManager}. */
export interface DesktopNotificationManagerOptions {
    readonly NotificationFactory: ElectronNotificationFactory;
    readonly AppHost: ElectronAppHost;
    readonly AllowUrgentDuringDnd?: boolean;
    readonly OnAction?: (event: DesktopNotificationActionEvent) => Promise<void> | void;
    readonly OnBadgeChanged?: (count: number) => void;
    readonly OnPauseChanged?: (pausedUntilIso: string | null) => void;
    readonly Now?: () => number;
}

/**
 * Manages OS notifications with action buttons, unread badge counting, and
 * Do Not Disturb (DND) suppression.
 */
export class DesktopNotificationManager {
    private readonly notificationFactory: ElectronNotificationFactory;
    private readonly appHost: ElectronAppHost;
    private readonly allowUrgentDuringDnd: boolean;
    private readonly onAction?: DesktopNotificationManagerOptions['OnAction'];
    private readonly onBadgeChanged?: (count: number) => void;
    private readonly onPauseChanged?: (pausedUntilIso: string | null) => void;
    private unreadBadgeCount = 0;
    private manualDndOverride: boolean | undefined;
    private screenShareActive = false;
    private pausedUntilMs: number | null = null;
    private pauseExpiryTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly nowProvider: () => number;

    constructor(options: DesktopNotificationManagerOptions) {
        this.notificationFactory = options.NotificationFactory;
        this.appHost = options.AppHost;
        this.allowUrgentDuringDnd = options.AllowUrgentDuringDnd ?? true;
        this.onAction = options.OnAction;
        this.onBadgeChanged = options.OnBadgeChanged;
        this.onPauseChanged = options.OnPauseChanged;
        this.nowProvider = options.Now ?? (() => Date.now());
    }

    /** Returns the current unread badge count tracked by the notification manager. */
    public get UnreadBadgeCount(): number {
        return this.unreadBadgeCount;
    }

    /** Overrides Do Not Disturb mode explicitly (or clears override with `undefined`). */
    public SetDoNotDisturbOverride(enabled: boolean | undefined): void {
        this.manualDndOverride = enabled;
    }

    /** Marks whether the user is actively screen-sharing so OS banners are automatically shielded. */
    public SetScreenShareActive(active: boolean): void {
        this.screenShareActive = active;
    }

    /** Returns `true` when screen-share notification shielding is active. */
    public get IsScreenShareActive(): boolean {
        return this.screenShareActive;
    }

    /** Pauses native OS notifications until the supplied ISO timestamp (clamped to <= 7 days, or clears with `null`). */
    public SetPausedUntil(isoTimestamp: string | null): string | null {
        this.clearPauseExpiryTimer();
        if (!isoTimestamp) {
            const wasPaused = this.pausedUntilMs !== null;
            this.pausedUntilMs = null;
            if (wasPaused) {
                this.onPauseChanged?.(null);
            }
            return null;
        }
        const now = this.nowProvider();
        const parsed = Date.parse(isoTimestamp);
        if (!Number.isFinite(parsed) || parsed <= now) {
            const wasPaused = this.pausedUntilMs !== null;
            this.pausedUntilMs = null;
            if (wasPaused) {
                this.onPauseChanged?.(null);
            }
            return null;
        }
        const clampedMs = Math.min(parsed, now + MAX_NOTIFICATION_PAUSE_MS);
        this.pausedUntilMs = clampedMs;
        const iso = new Date(clampedMs).toISOString();
        const delayMs = Math.max(1, clampedMs - now);
        // Node timers overflow at 2^31 - 1 (~24.8 days); MAX_NOTIFICATION_PAUSE_MS (7d) stays safely within signed 32-bit int.
        this.pauseExpiryTimer = setTimeout(() => {
            this.pauseExpiryTimer = null;
            if (this.pausedUntilMs !== null && this.pausedUntilMs <= this.nowProvider()) {
                this.pausedUntilMs = null;
                this.onPauseChanged?.(null);
            }
        }, delayMs);
        if (typeof this.pauseExpiryTimer.unref === 'function') {
            this.pauseExpiryTimer.unref();
        }
        this.onPauseChanged?.(iso);
        return iso;
    }

    /** Clears any scheduled pause-expiry timer on shutdown. */
    public Dispose(): void {
        this.clearPauseExpiryTimer();
    }

    private clearPauseExpiryTimer(): void {
        if (this.pauseExpiryTimer !== null) {
            clearTimeout(this.pauseExpiryTimer);
            this.pauseExpiryTimer = null;
        }
    }

    /** Returns the active pause-until ISO timestamp, or `null` when notifications are not paused. */
    public get PausedUntilIso(): string | null {
        if (this.pausedUntilMs === null) {
            return null;
        }
        if (this.pausedUntilMs <= this.nowProvider()) {
            this.pausedUntilMs = null;
            this.clearPauseExpiryTimer();
            this.onPauseChanged?.(null);
            return null;
        }
        return new Date(this.pausedUntilMs).toISOString();
    }

    /** Returns `true` when notifications are currently paused by the user. */
    public get IsPaused(): boolean {
        return this.PausedUntilIso !== null;
    }

    /** Returns `true` when Do Not Disturb is active via manual override or OS host check. */
    public IsDoNotDisturbActive(): boolean {
        if (this.manualDndOverride !== undefined) {
            return this.manualDndOverride;
        }
        return this.notificationFactory.IsDoNotDisturbActive?.() ?? false;
    }

    /** Sets the OS app-icon badge count (clamped to >= 0) and notifies badge observers (tray/taskbar). */
    public SetBadgeCount(count: number): number {
        const clamped = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
        this.unreadBadgeCount = clamped;
        this.appHost.SetBadgeCount?.(clamped);
        this.onBadgeChanged?.(clamped);
        return clamped;
    }

    /** Clears the OS app-icon unread badge back to 0. */
    public ClearBadgeCount(): number {
        return this.SetBadgeCount(0);
    }

    /**
     * Dispatches a native OS notification with optional action buttons and badge increment,
     * honoring pause windows, screen-share shielding, and Do Not Disturb suppression.
     */
    public ShowNotification(input: DesktopNotificationInput): DesktopNotificationDispatchResult {
        const nextBadge = input.IncrementBadge
            ? this.SetBadgeCount(this.unreadBadgeCount + 1)
            : this.unreadBadgeCount;

        if (!this.notificationFactory.IsSupported()) {
            return { Delivered: false, SuppressedReason: 'unsupported', BadgeCount: nextBadge };
        }

        if (this.IsPaused) {
            return { Delivered: false, SuppressedReason: 'paused', BadgeCount: nextBadge };
        }

        if (this.screenShareActive && !input.Urgent) {
            return { Delivered: false, SuppressedReason: 'screen-share', BadgeCount: nextBadge };
        }

        const dndActive = this.IsDoNotDisturbActive();
        if (dndActive && !(input.Urgent && this.allowUrgentDuringDnd)) {
            return { Delivered: false, SuppressedReason: 'do-not-disturb', BadgeCount: nextBadge };
        }

        const actions: ElectronNotificationAction[] = (input.Actions ?? []).map((item) => ({
            Type: 'button' as const,
            Text: item.Label,
        }));

        const instance = this.notificationFactory.Create({
            Title: input.Title,
            Body: input.Body,
            Tag: input.Tag,
            Silent: input.Silent,
            Urgency: input.Urgent ? 'critical' : 'normal',
            Actions: actions.length > 0 ? actions : undefined,
        });

        instance.OnClick(() => {
            void this.onAction?.({
                Tag: input.Tag,
                DeepLinkUrl: input.ClickDeepLinkUrl,
            });
        });
        instance.OnAction((actionIndex: number) => {
            const actionItem = input.Actions?.[actionIndex];
            void this.onAction?.({
                Tag: input.Tag,
                ActionIndex: actionIndex,
                ActionItem: actionItem,
                DeepLinkUrl: actionItem?.DeepLinkUrl ?? input.ClickDeepLinkUrl,
            });
        });

        instance.Show();
        return { Delivered: true, BadgeCount: nextBadge };
    }
}

/**
 * Strictly parses a desktop deep-link URL (`chat`, `dashboard`, `record`, `app`, `approval`,
 * `notetaker`, `auth`, `open`) for the allowed custom scheme(s) (default `mj://`), rejecting
 * foreign schemes, control characters, path traversal (`..`, `\`, `%2e`), and empty segments.
 */
export function ParseMjDeepLink(rawUrl: string, allowedSchemes?: readonly string[]): ParsedMjDeepLink | null {
    if (typeof rawUrl !== 'string' || DEEP_LINK_CONTROL_CHAR_PATTERN.test(rawUrl)) {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.includes('\\') || trimmed.includes('..') || /%2e/i.test(trimmed)) {
        return null;
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    const schemes = resolveAllowedSchemes(allowedSchemes);
    const allowedProtocols = new Set(schemes.map((s) => `${s}:`));
    if (!allowedProtocols.has(parsed.protocol.toLowerCase())) {
        return null;
    }

    const kind = parsed.hostname.toLowerCase();
    const rawSegments = parsed.pathname
        .split('/')
        .map((segment) => decodeSegmentSafe(segment))
        .filter((segment): segment is string => segment !== null && segment.length > 0);

    if (rawSegments.some((seg) => seg.includes('..') || seg.includes('\0'))) {
        return null;
    }

    switch (kind) {
        case 'chat':
            if (rawSegments.length !== 1) {
                return null;
            }
            return {
                Kind: 'chat',
                RawUrl: trimmed,
                ConversationId: rawSegments[0],
            };
        case 'dashboard':
            if (rawSegments.length !== 1) {
                return null;
            }
            return {
                Kind: 'dashboard',
                RawUrl: trimmed,
                DashboardId: rawSegments[0],
                TearOff: parsed.searchParams.get('tearOff') === 'true',
            };
        case 'record':
            if (rawSegments.length !== 2) {
                return null;
            }
            return {
                Kind: 'record',
                RawUrl: trimmed,
                EntityName: rawSegments[0],
                RecordId: rawSegments[1],
            };
        case 'app':
            if (rawSegments.length !== 1) {
                return null;
            }
            return {
                Kind: 'app',
                RawUrl: trimmed,
                AppSlug: rawSegments[0],
            };
        case 'approval':
            if (rawSegments.length !== 1) {
                return null;
            }
            return {
                Kind: 'approval',
                RawUrl: trimmed,
                ApprovalId: rawSegments[0],
            };
        case 'notetaker':
            if (rawSegments.length !== 1) {
                return null;
            }
            return {
                Kind: 'notetaker',
                RawUrl: trimmed,
                SessionId: rawSegments[0],
            };
        case 'inbox': {
            if (rawSegments.length > 1) {
                return null;
            }
            const rawNotificationId = parsed.searchParams.get('notification')?.trim();
            const notificationId =
                rawNotificationId &&
                !DEEP_LINK_CONTROL_CHAR_PATTERN.test(rawNotificationId) &&
                !rawNotificationId.includes('..') &&
                !rawNotificationId.includes('/') &&
                !rawNotificationId.includes('\\')
                    ? rawNotificationId
                    : undefined;
            return {
                Kind: 'inbox',
                RawUrl: trimmed,
                ...(rawSegments.length === 1 ? { ThreadKey: rawSegments[0] } : {}),
                ...(notificationId ? { NotificationId: notificationId } : {}),
            };
        }
        case 'auth':
            return parseAuthCallbackDeepLink(trimmed, rawSegments, parsed.searchParams);
        case 'open':
            return parseOpenPathDeepLink(trimmed, parsed);
        default:
            return null;
    }
}

function parseOpenPathDeepLink(rawUrl: string, parsed: URL): MjOpenPathDeepLink | null {
    const rawPathname = extractRawOpenPathname(rawUrl);
    if (!rawPathname || rawPathname === '/' || rawPathname.startsWith('//') || rawPathname.includes('//')) {
        return null;
    }
    if (rawPathname.includes('://') || DANGEROUS_OPEN_SCHEME_PATTERN.test(rawPathname)) {
        return null;
    }

    const decodedSegments = extractValidatedOpenPathSegments(rawPathname);
    if (!decodedSegments || decodedSegments.length === 0) {
        return null;
    }

    const normalizedPath = `/${decodedSegments.join('/')}`;
    if (isForbiddenOpenPath(normalizedPath)) {
        return null;
    }

    const validatedSearch = validateOpenQueryString(parsed.search);
    if (validatedSearch === null) {
        return null;
    }

    const webPath = `${normalizedPath}${validatedSearch}`;
    if (!isSameOriginRelativeWebPath(webPath)) {
        return null;
    }

    return {
        Kind: 'open',
        RawUrl: rawUrl,
        WebPath: webPath,
    };
}

function extractRawOpenPathname(rawUrl: string): string | null {
    const schemeIndex = rawUrl.indexOf('://');
    if (schemeIndex === -1) {
        return null;
    }
    const afterScheme = rawUrl.slice(schemeIndex + 3);
    const queryOrHashIndex = afterScheme.search(/[?#]/);
    const authorityAndPath = queryOrHashIndex === -1 ? afterScheme : afterScheme.slice(0, queryOrHashIndex);
    const firstSlash = authorityAndPath.indexOf('/');
    if (firstSlash === -1) {
        return null;
    }
    return authorityAndPath.slice(firstSlash);
}

function extractValidatedOpenPathSegments(pathname: string): string[] | null {
    const withoutLeadingSlash = pathname.slice(1);
    const trimmedTrailing =
        withoutLeadingSlash.endsWith('/') ? withoutLeadingSlash.slice(0, -1) : withoutLeadingSlash;
    if (!trimmedTrailing) {
        return null;
    }

    const rawParts = trimmedTrailing.split('/');
    const decodedSegments: string[] = [];
    for (const part of rawParts) {
        const decoded = decodeSegmentSafe(part);
        if (decoded === null || decoded.length === 0 || isUnsafeOpenPathSegment(decoded)) {
            return null;
        }
        decodedSegments.push(decoded);
    }
    return decodedSegments;
}

function isUnsafeOpenPathSegment(decoded: string): boolean {
    return (
        DEEP_LINK_CONTROL_CHAR_PATTERN.test(decoded) ||
        decoded === '.' ||
        decoded.includes('..') ||
        decoded.includes('/') ||
        decoded.includes('\\') ||
        /%2e/i.test(decoded) ||
        decoded.includes('://') ||
        DANGEROUS_OPEN_SCHEME_PATTERN.test(decoded)
    );
}

function isForbiddenOpenPath(normalizedPath: string): boolean {
    if (!normalizedPath.startsWith('/') || normalizedPath.startsWith('//')) {
        return true;
    }
    const lower = normalizedPath.toLowerCase();
    if (lower === '/auth/callback' || lower.startsWith('/auth/callback/') || lower.includes('/auth/callback')) {
        return true;
    }
    return normalizedPath.includes('://') || DANGEROUS_OPEN_SCHEME_PATTERN.test(normalizedPath);
}

function validateOpenQueryString(rawSearch: string): string | null {
    if (!rawSearch || rawSearch === '?') {
        return '';
    }
    if (
        DEEP_LINK_CONTROL_CHAR_PATTERN.test(rawSearch) ||
        rawSearch.includes('\\') ||
        rawSearch.includes('..') ||
        /%2e/i.test(rawSearch) ||
        rawSearch.includes('://') ||
        DANGEROUS_OPEN_SCHEME_PATTERN.test(rawSearch)
    ) {
        return null;
    }
    try {
        const decoded = decodeURIComponent(rawSearch);
        if (
            DEEP_LINK_CONTROL_CHAR_PATTERN.test(decoded) ||
            decoded.includes('\\') ||
            decoded.includes('..') ||
            /%2e/i.test(decoded) ||
            decoded.includes('://') ||
            DANGEROUS_OPEN_SCHEME_PATTERN.test(decoded)
        ) {
            return null;
        }
    } catch {
        return null;
    }
    return rawSearch;
}

function isSameOriginRelativeWebPath(webPath: string): boolean {
    if (!webPath.startsWith('/') || webPath.startsWith('//')) {
        return false;
    }
    try {
        const validated = new URL(webPath, OPEN_PATH_VALIDATION_ORIGIN);
        return validated.origin === OPEN_PATH_VALIDATION_ORIGIN;
    } catch {
        return false;
    }
}

function parseAuthCallbackDeepLink(
    rawUrl: string,
    rawSegments: readonly string[],
    searchParams: URLSearchParams
): MjAuthCallbackDeepLink | null {
    if (rawSegments.length !== 1 || rawSegments[0].toLowerCase() !== 'callback') {
        return null;
    }
    const code = searchParams.get('code')?.trim() || undefined;
    const state = searchParams.get('state')?.trim() || undefined;
    const error = searchParams.get('error')?.trim() || undefined;
    const errorDescription = searchParams.get('error_description')?.trim() || undefined;
    if (!error && (!code || !state)) {
        return null;
    }
    return {
        Kind: 'auth',
        RawUrl: rawUrl,
        ...(code ? { Code: code } : {}),
        ...(state ? { State: state } : {}),
        ...(error ? { Error: error } : {}),
        ...(errorDescription ? { ErrorDescription: errorDescription } : {}),
    };
}

/** Extracts the first valid deep-link URL for the allowed scheme(s) from an OS argv list (Windows/Linux `second-instance`). */
export function ExtractMjDeepLinkFromArgv(
    argv: readonly string[],
    allowedSchemes?: readonly string[]
): string | null {
    const schemes = resolveAllowedSchemes(allowedSchemes);
    for (const arg of argv) {
        if (typeof arg !== 'string') {
            continue;
        }
        const lower = arg.trim().toLowerCase();
        if (schemes.some((scheme) => lower.startsWith(`${scheme}://`))) {
            if (ParseMjDeepLink(arg, schemes)) {
                return arg.trim();
            }
        }
    }
    return null;
}

/** Route handler invoked by {@link DesktopDeepLinkRouter} after validating a deep-link URL. */
export type MjDeepLinkHandler = (link: ParsedMjDeepLink) => Promise<void> | void;

/** Configuration options for {@link DesktopDeepLinkRouter}. */
export interface DesktopDeepLinkRouterOptions {
    readonly AppHost: ElectronAppHost;
    readonly ShellExternalHost?: ElectronShellExternalHost;
    readonly OnRoute: MjDeepLinkHandler;
    /** Active brand URL protocol scheme (e.g. `'acmemembers'`); defaults to `'mj'`. */
    readonly ProtocolScheme?: string;
}

/**
 * Registers the active brand OS protocol client (default `mj://`), listens for `open-url` (macOS)
 * and `second-instance` (Windows/Linux) events, and routes validated links cleanly.
 */
export class DesktopDeepLinkRouter {
    private readonly appHost: ElectronAppHost;
    private readonly shellExternalHost?: ElectronShellExternalHost;
    private readonly onRoute: MjDeepLinkHandler;
    private readonly protocolScheme: string;
    private readonly unsubscribers: Array<() => void> = [];
    private protocolRegistered = false;

    constructor(options: DesktopDeepLinkRouterOptions) {
        this.appHost = options.AppHost;
        this.shellExternalHost = options.ShellExternalHost;
        this.onRoute = options.OnRoute;
        this.protocolScheme = normalizeProtocolScheme(options.ProtocolScheme);
    }

    /** Active OS protocol scheme registered and accepted by this router (e.g. `'mj'` or `'acmemembers'`). */
    public get ProtocolScheme(): string {
        return this.protocolScheme;
    }

    /** Returns `true` when protocol registration succeeded on the OS host. */
    public get IsProtocolRegistered(): boolean {
        return this.protocolRegistered;
    }

    /** Registers the configured protocol client and subscribes to OS deep-link events. */
    public Register(): boolean {
        this.protocolRegistered = this.appHost.SetAsDefaultProtocolClient(this.protocolScheme);
        this.unsubscribers.push(
            this.appHost.On('open-url', (payload) => {
                if (payload?.Url) {
                    void this.HandleIncomingUrl(payload.Url);
                }
            }),
            this.appHost.On('second-instance', (payload) => {
                const found = payload?.Argv
                    ? ExtractMjDeepLinkFromArgv(payload.Argv, [this.protocolScheme])
                    : null;
                if (found) {
                    void this.HandleIncomingUrl(found);
                }
            })
        );
        return this.protocolRegistered;
    }

    /** Parses and dispatches an incoming deep-link URL for the active scheme. Returns `false` if invalid. */
    public async HandleIncomingUrl(rawUrl: string): Promise<boolean> {
        const parsed = ParseMjDeepLink(rawUrl, [this.protocolScheme]);
        if (!parsed) {
            return false;
        }
        await this.onRoute(parsed);
        return true;
    }

    /** Safely opens an external `https://`, loopback `http://localhost`, or allowlisted native client URI (`msteams:`, `slack:`, `ms-outlook:`, `googlegmail:`, `gchat:`) via `shell.openExternal`, rejecting unsafe schemes. */
    public async OpenExternalSafeUrl(rawUrl: string): Promise<boolean> {
        if (!IsSafeExternalOpenUrl(rawUrl) || !this.shellExternalHost) {
            return false;
        }
        return this.shellExternalHost.OpenExternal(rawUrl.trim());
    }

    /** Unsubscribes from app deep-link listeners. */
    public Dispose(): void {
        for (const unsub of this.unsubscribers) {
            unsub();
        }
        this.unsubscribers.length = 0;
    }
}

function decodeSegmentSafe(segment: string): string | null {
    if (!segment) {
        return '';
    }
    try {
        return decodeURIComponent(segment).trim();
    } catch {
        return null;
    }
}

/** Strict allowlist of native client URI schemes permitted for external desktop launch (never `file:`, `javascript:`, `cmd:`, `smb:`). */
export const ALLOWED_DESKTOP_NATIVE_CLIENT_SCHEMES: ReadonlySet<string> = new Set<string>([
    'msteams:',
    'slack:',
    'ms-outlook:',
    'googlegmail:',
    'gchat:',
]);

const MAX_EXTERNAL_OPEN_URL_LENGTH = 4096; // guards against oversized IPC external-open URL payloads
const EXTERNAL_URL_CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Validates that an external launch URL uses either `https:`, loopback `http://localhost`,
 * or an explicitly allowlisted native client URI scheme (`msteams:`, `slack:`, `ms-outlook:`,
 * `googlegmail:`, `gchat:`) with no control characters or embedded credentials.
 */
export function IsSafeExternalOpenUrl(rawUrl: string): boolean {
    if (typeof rawUrl !== 'string') {
        return false;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > MAX_EXTERNAL_OPEN_URL_LENGTH || EXTERNAL_URL_CONTROL_CHARS_REGEX.test(trimmed)) {
        return false;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }
    const protocol = parsed.protocol.toLowerCase();
    if (parsed.username.length > 0 || parsed.password.length > 0) {
        return false;
    }
    if (protocol === 'https:') {
        return parsed.hostname.length > 0;
    }
    if (protocol === 'http:') {
        return parsed.hostname === 'localhost';
    }
    if (ALLOWED_DESKTOP_NATIVE_CLIENT_SCHEMES.has(protocol)) {
        const afterScheme = trimmed.slice(protocol.length).replace(/^\/+/, '');
        return afterScheme.length > 0;
    }
    return false;
}
