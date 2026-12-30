/**
 * Pure L0 leaf capability policy and parent-chain resolver for Diagram, Workflow,
 * Whiteboard, and general artifact types (§2.1–2.2).
 *
 * Zero Angular, zero DOM, zero MemberJunction runtime dependencies.
 * Resolves metadata by normalized UUID index with cycle detection and fails closed
 * for editing whenever a parent is missing, cyclic, or a protected leaf registration is absent.
 */

import { NormalizeUuid } from '../common/uuid.js';
import type { CollaborationRoomKind } from '../collab/collab-types.js';

/** Canonical Library pillar categorization derived from artifact type family (§2.2). */
export type ArtifactLibraryFamily = 'Documents' | 'Spreadsheets' | 'Presentations' | 'Diagrams' | 'Whiteboard' | 'Other';

/** Authoritative edit capability mode keyed by trusted leaf type (§2.2). */
export type ArtifactEditMode = 'native' | 'workflow-draft' | 'readonly' | 'closed';

/** Structural vs visual review capability keyed by trusted leaf type (§2.2). */
export type ArtifactReviewMode = 'structural' | 'visual-only' | 'text' | 'none';

/** Export projection policy keyed by trusted leaf type (§2.2). */
export type ArtifactProjectedExportMode =
    | 'native-reference-only'
    | 'safe-visual-projection'
    | 'standard'
    | 'restricted';

/** Embed rendering capability inside Docs, Sheets, Slides, and Whiteboard (§2.2, §2.7). */
export type ArtifactCapabilityEmbedMode = 'live-or-frozen' | 'readonly-visual-preview' | 'standard' | 'disallowed';

/** Messaging reply policy (Slack/Teams) for an artifact type (§2.2). */
export type ArtifactMessagingMode = 'title-only' | 'preview';

/** Structural vs rendered thumbnail mode (§2.1–2.2). */
export type ArtifactThumbnailPolicyMode = 'Structural' | 'Rendered' | 'Icon';

/** Normalized structural view of an `MJ: Artifact Types` row accepted by the pure capability resolver. */
export interface ArtifactTypeCapabilityNode {
    ID: string;
    Name: string;
    ParentID?: string | null;
    DriverClass?: string | null;
    ToolLibraryClass?: string | null;
    ContentType?: string | null;
    IsEnabled?: boolean | null;
}

/** Diagnostic issue raised during artifact type hierarchy resolution. */
export interface ArtifactTypeChainIssue {
    Code: 'unknown-type' | 'missing-parent' | 'cycle-detected' | 'missing-protected-driver' | 'disabled-type';
    TypeID?: string;
    Message: string;
}

/** Result of walking an artifact type's `ParentID` hierarchy from leaf to root. */
export interface ResolvedArtifactTypeChain {
    Valid: boolean;
    Leaf: ArtifactTypeCapabilityNode | null;
    Chain: readonly ArtifactTypeCapabilityNode[];
    Issues: readonly ArtifactTypeChainIssue[];
    HasCycle: boolean;
    HasMissingParent: boolean;
}

/** Pure, explicit capability descriptor for a resolved artifact leaf type (§2.2). */
export interface ArtifactCapabilityDescriptor {
    LeafTypeID: string | null;
    LeafName: string;
    Family: ArtifactLibraryFamily;
    FamilyBadge?: string;
    RoomKind: CollaborationRoomKind | null;
    DriverClass: string | null;
    ToolLibraryClass: string | null;
    EditMode: ArtifactEditMode;
    CanEdit: boolean;
    ReviewMode: ArtifactReviewMode;
    ProjectedExportMode: ArtifactProjectedExportMode;
    EmbedMode: ArtifactCapabilityEmbedMode;
    GuestShareAllowed: boolean;
    MessagingMode: ArtifactMessagingMode;
    ThumbnailMode: ArtifactThumbnailPolicyMode;
    MaskLiveDataBlocks: boolean;
    IsProtectedLeaf: boolean;
    FailClosed: boolean;
    Issues: readonly ArtifactTypeChainIssue[];
}

/** Literal built-in viewer fallback driver classes keyed by canonical leaf type name (§2.2). */
export const ARTIFACT_LEAF_DRIVER_FALLBACKS: Readonly<Record<string, string>> = Object.freeze({
    'Markdown Document': 'MarkdownArtifactViewerPlugin',
    'Whiteboard': 'WhiteboardArtifactViewerPlugin',
    'Workflow': 'WorkflowArtifactViewerPlugin',
    'Diagram': 'DiagramArtifactViewerPlugin',
    'Presentation': 'SlideDeckArtifactViewerPlugin',
    'Excel Spreadsheet': 'SpreadsheetArtifactViewerPlugin',
});

/** Driver classes explicitly allowed on anonymous external guest share surfaces (Diagram & Workflow excluded, §2.2). */
export const GUEST_SHARE_ALLOWED_DRIVERS: ReadonlySet<string> = new Set<string>([
    'MarkdownArtifactViewerPlugin',
    'SlideDeckArtifactViewerPlugin',
    'SpreadsheetArtifactViewerPlugin',
    'DataArtifactViewerPlugin',
    'HtmlArtifactViewerPlugin',
    'SvgArtifactViewerPlugin',
    'JsonArtifactViewerPlugin',
    'CodeArtifactViewerPlugin',
    'ImageArtifactViewerPlugin',
    'PdfArtifactViewerPlugin',
]);

/** Protected leaf names whose exact driver/room/schema must never silently fall back to an ancestor generic viewer. */
const PROTECTED_LEAF_DRIVERS: Readonly<Record<string, string>> = Object.freeze({
    diagram: 'DiagramArtifactViewerPlugin',
    workflow: 'WorkflowArtifactViewerPlugin',
});

const CASE_INSENSITIVE_FALLBACKS: Readonly<Record<string, string>> = Object.freeze(
    Object.fromEntries(
        Object.entries(ARTIFACT_LEAF_DRIVER_FALLBACKS).map(([k, v]) => [k.toLowerCase(), v]),
    ),
);

function normalizeTypeName(name: string | null | undefined): string {
    return (name ?? '').trim().toLowerCase();
}

/**
 * Resolves the built-in literal fallback driver class for a canonical artifact type name
 * without walking parents (§2.2).
 */
export function ResolveLeafFallbackDriverClass(typeName: string | null | undefined): string | null {
    const norm = normalizeTypeName(typeName);
    if (!norm) {
        return null;
    }
    return CASE_INSENSITIVE_FALLBACKS[norm] ?? null;
}

/**
 * Returns `true` when the given leaf type name or driver class is permitted on guest share hosts.
 * Diagram and Workflow are strictly closed for guest sharing (§2.2).
 */
export function IsGuestShareAllowedForLeaf(
    typeName?: string | null,
    driverClass?: string | null,
): boolean {
    const normName = normalizeTypeName(typeName);
    const normDriver = (driverClass ?? '').trim();
    if (
        normName === 'diagram' ||
        normName === 'workflow' ||
        normDriver === 'DiagramArtifactViewerPlugin' ||
        normDriver === 'WorkflowArtifactViewerPlugin'
    ) {
        return false;
    }
    if (normDriver) {
        return GUEST_SHARE_ALLOWED_DRIVERS.has(normDriver);
    }
    const fallbackDriver = ResolveLeafFallbackDriverClass(typeName);
    return fallbackDriver ? GUEST_SHARE_ALLOWED_DRIVERS.has(fallbackDriver) : false;
}

/**
 * Builds a normalized UUID index over an artifact type catalog and resolves the leaf-to-root
 * hierarchy chain for `typeId`, detecting missing parents and cycles cleanly (§2.2).
 */
export function ResolveArtifactTypeChain(
    typeId: string | null | undefined,
    catalog: readonly ArtifactTypeCapabilityNode[],
): ResolvedArtifactTypeChain {
    const byId = new Map<string, ArtifactTypeCapabilityNode>();
    for (const item of catalog) {
        const key = NormalizeUuid(item.ID);
        if (key) {
            byId.set(key, item);
        }
    }

    const startKey = NormalizeUuid(typeId);
    if (!startKey) {
        return {
            Valid: false,
            Leaf: null,
            Chain: [],
            Issues: [{ Code: 'unknown-type', Message: 'Artifact type ID is missing or empty.' }],
            HasCycle: false,
            HasMissingParent: false,
        };
    }

    const leaf = byId.get(startKey) ?? null;
    if (!leaf) {
        return {
            Valid: false,
            Leaf: null,
            Chain: [],
            Issues: [{ Code: 'unknown-type', TypeID: typeId ?? undefined, Message: `Artifact type "${typeId}" was not found in catalog.` }],
            HasCycle: false,
            HasMissingParent: false,
        };
    }

    const chain: ArtifactTypeCapabilityNode[] = [];
    const issues: ArtifactTypeChainIssue[] = [];
    const visited = new Set<string>();
    let hasCycle = false;
    let hasMissingParent = false;

    let current: ArtifactTypeCapabilityNode | undefined = leaf;
    while (current) {
        const currentKey = NormalizeUuid(current.ID);
        if (visited.has(currentKey)) {
            hasCycle = true;
            issues.push({
                Code: 'cycle-detected',
                TypeID: current.ID,
                Message: `Cyclic ParentID chain detected at artifact type "${current.Name}" (${current.ID}).`,
            });
            break;
        }
        visited.add(currentKey);
        chain.push(current);

        if (current.IsEnabled === false) {
            issues.push({
                Code: 'disabled-type',
                TypeID: current.ID,
                Message: `Artifact type "${current.Name}" is disabled.`,
            });
        }

        const parentKey = NormalizeUuid(current.ParentID);
        if (!parentKey) {
            break;
        }
        const parent = byId.get(parentKey);
        if (!parent) {
            hasMissingParent = true;
            issues.push({
                Code: 'missing-parent',
                TypeID: current.ParentID ?? undefined,
                Message: `Parent artifact type "${current.ParentID}" referenced by "${current.Name}" is missing.`,
            });
            break;
        }
        current = parent;
    }

    return {
        Valid: issues.length === 0,
        Leaf: leaf,
        Chain: chain,
        Issues: issues,
        HasCycle: hasCycle,
        HasMissingParent: hasMissingParent,
    };
}

/**
 * Resolves the effective viewer `DriverClass` for an artifact type chain, checking the exact leaf
 * first and refusing to degrade a protected leaf (Diagram / Workflow) to an ancestor generic viewer (§2.2).
 */
export function ResolveLeafFirstDriverClass(
    chainResult: ResolvedArtifactTypeChain,
): { DriverClass: string | null; ProtectedLeafMissingDriver: boolean } {
    const leaf = chainResult.Leaf;
    if (!leaf) {
        return { DriverClass: null, ProtectedLeafMissingDriver: false };
    }
    const leafNorm = normalizeTypeName(leaf.Name);
    const leafDriver = leaf.DriverClass?.trim() || null;

    if (leafNorm in PROTECTED_LEAF_DRIVERS) {
        const expected = PROTECTED_LEAF_DRIVERS[leafNorm];
        if (leafDriver) {
            // Never let a Workflow leaf accidentally point at a generic JSON or Diagram editable viewer.
            if (leafNorm === 'workflow' && (leafDriver === 'DiagramArtifactViewerPlugin' || leafDriver === 'JsonArtifactViewerPlugin')) {
                return { DriverClass: expected, ProtectedLeafMissingDriver: true };
            }
            return { DriverClass: leafDriver, ProtectedLeafMissingDriver: false };
        }
        return { DriverClass: expected, ProtectedLeafMissingDriver: true };
    }

    if (leafDriver) {
        return { DriverClass: leafDriver, ProtectedLeafMissingDriver: false };
    }

    // For non-protected types, walk parents only when hierarchy is cycle-free and complete.
    if (!chainResult.HasCycle && !chainResult.HasMissingParent) {
        for (let i = 1; i < chainResult.Chain.length; i++) {
            const parentDriver = chainResult.Chain[i]?.DriverClass?.trim();
            if (parentDriver) {
                return { DriverClass: parentDriver, ProtectedLeafMissingDriver: false };
            }
        }
    }

    return { DriverClass: ResolveLeafFallbackDriverClass(leaf.Name), ProtectedLeafMissingDriver: false };
}

function resolveFamily(chain: readonly ArtifactTypeCapabilityNode[]): ArtifactLibraryFamily {
    const leaf = chain[0];
    if (!leaf) return 'Other';
    const leafName = normalizeTypeName(leaf.Name);
    if (leafName === 'whiteboard') return 'Whiteboard';
    if (leafName === 'diagram' || leafName === 'workflow') return 'Diagrams';
    if (leafName === 'markdown document') return 'Documents';
    if (leafName === 'excel spreadsheet') return 'Spreadsheets';
    if (leafName === 'presentation') return 'Presentations';

    for (let i = 1; i < chain.length; i++) {
        const parentName = normalizeTypeName(chain[i]?.Name);
        if (parentName === 'diagram') {
            return 'Diagrams';
        }
    }
    return 'Other';
}

/**
 * Pure capability resolver keyed by trusted artifact type ID and catalog (§2.2).
 * Family controls Library categorization; exact leaf selects schema, room, plugin, tools,
 * review, export, embed, messaging, thumbnail, and guest policies.
 */
export function ResolveArtifactCapabilityPolicy(
    typeId: string | null | undefined,
    catalog: readonly ArtifactTypeCapabilityNode[],
    options?: { RegisteredDriverClasses?: ReadonlySet<string> },
): ArtifactCapabilityDescriptor {
    const chainResult = ResolveArtifactTypeChain(typeId, catalog);
    const issues: ArtifactTypeChainIssue[] = [...chainResult.Issues];
    const leaf = chainResult.Leaf;

    if (!leaf) {
        return {
            LeafTypeID: null,
            LeafName: '',
            Family: 'Other',
            RoomKind: null,
            DriverClass: null,
            ToolLibraryClass: null,
            EditMode: 'closed',
            CanEdit: false,
            ReviewMode: 'none',
            ProjectedExportMode: 'restricted',
            EmbedMode: 'disallowed',
            GuestShareAllowed: false,
            MessagingMode: 'title-only',
            ThumbnailMode: 'Icon',
            MaskLiveDataBlocks: true,
            IsProtectedLeaf: false,
            FailClosed: true,
            Issues: issues,
        };
    }

    const leafNorm = normalizeTypeName(leaf.Name);
    const isDiagram = leafNorm === 'diagram';
    const isWorkflow = leafNorm === 'workflow';
    const isProtectedLeaf = isDiagram || isWorkflow;
    const { DriverClass: resolvedDriver, ProtectedLeafMissingDriver } = ResolveLeafFirstDriverClass(chainResult);

    if (ProtectedLeafMissingDriver) {
        issues.push({
            Code: 'missing-protected-driver',
            TypeID: leaf.ID,
            Message: `Protected leaf "${leaf.Name}" is missing its authoritative DriverClass registration.`,
        });
    }

    const driverUnregistered = Boolean(
        isProtectedLeaf &&
            resolvedDriver &&
            options?.RegisteredDriverClasses &&
            !options.RegisteredDriverClasses.has(resolvedDriver),
    );
    if (driverUnregistered) {
        issues.push({
            Code: 'missing-protected-driver',
            TypeID: leaf.ID,
            Message: `DriverClass "${resolvedDriver}" for protected leaf "${leaf.Name}" is not registered.`,
        });
    }

    const failClosed =
        chainResult.HasCycle ||
        chainResult.HasMissingParent ||
        leaf.IsEnabled === false ||
        (isProtectedLeaf && (ProtectedLeafMissingDriver || driverUnregistered));

    const family = resolveFamily(chainResult.Chain);

    if (isDiagram) {
        return {
            LeafTypeID: leaf.ID,
            LeafName: leaf.Name,
            Family: 'Diagrams',
            RoomKind: 'diagram',
            DriverClass: resolvedDriver,
            ToolLibraryClass: leaf.ToolLibraryClass?.trim() || null,
            EditMode: failClosed ? 'closed' : 'native',
            CanEdit: !failClosed,
            ReviewMode: 'structural',
            ProjectedExportMode: 'native-reference-only',
            EmbedMode: failClosed ? 'disallowed' : 'live-or-frozen',
            GuestShareAllowed: false,
            MessagingMode: 'title-only',
            ThumbnailMode: 'Structural',
            MaskLiveDataBlocks: true,
            IsProtectedLeaf: true,
            FailClosed: failClosed,
            Issues: issues,
        };
    }

    if (isWorkflow) {
        return {
            LeafTypeID: leaf.ID,
            LeafName: leaf.Name,
            Family: 'Diagrams',
            FamilyBadge: 'Workflow',
            RoomKind: 'workflow',
            DriverClass: resolvedDriver,
            ToolLibraryClass: leaf.ToolLibraryClass?.trim() || null,
            EditMode: failClosed ? 'closed' : 'workflow-draft',
            CanEdit: !failClosed,
            ReviewMode: 'visual-only',
            ProjectedExportMode: 'safe-visual-projection',
            EmbedMode: failClosed ? 'disallowed' : 'readonly-visual-preview',
            GuestShareAllowed: false,
            MessagingMode: 'title-only',
            ThumbnailMode: 'Structural',
            MaskLiveDataBlocks: true,
            IsProtectedLeaf: true,
            FailClosed: failClosed,
            Issues: issues,
        };
    }

    const roomKind: CollaborationRoomKind | null =
        leafNorm === 'presentation'
            ? 'deck'
            : leafNorm === 'excel spreadsheet'
              ? 'workbook'
              : leafNorm === 'markdown document'
                ? 'text'
                : null;

    const thumbnailMode: ArtifactThumbnailPolicyMode =
        leafNorm === 'excel spreadsheet'
            ? 'Structural'
            : leafNorm === 'markdown document' || leafNorm === 'presentation' || leafNorm === 'whiteboard'
              ? 'Rendered'
              : 'Icon';

    return {
        LeafTypeID: leaf.ID,
        LeafName: leaf.Name,
        Family: family,
        RoomKind: roomKind,
        DriverClass: resolvedDriver,
        ToolLibraryClass: leaf.ToolLibraryClass?.trim() || null,
        EditMode: failClosed ? 'closed' : 'native',
        CanEdit: !failClosed,
        ReviewMode: leafNorm === 'markdown document' ? 'text' : 'none',
        ProjectedExportMode: 'standard',
        EmbedMode: failClosed ? 'disallowed' : 'standard',
        GuestShareAllowed: !failClosed && IsGuestShareAllowedForLeaf(leaf.Name, resolvedDriver),
        MessagingMode: 'preview',
        ThumbnailMode: thumbnailMode,
        MaskLiveDataBlocks: true,
        IsProtectedLeaf: false,
        FailClosed: failClosed,
        Issues: issues,
    };
}
