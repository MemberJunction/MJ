/**
 * Pure L0 Two-Layer Live Data Binding reconciliation engine (`ReconcileLiveDataBinding`),
 * canonical `BindingKey` normalization, sparse `BoundRecordHandle` identity helpers,
 * `UserDecorationOverlay` extraction, and explicit `SnapBoundRecordToAutoLayout`.
 *
 * Guarantees:
 * - Zero document writes, Yjs mutations, or undo entries during reconciliation.
 * - Attribute/KPI-only updates repaint cells in place with zero position/route churn.
 * - User-pinned nodes (`LayoutPin: 'user'`) stay at their exact authored coordinates on reorg.
 * - Deleted/filtered/RLS-hidden records drop identically and park attached decorations in Orphaned Decorations.
 * - Reappearing records reattach by exact scoped `BindingKey` and restore their pins.
 * - Identical frame replay produces identical geometry and zero dirty routes.
 */
import { CanonicalDiagramKey, CloneDiagramValue, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { ComputeHierarchicalLayout } from './layout.js';
import type {
    BindingKey,
    DynamicDataGroupBinding,
    LiveFrame,
    LiveReconciliation,
    ProjectedMember,
    CardTemplateSpec,
    DisplayCell,
    UserDecorationOverlay,
} from './erd-live-types.js';
import type { DiagramAnnotation, DiagramBadge, DiagramDocument, DiagramEdge, DiagramGroup, DiagramNode, DiagramPoint, DiagramRect, DiagramSize } from './types.js';

/** Default spacing (px) between newly auto-placed live cards in grid/cluster modes. */
const DEFAULT_LIVE_GRID_GAP_X_PX = 40; // legible horizontal gap between live cards
/** Default vertical spacing (px) between rows in live grid/cluster layouts. */
const DEFAULT_LIVE_GRID_GAP_Y_PX = 48; // legible vertical gap for orthogonal connectors
/** Default number of columns in grid layout mode before wrapping. */
const DEFAULT_LIVE_GRID_COLUMNS = 4; // fits 4 standard 220px cards in a 1080px canvas width
/** Default radial ring radius (px) for radial layout mode. */
const DEFAULT_LIVE_RADIAL_RADIUS_PX = 240; // keeps radial sibling cards non-overlapping around hub
/** Default collision padding (px) checked when translating newly added subtrees into free slots. */
const DEFAULT_LIVE_COLLISION_CLEARANCE_PX = 16; // minimum visual margin between live cards and decorations
/** Maximum grid slot search steps when finding a free slot for a newly hired record. */
const MAX_LIVE_SLOT_SEARCH_STEPS = 48; // bounds worst-case slot search on dense canvases
/** Default padding (px) applied when computing auto-sized runtime zone bounds. */
const DEFAULT_LIVE_ZONE_PADDING_PX = 24; // matches shaded zone visual breathing room
/** Default zone header height (px) reserved at top of auto-sized runtime zones. */
const DEFAULT_LIVE_ZONE_HEADER_PX = 40; // keeps zone header labels unobstructed

/** Regex matching composite key delimiters rejected for single-key BindingKey in this release. */
const COMPOSITE_KEY_REJECT_RE = /\|\||\r|\n|::/;

/**
 * Builds a canonical `BindingKey` (`"${EntityName}::${NormalizeUUID(RecordID)}"`),
 * rejecting empty, whitespace-only, or unsupported composite/ambiguous record IDs.
 */
export function BuildBindingKey(entityName: string, recordId: string): BindingKey {
    const cleanEntity = entityName.trim();
    const cleanRecord = recordId.trim();
    if (!cleanEntity) {
        throw new Error('BindingKey requires a non-empty canonical EntityName.');
    }
    if (!cleanRecord || COMPOSITE_KEY_REJECT_RE.test(cleanRecord)) {
        throw new Error(`Unsupported or ambiguous RecordID "${recordId}" for live diagram BindingKey.`);
    }
    const normalizedId = CanonicalDiagramKey(cleanRecord);
    return `${cleanEntity}::${normalizedId}`;
}

/** Parses and validates a `BindingKey`, returning null if malformed. */
export function ParseBindingKey(rawKey: string): { EntityName: string; RecordID: string; CanonicalKey: BindingKey } | null {
    const sepIdx = rawKey.indexOf('::');
    if (sepIdx <= 0 || rawKey.indexOf('::', sepIdx + 2) !== -1) {
        return null;
    }
    const entityName = rawKey.slice(0, sepIdx).trim();
    const recordId = rawKey.slice(sepIdx + 2).trim();
    if (!entityName || !recordId || COMPOSITE_KEY_REJECT_RE.test(recordId)) {
        return null;
    }
    return {
        EntityName: entityName,
        RecordID: CanonicalDiagramKey(recordId),
        CanonicalKey: `${entityName}::${CanonicalDiagramKey(recordId)}`,
    };
}

/** Generates a deterministic sparse node handle ID scoped by `(PageID, OwnerID, BindingKey)`. */
export function CreateBoundRecordHandleId(pageId: string, ownerId: string, bindingKey: BindingKey): string {
    return `handle_${CanonicalDiagramKey(pageId)}_${CanonicalDiagramKey(ownerId)}_${computeStableSlugHash(bindingKey)}`;
}

/**
 * Builds the transient `UserDecorationOverlay` index for a `(PageID, OwnerID)` scope
 * from native document elements (sparse node handles, zones, annotations, manual edges).
 * Never persists a duplicate overlay structure.
 */
export function BuildUserDecorationOverlay(
    doc: DiagramDocument,
    pageId: string,
    ownerId: string,
): UserDecorationOverlay {
    const pinnedPositions: Partial<Record<BindingKey, DiagramPoint>> = {};
    const badgesByKey: Partial<Record<BindingKey, readonly string[]>> = {};
    const handleNodeIds = new DiagramIdSet();

    for (const node of doc.Nodes) {
        const handle = node.BoundRecordHandle;
        if (!handle) continue;
        if (!DiagramIdsEqual(handle.PageID, pageId) || !DiagramIdsEqual(handle.OwnerID, ownerId)) continue;
        handleNodeIds.Add(node.ID);
        if (node.LayoutPin === 'user') {
            pinnedPositions[handle.BindingKey] = { X: node.Position.X, Y: node.Position.Y };
        }
        if (handle.Badges && handle.Badges.length > 0) {
            badgesByKey[handle.BindingKey] = [...handle.Badges];
        }
    }

    const zoneIds = doc.Groups
        .filter((g) => (!g.PageID || DiagramIdsEqual(g.PageID, pageId)) && !DiagramIdsEqual(g.ID, ownerId))
        .map((g) => g.ID)
        .sort(compareOrdinal);

    const annotationIds = (doc.Annotations ?? [])
        .filter((a) => {
            if (!DiagramIdsEqual(a.PageID, pageId)) return false;
            return (
                a.Anchor?.Kind === 'bound-record' &&
                DiagramIdsEqual(a.Anchor.PageID, pageId) &&
                DiagramIdsEqual(a.Anchor.OwnerID, ownerId)
            );
        })
        .map((a) => a.ID)
        .sort(compareOrdinal);

    const manualEdgeIds = doc.Edges
        .filter((e) => {
            if (e.Origin === 'schema') return false;
            if (e.PageID && !DiagramIdsEqual(e.PageID, pageId)) return false;
            return handleNodeIds.Has(e.SourceNodeID) || handleNodeIds.Has(e.TargetNodeID);
        })
        .map((e) => e.ID)
        .sort(compareOrdinal);

    return {
        PageID: pageId,
        OwnerID: ownerId,
        UserPinnedPositionsByBindingKey: pinnedPositions,
        BadgesByBindingKey: badgesByKey,
        ZoneIDs: zoneIds,
        AnnotationIDs: annotationIds,
        ManualEdgeIDs: manualEdgeIds,
    };
}

/**
 * Explicit undoable edit clearing `LayoutPin: 'user'` on a pinned live member so the
 * next reconciliation snaps it back under its current manager/parent.
 */
export function SnapBoundRecordToAutoLayout(
    doc: DiagramDocument,
    pageId: string,
    ownerId: string,
    bindingKey: BindingKey,
): { Document: DiagramDocument; InverseDocument: DiagramDocument; Changed: boolean } {
    const targetIdx = doc.Nodes.findIndex(
        (n) =>
            n.BoundRecordHandle &&
            DiagramIdsEqual(n.BoundRecordHandle.PageID, pageId) &&
            DiagramIdsEqual(n.BoundRecordHandle.OwnerID, ownerId) &&
            n.BoundRecordHandle.BindingKey === bindingKey &&
            n.LayoutPin === 'user',
    );
    if (targetIdx === -1) {
        return { Document: doc, InverseDocument: doc, Changed: false };
    }
    const inverse = CloneDiagramValue(doc);
    const nextDoc = CloneDiagramValue(doc);
    nextDoc.Nodes[targetIdx]!.LayoutPin = 'auto';
    return { Document: nextDoc, InverseDocument: inverse, Changed: true };
}

/**
 * Pure L0 deterministic reconciler merging a fresh viewer-authorized frame of projected
 * members with the prior frame and the Layer 2 `UserDecorationOverlay`.
 */
export function ReconcileLiveDataBinding(
    doc: DiagramDocument,
    binding: DynamicDataGroupBinding,
    previous: LiveFrame,
    current: readonly ProjectedMember[],
    overlay: UserDecorationOverlay,
): LiveReconciliation {
    const membersByKey = indexAndValidateMembers(current);
    const prevMemberByKey = new Map<BindingKey, ProjectedMember>();
    for (const m of previous.Members) {
        prevMemberByKey.set(m.Key, m);
    }

    const { EffectiveParentByKey, DetachedCycleKeys } = resolveAcyclicParents(membersByKey, binding);
    const sortedMembers = sortMembersDeterministically([...membersByKey.values()]);
    const ownerGroup = doc.Groups.find((g) => DiagramIdsEqual(g.ID, overlay.OwnerID));
    const origin: DiagramPoint = ownerGroup
        ? { X: ownerGroup.Position.X + DEFAULT_LIVE_ZONE_PADDING_PX, Y: ownerGroup.Position.Y + DEFAULT_LIVE_ZONE_HEADER_PX + DEFAULT_LIVE_ZONE_PADDING_PX }
        : { X: 48, Y: 96 };

    const positions = new Map<BindingKey, DiagramPoint>();
    const rerouteSet = new Set<BindingKey>();
    const pinnedKeys = new Set<BindingKey>();

    // Step 1: Apply explicit user pins first (highest priority, never moved by reorg)
    for (const member of sortedMembers) {
        const pinned = overlay.UserPinnedPositionsByBindingKey[member.Key];
        if (pinned) {
            positions.set(member.Key, { X: pinned.X, Y: pinned.Y });
            pinnedKeys.add(member.Key);
        }
    }

    const pinConflicts = detectPinConflicts(sortedMembers, positions, pinnedKeys);

    // Step 2: Detect reparented / cluster-changed / newly added members vs unchanged members
    const reparentedKeys = new Set<BindingKey>();
    const addedKeys = new Set<BindingKey>();

    for (const member of sortedMembers) {
        const prev = prevMemberByKey.get(member.Key);
        const prevPos = previous.Positions.get(member.Key);
        if (!prev || !prevPos) {
            addedKeys.add(member.Key);
            rerouteSet.add(member.Key);
            continue;
        }
        const effectiveParent = EffectiveParentByKey.get(member.Key);
        const parentChanged = prev.ParentKey !== effectiveParent;
        const clusterChanged = prev.ClusterToken !== member.ClusterToken;
        if (parentChanged || clusterChanged) {
            reparentedKeys.add(member.Key);
            rerouteSet.add(member.Key);
            if (prev.ParentKey && membersByKey.has(prev.ParentKey)) {
                rerouteSet.add(prev.ParentKey);
            }
            if (effectiveParent && membersByKey.has(effectiveParent)) {
                rerouteSet.add(effectiveParent);
            }
        } else if (!pinnedKeys.has(member.Key)) {
            // Attribute/KPI-only or identical replay -> keep exact prior coordinates with zero route churn
            positions.set(member.Key, { X: prevPos.X, Y: prevPos.Y });
        }
    }

    // Collect unpinned descendants of reparented members (stopping at pinned descendants!)
    const childrenByParent = buildChildrenIndex(sortedMembers, EffectiveParentByKey);
    const affectedSubtreeKeys = collectUnpinnedAffectedSubtree(reparentedKeys, childrenByParent, pinnedKeys);
    for (const k of affectedSubtreeKeys) {
        positions.delete(k);
        rerouteSet.add(k);
    }

    // Also reroute any member whose previous parent disappeared (became an independent root)
    for (const member of sortedMembers) {
        const prev = prevMemberByKey.get(member.Key);
        if (prev?.ParentKey && !membersByKey.has(prev.ParentKey)) {
            rerouteSet.add(member.Key);
        }
    }

    // Step 3: Place all unpositioned members (first open, new hires, unpinned reparented subtrees)
    const needsPlacement = sortedMembers.filter((m) => !positions.has(m.Key));
    if (needsPlacement.length > 0) {
        placeUnpositionedMembers(
            doc,
            binding,
            origin,
            sortedMembers,
            needsPlacement,
            EffectiveParentByKey,
            positions,
            overlay,
        );
    }

    // Step 4: Detect parked decorations (notes, callouts, manual links, badges attached to missing keys)
    const parkedDecorationIds = computeParkedDecorations(doc, overlay, membersByKey);

    // Step 5: Compute runtime auto-sized zone bounds bottom-up without mutating doc
    const zoneBounds = computeRuntimeZoneBounds(doc, overlay, sortedMembers, positions);

    // Ensure any previous member that was deleted marks its former parent/children for reroute if still present
    for (const prev of previous.Members) {
        if (!membersByKey.has(prev.Key)) {
            if (prev.ParentKey && membersByKey.has(prev.ParentKey)) {
                rerouteSet.add(prev.ParentKey);
            }
        }
    }

    // Re-check if pinned member moved relative to previous frame (e.g., user just pinned or restored pin)
    for (const key of pinnedKeys) {
        const prevPos = previous.Positions.get(key);
        const curPos = positions.get(key);
        if (prevPos && curPos && (prevPos.X !== curPos.X || prevPos.Y !== curPos.Y)) {
            rerouteSet.add(key);
        }
    }

    const effectiveMembers: ProjectedMember[] = sortedMembers.map((m) => ({
        ...m,
        ParentKey: EffectiveParentByKey.get(m.Key),
    }));

    return {
        Frame: { Members: effectiveMembers, Positions: positions },
        Reroute: [...rerouteSet].sort(compareOrdinal),
        ZoneBounds: zoneBounds,
        ParkedDecorationIDs: parkedDecorationIds,
        DetachedCycleKeys: DetachedCycleKeys,
        PinConflicts: pinConflicts,
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function indexAndValidateMembers(current: readonly ProjectedMember[]): Map<BindingKey, ProjectedMember> {
    const map = new Map<BindingKey, ProjectedMember>();
    for (const member of current) {
        const parsed = ParseBindingKey(member.Key);
        if (!parsed) {
            throw new Error(`Invalid live member BindingKey "${member.Key}".`);
        }
        if (map.has(parsed.CanonicalKey)) {
            throw new Error(`Duplicate live member BindingKey "${parsed.CanonicalKey}" in reconciliation frame.`);
        }
        map.set(parsed.CanonicalKey, {
            ...member,
            Key: parsed.CanonicalKey,
            ParentKey: member.ParentKey ? (ParseBindingKey(member.ParentKey)?.CanonicalKey ?? undefined) : undefined,
        });
    }
    return map;
}

function resolveAcyclicParents(
    membersByKey: ReadonlyMap<BindingKey, ProjectedMember>,
    binding: DynamicDataGroupBinding,
): { EffectiveParentByKey: Map<BindingKey, BindingKey | undefined>; DetachedCycleKeys: BindingKey[] } {
    const effective = new Map<BindingKey, BindingKey | undefined>();
    const detached = new Set<BindingKey>();

    if (binding.RelationRule.Kind === 'GroupByCluster') {
        for (const key of membersByKey.keys()) {
            effective.set(key, undefined);
        }
        return { EffectiveParentByKey: effective, DetachedCycleKeys: [] };
    }

    for (const [key, member] of membersByKey.entries()) {
        if (!member.ParentKey || !membersByKey.has(member.ParentKey)) {
            effective.set(key, undefined);
        } else if (member.ParentKey === key) {
            effective.set(key, undefined);
            detached.add(key);
        } else {
            effective.set(key, member.ParentKey);
        }
    }

    // Break every remaining cycle deterministically at its greatest ordinal child key
    const visited = new Set<BindingKey>();
    const orderedKeys = [...membersByKey.keys()].sort(compareOrdinal);
    for (const startKey of orderedKeys) {
        if (visited.has(startKey)) continue;
        const path: BindingKey[] = [];
        const pathIndex = new Map<BindingKey, number>();
        let cursor: BindingKey | undefined = startKey;

        while (cursor && !visited.has(cursor)) {
            const seenAt = pathIndex.get(cursor);
            if (seenAt !== undefined) {
                const cycleMembers = path.slice(seenAt);
                cycleMembers.sort(compareOrdinal);
                const breakKey = cycleMembers[cycleMembers.length - 1]!;
                effective.set(breakKey, undefined);
                detached.add(breakKey);
                break;
            }
            pathIndex.set(cursor, path.length);
            path.push(cursor);
            cursor = effective.get(cursor);
        }
        for (const nodeKey of path) {
            visited.add(nodeKey);
        }
    }

    return {
        EffectiveParentByKey: effective,
        DetachedCycleKeys: [...detached].sort(compareOrdinal),
    };
}

function sortMembersDeterministically(members: ProjectedMember[]): ProjectedMember[] {
    return members.sort((a, b) => a.Order - b.Order || compareOrdinal(a.Key, b.Key));
}

function buildChildrenIndex(
    members: readonly ProjectedMember[],
    parentByKey: ReadonlyMap<BindingKey, BindingKey | undefined>,
): Map<BindingKey, BindingKey[]> {
    const map = new Map<BindingKey, BindingKey[]>();
    for (const m of members) {
        const parent = parentByKey.get(m.Key);
        if (!parent) continue;
        const list = map.get(parent) ?? [];
        list.push(m.Key);
        map.set(parent, list);
    }
    return map;
}

function collectUnpinnedAffectedSubtree(
    roots: ReadonlySet<BindingKey>,
    childrenByParent: ReadonlyMap<BindingKey, BindingKey[]>,
    pinnedKeys: ReadonlySet<BindingKey>,
): Set<BindingKey> {
    const affected = new Set<BindingKey>();
    const queue: BindingKey[] = [];
    for (const r of roots) {
        if (!pinnedKeys.has(r)) {
            affected.add(r);
            queue.push(r);
        }
    }
    while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const child of childrenByParent.get(cur) ?? []) {
            if (pinnedKeys.has(child) || affected.has(child)) continue;
            affected.add(child);
            queue.push(child);
        }
    }
    return affected;
}

function placeUnpositionedMembers(
    doc: DiagramDocument,
    binding: DynamicDataGroupBinding,
    origin: DiagramPoint,
    allMembers: readonly ProjectedMember[],
    unpositioned: readonly ProjectedMember[],
    parentByKey: ReadonlyMap<BindingKey, BindingKey | undefined>,
    positions: Map<BindingKey, DiagramPoint>,
    overlay: UserDecorationOverlay,
): void {
    const reserved = buildReservedLiveRects(doc, overlay, allMembers, positions);

    if (binding.LayoutMode === 'grid' || binding.RelationRule.Kind === 'GroupByCluster') {
        placeGridOrClusterMembers(origin, unpositioned, positions, reserved);
        return;
    }

    if (binding.LayoutMode === 'radial') {
        placeRadialMembers(origin, allMembers, unpositioned, positions, reserved);
        return;
    }

    // Tree modes: org-tree, account-map, deal-tree -> ComputeHierarchicalLayout
    const layoutNodes = allMembers.map((m) => ({
        ID: m.Key,
        Size: { Width: m.Size.Width, Height: m.Size.Height },
    }));
    const layoutEdges: { SourceNodeID: string; TargetNodeID: string }[] = [];
    for (const m of allMembers) {
        const parent = parentByKey.get(m.Key);
        if (parent) {
            layoutEdges.push({ SourceNodeID: parent, TargetNodeID: m.Key });
        }
    }
    const hier = ComputeHierarchicalLayout(layoutNodes, layoutEdges, {
        Direction: 'vertical',
        NodeSeparation: DEFAULT_LIVE_GRID_GAP_X_PX,
        VerticalRankGutter: DEFAULT_LIVE_GRID_GAP_Y_PX,
        Margin: Math.max(origin.X, origin.Y),
    });

    for (const member of unpositioned) {
        const parentKey = parentByKey.get(member.Key);
        const parentPos = parentKey ? positions.get(parentKey) : undefined;
        const parentMember = parentKey ? allMembers.find((m) => m.Key === parentKey) : undefined;
        const ideal = hier.Positions.get(member.Key);
        const seed: DiagramPoint =
            parentPos && parentMember
                ? {
                      X: Math.round(parentPos.X),
                      Y: Math.round(parentPos.Y + parentMember.Size.Height + DEFAULT_LIVE_GRID_GAP_Y_PX),
                  }
                : ideal
                  ? { X: Math.round(ideal.X), Y: Math.round(ideal.Y) }
                  : { X: origin.X, Y: origin.Y };

        const slot = findFreeLiveSlot(seed, member.Size, reserved);
        positions.set(member.Key, slot);
        reserved.push(inflateLiveRect({ X: slot.X, Y: slot.Y, Width: member.Size.Width, Height: member.Size.Height }));
    }
}

function placeGridOrClusterMembers(
    origin: DiagramPoint,
    unpositioned: readonly ProjectedMember[],
    positions: Map<BindingKey, DiagramPoint>,
    reserved: DiagramRect[],
): void {
    const clusters = new Map<string, ProjectedMember[]>();
    for (const m of unpositioned) {
        const token = m.ClusterToken ?? '__default__';
        const list = clusters.get(token) ?? [];
        list.push(m);
        clusters.set(token, list);
    }
    const sortedTokens = [...clusters.keys()].sort(compareOrdinal);
    let clusterOffsetY = origin.Y;

    for (const token of sortedTokens) {
        const members = clusters.get(token)!;
        let maxRowBottom = clusterOffsetY;
        members.forEach((member, idx) => {
            const col = idx % DEFAULT_LIVE_GRID_COLUMNS;
            const row = Math.floor(idx / DEFAULT_LIVE_GRID_COLUMNS);
            const seed: DiagramPoint = {
                X: origin.X + col * (member.Size.Width + DEFAULT_LIVE_GRID_GAP_X_PX),
                Y: clusterOffsetY + row * (member.Size.Height + DEFAULT_LIVE_GRID_GAP_Y_PX),
            };
            const slot = findFreeLiveSlot(seed, member.Size, reserved);
            positions.set(member.Key, slot);
            reserved.push(inflateLiveRect({ X: slot.X, Y: slot.Y, Width: member.Size.Width, Height: member.Size.Height }));
            maxRowBottom = Math.max(maxRowBottom, slot.Y + member.Size.Height);
        });
        clusterOffsetY = maxRowBottom + DEFAULT_LIVE_GRID_GAP_Y_PX * 1.5;
    }
}

function placeRadialMembers(
    origin: DiagramPoint,
    allMembers: readonly ProjectedMember[],
    unpositioned: readonly ProjectedMember[],
    positions: Map<BindingKey, DiagramPoint>,
    reserved: DiagramRect[],
): void {
    const centerX = origin.X + DEFAULT_LIVE_RADIAL_RADIUS_PX;
    const centerY = origin.Y + DEFAULT_LIVE_RADIAL_RADIUS_PX;
    const total = Math.max(1, allMembers.length);

    unpositioned.forEach((member) => {
        const idx = Math.max(0, allMembers.findIndex((m) => m.Key === member.Key));
        const angle = (2 * Math.PI * idx) / total - Math.PI / 2;
        const seed: DiagramPoint =
            idx === 0
                ? { X: Math.round(centerX - member.Size.Width / 2), Y: Math.round(centerY - member.Size.Height / 2) }
                : {
                      X: Math.round(centerX + Math.cos(angle) * DEFAULT_LIVE_RADIAL_RADIUS_PX - member.Size.Width / 2),
                      Y: Math.round(centerY + Math.sin(angle) * DEFAULT_LIVE_RADIAL_RADIUS_PX - member.Size.Height / 2),
                  };
        const slot = findFreeLiveSlot(seed, member.Size, reserved);
        positions.set(member.Key, slot);
        reserved.push(inflateLiveRect({ X: slot.X, Y: slot.Y, Width: member.Size.Width, Height: member.Size.Height }));
    });
}

function buildReservedLiveRects(
    doc: DiagramDocument,
    overlay: UserDecorationOverlay,
    members: readonly ProjectedMember[],
    positions: ReadonlyMap<BindingKey, DiagramPoint>,
): DiagramRect[] {
    const rects: DiagramRect[] = [];
    for (const m of members) {
        const pos = positions.get(m.Key);
        if (pos) {
            rects.push(inflateLiveRect({ X: pos.X, Y: pos.Y, Width: m.Size.Width, Height: m.Size.Height }));
        }
    }
    for (const node of doc.Nodes) {
        if (node.BoundRecordHandle) continue;
        if (node.PageID && !DiagramIdsEqual(node.PageID, overlay.PageID)) continue;
        rects.push(inflateLiveRect({ X: node.Position.X, Y: node.Position.Y, Width: node.Size.Width, Height: node.Size.Height }));
    }
    for (const ann of doc.Annotations ?? []) {
        if (!DiagramIdsEqual(ann.PageID, overlay.PageID)) continue;
        rects.push(inflateLiveRect({ X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height }));
    }
    return rects;
}

function findFreeLiveSlot(seed: DiagramPoint, size: DiagramSize, reserved: readonly DiagramRect[]): DiagramPoint {
    const stepX = size.Width + DEFAULT_LIVE_GRID_GAP_X_PX;
    const stepY = size.Height + DEFAULT_LIVE_GRID_GAP_Y_PX;
    for (let step = 0; step < MAX_LIVE_SLOT_SEARCH_STEPS; step++) {
        const candidates: DiagramPoint[] =
            step === 0
                ? [seed]
                : [
                      { X: seed.X + step * stepX, Y: seed.Y },
                      { X: Math.max(0, seed.X - step * stepX), Y: seed.Y },
                      { X: seed.X, Y: seed.Y + step * stepY },
                      { X: seed.X + step * stepX, Y: seed.Y + step * stepY },
                  ];
        for (const pt of candidates) {
            const rect: DiagramRect = { X: pt.X, Y: pt.Y, Width: size.Width, Height: size.Height };
            if (!reserved.some((r) => rectsOverlap(r, rect))) {
                return pt;
            }
        }
    }
    return seed;
}

function computeParkedDecorations(
    doc: DiagramDocument,
    overlay: UserDecorationOverlay,
    presentKeys: ReadonlyMap<BindingKey, ProjectedMember>,
): string[] {
    const parked: string[] = [];
    const missingHandleNodeIds = new DiagramIdSet();

    for (const node of doc.Nodes) {
        const handle = node.BoundRecordHandle;
        if (!handle) continue;
        if (!DiagramIdsEqual(handle.PageID, overlay.PageID) || !DiagramIdsEqual(handle.OwnerID, overlay.OwnerID)) continue;
        if (!presentKeys.has(handle.BindingKey)) {
            missingHandleNodeIds.Add(node.ID);
            if (handle.Badges && handle.Badges.length > 0) {
                parked.push(node.ID);
            }
        }
    }

    for (const ann of doc.Annotations ?? []) {
        if (!DiagramIdsEqual(ann.PageID, overlay.PageID)) continue;
        if (
            ann.Anchor?.Kind === 'bound-record' &&
            DiagramIdsEqual(ann.Anchor.OwnerID, overlay.OwnerID) &&
            !presentKeys.has(ann.Anchor.BindingKey)
        ) {
            parked.push(ann.ID);
        }
    }

    for (const edge of doc.Edges) {
        if (edge.Origin === 'schema') continue;
        if (edge.PageID && !DiagramIdsEqual(edge.PageID, overlay.PageID)) continue;
        if (missingHandleNodeIds.Has(edge.SourceNodeID) || missingHandleNodeIds.Has(edge.TargetNodeID)) {
            parked.push(edge.ID);
        }
    }

    return [...new Set(parked)].sort(compareOrdinal);
}

function computeRuntimeZoneBounds(
    doc: DiagramDocument,
    overlay: UserDecorationOverlay,
    members: readonly ProjectedMember[],
    positions: ReadonlyMap<BindingKey, DiagramPoint>,
): Map<string, { Position: DiagramPoint; Size: DiagramSize }> {
    const result = new Map<string, { Position: DiagramPoint; Size: DiagramSize }>();
    const ownerGroup = doc.Groups.find((g) => DiagramIdsEqual(g.ID, overlay.OwnerID));
    if (!ownerGroup || !ownerGroup.AutoSize || ownerGroup.Locked || members.length === 0) {
        return result;
    }

    let minX = ownerGroup.Position.X;
    let minY = ownerGroup.Position.Y;
    let maxX = ownerGroup.Position.X + ownerGroup.Size.Width;
    let maxY = ownerGroup.Position.Y + ownerGroup.Size.Height;

    for (const m of members) {
        const pos = positions.get(m.Key);
        if (!pos) continue;
        minX = Math.min(minX, pos.X - DEFAULT_LIVE_ZONE_PADDING_PX);
        minY = Math.min(minY, pos.Y - DEFAULT_LIVE_ZONE_HEADER_PX - DEFAULT_LIVE_ZONE_PADDING_PX);
        maxX = Math.max(maxX, pos.X + m.Size.Width + DEFAULT_LIVE_ZONE_PADDING_PX);
        maxY = Math.max(maxY, pos.Y + m.Size.Height + DEFAULT_LIVE_ZONE_PADDING_PX);
    }

    result.set(ownerGroup.ID, {
        Position: { X: minX, Y: minY },
        Size: { Width: maxX - minX, Height: maxY - minY },
    });
    return result;
}

function detectPinConflicts(
    members: readonly ProjectedMember[],
    positions: ReadonlyMap<BindingKey, DiagramPoint>,
    pinnedKeys: ReadonlySet<BindingKey>,
): { KeyA: BindingKey; KeyB: BindingKey }[] {
    const conflicts: { KeyA: BindingKey; KeyB: BindingKey }[] = [];
    const pinnedMembers = members.filter((m) => pinnedKeys.has(m.Key));
    for (let i = 0; i < pinnedMembers.length; i++) {
        const a = pinnedMembers[i]!;
        const pa = positions.get(a.Key);
        if (!pa) continue;
        const ra: DiagramRect = { X: pa.X, Y: pa.Y, Width: a.Size.Width, Height: a.Size.Height };
        for (let j = i + 1; j < pinnedMembers.length; j++) {
            const b = pinnedMembers[j]!;
            const pb = positions.get(b.Key);
            if (!pb) continue;
            const rb: DiagramRect = { X: pb.X, Y: pb.Y, Width: b.Size.Width, Height: b.Size.Height };
            if (rectsOverlap(ra, rb)) {
                conflicts.push({ KeyA: a.Key, KeyB: b.Key });
            }
        }
    }
    return conflicts;
}

function inflateLiveRect(r: DiagramRect): DiagramRect {
    return {
        X: r.X - DEFAULT_LIVE_COLLISION_CLEARANCE_PX,
        Y: r.Y - DEFAULT_LIVE_COLLISION_CLEARANCE_PX,
        Width: r.Width + DEFAULT_LIVE_COLLISION_CLEARANCE_PX * 2,
        Height: r.Height + DEFAULT_LIVE_COLLISION_CLEARANCE_PX * 2,
    };
}

function rectsOverlap(a: DiagramRect, b: DiagramRect): boolean {
    return a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function computeStableSlugHash(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

// ---------------------------------------------------------------------------
// Shared Pure-L0 Live Projection & Controlled Canvas-Delta Application (H8-H11)
// ---------------------------------------------------------------------------

/** Scoped identity of a projected live node on the transient render canvas. */
export interface ProjectedLiveNodeIdentity {
    PageID: string;
    OwnerID: string;
    BindingKey: BindingKey;
    Kind: 'group-member' | 'single-record';
    RenderNodeID: string;
    ProjectedPosition: DiagramPoint;
    HandleNodeID?: string;
    Member: ProjectedMember;
    TemplateSpec?: CardTemplateSpec;
}

/** Input payload for projecting a single `DynamicDataGroup` or standalone `LiveEntityRecord`. */
export interface LiveProjectionScopeInput {
    PageID: string;
    OwnerID: string;
    Members: readonly ProjectedMember[];
    PreviousFrame?: LiveFrame;
}

/** Layer visibility toggles applied ONLY to the transient render document (never persisted). */
export interface LiveProjectionVisibilityOptions {
    ShowZones?: boolean;
    ShowManualLinks?: boolean;
    ShowAnnotations?: boolean;
}

/** Deterministic transient projection emitted by `BuildProjectedLiveDiagramDocument`. */
export interface ProjectedLiveDiagramResult {
    RenderDocument: DiagramDocument;
    ParkedDecorationIDs: readonly string[];
    ProjectedNodeIdentityByRenderNodeId: ReadonlyMap<string, ProjectedLiveNodeIdentity>;
    ReconciliationsByScopeKey: ReadonlyMap<string, LiveReconciliation>;
    LiveRecordCount: number;
}

/** Builds a canonical scope key for `(PageID, OwnerID)`. */
export function BuildLiveScopeKey(pageId: string, ownerId: string): string {
    return `${CanonicalDiagramKey(pageId)}::${CanonicalDiagramKey(ownerId)}`;
}

/** Generates a deterministic transient render node ID for a live dynamic-group member. */
export function CreateLiveMemberNodeId(pageId: string, ownerId: string, bindingKey: BindingKey): string {
    return `live_member_${CanonicalDiagramKey(pageId)}_${CanonicalDiagramKey(ownerId)}_${computeStableSlugHash(bindingKey)}`;
}

/**
 * Pure L0 transient projection shared identically by Angular and React Studios.
 *
 * - Never mutates `persistedDoc`.
 * - Projects EVERY `DynamicDataGroup` and EVERY standalone `LiveEntityRecord` node.
 * - Remaps manual edges targeting dormant `BoundRecordHandle` IDs onto projected member node IDs.
 * - Materializes anchored annotation offsets to track projected live members.
 * - Excludes parked/orphaned decorations from `RenderDocument.Annotations` while keeping durable
 *   originals untouched in `persistedDoc`.
 * - Applies layer visibility filters exclusively to `RenderDocument`.
 */
export function BuildProjectedLiveDiagramDocument(
    persistedDoc: DiagramDocument,
    options: {
        GroupScopes?: readonly LiveProjectionScopeInput[];
        SingleRecordMembersByNodeId?: ReadonlyMap<string, ProjectedMember>;
        Visibility?: LiveProjectionVisibilityOptions;
    },
): ProjectedLiveDiagramResult {
    const showZones = options.Visibility?.ShowZones !== false;
    const showManualLinks = options.Visibility?.ShowManualLinks !== false;
    const showAnnotations = options.Visibility?.ShowAnnotations !== false;

    const groupScopeMap = new Map<string, LiveProjectionScopeInput>();
    for (const scope of options.GroupScopes ?? []) {
        groupScopeMap.set(BuildLiveScopeKey(scope.PageID, scope.OwnerID), scope);
    }

    const defaultPageId = persistedDoc.Pages?.[0]?.ID ?? 'page_default';
    const defaultLayerId = persistedDoc.Layers?.[0]?.ID ?? 'layer_default';

    const updatedGroupsById = new DiagramIdMap<DiagramGroup>();
    for (const g of persistedDoc.Groups) {
        updatedGroupsById.Set(g.ID, CloneDiagramValue(g));
    }

    const projectedIdentityByRenderNodeId = new Map<string, ProjectedLiveNodeIdentity>();
    const reconciliationsByScopeKey = new Map<string, LiveReconciliation>();
    const handleToProjectedNodeId = new DiagramIdMap<string>();
    const projectedPositionByScopeKeyAndBinding = new Map<string, DiagramPoint>();
    const dormantSupersededHandleIds = new DiagramIdSet();
    const allParkedSet = new DiagramIdSet();
    const projectedGroupNodes: DiagramNode[] = [];
    const projectedGroupEdges: DiagramEdge[] = [];
    let liveRecordCount = 0;

    for (const group of persistedDoc.Groups) {
        if (!group.Binding) continue;
        const pageId = group.PageID ?? defaultPageId;
        const scopeKey = BuildLiveScopeKey(pageId, group.ID);
        const scopeInput = groupScopeMap.get(scopeKey);
        if (!scopeInput) continue;

        const overlay = BuildUserDecorationOverlay(persistedDoc, pageId, group.ID);
        const emptyPrev: LiveFrame = { Members: [], Positions: new Map() };
        const reconciliation = ReconcileLiveDataBinding(
            persistedDoc,
            group.Binding,
            scopeInput.PreviousFrame ?? emptyPrev,
            scopeInput.Members,
            overlay,
        );
        reconciliationsByScopeKey.set(scopeKey, reconciliation);
        for (const parkedId of reconciliation.ParkedDecorationIDs) {
            allParkedSet.Add(parkedId);
        }

        const handleByBindingKey = new Map<BindingKey, DiagramNode>();
        for (const node of persistedDoc.Nodes) {
            const h = node.BoundRecordHandle;
            if (!h) continue;
            if (DiagramIdsEqual(h.PageID, pageId) && DiagramIdsEqual(h.OwnerID, group.ID)) {
                handleByBindingKey.set(h.BindingKey, node);
            }
        }

        const memberNodeIdByBindingKey = new Map<BindingKey, string>();
        for (const member of reconciliation.Frame.Members) {
            liveRecordCount++;
            const pos = reconciliation.Frame.Positions.get(member.Key) ?? { X: group.Position.X + 40, Y: group.Position.Y + 60 };
            const handle = handleByBindingKey.get(member.Key);
            const renderNodeId = CreateLiveMemberNodeId(pageId, group.ID, member.Key);
            memberNodeIdByBindingKey.set(member.Key, renderNodeId);
            projectedPositionByScopeKeyAndBinding.set(`${scopeKey}::${member.Key}`, pos);

            if (handle) {
                handleToProjectedNodeId.Set(handle.ID, renderNodeId);
                dormantSupersededHandleIds.Add(handle.ID);
            }

            const titleCell = member.Cells['TitleField'] ?? member.Cells['Title'] ?? member.Cells['Name'] ?? Object.values(member.Cells)[0];
            const subtitleCell = member.Cells['SubtitleField'] ?? member.Cells['Subtitle'] ?? member.Cells['Role'];
            const customBadges = overlay.BadgesByBindingKey[member.Key];

            projectedGroupNodes.push({
                ID: renderNodeId,
                Kind: 'card',
                Type: 'LiveEntity',
                Label: titleCell?.Kind === 'value' ? titleCell.Text : (handle?.Label || 'Record'),
                Subtitle: subtitleCell?.Kind === 'value' ? subtitleCell.Text : undefined,
                PageID: pageId,
                LayerID: group.LayerID ?? defaultLayerId,
                GroupID: group.ID,
                Position: { X: pos.X, Y: pos.Y },
                Size: { Width: member.Size.Width, Height: member.Size.Height },
                LayoutPin: handle?.LayoutPin === 'user' ? 'user' : 'auto',
                Ports: [
                    { ID: 'top', Direction: 'both', Side: 'top', OffsetRatio: 0.5 },
                    { ID: 'right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
                    { ID: 'bottom', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5 },
                    { ID: 'left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
                ],
                Badges: buildProjectedCardBadges(member.Cells, group.Binding.TemplateSpec, customBadges),
                Data: {
                    EphemeralLiveProjection: true,
                    BindingKey: member.Key,
                    OwnerID: group.ID,
                    PageID: pageId,
                    HandleNodeID: handle?.ID,
                    Cells: member.Cells,
                },
            });

            projectedIdentityByRenderNodeId.set(renderNodeId, {
                PageID: pageId,
                OwnerID: group.ID,
                BindingKey: member.Key,
                Kind: 'group-member',
                RenderNodeID: renderNodeId,
                ProjectedPosition: { X: pos.X, Y: pos.Y },
                HandleNodeID: handle?.ID,
                Member: member,
                TemplateSpec: group.Binding.TemplateSpec,
            });
        }

        // Hide handles whose member disappeared (parked in orphan tray) so no ghost handle cards sit on canvas
        for (const [bKey, handle] of handleByBindingKey.entries()) {
            if (!memberNodeIdByBindingKey.has(bKey)) {
                dormantSupersededHandleIds.Add(handle.ID);
                allParkedSet.Add(handle.ID);
            }
        }

        for (const member of reconciliation.Frame.Members) {
            if (!member.ParentKey) continue;
            const childNodeId = memberNodeIdByBindingKey.get(member.Key);
            const parentNodeId = memberNodeIdByBindingKey.get(member.ParentKey);
            if (!childNodeId || !parentNodeId) continue;
            projectedGroupEdges.push({
                ID: `live_edge_${CanonicalDiagramKey(pageId)}_${CanonicalDiagramKey(group.ID)}_${computeStableSlugHash(member.ParentKey + '->' + member.Key)}`,
                SourceNodeID: parentNodeId,
                SourcePortID: 'bottom',
                TargetNodeID: childNodeId,
                TargetPortID: 'top',
                PageID: pageId,
                LayerID: group.LayerID ?? defaultLayerId,
                Routing: 'orthogonal',
                EndMarker: 'arrow',
                Data: { EphemeralLiveProjection: true },
            });
        }

        const bounds = reconciliation.ZoneBounds.get(group.ID);
        if (bounds) {
            const g = updatedGroupsById.Get(group.ID);
            if (g) {
                g.Position = { X: bounds.Position.X, Y: bounds.Position.Y };
                g.Size = { Width: bounds.Size.Width, Height: bounds.Size.Height };
            }
        }
    }

    // Project standalone LiveEntityRecord cards while keeping durable authored positions & Card bindings intact
    const renderedNodes: DiagramNode[] = [];
    for (const node of persistedDoc.Nodes) {
        if (dormantSupersededHandleIds.Has(node.ID)) continue;
        if (node.Card && node.Card.Kind === 'LiveEntityRecord') {
            const member = options.SingleRecordMembersByNodeId?.get(node.ID);
            const pageId = node.PageID ?? defaultPageId;
            if (member) {
                liveRecordCount++;
                const titleCell = member.Cells['TitleField'] ?? member.Cells['Title'] ?? member.Cells['Name'] ?? Object.values(member.Cells)[0];
                const subtitleCell = member.Cells['SubtitleField'] ?? member.Cells['Subtitle'] ?? member.Cells['Stage'];
                const projected: DiagramNode = {
                    ...CloneDiagramValue(node),
                    Kind: 'card',
                    Type: 'LiveEntity',
                    Label: titleCell?.Kind === 'value' ? titleCell.Text : node.Label,
                    Subtitle: subtitleCell?.Kind === 'value' ? subtitleCell.Text : node.Subtitle,
                    Badges: buildProjectedCardBadges(member.Cells, node.Card.TemplateSpec),
                    Data: {
                        ...(node.Data ?? {}),
                        EphemeralLiveProjection: true,
                        StandaloneLiveNode: true,
                        BindingKey: member.Key,
                        OwnerID: node.ID,
                        PageID: pageId,
                        Cells: member.Cells,
                    },
                };
                renderedNodes.push(projected);
                projectedIdentityByRenderNodeId.set(node.ID, {
                    PageID: pageId,
                    OwnerID: node.ID,
                    BindingKey: member.Key,
                    Kind: 'single-record',
                    RenderNodeID: node.ID,
                    ProjectedPosition: { X: node.Position.X, Y: node.Position.Y },
                    Member: member,
                    TemplateSpec: node.Card.TemplateSpec,
                });
                continue;
            }
        }
        renderedNodes.push(CloneDiagramValue(node));
    }
    renderedNodes.push(...projectedGroupNodes);

    const visibleRenderNodeIds = new DiagramIdSet(renderedNodes.map((n) => n.ID));

    // Remap manual edges referencing dormant BoundRecordHandle IDs onto projected live member IDs (H10)
    const renderedEdges: DiagramEdge[] = [];
    for (const edge of persistedDoc.Edges) {
        const mappedSource = handleToProjectedNodeId.Get(edge.SourceNodeID) ?? edge.SourceNodeID;
        const mappedTarget = handleToProjectedNodeId.Get(edge.TargetNodeID) ?? edge.TargetNodeID;
        const touchesParkedHandle =
            (dormantSupersededHandleIds.Has(edge.SourceNodeID) && !handleToProjectedNodeId.Has(edge.SourceNodeID)) ||
            (dormantSupersededHandleIds.Has(edge.TargetNodeID) && !handleToProjectedNodeId.Has(edge.TargetNodeID));
        if (touchesParkedHandle) {
            allParkedSet.Add(edge.ID);
            continue;
        }
        if (!visibleRenderNodeIds.Has(mappedSource) || !visibleRenderNodeIds.Has(mappedTarget)) {
            continue;
        }
        const remapped = CloneDiagramValue(edge);
        if (mappedSource !== edge.SourceNodeID) {
            remapped.SourceNodeID = mappedSource;
            remapped.SourcePortID = remapped.SourcePortID && ['top', 'right', 'bottom', 'left'].includes(remapped.SourcePortID)
                ? remapped.SourcePortID
                : 'right';
        }
        if (mappedTarget !== edge.TargetNodeID) {
            remapped.TargetNodeID = mappedTarget;
            remapped.TargetPortID = remapped.TargetPortID && ['top', 'right', 'bottom', 'left'].includes(remapped.TargetPortID)
                ? remapped.TargetPortID
                : 'left';
        }
        renderedEdges.push(remapped);
    }
    renderedEdges.push(...projectedGroupEdges);

    // Exclude parked annotations from canvas while materializing anchored offsets for live members (H10)
    const renderedAnnotations: DiagramAnnotation[] = [];
    for (const ann of persistedDoc.Annotations ?? []) {
        if (allParkedSet.Has(ann.ID)) {
            continue;
        }
        const copy = CloneDiagramValue(ann);
        if (copy.Anchor?.Kind === 'bound-record') {
            const scopeKey = BuildLiveScopeKey(copy.Anchor.PageID, copy.Anchor.OwnerID);
            const livePos = projectedPositionByScopeKeyAndBinding.get(`${scopeKey}::${copy.Anchor.BindingKey}`);
            if (livePos) {
                const anchorHandle = persistedDoc.Nodes.find(
                    (n) =>
                        n.BoundRecordHandle &&
                        DiagramIdsEqual(n.BoundRecordHandle.PageID, copy.Anchor!.Kind === 'bound-record' ? copy.Anchor!.PageID : '') &&
                        DiagramIdsEqual(n.BoundRecordHandle.OwnerID, copy.Anchor!.Kind === 'bound-record' ? copy.Anchor!.OwnerID : '') &&
                        n.BoundRecordHandle.BindingKey === (copy.Anchor!.Kind === 'bound-record' ? copy.Anchor!.BindingKey : ''),
                );
                const offsetX = anchorHandle ? copy.Position.X - anchorHandle.Position.X : 264;
                const offsetY = anchorHandle ? copy.Position.Y - anchorHandle.Position.Y : 0;
                copy.Position = { X: livePos.X + offsetX, Y: livePos.Y + offsetY };
            }
        }
        renderedAnnotations.push(copy);
    }

    // Apply visibility toggles strictly to the transient render document (H8)
    const finalGroups = showZones
        ? Array.from(updatedGroupsById.Values())
        : Array.from(updatedGroupsById.Values()).filter((g) => Boolean(g.Binding));
    const finalEdges = showManualLinks
        ? renderedEdges
        : renderedEdges.filter((e) => e.Origin === 'schema' || e.Data?.['EphemeralLiveProjection'] === true || e.LineStyle === 'solid');
    const finalAnnotations = showAnnotations ? renderedAnnotations : [];

    return {
        RenderDocument: {
            ...CloneDiagramValue(persistedDoc),
            Groups: finalGroups,
            Nodes: renderedNodes,
            Edges: finalEdges,
            Annotations: finalAnnotations,
        },
        ParkedDecorationIDs: allParkedSet.ToArray().sort(compareOrdinal),
        ProjectedNodeIdentityByRenderNodeId: projectedIdentityByRenderNodeId,
        ReconciliationsByScopeKey: reconciliationsByScopeKey,
        LiveRecordCount: liveRecordCount,
    };
}

/**
 * Merges an ordinary canvas edit emitted by the interactive controller back onto
 * `persistedDoc` WITHOUT ever deleting hidden layers/annotations/zones, stripping
 * standalone `LiveEntityRecord` bindings, or persisting transient live rows (H8).
 */
export function ApplyRenderCanvasDeltaToPersistedDocument(
    persistedDoc: DiagramDocument,
    editedRenderDoc: DiagramDocument,
    projectedIdentityByRenderNodeId: ReadonlyMap<string, ProjectedLiveNodeIdentity>,
    visibility?: LiveProjectionVisibilityOptions,
): DiagramDocument {
    const showZones = visibility?.ShowZones !== false;
    const showManualLinks = visibility?.ShowManualLinks !== false;
    const showAnnotations = visibility?.ShowAnnotations !== false;

    const next = CloneDiagramValue(persistedDoc);
    const editedNodesById = new DiagramIdMap<DiagramNode>();
    for (const n of editedRenderDoc.Nodes) editedNodesById.Set(n.ID, n);

    const handleIdToRenderNodeId = new DiagramIdMap<string>();
    const renderNodeIdToHandleId = new DiagramIdMap<string>();
    for (const [renderId, ident] of projectedIdentityByRenderNodeId.entries()) {
        if (ident.HandleNodeID) {
            handleIdToRenderNodeId.Set(ident.HandleNodeID, renderId);
            renderNodeIdToHandleId.Set(renderId, ident.HandleNodeID);
        }
    }

    // 1. Update persisted static/standalone/handle nodes without deleting hidden or projected bindings
    const updatedNodes: DiagramNode[] = [];
    const seenPersistedNodeIds = new DiagramIdSet();
    for (const pNode of next.Nodes) {
        seenPersistedNodeIds.Add(pNode.ID);
        if (pNode.BoundRecordHandle) {
            const mappedRenderId = handleIdToRenderNodeId.Get(pNode.ID);
            const editedProjected = mappedRenderId ? editedNodesById.Get(mappedRenderId) : undefined;
            if (editedProjected) {
                const ident = mappedRenderId ? projectedIdentityByRenderNodeId.get(mappedRenderId) : undefined;
                const baselinePos = ident?.ProjectedPosition ?? pNode.Position;
                const moved =
                    Math.abs(editedProjected.Position.X - baselinePos.X) > 0.5 ||
                    Math.abs(editedProjected.Position.Y - baselinePos.Y) > 0.5;
                updatedNodes.push({
                    ...pNode,
                    Position: moved ? { X: editedProjected.Position.X, Y: editedProjected.Position.Y } : pNode.Position,
                    LayoutPin: moved ? 'user' : pNode.LayoutPin,
                });
            } else {
                updatedNodes.push(pNode);
            }
            continue;
        }

        const edited = editedNodesById.Get(pNode.ID);
        if (!edited) {
            // Preserve standalone LiveEntityRecord cards if projected or untouched; allow deleting ordinary static nodes
            if (pNode.Card?.Kind === 'LiveEntityRecord') {
                updatedNodes.push(pNode);
            }
            continue;
        }

        if (pNode.Card?.Kind === 'LiveEntityRecord') {
            // Keep durable Card binding & label fallback; only persist authored geometry/metadata changes
            updatedNodes.push({
                ...pNode,
                Position: { X: edited.Position.X, Y: edited.Position.Y },
                Size: { Width: edited.Size.Width, Height: edited.Size.Height },
                LayoutPin: edited.LayoutPin ?? pNode.LayoutPin,
                Locked: edited.Locked,
                GroupID: edited.GroupID,
            });
        } else {
            updatedNodes.push(CloneDiagramValue(edited));
        }
    }

    // 2. Append newly created static nodes OR newly dragged unpinned projected members (as handles!)
    const defaultLayerId = next.Layers?.[0]?.ID ?? 'layer_default';
    for (const eNode of editedRenderDoc.Nodes) {
        if (seenPersistedNodeIds.Has(eNode.ID)) continue;
        const projIdent = projectedIdentityByRenderNodeId.get(eNode.ID);
        if (projIdent) {
            if (!projIdent.HandleNodeID && projIdent.Kind === 'group-member') {
                const handleId = CreateBoundRecordHandleId(projIdent.PageID, projIdent.OwnerID, projIdent.BindingKey);
                const alreadyExists = updatedNodes.some((n) => DiagramIdsEqual(n.ID, handleId));
                if (!alreadyExists && eNode.LayoutPin === 'user') {
                    updatedNodes.push({
                        ID: handleId,
                        Kind: 'card',
                        Label: eNode.Label,
                        PageID: projIdent.PageID,
                        LayerID: eNode.LayerID ?? defaultLayerId,
                        Position: { X: eNode.Position.X, Y: eNode.Position.Y },
                        Size: { Width: eNode.Size.Width, Height: eNode.Size.Height },
                        Ports: [],
                        LayoutPin: 'user',
                        BoundRecordHandle: {
                            PageID: projIdent.PageID,
                            OwnerID: projIdent.OwnerID,
                            BindingKey: projIdent.BindingKey,
                        },
                    });
                }
            }
            continue;
        }
        if (eNode.Data?.['EphemeralLiveProjection'] === true) continue;
        updatedNodes.push(CloneDiagramValue(eNode));
    }
    next.Nodes = updatedNodes;

    // 3. Groups: preserve hidden zones when ShowZones is false; update visible zones otherwise
    if (showZones) {
        const editedGroupsById = new DiagramIdMap<DiagramGroup>();
        for (const g of editedRenderDoc.Groups) editedGroupsById.Set(g.ID, g);
        const updatedGroups: DiagramGroup[] = [];
        const seenGroupIds = new DiagramIdSet();
        for (const pg of next.Groups) {
            seenGroupIds.Add(pg.ID);
            const eg = editedGroupsById.Get(pg.ID);
            if (eg) {
                updatedGroups.push({
                    ...pg,
                    Label: eg.Label,
                    Subtitle: eg.Subtitle,
                    Position: { X: eg.Position.X, Y: eg.Position.Y },
                    Size: { Width: eg.Size.Width, Height: eg.Size.Height },
                    AccentColor: eg.AccentColor,
                    Locked: eg.Locked,
                });
            } else if (pg.Binding) {
                updatedGroups.push(pg);
            }
        }
        for (const eg of editedRenderDoc.Groups) {
            if (!seenGroupIds.Has(eg.ID)) {
                updatedGroups.push(CloneDiagramValue(eg));
            }
        }
        next.Groups = updatedGroups;
    }

    // 4. Annotations: NEVER delete hidden annotations when ShowAnnotations is false (H8)!
    if (showAnnotations) {
        const editedAnnsById = new DiagramIdMap<DiagramAnnotation>();
        for (const a of editedRenderDoc.Annotations ?? []) editedAnnsById.Set(a.ID, a);
        const updatedAnns: DiagramAnnotation[] = [];
        const seenAnnIds = new DiagramIdSet();
        for (const pa of next.Annotations ?? []) {
            seenAnnIds.Add(pa.ID);
            const ea = editedAnnsById.Get(pa.ID);
            if (ea) {
                updatedAnns.push({
                    ...pa,
                    Text: ea.Text,
                    Position: { X: ea.Position.X, Y: ea.Position.Y },
                    Size: { Width: ea.Size.Width, Height: ea.Size.Height },
                    Tone: ea.Tone,
                });
            } else if (pa.Anchor?.Kind === 'bound-record') {
                // Keep parked bound-record annotations safe in persisted state!
                updatedAnns.push(pa);
            }
        }
        for (const ea of editedRenderDoc.Annotations ?? []) {
            if (!seenAnnIds.Has(ea.ID)) {
                updatedAnns.push(CloneDiagramValue(ea));
            }
        }
        next.Annotations = updatedAnns;
    }

    // 5. Edges: never persist ephemeral live edges, and preserve hidden manual links when ShowManualLinks is false
    const editedEdgesById = new DiagramIdMap<DiagramEdge>();
    for (const e of editedRenderDoc.Edges) {
        if (e.ID.startsWith('live_edge_') || e.Data?.['EphemeralLiveProjection'] === true) continue;
        editedEdgesById.Set(e.ID, e);
    }
    const updatedEdges: DiagramEdge[] = [];
    const seenEdgeIds = new DiagramIdSet();
    const ensureHandleForProjectedRenderNode = (renderNodeId: string): string => {
        const mappedExisting = renderNodeIdToHandleId.Get(renderNodeId);
        if (mappedExisting) return mappedExisting;
        const projIdent = projectedIdentityByRenderNodeId.get(renderNodeId);
        if (!projIdent || projIdent.Kind !== 'group-member') return renderNodeId;
        const handleId = CreateBoundRecordHandleId(projIdent.PageID, projIdent.OwnerID, projIdent.BindingKey);
        renderNodeIdToHandleId.Set(renderNodeId, handleId);
        if (!next.Nodes.some((n) => DiagramIdsEqual(n.ID, handleId))) {
            const titleCell = projIdent.Member.Cells['TitleField'] ?? Object.values(projIdent.Member.Cells)[0];
            next.Nodes.push({
                ID: handleId,
                Kind: 'card',
                Label: titleCell?.Kind === 'value' ? titleCell.Text : 'Bound Record Handle',
                PageID: projIdent.PageID,
                LayerID: next.Layers?.find((l) => DiagramIdsEqual(l.PageID, projIdent.PageID) && !l.Locked)?.ID ?? defaultLayerId,
                Position: { X: projIdent.ProjectedPosition.X, Y: projIdent.ProjectedPosition.Y },
                Size: { Width: projIdent.Member.Size.Width, Height: projIdent.Member.Size.Height },
                Ports: [],
                LayoutPin: 'auto',
                BoundRecordHandle: {
                    PageID: projIdent.PageID,
                    OwnerID: projIdent.OwnerID,
                    BindingKey: projIdent.BindingKey,
                },
            });
        }
        return handleId;
    };

    const sanitizeEdgePortsForNodes = (edge: DiagramEdge): DiagramEdge => {
        const srcNode = next.Nodes.find((n) => DiagramIdsEqual(n.ID, edge.SourceNodeID));
        const tgtNode = next.Nodes.find((n) => DiagramIdsEqual(n.ID, edge.TargetNodeID));
        if (srcNode && edge.SourcePortID && !srcNode.Ports.some((p) => DiagramIdsEqual(p.ID, edge.SourcePortID))) {
            edge.SourcePortID = undefined;
        }
        if (tgtNode && edge.TargetPortID && !tgtNode.Ports.some((p) => DiagramIdsEqual(p.ID, edge.TargetPortID))) {
            edge.TargetPortID = undefined;
        }
        return edge;
    };

    for (const pe of next.Edges) {
        seenEdgeIds.Add(pe.ID);
        const isManualStyled = pe.Origin !== 'schema' && pe.LineStyle !== 'solid';
        if (!showManualLinks && isManualStyled) {
            updatedEdges.push(pe);
            continue;
        }
        const ee = editedEdgesById.Get(pe.ID);
        if (ee) {
            const copy = CloneDiagramValue(ee);
            copy.SourceNodeID = renderNodeIdToHandleId.Get(ee.SourceNodeID) ?? pe.SourceNodeID;
            copy.TargetNodeID = renderNodeIdToHandleId.Get(ee.TargetNodeID) ?? pe.TargetNodeID;
            copy.SourcePortID = pe.SourcePortID;
            copy.TargetPortID = pe.TargetPortID;
            updatedEdges.push(sanitizeEdgePortsForNodes(copy));
        } else if (pe.Origin !== 'schema') {
            const srcIsHandle = next.Nodes.some((n) => DiagramIdsEqual(n.ID, pe.SourceNodeID) && Boolean(n.BoundRecordHandle));
            const tgtIsHandle = next.Nodes.some((n) => DiagramIdsEqual(n.ID, pe.TargetNodeID) && Boolean(n.BoundRecordHandle));
            if (srcIsHandle || tgtIsHandle) {
                updatedEdges.push(pe);
            }
        }
    }
    for (const ee of editedEdgesById.Values()) {
        if (seenEdgeIds.Has(ee.ID)) continue;
        const copy = CloneDiagramValue(ee);
        copy.SourceNodeID = ensureHandleForProjectedRenderNode(ee.SourceNodeID);
        copy.TargetNodeID = ensureHandleForProjectedRenderNode(ee.TargetNodeID);
        updatedEdges.push(sanitizeEdgePortsForNodes(copy));
    }
    next.Edges = updatedEdges;

    return next;
}

function buildProjectedCardBadges(
    cells: Readonly<Record<string, DisplayCell>>,
    templateSpec?: CardTemplateSpec,
    customBadges?: readonly string[],
): DiagramBadge[] {
    const badges: DiagramBadge[] = [];
    for (const [slot, cell] of Object.entries(cells)) {
        if (slot === 'TitleField' || slot === 'SubtitleField' || slot === 'AvatarField' || slot === 'Title' || slot === 'Name' || slot === 'Subtitle') {
            continue;
        }
        let displayLabel = slot;
        let isStatus = false;
        if (slot === 'StatusField') {
            displayLabel = templateSpec?.StatusField ?? 'Status';
            isStatus = true;
        } else if (slot.startsWith('Kpi_')) {
            const idx = Number.parseInt(slot.slice(4), 10);
            displayLabel = Number.isFinite(idx) && templateSpec?.KpiFields?.[idx] ? templateSpec.KpiFields[idx]! : slot;
        }
        if (cell.Kind === 'restricted') {
            badges.push({ Label: displayLabel, Value: 'Restricted', Tone: 'warning' });
        } else if (cell.Kind === 'value' && cell.Text.trim().length > 0) {
            badges.push(
                isStatus
                    ? { Label: cell.Text, Value: '', Tone: 'success' }
                    : { Label: displayLabel, Value: cell.Text, Tone: 'neutral' },
            );
        }
    }
    if (customBadges) {
        for (const label of customBadges) {
            badges.push({ Label: label, Value: '', Tone: 'info' });
        }
    }
    return badges;
}
