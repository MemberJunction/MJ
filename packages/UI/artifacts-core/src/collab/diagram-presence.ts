/**
 * Pure L0 scoped presence, awareness target projection, and rate/size policy for
 * native Diagram and Workflow collaboration rooms (§2.4.1–2.4.2, §4.4, §6.8).
 *
 * Zero Angular, zero DOM, zero MemberJunction runtime dependencies.
 * Keeps cursors, drag previews, selections, and agent target indicators disposable
 * in Yjs Awareness — never persisted into CRDT content maps or version snapshots.
 */

import type { DiagramPoint, DiagramViewport } from '@memberjunction/diagram-core';
import type {
    ArtifactPresenceDomain,
    CollaboratorAgentLocation,
    CollaboratorDiagramPreview,
    CollaboratorPresence,
} from './collab-types.js';
import { SanitizeAwarenessColor } from './collab-helpers.js';

/** Maximum awareness preview frame size in UTF-8 bytes (§6.8). */
export const DIAGRAM_PRESENCE_MAX_BYTES = 16_384; // 16 KiB awareness payload ceiling per §6.8.
/** Maximum awareness preview broadcast rate in Hz (§6.8). */
export const DIAGRAM_PRESENCE_MAX_HZ = 15; // Coalesce drag/cursor previews to <=15 Hz per §6.8.
/** Minimum interval between preview broadcasts in milliseconds (ceil(1000 / 15)). */
export const DIAGRAM_PRESENCE_MIN_INTERVAL_MS = 67; // Derived from 15 Hz awareness cadence ceiling.
/** Default expiry window (ms) after which an unrefreshed awareness target is treated as stale. */
export const DIAGRAM_PRESENCE_STALE_MS = 45_000; // 45s default awareness TTL on unclean disconnect.
/** Maximum number of selected element IDs carried in one presence preview payload. */
export const DIAGRAM_PRESENCE_MAX_SELECTED_IDS = 128; // Bounds awareness frame size on marquee selections.
/** Maximum number of dragged element ghost positions carried in one presence preview payload. */
export const DIAGRAM_PRESENCE_MAX_DRAG_PREVIEW_ITEMS = 64; // Bounds drag ghost entries within 16 KiB frame ceiling.
/** Minimum reserved server-owned synthetic client ID for agent presence ranges (§4.4). */
export const SERVER_AGENT_PRESENCE_MIN_CLIENT_ID = 0x7000_0000; // Upper synthetic Yjs ClientID range reserved for server agent cursors.

/** Structured target describing where a human or agent collaborator is currently focused. */
export interface DiagramPresenceTarget {
    ClientID: number;
    UserID: string;
    DisplayName: string;
    Color: string;
    IsAgent: boolean;
    CanEdit: boolean;
    Domain: ArtifactPresenceDomain;
    PageID?: string;
    ElementID?: string;
    SelectedIDs: readonly string[];
    CanvasPoint?: DiagramPoint;
    DragPreview: ReadonlyArray<{ ID: string; Position: DiagramPoint }>;
    AgentPhase?: CollaboratorPresence['AgentPhase'];
    ToolName?: string;
    ActionSummary?: string;
    ActingForUserName?: string;
    TimestampMs?: number;
}

/** Viewport-projected cursor/indicator coordinates for rendering in a viewer's canvas frame. */
export interface ProjectedDiagramPresenceIndicator {
    Target: DiagramPresenceTarget;
    ViewportPoint?: DiagramPoint;
    InViewport: boolean;
    BadgeLabel: string;
}

/** Pure awareness preview payload builder options. */
export interface BuildDiagramPresencePreviewOptions {
    PageID?: string;
    SelectedIDs?: readonly string[];
    Cursor?: DiagramPoint | null;
    DragPreview?: ReadonlyArray<{ ID: string; Position: DiagramPoint }>;
    ActiveTool?: string;
    NowMs?: number;
}

/** Result of coalescing an outbound presence preview against rate and byte budgets. */
export interface DiagramPresenceCoalesceDecision {
    Allowed: boolean;
    SendImmediately: boolean;
    DelayMs: number;
    ByteLength: number;
    Payload?: CollaboratorDiagramPreview;
    Reason?: 'oversize' | 'empty';
}

function isFinitePoint(point: DiagramPoint | null | undefined): point is DiagramPoint {
    return (
        Boolean(point) &&
        typeof point!.X === 'number' &&
        Number.isFinite(point!.X) &&
        typeof point!.Y === 'number' &&
        Number.isFinite(point!.Y)
    );
}

function measureUtf8Bytes(value: string): number {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(value).byteLength;
    }
    return value.length * 2;
}

/** Returns `true` when `clientId` falls in the server-reserved synthetic agent presence range (§4.4). */
export function IsServerOwnedPresenceClientId(clientId: number): boolean {
    return Number.isInteger(clientId) && clientId >= SERVER_AGENT_PRESENCE_MIN_CLIENT_ID;
}

/**
 * Builds a sanitized, bounded `CollaboratorDiagramPreview` for Awareness publication,
 * omitting non-finite coordinates and truncating excessive selection/drag arrays.
 */
export function BuildDiagramPresencePreview(
    options: BuildDiagramPresencePreviewOptions,
): CollaboratorDiagramPreview | null {
    const pageId = typeof options.PageID === 'string' && options.PageID.trim().length > 0
        ? options.PageID.trim()
        : undefined;
    const selectedIds = Array.isArray(options.SelectedIDs)
        ? Array.from(
            new Set(
                options.SelectedIDs
                    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                    .map((id) => id.trim()),
            ),
        ).slice(0, DIAGRAM_PRESENCE_MAX_SELECTED_IDS)
        : [];
    const cursor = isFinitePoint(options.Cursor)
        ? { X: Math.round(options.Cursor.X * 100) / 100, Y: Math.round(options.Cursor.Y * 100) / 100 }
        : undefined;
    const dragPreview = Array.isArray(options.DragPreview)
        ? options.DragPreview
            .filter((entry) => typeof entry.ID === 'string' && entry.ID.trim().length > 0 && isFinitePoint(entry.Position))
            .slice(0, DIAGRAM_PRESENCE_MAX_DRAG_PREVIEW_ITEMS)
            .map((entry) => ({
                ID: entry.ID.trim(),
                Position: {
                    X: Math.round(entry.Position.X * 100) / 100,
                    Y: Math.round(entry.Position.Y * 100) / 100,
                },
            }))
        : [];
    const activeTool = typeof options.ActiveTool === 'string' && options.ActiveTool.trim().length > 0
        ? options.ActiveTool.trim()
        : undefined;

    if (!pageId && selectedIds.length === 0 && !cursor && dragPreview.length === 0 && !activeTool) {
        return null;
    }

    return {
        ...(pageId ? { PageID: pageId } : {}),
        ...(selectedIds.length > 0 ? { SelectedIDs: selectedIds } : {}),
        ...(cursor ? { Cursor: cursor } : {}),
        ...(dragPreview.length > 0 ? { DragPreview: dragPreview } : {}),
        ...(activeTool ? { ActiveTool: activeTool } : {}),
        TimestampMs: options.NowMs ?? Date.now(),
    };
}

/**
 * Evaluates an outbound diagram presence preview against the 15 Hz rate ceiling and
 * 16,384-byte frame budget (§6.8).
 */
export function CoalesceDiagramPresencePreview(
    options: BuildDiagramPresencePreviewOptions,
    lastSentMs: number,
    nowMs = Date.now(),
): DiagramPresenceCoalesceDecision {
    const payload = BuildDiagramPresencePreview({ ...options, NowMs: nowMs });
    if (!payload) {
        return { Allowed: false, SendImmediately: false, DelayMs: 0, ByteLength: 0, Reason: 'empty' };
    }
    const byteLength = measureUtf8Bytes(JSON.stringify(payload));
    if (byteLength > DIAGRAM_PRESENCE_MAX_BYTES) {
        return { Allowed: false, SendImmediately: false, DelayMs: 0, ByteLength: byteLength, Reason: 'oversize' };
    }
    const elapsed = Math.max(0, nowMs - lastSentMs);
    if (lastSentMs <= 0 || elapsed >= DIAGRAM_PRESENCE_MIN_INTERVAL_MS) {
        return { Allowed: true, SendImmediately: true, DelayMs: 0, ByteLength: byteLength, Payload: payload };
    }
    return {
        Allowed: true,
        SendImmediately: false,
        DelayMs: DIAGRAM_PRESENCE_MIN_INTERVAL_MS - elapsed,
        ByteLength: byteLength,
        Payload: payload,
    };
}

/** Returns `true` when an awareness collaborator entry has exceeded the freshness window or exited. */
export function IsDiagramPresenceStale(
    collaborator: Pick<CollaboratorPresence, 'AgentPhase' | 'TimestampMs' | 'DiagramPreview'>,
    nowMs = Date.now(),
    staleAfterMs = DIAGRAM_PRESENCE_STALE_MS,
): boolean {
    if (collaborator.AgentPhase === 'exit') {
        return true;
    }
    const ts = collaborator.DiagramPreview?.TimestampMs ?? collaborator.TimestampMs;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
        return false;
    }
    return nowMs - ts > staleAfterMs;
}

/** Formats a concise, human-readable presence badge label (never leaking raw payloads). */
export function FormatDiagramPresenceLabel(target: Pick<DiagramPresenceTarget, 'DisplayName' | 'IsAgent' | 'AgentPhase' | 'ActionSummary' | 'ActingForUserName'>): string {
    if (!target.IsAgent) {
        return target.DisplayName;
    }
    const base = target.ActingForUserName
        ? `${target.DisplayName} (for ${target.ActingForUserName})`
        : target.DisplayName;
    if (target.ActionSummary) {
        return `${base}: ${target.ActionSummary}`;
    }
    if (target.AgentPhase === 'working') {
        return `${base} · editing`;
    }
    if (target.AgentPhase === 'settled') {
        return `${base} · updated`;
    }
    return base;
}

/**
 * Extracts active, scoped diagram/workflow presence targets from sanitized `CollaboratorPresence`
 * records, optionally filtering to a specific active page and excluding local client or stale entries.
 */
export function ExtractDiagramPresenceTargets(
    collaborators: readonly CollaboratorPresence[],
    options?: {
        ActivePageID?: string;
        ExcludeClientID?: number;
        NowMs?: number;
        StaleAfterMs?: number;
    },
): DiagramPresenceTarget[] {
    const nowMs = options?.NowMs ?? Date.now();
    const staleAfterMs = options?.StaleAfterMs ?? DIAGRAM_PRESENCE_STALE_MS;
    const activePageNorm = options?.ActivePageID?.trim().toLowerCase();
    const targets: DiagramPresenceTarget[] = [];

    for (const collab of collaborators) {
        if (options?.ExcludeClientID !== undefined && collab.ClientID === options.ExcludeClientID) {
            continue;
        }
        if (IsDiagramPresenceStale(collab, nowMs, staleAfterMs)) {
            continue;
        }
        const loc: CollaboratorAgentLocation | undefined = collab.AgentLocation;
        const preview = collab.DiagramPreview;
        const domain: ArtifactPresenceDomain = loc?.Domain ?? 'diagram';
        const pageId = preview?.PageID ?? loc?.PageID;
        if (activePageNorm && pageId && pageId.trim().toLowerCase() !== activePageNorm) {
            continue;
        }
        const elementId = loc?.ElementID ?? loc?.StepID ?? loc?.PathID ?? preview?.SelectedIDs?.[0];
        const selectedIds = preview?.SelectedIDs
            ? [...preview.SelectedIDs]
            : elementId
              ? [elementId]
              : [];
        targets.push({
            ClientID: collab.ClientID,
            UserID: collab.UserID,
            DisplayName: collab.IsAgent ? (collab.AgentName || collab.Name) : collab.Name,
            Color: SanitizeAwarenessColor(collab.Color),
            IsAgent: collab.IsAgent === true,
            CanEdit: collab.CanEdit,
            Domain: domain,
            ...(pageId ? { PageID: pageId } : {}),
            ...(elementId ? { ElementID: elementId } : {}),
            SelectedIDs: selectedIds,
            ...(preview?.Cursor ? { CanvasPoint: preview.Cursor } : {}),
            DragPreview: preview?.DragPreview ? [...preview.DragPreview] : [],
            ...(collab.AgentPhase ? { AgentPhase: collab.AgentPhase } : {}),
            ...(collab.ToolName ? { ToolName: collab.ToolName } : {}),
            ...(collab.ActionSummary ? { ActionSummary: collab.ActionSummary } : {}),
            ...(collab.ActingForUserName ? { ActingForUserName: collab.ActingForUserName } : {}),
            ...(preview?.TimestampMs !== undefined || collab.TimestampMs !== undefined
                ? { TimestampMs: preview?.TimestampMs ?? collab.TimestampMs }
                : {}),
        });
    }

    return targets;
}

/**
 * Projects a collaborator's canvas coordinate (or element anchor fallback) into a viewer's
 * local viewport pixel coordinates (`ScreenX = CanvasX * Scale + Viewport.X`).
 */
export function ProjectDiagramPresenceToViewport(
    target: DiagramPresenceTarget,
    viewport: DiagramViewport,
    viewportSize: { Width: number; Height: number },
    elementAnchorResolver?: (elementId: string) => DiagramPoint | null | undefined,
): ProjectedDiagramPresenceIndicator {
    const canvasPoint =
        target.CanvasPoint ??
        (target.ElementID && elementAnchorResolver ? elementAnchorResolver(target.ElementID) ?? undefined : undefined);

    if (!canvasPoint || !isFinitePoint(canvasPoint) || !Number.isFinite(viewport.Scale) || viewport.Scale <= 0) {
        return {
            Target: target,
            InViewport: false,
            BadgeLabel: FormatDiagramPresenceLabel(target),
        };
    }

    const screenX = canvasPoint.X * viewport.Scale + viewport.X;
    const screenY = canvasPoint.Y * viewport.Scale + viewport.Y;
    const inViewport =
        screenX >= 0 &&
        screenY >= 0 &&
        screenX <= viewportSize.Width &&
        screenY <= viewportSize.Height;

    return {
        Target: target,
        ViewportPoint: { X: Math.round(screenX * 100) / 100, Y: Math.round(screenY * 100) / 100 },
        InViewport: inViewport,
        BadgeLabel: FormatDiagramPresenceLabel(target),
    };
}
