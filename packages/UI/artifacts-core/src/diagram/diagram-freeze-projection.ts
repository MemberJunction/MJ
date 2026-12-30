/**
 * Pure L0 signed-freeze structural projection (`ProjectDiagramForFreeze`) for Diagram
 * artifacts embedded in MJ Pages, Docs, Slides, and Whiteboards (§3.3 / Vision §2.7.2).
 *
 * Security invariants:
 * - Called BEFORE HMAC-SHA256 signing, with ZERO live card execution.
 * - Constructs a fresh allowlisted scene using anonymous ordinal local IDs.
 * - Masks EVERY live/bound card as the constant `"Restricted card"` (even for the owner!).
 * - Replaces every `DynamicDataGroup` with a fixed structural placeholder containing
 *   zero members, zero counts, zero bindings, and zero derived geometry.
 * - Omits arbitrary annotation text, raw metadata, and opaque Data bags.
 */
import {
    BuildDiagramScene,
    ImportDiagramFromJson,
    RESTRICTED_CARD_PLACEHOLDER_LABEL,
    DiagramIdsEqual,
    ResolveDiagramExportTheme,
    type DiagramDocument,
    type DiagramScene,
} from '@memberjunction/diagram-core';

/** Maximum allowed serialized character length for a completed frozen diagram snapshot. */
export const MAX_FROZEN_DIAGRAM_CHARS = 524_288; // matches DocumentCollaborationResolver 512*1024 char ceiling
/** Maximum allowed serialized UTF-8 byte length for a completed frozen diagram snapshot. */
export const MAX_FROZEN_DIAGRAM_UTF8_BYTES = 524_288; // 512 KiB UTF-8 storage and network ceiling

/** Identity envelope pinned inside a frozen diagram scene prior to signing. */
export interface FrozenDiagramIdentity {
    SourceType: 'Diagram' | 'Workflow';
    SourceArtifactID: string;
    SourceVersionID: string;
    PageID?: string;
    Appearance?: 'light' | 'dark';
}

/** Allowlisted structural payload written into `FrozenBlockSnapshot.ArtifactContentSnapshot`. */
export interface FrozenDiagramScenePayload {
    SceneSchema: 1;
    SourceType: 'Diagram' | 'Workflow';
    SourceArtifactID: string;
    SourceVersionID: string;
    PageID: string;
    Scene: DiagramScene;
}

/**
 * Pure deterministic freeze projector producing a masked, allowlisted structural
 * scene with zero live data values, zero bindings, and zero arbitrary annotation text.
 */
export function ProjectDiagramForFreeze(
    source: DiagramDocument,
    identity: FrozenDiagramIdentity,
): FrozenDiagramScenePayload {
    if (!identity.SourceArtifactID.trim() || !identity.SourceVersionID.trim()) {
        throw new Error('ProjectDiagramForFreeze requires verified SourceArtifactID and SourceVersionID.');
    }

    const resolvedPageId = resolveTargetPageId(source, identity.PageID);
    const theme = ResolveDiagramExportTheme(identity.Appearance ?? 'light', source.Theme?.Tokens);
    const scene = BuildDiagramScene(source, resolvedPageId, theme, {
        MaskLiveCards: true,
        AnonymizeIds: true,
        OmitAnnotations: true,
    });

    const payload: FrozenDiagramScenePayload = {
        SceneSchema: 1,
        SourceType: identity.SourceType,
        SourceArtifactID: identity.SourceArtifactID.trim(),
        SourceVersionID: identity.SourceVersionID.trim(),
        PageID: resolvedPageId,
        Scene: scene,
    };

    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_FROZEN_DIAGRAM_CHARS) {
        throw new Error(`Frozen diagram scene exceeds ${MAX_FROZEN_DIAGRAM_CHARS} character limit.`);
    }
    const utf8Bytes = new TextEncoder().encode(serialized).byteLength;
    if (utf8Bytes > MAX_FROZEN_DIAGRAM_UTF8_BYTES) {
        throw new Error(`Frozen diagram scene exceeds ${MAX_FROZEN_DIAGRAM_UTF8_BYTES} byte UTF-8 limit.`);
    }

    return payload;
}

/**
 * Strictly validates a persisted frozen diagram scene JSON payload against expected
 * outer artifact, version, and page selectors. Fails closed on any mismatch or extra fields.
 */
export function ValidateFrozenDiagramScenePayload(
    rawJson: string | undefined | null,
    expected: {
        SourceType?: 'Diagram' | 'Workflow';
        SourceArtifactID: string;
        SourceVersionID?: string;
        PageID?: string;
    },
): { Valid: boolean; Payload?: FrozenDiagramScenePayload; ErrorMessage?: string } {
    if (!rawJson || !rawJson.trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot content is empty.' };
    }
    if (rawJson.length > MAX_FROZEN_DIAGRAM_CHARS || new TextEncoder().encode(rawJson).byteLength > MAX_FROZEN_DIAGRAM_UTF8_BYTES) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot exceeds size ceiling.' };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot is not valid JSON.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot must be a JSON object.' };
    }

    const obj = parsed as Record<string, unknown>;
    const allowedKeys = new Set(['SceneSchema', 'SourceType', 'SourceArtifactID', 'SourceVersionID', 'PageID', 'Scene']);
    for (const key of Object.keys(obj)) {
        if (!allowedKeys.has(key)) {
            return { Valid: false, ErrorMessage: `Frozen diagram snapshot contains unrecognized field "${key}".` };
        }
    }
    if (obj['SceneSchema'] !== 1) {
        return { Valid: false, ErrorMessage: `Unsupported frozen SceneSchema "${String(obj['SceneSchema'])}".` };
    }
    const sourceType = obj['SourceType'];
    if (sourceType !== 'Diagram' && sourceType !== 'Workflow') {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot has invalid SourceType.' };
    }
    if (expected.SourceType && sourceType !== expected.SourceType) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot SourceType mismatch.' };
    }
    if (typeof obj['SourceArtifactID'] !== 'string' || !DiagramIdsEqual(obj['SourceArtifactID'], expected.SourceArtifactID)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot SourceArtifactID mismatch.' };
    }
    if (typeof obj['SourceVersionID'] !== 'string' || !obj['SourceVersionID'].trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot is missing SourceVersionID.' };
    }
    if (expected.SourceVersionID && !DiagramIdsEqual(obj['SourceVersionID'], expected.SourceVersionID)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot SourceVersionID mismatch.' };
    }
    if (typeof obj['PageID'] !== 'string' || !obj['PageID'].trim()) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot is missing PageID.' };
    }
    if (expected.PageID && !DiagramIdsEqual(obj['PageID'], expected.PageID)) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot PageID mismatch.' };
    }
    if (!obj['Scene'] || typeof obj['Scene'] !== 'object' || Array.isArray(obj['Scene'])) {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot is missing Scene geometry.' };
    }
    const sceneObj = obj['Scene'] as Record<string, unknown>;
    if (sceneObj['ShowGrid'] !== undefined && typeof sceneObj['ShowGrid'] !== 'boolean') {
        return { Valid: false, ErrorMessage: 'Frozen diagram snapshot Scene.ShowGrid must be a boolean.' };
    }

    return { Valid: true, Payload: parsed as FrozenDiagramScenePayload };
}

function resolveTargetPageId(doc: DiagramDocument, requestedPageId?: string): string {
    if (requestedPageId?.trim()) {
        const matched = doc.Pages?.find((p) => DiagramIdsEqual(p.ID, requestedPageId));
        if (matched) return matched.ID;
        if (!doc.Pages || doc.Pages.length === 0) return requestedPageId.trim();
        throw new Error(`Requested PageID "${requestedPageId}" does not exist on diagram "${doc.ID}".`);
    }
    if (doc.Pages && doc.Pages.length > 0) {
        const sorted = [...doc.Pages].sort((a, b) => a.Order - b.Order || (a.ID < b.ID ? -1 : a.ID > b.ID ? 1 : 0));
        return sorted[0]!.ID;
    }
    return 'page_default';
}

/** Constant masked card label for frozen diagram scenes. */
export const FROZEN_DIAGRAM_RESTRICTED_CARD_LABEL = RESTRICTED_CARD_PLACEHOLDER_LABEL;

/** Parses raw v1/v2 Diagram JSON and projects it through `ProjectDiagramForFreeze`. */
export function ProjectDiagramJsonForFreeze(
    rawDiagramJson: string,
    identity: FrozenDiagramIdentity,
): FrozenDiagramScenePayload {
    const parsed = ImportDiagramFromJson(rawDiagramJson);
    return ProjectDiagramForFreeze(parsed, identity);
}
