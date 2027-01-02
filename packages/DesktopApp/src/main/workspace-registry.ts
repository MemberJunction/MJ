/**
 * @fileoverview Workspace registry, fail-closed Explorer origin validation, navigation lockdown,
 * multi-display window bounds clamping, and MJAPI→Explorer URL discovery for `@memberjunction/desktop-app`.
 *
 * Pure L0 Electron main-process module (zero Angular imports, zero browser WebStorage).
 */

import { createHash, randomUUID } from 'node:crypto';
import type { DesktopStateStore, DisplayBounds } from '../contracts/electron-host.js';
import {
    DesktopSecurityError,
    IsLoopbackHttpUrl,
    NormalizeShellOrigin,
} from '../preload/desktop-preload-bridge.js';
import { NormalizeDesktopExplorerUrl } from './desktop-brand-config.js';
import { BuildDesktopApiBaseUrl, IsSafeDesktopLogoUrl } from './desktop-runtime-policy.js';

/** Persistent state key under `DesktopStateStore` for saved desktop workspaces. */
export const WORKSPACE_REGISTRY_STATE_KEY = 'workspace-registry.json';

const WORKSPACE_PARTITION_PREFIX = 'persist:ws-';
const WORKSPACE_PARTITION_HASH_LENGTH = 8; // 8 hex chars (32 bits) of SHA-256 normalized origin hash for per-workspace Chromium session partitions
const MAX_EXTERNAL_URL_LENGTH = 2048; // Standard URI ceiling preventing oversized payloads to OS shell.openExternal
const DEFAULT_WINDOW_WIDTH = 1280; // Default desktop Explorer window width in DIP when saved bounds are invalid
const DEFAULT_WINDOW_HEIGHT = 820; // Default desktop Explorer window height in DIP when saved bounds are invalid
const MIN_VISIBLE_WINDOW_OVERLAP_PX = 100; // Minimum visible horizontal overlap in DIP so restored titlebar remains reachable
const MIN_VISIBLE_WINDOW_HEADER_PX = 40; // Minimum visible vertical overlap in DIP so restored window drag bar stays accessible
const DEFAULT_DISCOVERY_TIMEOUT_MS = 5000; // 5s HTTP probe timeout for MJAPI workspace discovery endpoints
const REGISTRY_SCHEMA_VERSION = 1; // Persisted workspace-registry JSON envelope version
const LOCAL_SHELL_ORIGIN = 'app://mj-shell';
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const VALID_HEX_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_WORKSPACE_NAME_LENGTH = 120; // Bounds workspace display names persisted in the switcher

/** Persisted window geometry for a saved workspace. */
export interface SavedWorkspaceWindowBounds {
    readonly X: number;
    readonly Y: number;
    readonly Width: number;
    readonly Height: number;
    readonly IsMaximized?: boolean;
}

/** Lightweight cached branding snapshot shown in the Workspace Switcher before connecting. */
export interface SavedWorkspaceBrandSnapshot {
    readonly DisplayName?: string;
    readonly PrimaryHex?: string;
    readonly AccentHex?: string;
    readonly LogoUrl?: string;
}

/** Persistent workspace descriptor stored in {@link WorkspaceRegistry}. */
export interface SavedWorkspaceEntry {
    readonly Id: string;
    readonly Name: string;
    readonly ExplorerUrl: string;
    readonly ExplorerOrigin: string;
    readonly ApiUrl: string;
    readonly PartitionId: string;
    readonly BrandSnapshot?: SavedWorkspaceBrandSnapshot;
    readonly LastUsedAt: string;
    readonly WindowBounds?: SavedWorkspaceWindowBounds;
}

/** Origin and server-switching policy enforced by {@link ValidateWorkspaceExplorerUrl}. */
export interface WorkspaceValidationPolicy {
    readonly AllowServerSwitching?: boolean;
    readonly PinnedExplorerOrigin?: string | null;
    readonly AllowedExplorerOrigins?: readonly string[];
}

/** Discriminated validation outcome returned by {@link ValidateWorkspaceExplorerUrl}. */
export type WorkspaceExplorerUrlValidationResult =
    | { readonly Valid: true; readonly Url: string; readonly Origin: string }
    | { readonly Valid: false; readonly Reason: string };

/** Classification for `webContents.setWindowOpenHandler` target URLs. */
export type WindowOpenClassification = 'open-external' | 'deny';

/** Minimal display work-area shape accepted by {@link ClampWindowBoundsToDisplays}. */
export interface WorkspaceDisplayArea {
    readonly WorkArea: DisplayBounds;
}

/** Fallback window dimensions passed to {@link ClampWindowBoundsToDisplays}. */
export interface WorkspaceFallbackWindowSize {
    readonly Width: number;
    readonly Height: number;
}

/** Discriminated result returned by {@link DiscoverWorkspaceFromUrl}. */
export type WorkspaceDiscoveryResult =
    | {
          readonly Kind: 'discovered-from-api';
          readonly ExplorerUrl: string;
          readonly ExplorerOrigin: string;
          readonly ApiUrl: string;
          readonly BrandSnapshot?: SavedWorkspaceBrandSnapshot;
      }
    | {
          readonly Kind: 'explorer-direct';
          readonly ExplorerUrl: string;
          readonly ExplorerOrigin: string;
          readonly ApiUrl: string;
          readonly BrandSnapshot?: SavedWorkspaceBrandSnapshot;
      }
    | {
          readonly Kind: 'error';
          readonly Reason: string;
      };

/** Input accepted by {@link WorkspaceRegistry.Upsert}. */
export interface WorkspaceUpsertInput {
    readonly Id?: string;
    readonly Name: string;
    readonly ExplorerUrl: string;
    readonly ApiUrl?: string;
    readonly BrandSnapshot?: SavedWorkspaceBrandSnapshot;
    readonly LastUsedAt?: string;
    readonly WindowBounds?: SavedWorkspaceWindowBounds;
    readonly SetActive?: boolean;
}

/** Constructor options for {@link WorkspaceRegistry}. */
export interface WorkspaceRegistryOptions {
    readonly StateStore: DesktopStateStore;
    readonly StateKey?: string;
    readonly Policy?: WorkspaceValidationPolicy;
    readonly Now?: () => Date;
}

interface PersistedWorkspaceRegistryEnvelope {
    readonly SchemaVersion: number;
    readonly ActiveWorkspaceId: string | null;
    readonly Workspaces: readonly SavedWorkspaceEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown, maxLength?: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.replace(CONTROL_CHARS_REGEX, '').trim();
    if (!trimmed) {
        return undefined;
    }
    return maxLength !== undefined ? trimmed.slice(0, maxLength) : trimmed;
}

function extractStrictOrigin(rawOriginOrUrl: string): string | null {
    const normalized = NormalizeDesktopExplorerUrl(rawOriginOrUrl);
    if (!normalized) {
        return null;
    }
    return new URL(normalized).origin.toLowerCase();
}

function buildAllowedOriginSet(origins: readonly string[]): ReadonlySet<string> {
    const allowed = new Set<string>();
    for (const candidate of origins) {
        if (typeof candidate !== 'string') {
            continue;
        }
        const normalized = NormalizeDesktopExplorerUrl(candidate);
        if (!normalized) {
            continue;
        }
        const parsed = new URL(normalized);
        if (parsed.pathname !== '/' && parsed.pathname !== '') {
            continue;
        }
        allowed.add(parsed.origin.toLowerCase());
    }
    return allowed;
}

/**
 * Deterministically derives an isolated Electron Chromium session partition identifier
 * (`persist:ws-<sha256-8>`) for a validated Explorer origin.
 * Throws {@link DesktopSecurityError} when `explorerOrigin` is not a valid HTTPS or loopback HTTP origin.
 */
export function ComputeWorkspacePartitionId(explorerOrigin: string): string {
    const normalizedOrigin = extractStrictOrigin(explorerOrigin);
    if (!normalizedOrigin) {
        throw new DesktopSecurityError(
            `Cannot compute session partition for invalid Explorer origin "${explorerOrigin}".`
        );
    }
    const digest = createHash('sha256')
        .update(normalizedOrigin)
        .digest('hex')
        .slice(0, WORKSPACE_PARTITION_HASH_LENGTH);
    return `${WORKSPACE_PARTITION_PREFIX}${digest}`;
}

function rawAuthorityContainsCredentials(rawUrl: string): boolean {
    const schemeSep = rawUrl.indexOf('://');
    if (schemeSep < 0) {
        return false;
    }
    const afterScheme = rawUrl.slice(schemeSep + 3);
    const pathStart = afterScheme.search(/[/?#]/);
    const authority = pathStart >= 0 ? afterScheme.slice(0, pathStart) : afterScheme;
    return authority.includes('@');
}

function explainInvalidExplorerUrl(rawUrl: string): string {
    if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
        return 'Explorer URL must be a non-empty string.';
    }
    const trimmed = rawUrl.trim();
    if (CONTROL_CHARS_REGEX.test(trimmed) || /\s/.test(trimmed)) {
        return 'Explorer URL must not contain whitespace or control characters.';
    }
    if (trimmed.includes('*')) {
        return 'Wildcard characters are disallowed in Explorer URLs.';
    }
    if (trimmed.includes('?') || trimmed.includes('#')) {
        return 'Query strings and URL fragments are disallowed in Explorer URLs.';
    }
    if (rawAuthorityContainsCredentials(trimmed)) {
        return 'Embedded credentials are disallowed in Explorer URLs.';
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' && !IsLoopbackHttpUrl(parsed)) {
            return 'Non-loopback HTTP Explorer URLs are disallowed; use HTTPS or loopback HTTP.';
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return `Disallowed Explorer URL protocol "${parsed.protocol}"; expected https:// or loopback http://.`;
        }
        if (!parsed.origin || parsed.origin === 'null') {
            return 'Opaque origins are disallowed for Explorer URLs.';
        }
    } catch {
        return `Malformed Explorer URL "${rawUrl}".`;
    }
    return `Invalid Explorer URL "${rawUrl}".`;
}

/**
 * Strictly validates an Explorer URL against desktop security invariants and optional brand policy:
 * - Only `https://` or loopback `http://` (`localhost`, `127.0.0.1`, `[::1]`)
 * - Rejects embedded credentials, wildcards, query/hash components, non-http(s), non-loopback http, opaque origins
 * - Enforces `AllowServerSwitching === false` (must match `PinnedExplorerOrigin`, fail-closed if unset)
 * - Enforces `AllowedExplorerOrigins` via exact origin match when defined (fail-closed, including empty `[]`)
 */
export function ValidateWorkspaceExplorerUrl(
    rawUrl: string,
    policy?: WorkspaceValidationPolicy
): WorkspaceExplorerUrlValidationResult {
    const normalizedUrl = NormalizeDesktopExplorerUrl(rawUrl);
    if (!normalizedUrl) {
        return { Valid: false, Reason: explainInvalidExplorerUrl(rawUrl) };
    }
    const origin = new URL(normalizedUrl).origin.toLowerCase();

    if (policy?.AllowServerSwitching === false) {
        const pinnedOrigin =
            typeof policy.PinnedExplorerOrigin === 'string'
                ? extractStrictOrigin(policy.PinnedExplorerOrigin)
                : null;
        if (!pinnedOrigin) {
            return {
                Valid: false,
                Reason: 'Server switching is disabled and no valid pinned Explorer origin is configured.',
            };
        }
        if (origin !== pinnedOrigin) {
            return {
                Valid: false,
                Reason: `Explorer origin "${origin}" is blocked because server switching is disabled (pinned to "${pinnedOrigin}").`,
            };
        }
    }

    if (policy?.AllowedExplorerOrigins !== undefined) {
        const allowedOrigins = buildAllowedOriginSet(policy.AllowedExplorerOrigins);
        if (!allowedOrigins.has(origin)) {
            return {
                Valid: false,
                Reason: `Explorer origin "${origin}" is not in the configured allowed Explorer origins list.`,
            };
        }
    }

    return { Valid: true, Url: normalizedUrl, Origin: origin };
}

/**
 * Navigation lockdown predicate for Electron `will-navigate`.
 * Returns `true` ONLY when `targetUrl` parses cleanly and its normalized origin strictly equals
 * `NormalizeShellOrigin(boundOrigin)` (allowing `app://mj-shell` only when `boundOrigin === 'app://mj-shell'`).
 * Always returns `false` on malformed URLs, embedded credentials, opaque origins, `file:`, `javascript:`, `data:`,
 * or cross-origin navigations.
 */
export function IsAllowedWindowNavigation(targetUrl: string, boundOrigin: string): boolean {
    if (typeof targetUrl !== 'string' || typeof boundOrigin !== 'string') {
        return false;
    }
    const trimmedTarget = targetUrl.trim();
    const trimmedBound = boundOrigin.trim();
    if (
        !trimmedTarget ||
        !trimmedBound ||
        CONTROL_CHARS_REGEX.test(trimmedTarget) ||
        CONTROL_CHARS_REGEX.test(trimmedBound)
    ) {
        return false;
    }

    let normalizedBound: string;
    try {
        normalizedBound = NormalizeShellOrigin(trimmedBound);
    } catch {
        return false;
    }

    // Only app://mj-shell is permitted among app:// origins
    if (normalizedBound.startsWith('app:') && normalizedBound !== LOCAL_SHELL_ORIGIN) {
        return false;
    }

    let parsedTarget: URL;
    try {
        parsedTarget = new URL(trimmedTarget);
    } catch {
        return false;
    }
    if (
        rawAuthorityContainsCredentials(trimmedTarget) ||
        parsedTarget.username !== '' ||
        parsedTarget.password !== ''
    ) {
        return false;
    }

    if (normalizedBound === LOCAL_SHELL_ORIGIN) {
        return parsedTarget.protocol === 'app:' && parsedTarget.host.trim().toLowerCase() === 'mj-shell';
    }

    if (parsedTarget.protocol === 'app:') {
        return false;
    }

    let normalizedTarget: string;
    try {
        normalizedTarget = NormalizeShellOrigin(trimmedTarget);
    } catch {
        return false;
    }
    return normalizedTarget === normalizedBound;
}

const ALLOWED_WINDOW_OPEN_NATIVE_CLIENT_SCHEMES: ReadonlySet<string> = new Set<string>([
    'msteams:',
    'slack:',
    'ms-outlook:',
    'googlegmail:',
    'gchat:',
]);

/**
 * Classifies a `setWindowOpenHandler` URL as either `'open-external'` (safe `https:`, `http:`, `mailto:`,
 * or allowlisted native client URI schemes `msteams:`, `slack:`, `ms-outlook:`, `googlegmail:`, `gchat:`
 * with no control chars and within length bounds) or `'deny'` (`file:`, `javascript:`, `data:`, `cmd:`, `smb:`, etc.).
 */
export function ClassifyWindowOpenUrl(targetUrl: string): WindowOpenClassification {
    if (typeof targetUrl !== 'string') {
        return 'deny';
    }
    const trimmed = targetUrl.trim();
    if (!trimmed || trimmed.length > MAX_EXTERNAL_URL_LENGTH || CONTROL_CHARS_REGEX.test(trimmed)) {
        return 'deny';
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return 'deny';
    }
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'https:' || protocol === 'http:') {
        return parsed.hostname.length > 0 && parsed.origin !== 'null' ? 'open-external' : 'deny';
    }
    if (protocol === 'mailto:') {
        return parsed.pathname.trim().length > 0 ? 'open-external' : 'deny';
    }
    if (ALLOWED_WINDOW_OPEN_NATIVE_CLIENT_SCHEMES.has(protocol)) {
        if (parsed.username.length > 0 || parsed.password.length > 0) {
            return 'deny';
        }
        const afterScheme = trimmed.slice(protocol.length).replace(/^\/+/, '');
        return afterScheme.length > 0 ? 'open-external' : 'deny';
    }
    return 'deny';
}

function isFinitePositive(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidWindowBounds(bounds: SavedWorkspaceWindowBounds): boolean {
    return (
        typeof bounds.X === 'number' &&
        Number.isFinite(bounds.X) &&
        typeof bounds.Y === 'number' &&
        Number.isFinite(bounds.Y) &&
        isFinitePositive(bounds.Width) &&
        isFinitePositive(bounds.Height)
    );
}

function hasUsableDisplayIntersection(bounds: SavedWorkspaceWindowBounds, workArea: DisplayBounds): boolean {
    if (!isFinitePositive(workArea.Width) || !isFinitePositive(workArea.Height)) {
        return false;
    }
    const requiredOverlapX = Math.min(MIN_VISIBLE_WINDOW_OVERLAP_PX, bounds.Width, workArea.Width);
    const requiredOverlapY = Math.min(MIN_VISIBLE_WINDOW_HEADER_PX, bounds.Height, workArea.Height);
    // Keep window top bar inside the display work area so users can always drag/close it
    if (bounds.Y < workArea.Y || bounds.Y > workArea.Y + workArea.Height - requiredOverlapY) {
        return false;
    }
    const overlapX = Math.min(bounds.X + bounds.Width, workArea.X + workArea.Width) - Math.max(bounds.X, workArea.X);
    const overlapY = Math.min(bounds.Y + bounds.Height, workArea.Y + workArea.Height) - Math.max(bounds.Y, workArea.Y);
    return overlapX >= requiredOverlapX && overlapY >= requiredOverlapY;
}

/**
 * Ensures saved window bounds intersect at least one active display work area with a usable visible region.
 * If off-screen (e.g. an external monitor disconnected) or invalid, recenters onto the first display's
 * work area and clamps dimensions to fit.
 */
export function ClampWindowBoundsToDisplays(
    bounds: SavedWorkspaceWindowBounds,
    displays: readonly WorkspaceDisplayArea[],
    fallbackSize?: WorkspaceFallbackWindowSize
): SavedWorkspaceWindowBounds {
    const fallbackWidth = isFinitePositive(fallbackSize?.Width)
        ? Math.round(fallbackSize.Width)
        : DEFAULT_WINDOW_WIDTH;
    const fallbackHeight = isFinitePositive(fallbackSize?.Height)
        ? Math.round(fallbackSize.Height)
        : DEFAULT_WINDOW_HEIGHT;
    const preservedMax = bounds.IsMaximized !== undefined ? { IsMaximized: bounds.IsMaximized } : {};
    const boundsValid = isValidWindowBounds(bounds);

    if (displays.length === 0) {
        return boundsValid
            ? {
                  X: Math.round(bounds.X),
                  Y: Math.round(bounds.Y),
                  Width: Math.round(bounds.Width),
                  Height: Math.round(bounds.Height),
                  ...preservedMax,
              }
            : { X: 0, Y: 0, Width: fallbackWidth, Height: fallbackHeight, ...preservedMax };
    }

    if (boundsValid && displays.some((display) => hasUsableDisplayIntersection(bounds, display.WorkArea))) {
        return {
            X: Math.round(bounds.X),
            Y: Math.round(bounds.Y),
            Width: Math.round(bounds.Width),
            Height: Math.round(bounds.Height),
            ...preservedMax,
        };
    }

    const primary = displays[0].WorkArea;
    const desiredWidth = boundsValid ? Math.round(bounds.Width) : fallbackWidth;
    const desiredHeight = boundsValid ? Math.round(bounds.Height) : fallbackHeight;
    const clampedWidth = Math.max(1, Math.min(desiredWidth, Math.round(primary.Width)));
    const clampedHeight = Math.max(1, Math.min(desiredHeight, Math.round(primary.Height)));
    const centeredX = Math.round(primary.X + (primary.Width - clampedWidth) / 2);
    const centeredY = Math.round(primary.Y + (primary.Height - clampedHeight) / 2);

    return {
        X: centeredX,
        Y: centeredY,
        Width: clampedWidth,
        Height: clampedHeight,
        ...preservedMax,
    };
}

function readValidHexColor(value: unknown): string | undefined {
    const str = readTrimmedString(value);
    return str && VALID_HEX_REGEX.test(str) ? str : undefined;
}

function sanitizeBrandSnapshot(raw: unknown): SavedWorkspaceBrandSnapshot | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const themeRaw = isRecord(raw['Theme']) ? raw['Theme'] : isRecord(raw['theme']) ? raw['theme'] : undefined;
    const logosRaw = isRecord(raw['Logos']) ? raw['Logos'] : isRecord(raw['logos']) ? raw['logos'] : undefined;

    const displayName =
        readTrimmedString(raw['DisplayName'], MAX_WORKSPACE_NAME_LENGTH) ??
        readTrimmedString(raw['displayName'], MAX_WORKSPACE_NAME_LENGTH);
    const primaryHex =
        readValidHexColor(raw['PrimaryHex']) ??
        readValidHexColor(raw['primaryHex']) ??
        readValidHexColor(themeRaw?.['Primary']) ??
        readValidHexColor(themeRaw?.['primary']);
    const accentHex =
        readValidHexColor(raw['AccentHex']) ??
        readValidHexColor(raw['accentHex']) ??
        readValidHexColor(themeRaw?.['Accent']) ??
        readValidHexColor(themeRaw?.['accent']);

    const logoCandidate =
        raw['LogoUrl'] ??
        raw['logoUrl'] ??
        logosRaw?.['lightMarkURL'] ??
        logosRaw?.['darkMarkURL'] ??
        logosRaw?.['wordmarkURL'];
    const logoUrl = IsSafeDesktopLogoUrl(logoCandidate) ? logoCandidate.trim() : undefined;

    if (!displayName && !primaryHex && !accentHex && !logoUrl) {
        return undefined;
    }
    return {
        ...(displayName ? { DisplayName: displayName } : {}),
        ...(primaryHex ? { PrimaryHex: primaryHex } : {}),
        ...(accentHex ? { AccentHex: accentHex } : {}),
        ...(logoUrl ? { LogoUrl: logoUrl } : {}),
    };
}

async function probeJsonEndpoint(
    url: string,
    fetchFn: typeof fetch
): Promise<Record<string, unknown> | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_DISCOVERY_TIMEOUT_MS);
    try {
        const response = await fetchFn(url, {
            method: 'GET',
            signal: controller.signal,
            credentials: 'omit',
        });
        if (!response.ok) {
            return null;
        }
        const parsed: unknown = await response.json();
        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

function readCandidateExplorerUrl(payload: Record<string, unknown>): string | null {
    const candidate = payload['ExplorerUrl'] ?? payload['explorerUrl'];
    return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

function mapDesktopPlatformToPolicyPlatform(platform: string): 'macos' | 'windows' | 'linux' {
    switch (platform) {
        case 'darwin':
            return 'macos';
        case 'win32':
            return 'windows';
        case 'linux':
            return 'linux';
        default:
            return 'macos';
    }
}

/**
 * Discovers a workspace from either an MJAPI server URL or a direct MJ Explorer URL:
 * 1. Validates `inputUrl` meets the basic HTTPS / loopback HTTP security boundary before any network call.
 * 2. Probes `GET <apiBase>/auth/login-screen` and (if needed) `GET <apiBase>/client-version-policy?platform=...`,
 *    supporting both PascalCase `ExplorerUrl` and camelCase `explorerUrl`.
 * 3. Falls back to validating `inputUrl` directly as an Explorer URL when neither endpoint returns one.
 * Always enforces `policy` on the resolved Explorer URL (fail-closed).
 */
export async function DiscoverWorkspaceFromUrl(
    inputUrl: string,
    fetchImpl?: typeof fetch,
    policy?: WorkspaceValidationPolicy
): Promise<WorkspaceDiscoveryResult> {
    const normalizedInput = NormalizeDesktopExplorerUrl(inputUrl);
    if (!normalizedInput) {
        return { Kind: 'error', Reason: explainInvalidExplorerUrl(inputUrl) };
    }

    const fetchFn = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    const apiBase = BuildDesktopApiBaseUrl(normalizedInput);
    let brandSnapshot: SavedWorkspaceBrandSnapshot | undefined;

    if (fetchFn && apiBase) {
        const loginPayload = await probeJsonEndpoint(`${apiBase}/auth/login-screen`, fetchFn);
        if (loginPayload) {
            brandSnapshot = sanitizeBrandSnapshot(loginPayload);
            const fromLogin = readCandidateExplorerUrl(loginPayload);
            if (fromLogin) {
                return buildDiscoveredApiResult(fromLogin, `${apiBase}/graphql`, policy, brandSnapshot);
            }
        }

        const policyPlatform = mapDesktopPlatformToPolicyPlatform(process.platform);
        const policyPayload = await probeJsonEndpoint(
            `${apiBase}/client-version-policy?platform=${policyPlatform}`,
            fetchFn
        );
        if (policyPayload) {
            const fromPolicy = readCandidateExplorerUrl(policyPayload);
            if (fromPolicy) {
                return buildDiscoveredApiResult(fromPolicy, `${apiBase}/graphql`, policy, brandSnapshot);
            }
        }
    }

    const directValidation = ValidateWorkspaceExplorerUrl(normalizedInput, policy);
    if (!directValidation.Valid) {
        return { Kind: 'error', Reason: directValidation.Reason };
    }
    return {
        Kind: 'explorer-direct',
        ExplorerUrl: directValidation.Url,
        ExplorerOrigin: directValidation.Origin,
        ApiUrl: '',
        ...(brandSnapshot ? { BrandSnapshot: brandSnapshot } : {}),
    };
}

function buildDiscoveredApiResult(
    rawExplorerUrl: string,
    apiUrl: string,
    policy: WorkspaceValidationPolicy | undefined,
    brandSnapshot: SavedWorkspaceBrandSnapshot | undefined
): WorkspaceDiscoveryResult {
    const validation = ValidateWorkspaceExplorerUrl(rawExplorerUrl, policy);
    if (!validation.Valid) {
        return { Kind: 'error', Reason: validation.Reason };
    }
    return {
        Kind: 'discovered-from-api',
        ExplorerUrl: validation.Url,
        ExplorerOrigin: validation.Origin,
        ApiUrl: apiUrl,
        ...(brandSnapshot ? { BrandSnapshot: brandSnapshot } : {}),
    };
}

function normalizeIsoTimestamp(value: unknown, fallback: Date): string {
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) {
            return new Date(parsed).toISOString();
        }
    }
    return fallback.toISOString();
}

function sanitizePersistedBounds(raw: unknown): SavedWorkspaceWindowBounds | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const candidate: SavedWorkspaceWindowBounds = {
        X: Number(raw['X']),
        Y: Number(raw['Y']),
        Width: Number(raw['Width']),
        Height: Number(raw['Height']),
        ...(typeof raw['IsMaximized'] === 'boolean' ? { IsMaximized: raw['IsMaximized'] } : {}),
    };
    return isValidWindowBounds(candidate) ? candidate : undefined;
}

function sortWorkspacesDescending(entries: SavedWorkspaceEntry[]): SavedWorkspaceEntry[] {
    return [...entries].sort((left, right) => {
        const timeDiff = Date.parse(right.LastUsedAt) - Date.parse(left.LastUsedAt);
        if (timeDiff !== 0) {
            return timeDiff;
        }
        return left.Id.localeCompare(right.Id);
    });
}

/**
 * Persistent main-process registry of connected MJ Explorer workspaces backed by {@link DesktopStateStore}.
 * Enforces fail-closed origin validation, deterministic per-origin session partition IDs,
 * and deterministic MRU (`LastUsedAt` descending) ordering.
 */
export class WorkspaceRegistry {
    private readonly stateStore: DesktopStateStore;
    private readonly stateKey: string;
    private readonly policy?: WorkspaceValidationPolicy;
    private readonly now: () => Date;
    private entries: SavedWorkspaceEntry[] = [];
    private activeWorkspaceId: string | null = null;

    constructor(options: WorkspaceRegistryOptions) {
        this.stateStore = options.StateStore;
        this.stateKey = options.StateKey ?? WORKSPACE_REGISTRY_STATE_KEY;
        this.policy = options.Policy;
        this.now = options.Now ?? (() => new Date());
    }

    /** Loads and re-validates persisted workspaces from {@link DesktopStateStore}. */
    public async Load(): Promise<readonly SavedWorkspaceEntry[]> {
        const rawText = await this.stateStore.ReadItem(this.stateKey);
        if (!rawText) {
            this.entries = [];
            this.activeWorkspaceId = null;
            return this.List();
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(rawText);
        } catch {
            this.entries = [];
            this.activeWorkspaceId = null;
            return this.List();
        }

        const loaded = this.parsePersistedEntries(parsed);
        this.entries = sortWorkspacesDescending(loaded.Entries);
        const preferredActive = loaded.ActiveWorkspaceId;
        this.activeWorkspaceId =
            preferredActive && this.entries.some((entry) => entry.Id === preferredActive)
                ? preferredActive
                : (this.entries[0]?.Id ?? null);
        return this.List();
    }

    /** Returns all saved workspaces sorted deterministically by `LastUsedAt` descending. */
    public List(): readonly SavedWorkspaceEntry[] {
        return [...this.entries];
    }

    /** Returns the currently active workspace, or `null` if none is selected. */
    public GetActive(): SavedWorkspaceEntry | null {
        if (!this.activeWorkspaceId) {
            return null;
        }
        return this.GetById(this.activeWorkspaceId);
    }

    /** Looks up a saved workspace by its identifier. */
    public GetById(id: string): SavedWorkspaceEntry | null {
        return this.entries.find((entry) => entry.Id === id) ?? null;
    }

    /**
     * Inserts or updates a workspace entry after strictly validating `input.ExplorerUrl`.
     * Matches existing entries by `Id` or normalized `ExplorerOrigin` to prevent duplicates.
     * Throws {@link DesktopSecurityError} when `ExplorerUrl` fails validation or policy checks.
     */
    public async Upsert(input: WorkspaceUpsertInput): Promise<SavedWorkspaceEntry> {
        const validation = ValidateWorkspaceExplorerUrl(input.ExplorerUrl, this.policy);
        if (!validation.Valid) {
            throw new DesktopSecurityError(validation.Reason);
        }

        const partitionId = ComputeWorkspacePartitionId(validation.Origin);
        const existing = this.findExistingForUpsert(input.Id, validation.Origin);
        const id = readTrimmedString(input.Id) ?? existing?.Id ?? randomUUID();
        const fallbackHost = new URL(validation.Url).host;
        const name = readTrimmedString(input.Name, MAX_WORKSPACE_NAME_LENGTH) ?? existing?.Name ?? fallbackHost;
        const apiUrl = this.resolveApiUrl(input.ApiUrl, existing?.ApiUrl);
        const brandSnapshot =
            input.BrandSnapshot !== undefined
                ? sanitizeBrandSnapshot(input.BrandSnapshot)
                : existing?.BrandSnapshot;
        const windowBounds =
            input.WindowBounds !== undefined
                ? this.requireValidBounds(input.WindowBounds)
                : existing?.WindowBounds;
        const lastUsedAt = normalizeIsoTimestamp(input.LastUsedAt, this.now());

        const nextEntry: SavedWorkspaceEntry = {
            Id: id,
            Name: name,
            ExplorerUrl: validation.Url,
            ExplorerOrigin: validation.Origin,
            ApiUrl: apiUrl,
            PartitionId: partitionId,
            ...(brandSnapshot ? { BrandSnapshot: brandSnapshot } : {}),
            LastUsedAt: lastUsedAt,
            ...(windowBounds ? { WindowBounds: windowBounds } : {}),
        };

        const replacedIds = new Set<string>(
            this.entries
                .filter((entry) => entry.Id === id || entry.Id === existing?.Id || entry.ExplorerOrigin === validation.Origin)
                .map((entry) => entry.Id)
        );
        const remaining = this.entries.filter((entry) => !replacedIds.has(entry.Id));
        this.entries = sortWorkspacesDescending([...remaining, nextEntry]);

        if (
            input.SetActive === true ||
            (input.SetActive !== false && this.activeWorkspaceId === null) ||
            (this.activeWorkspaceId !== null && replacedIds.has(this.activeWorkspaceId))
        ) {
            this.activeWorkspaceId = nextEntry.Id;
        }

        await this.persist();
        return nextEntry;
    }

    /** Marks an existing workspace as active, updates its `LastUsedAt`, and persists the registry. */
    public async SetActive(id: string): Promise<SavedWorkspaceEntry | null> {
        const existing = this.GetById(id);
        if (!existing) {
            return null;
        }
        const updated: SavedWorkspaceEntry = {
            ...existing,
            LastUsedAt: this.now().toISOString(),
        };
        this.entries = sortWorkspacesDescending(
            this.entries.map((entry) => (entry.Id === id ? updated : entry))
        );
        this.activeWorkspaceId = updated.Id;
        await this.persist();
        return updated;
    }

    /** Updates persisted window geometry for an existing workspace. */
    public async UpdateWindowBounds(
        id: string,
        bounds: SavedWorkspaceWindowBounds
    ): Promise<SavedWorkspaceEntry | null> {
        const existing = this.GetById(id);
        if (!existing) {
            return null;
        }
        const validatedBounds = this.requireValidBounds(bounds);
        const updated: SavedWorkspaceEntry = {
            ...existing,
            WindowBounds: validatedBounds,
        };
        this.entries = sortWorkspacesDescending(
            this.entries.map((entry) => (entry.Id === id ? updated : entry))
        );
        await this.persist();
        return updated;
    }

    /** Removes a workspace by ID and falls back the active selection to the most recently used entry. */
    public async Remove(id: string): Promise<boolean> {
        const beforeCount = this.entries.length;
        this.entries = this.entries.filter((entry) => entry.Id !== id);
        if (this.entries.length === beforeCount) {
            return false;
        }
        if (this.activeWorkspaceId === id) {
            this.activeWorkspaceId = this.entries[0]?.Id ?? null;
        }
        await this.persist();
        return true;
    }

    private findExistingForUpsert(id: string | undefined, explorerOrigin: string): SavedWorkspaceEntry | undefined {
        const cleanId = readTrimmedString(id);
        if (cleanId) {
            const byId = this.entries.find((entry) => entry.Id === cleanId);
            if (byId) {
                return byId;
            }
        }
        return this.entries.find((entry) => entry.ExplorerOrigin === explorerOrigin);
    }

    private resolveApiUrl(candidate: string | undefined, fallback: string | undefined): string {
        if (candidate === undefined) {
            return fallback ?? '';
        }
        const trimmed = candidate.trim();
        if (!trimmed) {
            return '';
        }
        return NormalizeDesktopExplorerUrl(trimmed) ?? '';
    }

    private requireValidBounds(bounds: SavedWorkspaceWindowBounds): SavedWorkspaceWindowBounds {
        if (!isValidWindowBounds(bounds)) {
            throw new Error('WindowBounds must have finite X, Y and positive finite Width, Height.');
        }
        return {
            X: Math.round(bounds.X),
            Y: Math.round(bounds.Y),
            Width: Math.round(bounds.Width),
            Height: Math.round(bounds.Height),
            ...(bounds.IsMaximized !== undefined ? { IsMaximized: bounds.IsMaximized } : {}),
        };
    }

    private parsePersistedEntries(parsed: unknown): {
        readonly Entries: SavedWorkspaceEntry[];
        readonly ActiveWorkspaceId: string | null;
    } {
        if (!isRecord(parsed) || !Array.isArray(parsed['Workspaces'])) {
            return { Entries: [], ActiveWorkspaceId: null };
        }
        const entries: SavedWorkspaceEntry[] = [];
        const seenIds = new Set<string>();
        const seenOrigins = new Set<string>();

        for (const rawItem of parsed['Workspaces']) {
            const entry = this.sanitizePersistedEntry(rawItem);
            if (!entry || seenIds.has(entry.Id) || seenOrigins.has(entry.ExplorerOrigin)) {
                continue;
            }
            seenIds.add(entry.Id);
            seenOrigins.add(entry.ExplorerOrigin);
            entries.push(entry);
        }

        const activeWorkspaceId = readTrimmedString(parsed['ActiveWorkspaceId']) ?? null;
        return { Entries: entries, ActiveWorkspaceId: activeWorkspaceId };
    }

    private sanitizePersistedEntry(raw: unknown): SavedWorkspaceEntry | null {
        if (!isRecord(raw)) {
            return null;
        }
        const id = readTrimmedString(raw['Id']);
        const rawUrl = typeof raw['ExplorerUrl'] === 'string' ? raw['ExplorerUrl'] : '';
        if (!id || !rawUrl) {
            return null;
        }
        const validation = ValidateWorkspaceExplorerUrl(rawUrl, this.policy);
        if (!validation.Valid) {
            return null;
        }
        const fallbackHost = new URL(validation.Url).host;
        const name = readTrimmedString(raw['Name'], MAX_WORKSPACE_NAME_LENGTH) ?? fallbackHost;
        const apiUrl = this.resolveApiUrl(
            typeof raw['ApiUrl'] === 'string' ? raw['ApiUrl'] : undefined,
            undefined
        );
        const brandSnapshot = sanitizeBrandSnapshot(raw['BrandSnapshot']);
        const windowBounds = sanitizePersistedBounds(raw['WindowBounds']);
        const lastUsedAt = normalizeIsoTimestamp(raw['LastUsedAt'], this.now());

        return {
            Id: id,
            Name: name,
            ExplorerUrl: validation.Url,
            ExplorerOrigin: validation.Origin,
            ApiUrl: apiUrl,
            PartitionId: ComputeWorkspacePartitionId(validation.Origin),
            ...(brandSnapshot ? { BrandSnapshot: brandSnapshot } : {}),
            LastUsedAt: lastUsedAt,
            ...(windowBounds ? { WindowBounds: windowBounds } : {}),
        };
    }

    private async persist(): Promise<void> {
        const envelope: PersistedWorkspaceRegistryEnvelope = {
            SchemaVersion: REGISTRY_SCHEMA_VERSION,
            ActiveWorkspaceId: this.activeWorkspaceId,
            Workspaces: this.entries,
        };
        await this.stateStore.WriteItem(this.stateKey, JSON.stringify(envelope, null, 2));
    }
}
