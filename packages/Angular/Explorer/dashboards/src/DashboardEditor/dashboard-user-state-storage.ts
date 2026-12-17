import type { IMetadataProvider } from '@memberjunction/core';
import { DashboardEngine } from '@memberjunction/core-entities';
import type { MJDashboardUserStateEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    IsJsonObject,
    IsWidgetSurface,
    type JsonObject,
    type JsonValue,
} from '@memberjunction/interactive-component-types';
import {
    DEFAULT_CARD_GRID_COL_SPAN,
    DEFAULT_CARD_GRID_ROW_SPAN,
    IsBuiltInDataViewPartType,
    IsCardGridLayoutWidth,
    type CardGridPlacement,
    type CardGridPlacementConfig,
    type CardGridUserOverrides,
    type CardGridUserPlacementOverride,
    type CardGridWidgetRef,
    type DashboardProperty,
    type DashboardWire,
} from '@memberjunction/ng-dashboard-viewer';
import type { DashboardOverrideBreakdown } from './dashboard-layer-state';

/** Entity name for persisted per-user dashboard state records. */
export const DASHBOARD_USER_STATES_ENTITY_NAME = 'MJ: Dashboard User States';

/** Namespace key inside `MJDashboardUserStateEntity.UserState` JSON storing Card Grid layout overlays & saved versions. */
export const CARD_GRID_USER_STATE_KEY = 'cardGridLayout';

/** Namespace key inside `MJDashboardUserStateEntity.UserState` JSON storing the user's last clean View-Mode thumbnail. */
export const LAST_RENDER_THUMBNAIL_KEY = 'lastRenderThumbnail';

/** `DriverClass` identifying the Core Home dashboard record in `MJ: Dashboards`. */
export const HOME_DASHBOARD_DRIVER_CLASS = 'HomeDashboard';

/** Fallback UUID for Core Home (`metadata/dashboards/.home-dashboard.json`) when `DashboardEngine` is not yet hydrated. */
export const HOME_DASHBOARD_FALLBACK_ID = '5E425BD5-A7AE-486D-8A4B-B06D15B05B88';

/** Maximum number of saved layout snapshots retained per user per dashboard. */
export const MAX_SAVED_CARD_GRID_VERSIONS = 20;

/** Persisted per-user last-render View-Mode thumbnail for dashboard gallery cards. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DashboardLastRenderThumbnail {
    dataUrl: string;
    capturedAt: string;
}

/** Placement override extended with optional 2D row-break flag (`startNewRow`). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type CardGridPlacementOverrideWithRowBreak = CardGridUserPlacementOverride & {
    startNewRow?: boolean;
};

/** A named or auto-saved Card Grid layout snapshot stored in `MJ: Dashboard User States`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DashboardLayoutVersion {
    id: string;
    name: string;
    createdAt: string;
    autoSaved: boolean;
    summary: string;
    overlay: CardGridUserOverrides;
}

/** Complete Card Grid personal layout state persisted inside `MJDashboardUserStateEntity.UserState.cardGridLayout`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DashboardCardGridUserState {
    overlay: CardGridUserOverrides;
    versions: DashboardLayoutVersion[];
    activeVersionId: string | null;
    updatedAt: string;
    /** Optional personal dashboard properties persisted when customized on the personal layer. */
    properties?: DashboardProperty[];
    /** Optional personal event wires persisted when customized on the personal layer. */
    wires?: DashboardWire[];
}

/** Input when appending a new layout snapshot via {@link AppendLayoutVersion}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NewLayoutVersionInput {
    id?: string;
    name: string;
    createdAt?: string;
    autoSaved: boolean;
    summary: string;
    overlay: CardGridUserOverrides;
}

/** Serialized save queue keyed by `${dashboardId}::${userId}` to prevent concurrent INSERT/UPDATE races. */
const pendingSavesByScope = new Map<string, Promise<boolean>>();

/** Returns a fresh empty {@link DashboardCardGridUserState}. */
export function EmptyDashboardCardGridUserState(): DashboardCardGridUserState {
    return {
        overlay: { placements: {} },
        versions: [],
        activeVersionId: null,
        updatedAt: '',
    };
}

/** Deep-clones a {@link CardGridUserOverrides} structure immutably. */
export function CloneCardGridOverrides(
    overrides: CardGridUserOverrides | null | undefined,
): CardGridUserOverrides {
    const placements: Record<string, CardGridUserPlacementOverride> = {};
    if (overrides?.placements) {
        for (const [key, entry] of Object.entries(overrides.placements)) {
            placements[key] = {
                ...entry,
                ...(entry.config ? { config: clonePlacementConfig(entry.config) } : {}),
            };
        }
    }
    const addedPlacements = overrides?.addedPlacements?.map(clonePlacement);
    const layoutWidth = IsCardGridLayoutWidth(overrides?.layoutWidth) ? overrides.layoutWidth : undefined;
    return {
        placements,
        ...(addedPlacements && addedPlacements.length > 0 ? { addedPlacements } : {}),
        ...(layoutWidth ? { layoutWidth } : {}),
    };
}

/**
 * Resolves Core Home's `MJ: Dashboards.ID` from `DashboardEngine`, falling back to the
 * seeded Home dashboard UUID (`5E425BD5-A7AE-486D-8A4B-B06D15B05B88`).
 */
export function ResolveHomeDashboardId(): string {
    try {
        const dashboards = DashboardEngine.Instance.Dashboards;
        if (Array.isArray(dashboards)) {
            const match = dashboards.find(d => d.DriverClass === HOME_DASHBOARD_DRIVER_CLASS);
            if (match?.ID) {
                return match.ID;
            }
        }
    } catch {
        // Engine may not be loaded in stripped unit-test environments
    }
    return HOME_DASHBOARD_FALLBACK_ID;
}

/**
 * Parses `MJDashboardUserStateEntity.UserState` JSON and extracts the `cardGridLayout`
 * namespace into a strongly typed {@link DashboardCardGridUserState}.
 */
export function ParseCardGridUserStateJson(
    raw: string | null | undefined,
): DashboardCardGridUserState {
    if (!raw?.trim()) {
        return EmptyDashboardCardGridUserState();
    }
    try {
        const parsed: JsonValue = JSON.parse(raw);
        if (!IsJsonObject(parsed)) {
            return EmptyDashboardCardGridUserState();
        }
        const section = parsed[CARD_GRID_USER_STATE_KEY];
        if (!IsJsonObject(section)) {
            return EmptyDashboardCardGridUserState();
        }
        const overlay = parseOverlayObject(section['overlay']);
        const versions = parseVersionsArray(section['versions']);
        const rawActiveId = section['activeVersionId'];
        const activeVersionId = typeof rawActiveId === 'string' && rawActiveId.trim()
            ? rawActiveId.trim()
            : null;
        const rawUpdatedAt = section['updatedAt'];
        const updatedAt = typeof rawUpdatedAt === 'string' ? rawUpdatedAt : '';
        const properties = parsePersonalProperties(section['properties']);
        const wires = parsePersonalWires(section['wires']);

        return {
            overlay,
            versions,
            activeVersionId,
            updatedAt,
            ...(properties ? { properties } : {}),
            ...(wires ? { wires } : {}),
        };
    } catch {
        return EmptyDashboardCardGridUserState();
    }
}

/**
 * Merges `state` under the `cardGridLayout` namespace inside `existingRaw` JSON,
 * preserving all other sibling keys stored in `MJDashboardUserStateEntity.UserState`.
 */
export function MergeCardGridUserStateJson(
    existingRaw: string | null | undefined,
    state: DashboardCardGridUserState,
): string {
    let root: Record<string, JsonValue> = {};
    if (existingRaw?.trim()) {
        try {
            const parsed: JsonValue = JSON.parse(existingRaw);
            if (IsJsonObject(parsed)) {
                root = { ...parsed };
            }
        } catch {
            root = {};
        }
    }

    const serializedSection: JsonObject = {
        overlay: serializeOverridesToJson(state.overlay),
        versions: state.versions.map(serializeVersionToJson),
        activeVersionId: state.activeVersionId,
        updatedAt: state.updatedAt || new Date().toISOString(),
        ...(state.properties && state.properties.length > 0
            ? { properties: JSON.parse(JSON.stringify(state.properties)) as JsonValue }
            : {}),
        ...(state.wires && state.wires.length > 0
            ? { wires: JSON.parse(JSON.stringify(state.wires)) as JsonValue }
            : {}),
    };
    root[CARD_GRID_USER_STATE_KEY] = serializedSection;
    return JSON.stringify(root);
}

function serializeOverridesToJson(overrides: CardGridUserOverrides): JsonObject {
    const placementsObj: JsonObject = {};
    for (const [key, rawEntry] of Object.entries(overrides.placements ?? {})) {
        const entry = rawEntry as CardGridPlacementOverrideWithRowBreak;
        const serializedEntry: JsonObject = { placementId: entry.placementId };
        if (entry.title !== undefined) serializedEntry['title'] = entry.title;
        if (entry.icon !== undefined) serializedEntry['icon'] = entry.icon;
        if (entry.colSpan !== undefined) serializedEntry['colSpan'] = entry.colSpan;
        if (entry.rowSpan !== undefined) serializedEntry['rowSpan'] = entry.rowSpan;
        if (entry.heightPx !== undefined) serializedEntry['heightPx'] = entry.heightPx;
        if (entry.order !== undefined) serializedEntry['order'] = entry.order;
        if (entry.hidden !== undefined) serializedEntry['hidden'] = entry.hidden;
        if (entry.startNewRow !== undefined) serializedEntry['startNewRow'] = entry.startNewRow;
        if (entry.config !== undefined) serializedEntry['config'] = serializePlacementConfigToJson(entry.config);
        placementsObj[key] = serializedEntry;
    }
    const result: JsonObject = { placements: placementsObj };
    if (overrides.addedPlacements && overrides.addedPlacements.length > 0) {
        result['addedPlacements'] = overrides.addedPlacements.map(serializePlacementToJson);
    }
    if (IsCardGridLayoutWidth(overrides.layoutWidth)) {
        result['layoutWidth'] = overrides.layoutWidth;
    }
    return result;
}

function serializePlacementToJson(placement: CardGridPlacement): JsonObject {
    const widgetRef: JsonObject = {};
    if (placement.widgetRef.componentName) widgetRef['componentName'] = placement.widgetRef.componentName;
    if (placement.widgetRef.componentNamespace) widgetRef['componentNamespace'] = placement.widgetRef.componentNamespace;
    if (placement.widgetRef.componentVersion) widgetRef['componentVersion'] = placement.widgetRef.componentVersion;
    if (placement.widgetRef.compiledWidgetClassName) {
        widgetRef['compiledWidgetClassName'] = placement.widgetRef.compiledWidgetClassName;
    }
    if (placement.widgetRef.partTypeName) {
        widgetRef['partTypeName'] = placement.widgetRef.partTypeName;
    }
    const obj: JsonObject = {
        placementId: placement.placementId,
        widgetRef,
        colSpan: placement.colSpan,
        rowSpan: placement.rowSpan,
        order: placement.order,
        locked: placement.locked === true,
    };
    if (placement.heightPx !== undefined) obj['heightPx'] = placement.heightPx;
    if (placement.title !== undefined) obj['title'] = placement.title;
    if (placement.icon !== undefined) obj['icon'] = placement.icon;
    if (placement.frameless !== undefined) obj['frameless'] = placement.frameless;
    if (placement.selfHeaded !== undefined) obj['selfHeaded'] = placement.selfHeaded;
    if (placement.surface !== undefined) obj['surface'] = placement.surface;
    if (placement.config !== undefined) obj['config'] = serializePlacementConfigToJson(placement.config);
    return obj;
}

function serializePlacementConfigToJson(config: CardGridPlacementConfig): JsonObject {
    const obj: JsonObject = {};
    for (const [key, value] of Object.entries(config)) {
        if (value === undefined || key === 'inputMappings') continue;
        obj[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
    }
    if (Array.isArray(config.inputMappings) && config.inputMappings.length > 0) {
        obj['inputMappings'] = config.inputMappings.map((m): JsonObject => {
            const mapped: JsonObject = { Input: m.Input };
            if (m.Property !== undefined) mapped['Property'] = m.Property;
            if (m.Default !== undefined) {
                mapped['Default'] = JSON.parse(JSON.stringify(m.Default)) as JsonValue;
            }
            return mapped;
        });
    }
    return obj;
}

function serializeVersionToJson(version: DashboardLayoutVersion): JsonObject {
    return {
        id: version.id,
        name: version.name,
        createdAt: version.createdAt,
        autoSaved: version.autoSaved,
        summary: version.summary,
        overlay: serializeOverridesToJson(version.overlay),
    };
}

/**
 * Prepends a new layout snapshot and enforces `maxVersions` (default 20), evicting the oldest
 * auto-saved snapshot first before ever evicting a user-named snapshot.
 */
export function AppendLayoutVersion(
    versions: readonly DashboardLayoutVersion[],
    entry: NewLayoutVersionInput,
    maxVersions: number = MAX_SAVED_CARD_GRID_VERSIONS,
): DashboardLayoutVersion[] {
    const cleanName = entry.name.trim() || BuildDefaultSnapshotName(entry.autoSaved);
    const createdAt = entry.createdAt ?? new Date().toISOString();
    const id = entry.id?.trim() || generateVersionId(createdAt);

    const nextEntry: DashboardLayoutVersion = {
        id,
        name: cleanName,
        createdAt,
        autoSaved: entry.autoSaved,
        summary: entry.summary,
        overlay: CloneCardGridOverrides(entry.overlay),
    };

    const next: DashboardLayoutVersion[] = [
        nextEntry,
        ...versions.map(cloneVersion),
    ];

    const cap = Math.max(1, Math.floor(maxVersions));
    while (next.length > cap) {
        let dropIndex = -1;
        for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].autoSaved) {
                dropIndex = i;
                break;
            }
        }
        if (dropIndex >= 0) {
            next.splice(dropIndex, 1);
        } else {
            next.pop();
        }
    }

    return next;
}

/** Removes a saved layout snapshot by `versionId` immutably. */
export function RemoveLayoutVersion(
    versions: readonly DashboardLayoutVersion[],
    versionId: string,
): DashboardLayoutVersion[] {
    return versions.filter(v => v.id !== versionId).map(cloneVersion);
}

/** Finds a saved layout snapshot by `versionId`. */
export function FindLayoutVersion(
    versions: readonly DashboardLayoutVersion[],
    versionId: string,
): DashboardLayoutVersion | null {
    const match = versions.find(v => v.id === versionId);
    return match ? cloneVersion(match) : null;
}

/** Formats a concise human-readable summary of personal overrides for a version snapshot. */
export function FormatVersionChangeSummary(breakdown: DashboardOverrideBreakdown): string {
    if (!breakdown.HasCustomizations || breakdown.TotalCount <= 0) {
        return 'Default layout';
    }
    const parts: string[] = [];
    if (breakdown.AddedCount > 0) parts.push(`${breakdown.AddedCount} added`);
    if (breakdown.HiddenCount > 0) parts.push(`${breakdown.HiddenCount} hidden`);
    if (breakdown.ResizedCount > 0) parts.push(`${breakdown.ResizedCount} resized`);
    if (breakdown.ReorderedCount > 0) parts.push(`${breakdown.ReorderedCount} reordered`);
    if (breakdown.ConfiguredCount > 0) parts.push(`${breakdown.ConfiguredCount} configured`);
    if (breakdown.WidthOverridden) parts.push('width');

    const countLabel = `${breakdown.TotalCount} ${breakdown.TotalCount === 1 ? 'change' : 'changes'}`;
    return parts.length > 0 ? `${countLabel} (${parts.join(', ')})` : countLabel;
}

/** Builds a clean default name for a named or auto-saved layout snapshot. */
export function BuildDefaultSnapshotName(autoSaved: boolean, now: Date = new Date()): string {
    const datePart = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const timePart = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return autoSaved
        ? `Auto-saved before reset (${datePart}, ${timePart})`
        : `Snapshot (${datePart}, ${timePart})`;
}

/**
 * Finds the cached `MJDashboardUserStateEntity` in `DashboardEngine.Instance.DashboardUserStates`
 * for `(dashboardId, userId)`.
 */
export function FindCachedDashboardUserStateEntity(
    dashboardId: string | null | undefined,
    userId: string | null | undefined,
): MJDashboardUserStateEntity | null {
    const cleanDashboardId = dashboardId?.trim();
    const cleanUserId = userId?.trim();
    if (!cleanDashboardId || !cleanUserId) return null;

    try {
        const states = DashboardEngine.Instance.DashboardUserStates;
        if (!Array.isArray(states)) return null;
        return states.find(
            s => UUIDsEqual(s.DashboardID, cleanDashboardId) && UUIDsEqual(s.UserID, cleanUserId),
        ) ?? null;
    } catch {
        return null;
    }
}

/**
 * Synchronously reads Card Grid personal overrides and saved versions from
 * `DashboardEngine.Instance.DashboardUserStates`.
 */
export function ReadCachedDashboardCardGridUserState(
    dashboardId: string | null | undefined,
    provider?: IMetadataProvider | null,
): DashboardCardGridUserState {
    const userId = provider?.CurrentUser?.ID;
    const entity = FindCachedDashboardUserStateEntity(dashboardId, userId);
    return ParseCardGridUserStateJson(entity?.UserState);
}

/**
 * Ensures `DashboardEngine` is configured and loads the user's Card Grid overrides and saved
 * versions from `MJ: Dashboard User States`.
 */
export async function LoadDashboardCardGridUserState(
    dashboardId: string | null | undefined,
    provider?: IMetadataProvider | null,
): Promise<DashboardCardGridUserState> {
    const cleanId = dashboardId?.trim();
    if (!cleanId) return EmptyDashboardCardGridUserState();

    try {
        const user = provider?.CurrentUser;
        await DashboardEngine.Instance.Config(false, user, provider ?? undefined);
    } catch {
        // Proceed with cached data if Config is unavailable in stripped mocks
    }

    return ReadCachedDashboardCardGridUserState(cleanId, provider);
}

/**
 * Persists Card Grid personal overrides and saved versions to `MJ: Dashboard User States`
 * (`MJDashboardUserStateEntity`), preserving any other keys stored in `UserState` JSON.
 * Serializes concurrent saves per `(dashboardId, userId)` so rapid drag/resize events never
 * race duplicate row creation.
 */
export function SaveDashboardCardGridUserState(
    dashboardId: string | null | undefined,
    state: DashboardCardGridUserState,
    provider?: IMetadataProvider | null,
): Promise<boolean> {
    const cleanDashboardId = dashboardId?.trim();
    const user = provider?.CurrentUser;
    if (!cleanDashboardId || !provider || !user?.ID) {
        return Promise.resolve(false);
    }

    const scopeKey = `${cleanDashboardId.toLowerCase()}::${user.ID.toLowerCase()}`;
    const snapshotToSave: DashboardCardGridUserState = {
        overlay: CloneCardGridOverrides(state.overlay),
        versions: state.versions.map(cloneVersion),
        activeVersionId: state.activeVersionId,
        updatedAt: state.updatedAt || new Date().toISOString(),
        ...(state.properties && state.properties.length > 0 ? { properties: state.properties.map(p => ({ ...p })) } : {}),
        ...(state.wires && state.wires.length > 0 ? { wires: state.wires.map(w => ({ ...w })) } : {}),
    };

    const prior = pendingSavesByScope.get(scopeKey) ?? Promise.resolve(true);
    const next = prior
        .catch(() => true)
        .then(() => persistDashboardUserStateNow(cleanDashboardId, snapshotToSave, provider));

    pendingSavesByScope.set(scopeKey, next);
    void next.finally(() => {
        if (pendingSavesByScope.get(scopeKey) === next) {
            pendingSavesByScope.delete(scopeKey);
        }
    });

    return next;
}

async function persistDashboardUserStateNow(
    dashboardId: string,
    state: DashboardCardGridUserState,
    provider: IMetadataProvider,
): Promise<boolean> {
    const user = provider.CurrentUser;
    if (!user?.ID) return false;

    try {
        await DashboardEngine.Instance.Config(false, user, provider);
    } catch {
        // Continue with cached/new entity path
    }

    let entity = FindCachedDashboardUserStateEntity(dashboardId, user.ID);
    const isNew = !entity;

    if (!entity) {
        if (typeof provider.GetEntityObject !== 'function') {
            return false;
        }
        entity = await provider.GetEntityObject<MJDashboardUserStateEntity>(
            DASHBOARD_USER_STATES_ENTITY_NAME,
            user,
        );
        if (!entity) return false;
        entity.DashboardID = dashboardId;
        entity.UserID = user.ID;
    }

    entity.UserState = MergeCardGridUserStateJson(entity.UserState, state);
    const saved = await entity.Save();

    if (saved && isNew) {
        try {
            const cached = DashboardEngine.Instance.DashboardUserStates;
            if (
                Array.isArray(cached)
                && !cached.some(s => UUIDsEqual(s.DashboardID, dashboardId) && UUIDsEqual(s.UserID, user.ID))
            ) {
                cached.push(entity);
            }
        } catch {
            // Read-only cache — engine will refresh on next event
        }
    }

    return saved;
}

/**
 * Parses `lastRenderThumbnail` from `MJDashboardUserStateEntity.UserState` JSON.
 */
export function ParseLastRenderThumbnailJson(
    raw: string | null | undefined,
): DashboardLastRenderThumbnail | null {
    if (!raw?.trim()) return null;
    try {
        const parsed: JsonValue = JSON.parse(raw);
        if (!IsJsonObject(parsed)) return null;
        const section = parsed[LAST_RENDER_THUMBNAIL_KEY];
        if (!IsJsonObject(section)) return null;
        const dataUrl = typeof section['dataUrl'] === 'string' ? section['dataUrl'].trim() : '';
        if (!dataUrl) return null;
        const capturedAt = typeof section['capturedAt'] === 'string' ? section['capturedAt'] : '';
        return { dataUrl, capturedAt };
    } catch {
        return null;
    }
}

/**
 * Merges `thumbnail` under `lastRenderThumbnail` inside `existingRaw` JSON, preserving
 * `cardGridLayout` and all other keys stored in `MJDashboardUserStateEntity.UserState`.
 */
export function MergeLastRenderThumbnailJson(
    existingRaw: string | null | undefined,
    thumbnail: DashboardLastRenderThumbnail,
): string {
    let root: Record<string, JsonValue> = {};
    if (existingRaw?.trim()) {
        try {
            const parsed: JsonValue = JSON.parse(existingRaw);
            if (IsJsonObject(parsed)) {
                root = { ...parsed };
            }
        } catch {
            root = {};
        }
    }
    root[LAST_RENDER_THUMBNAIL_KEY] = {
        dataUrl: thumbnail.dataUrl,
        capturedAt: thumbnail.capturedAt,
    };
    return JSON.stringify(root);
}

/**
 * Synchronously reads the user's cached `lastRenderThumbnail` from `DashboardEngine.Instance.DashboardUserStates`.
 */
export function ReadCachedDashboardLastRenderThumbnail(
    dashboardId: string | null | undefined,
    userId: string | null | undefined,
): DashboardLastRenderThumbnail | null {
    const entity = FindCachedDashboardUserStateEntity(dashboardId, userId);
    return ParseLastRenderThumbnailJson(entity?.UserState);
}

/**
 * Builds a normalized (`NormalizeUUID`) `Map<dashboardId, dataUrl>` of per-user last-render thumbnails
 * from `MJ: Dashboard User States` for the current user (used by the Dashboards gallery).
 */
export function BuildDashboardThumbnailOverridesMap(
    userId: string | null | undefined,
    states?: readonly Pick<MJDashboardUserStateEntity, 'DashboardID' | 'UserID' | 'UserState'>[],
): Map<string, string> {
    const result = new Map<string, string>();
    const cleanUserId = userId?.trim();
    if (!cleanUserId) return result;

    let rows: readonly Pick<MJDashboardUserStateEntity, 'DashboardID' | 'UserID' | 'UserState'>[];
    if (states) {
        rows = states;
    } else {
        try {
            rows = DashboardEngine.Instance.DashboardUserStates ?? [];
        } catch {
            return result;
        }
    }

    for (const row of rows) {
        if (!UUIDsEqual(row.UserID, cleanUserId)) continue;
        const thumb = ParseLastRenderThumbnailJson(row.UserState);
        const normalizedDashboardId = NormalizeUUID(row.DashboardID);
        if (thumb?.dataUrl && normalizedDashboardId) {
            result.set(normalizedDashboardId, thumb.dataUrl);
        }
    }
    return result;
}

/**
 * Applies optional `startNewRowOverrides` onto a {@link CardGridUserOverrides} object immutably.
 */
export function ApplyStartNewRowOverridesToUserOverrides(
    overrides: CardGridUserOverrides,
    startNewRowOverrides?: Readonly<Record<string, boolean>>,
): CardGridUserOverrides {
    if (!startNewRowOverrides || Object.keys(startNewRowOverrides).length === 0) {
        return overrides;
    }
    const next = CloneCardGridOverrides(overrides);
    for (const [placementId, startNewRow] of Object.entries(startNewRowOverrides)) {
        const cleanId = placementId.trim();
        if (!cleanId) continue;
        const existing = (next.placements[cleanId] as CardGridPlacementOverrideWithRowBreak | undefined)
            ?? { placementId: cleanId };
        const updated: CardGridPlacementOverrideWithRowBreak = {
            ...existing,
            placementId: cleanId,
            startNewRow,
        };
        next.placements[cleanId] = updated;
    }
    return next;
}

/**
 * Persists a clean View-Mode last-render thumbnail into `MJ: Dashboard User States` under
 * `UserState.lastRenderThumbnail`, sharing the per-scope serialization queue with layout saves.
 */
export function SaveDashboardLastRenderThumbnail(
    dashboardId: string | null | undefined,
    dataUrl: string,
    provider?: IMetadataProvider | null,
): Promise<boolean> {
    const cleanDashboardId = dashboardId?.trim();
    const cleanDataUrl = dataUrl.trim();
    const user = provider?.CurrentUser;
    if (!cleanDashboardId || !cleanDataUrl || !provider || !user?.ID) {
        return Promise.resolve(false);
    }

    const scopeKey = `${cleanDashboardId.toLowerCase()}::${user.ID.toLowerCase()}`;
    const thumbnail: DashboardLastRenderThumbnail = {
        dataUrl: cleanDataUrl,
        capturedAt: new Date().toISOString(),
    };

    const prior = pendingSavesByScope.get(scopeKey) ?? Promise.resolve(true);
    const next = prior
        .catch(() => true)
        .then(() => persistDashboardThumbnailNow(cleanDashboardId, thumbnail, provider));

    pendingSavesByScope.set(scopeKey, next);
    void next.finally(() => {
        if (pendingSavesByScope.get(scopeKey) === next) {
            pendingSavesByScope.delete(scopeKey);
        }
    });

    return next;
}

async function persistDashboardThumbnailNow(
    dashboardId: string,
    thumbnail: DashboardLastRenderThumbnail,
    provider: IMetadataProvider,
): Promise<boolean> {
    const user = provider.CurrentUser;
    if (!user?.ID) return false;

    try {
        await DashboardEngine.Instance.Config(false, user, provider);
    } catch {
        // Continue with cached/new entity path
    }

    let entity = FindCachedDashboardUserStateEntity(dashboardId, user.ID);
    const isNew = !entity;

    if (!entity) {
        if (typeof provider.GetEntityObject !== 'function') {
            return false;
        }
        entity = await provider.GetEntityObject<MJDashboardUserStateEntity>(
            DASHBOARD_USER_STATES_ENTITY_NAME,
            user,
        );
        if (!entity) return false;
        entity.DashboardID = dashboardId;
        entity.UserID = user.ID;
    }

    entity.UserState = MergeLastRenderThumbnailJson(entity.UserState, thumbnail);
    const saved = await entity.Save();

    if (saved && isNew) {
        try {
            const cached = DashboardEngine.Instance.DashboardUserStates;
            if (
                Array.isArray(cached)
                && !cached.some(s => UUIDsEqual(s.DashboardID, dashboardId) && UUIDsEqual(s.UserID, user.ID))
            ) {
                cached.push(entity);
            }
        } catch {
            // Read-only cache
        }
    }

    return saved;
}

// ── Internal parsing & cloning helpers ───────────────────────────────────────

function parseOverlayObject(rawOverlay: JsonValue | undefined): CardGridUserOverrides {
    if (!IsJsonObject(rawOverlay) || !IsJsonObject(rawOverlay['placements'])) {
        return { placements: {} };
    }
    const rawPlacements = rawOverlay['placements'];
    const placements: Record<string, CardGridUserPlacementOverride> = {};

    for (const [key, entry] of Object.entries(rawPlacements)) {
        if (!key.trim() || !IsJsonObject(entry)) continue;
        const placementId = typeof entry['placementId'] === 'string' && entry['placementId'].trim()
            ? entry['placementId'].trim()
            : key;
        const cleanEntry: CardGridPlacementOverrideWithRowBreak = { placementId };

        if (typeof entry['title'] === 'string' && entry['title'].trim()) {
            cleanEntry.title = entry['title'].trim();
        }
        if (typeof entry['icon'] === 'string' && entry['icon'].trim()) {
            cleanEntry.icon = entry['icon'].trim();
        }
        if (typeof entry['colSpan'] === 'number' && Number.isFinite(entry['colSpan'])) {
            cleanEntry.colSpan = entry['colSpan'];
        }
        if (typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])) {
            cleanEntry.rowSpan = entry['rowSpan'];
        }
        if (entry['heightPx'] === null) {
            cleanEntry.heightPx = null;
        } else if (typeof entry['heightPx'] === 'number' && Number.isFinite(entry['heightPx'])) {
            cleanEntry.heightPx = entry['heightPx'];
        }
        if (typeof entry['order'] === 'number' && Number.isFinite(entry['order'])) {
            cleanEntry.order = entry['order'];
        }
        if (typeof entry['hidden'] === 'boolean') {
            cleanEntry.hidden = entry['hidden'];
        }
        if (typeof entry['startNewRow'] === 'boolean') {
            cleanEntry.startNewRow = entry['startNewRow'];
        }
        if (IsJsonObject(entry['config'])) {
            cleanEntry.config = { ...entry['config'] } as CardGridPlacementConfig;
        }
        placements[placementId] = cleanEntry;
    }

    const addedPlacements = parseAddedPlacements(rawOverlay['addedPlacements']);
    const layoutWidth = IsCardGridLayoutWidth(rawOverlay['layoutWidth']) ? rawOverlay['layoutWidth'] : undefined;
    return {
        placements,
        ...(addedPlacements.length > 0 ? { addedPlacements } : {}),
        ...(layoutWidth ? { layoutWidth } : {}),
    };
}

function parseAddedPlacements(rawAdded: JsonValue | undefined): CardGridPlacement[] {
    if (!Array.isArray(rawAdded)) return [];
    const results: CardGridPlacement[] = [];
    const seen = new Set<string>();

    for (const entry of rawAdded) {
        if (!IsJsonObject(entry)) continue;
        const placementId = typeof entry['placementId'] === 'string' ? entry['placementId'].trim() : '';
        if (!placementId || seen.has(placementId)) continue;
        const rawRef = entry['widgetRef'];
        const refObj = IsJsonObject(rawRef) ? rawRef : null;
        const rawConfig = IsJsonObject(entry['config']) ? entry['config'] : null;
        const configType = rawConfig && typeof rawConfig['type'] === 'string' ? rawConfig['type'].trim() : '';
        const partTypeName = (refObj && typeof refObj['partTypeName'] === 'string' ? refObj['partTypeName'].trim() : '')
            || (IsBuiltInDataViewPartType(configType) ? configType : '');

        const componentName = refObj && typeof refObj['componentName'] === 'string' ? refObj['componentName'].trim() : '';
        const compiledWidgetClassName = refObj && typeof refObj['compiledWidgetClassName'] === 'string'
            ? refObj['compiledWidgetClassName'].trim()
            : '';
        if (!componentName && !compiledWidgetClassName && !IsBuiltInDataViewPartType(partTypeName)) continue;

        const widgetRef: CardGridWidgetRef = {
            ...(componentName ? { componentName } : {}),
            ...(refObj && typeof refObj['componentNamespace'] === 'string' && refObj['componentNamespace'].trim()
                ? { componentNamespace: refObj['componentNamespace'].trim() }
                : {}),
            ...(refObj && typeof refObj['componentVersion'] === 'string' && refObj['componentVersion'].trim()
                ? { componentVersion: refObj['componentVersion'].trim() }
                : {}),
            ...(compiledWidgetClassName ? { compiledWidgetClassName } : {}),
            ...(partTypeName ? { partTypeName } : {}),
        };

        const rawSurface = entry['surface'];
        const surface = IsWidgetSurface(rawSurface) ? rawSurface : undefined;
        const colSpan = typeof entry['colSpan'] === 'number' && Number.isFinite(entry['colSpan'])
            ? entry['colSpan']
            : DEFAULT_CARD_GRID_COL_SPAN;
        const rowSpan = typeof entry['rowSpan'] === 'number' && Number.isFinite(entry['rowSpan'])
            ? entry['rowSpan']
            : DEFAULT_CARD_GRID_ROW_SPAN;
        const order = typeof entry['order'] === 'number' && Number.isFinite(entry['order'])
            ? entry['order']
            : results.length + 1;

        const rawHeightPx = typeof entry['heightPx'] === 'number' && Number.isFinite(entry['heightPx']) && entry['heightPx'] > 0
            ? entry['heightPx']
            : undefined;
        seen.add(placementId);
        results.push({
            placementId,
            widgetRef,
            ...(typeof entry['title'] === 'string' && entry['title'].trim() ? { title: entry['title'].trim() } : {}),
            ...(typeof entry['icon'] === 'string' && entry['icon'].trim() ? { icon: entry['icon'].trim() } : {}),
            colSpan,
            rowSpan,
            ...(rawHeightPx !== undefined ? { heightPx: rawHeightPx } : {}),
            order,
            locked: false,
            ...(entry['selfHeaded'] === true ? { selfHeaded: true } : {}),
            ...(surface ? { surface } : {}),
            ...(IsJsonObject(entry['config']) ? { config: entry['config'] as CardGridPlacementConfig } : {}),
        });
    }

    return results;
}

function parseVersionsArray(rawVersions: JsonValue | undefined): DashboardLayoutVersion[] {
    if (!Array.isArray(rawVersions)) return [];
    const results: DashboardLayoutVersion[] = [];
    const seen = new Set<string>();

    for (const entry of rawVersions) {
        if (!IsJsonObject(entry)) continue;
        const id = typeof entry['id'] === 'string' ? entry['id'].trim() : '';
        const name = typeof entry['name'] === 'string' ? entry['name'].trim() : '';
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);

        const createdAt = typeof entry['createdAt'] === 'string' ? entry['createdAt'] : '';
        const autoSaved = entry['autoSaved'] === true;
        const summary = typeof entry['summary'] === 'string' ? entry['summary'] : '';
        const overlay = parseOverlayObject(entry['overlay']);

        results.push({
            id,
            name,
            createdAt,
            autoSaved,
            summary,
            overlay,
        });
    }

    return results;
}

function cloneVersion(version: DashboardLayoutVersion): DashboardLayoutVersion {
    return {
        ...version,
        overlay: CloneCardGridOverrides(version.overlay),
    };
}

function clonePlacement(placement: CardGridPlacement): CardGridPlacement {
    return {
        ...placement,
        widgetRef: { ...placement.widgetRef },
        ...(placement.config ? { config: clonePlacementConfig(placement.config) } : {}),
    };
}

function clonePlacementConfig(config: CardGridPlacementConfig): CardGridPlacementConfig {
    return {
        ...config,
        ...(config.props ? { props: { ...config.props } } : {}),
        ...(config.inputMappings ? { inputMappings: config.inputMappings.map(m => ({ ...m })) } : {}),
    };
}

function generateVersionId(createdAt: string): string {
    const suffix = Math.random().toString(36).slice(2, 8);
    const ts = Date.parse(createdAt);
    const stamp = Number.isFinite(ts) ? ts : Date.now();
    return `ver-${stamp}-${suffix}`;
}

function parsePersonalProperties(raw: JsonValue | undefined): DashboardProperty[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const result: DashboardProperty[] = [];
    for (const item of raw) {
        if (!IsJsonObject(item)) continue;
        const name = typeof item['Name'] === 'string' ? item['Name'].trim() : '';
        const type = typeof item['Type'] === 'string' ? item['Type'].trim() : '';
        if (!name || !type) continue;
        result.push({ ...(item as unknown as DashboardProperty), Name: name });
    }
    return result.length > 0 ? result : undefined;
}

function parsePersonalWires(raw: JsonValue | undefined): DashboardWire[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const result: DashboardWire[] = [];
    for (const item of raw) {
        if (!IsJsonObject(item)) continue;
        const panel = typeof item['Panel'] === 'string' ? item['Panel'].trim() : '';
        const event = typeof item['Event'] === 'string' ? item['Event'].trim() : '';
        const value = typeof item['Value'] === 'string' ? item['Value'].trim() : '';
        const property = typeof item['Property'] === 'string' ? item['Property'].trim() : '';
        if (!panel || !event || !value || !property) continue;
        result.push({ Panel: panel, Event: event, Value: value, Property: property });
    }
    return result.length > 0 ? result : undefined;
}
