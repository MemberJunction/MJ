import { ArtifactMetadataEngine, type MJArtifactTypeEntity } from '@memberjunction/core-entities';
import {
    BuildBlockIdentityBinding,
    ParseDocumentBlocks,
    ResolveFrozenSnapshotSigningSecret,
    ValidateFrozenBlockSnapshot,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
    type FrozenSnapshotIdentityBinding,
} from '@memberjunction/artifacts-core';
import {
    CanonicalDiagramKey,
    DiagramIdMap,
    DiagramIdSet,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    ValidateDiagramDocument,
    type DiagramCard,
    type DiagramDocument,
    type DiagramLayer,
} from '@memberjunction/diagram-core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

export interface DiagramVersionValidationResult {
    Valid: boolean;
    Reason?: string;
}

const MAX_TYPE_CHAIN_DEPTH = 16; // Bounds artifact type inheritance checks against malformed cycles
export const FROZEN_CARD_MASK_LABEL = 'Restricted card';

const ALLOWED_FROZEN_SCENE_KEYS = new Set<string>([
    'SceneSchema', 'SourceType', 'SourceArtifactID', 'SourceVersionID', 'PageID',
    'Bounds', 'Width', 'Height', 'Theme', 'Elements', 'Primitives', 'Groups',
    'Nodes', 'Edges', 'Annotations', 'Cards', 'Title',
]);

const FORBIDDEN_FROZEN_SCENE_KEYS = new Set<string>([
    'PromptText', 'ActionInputMapping', 'ActionOutputMapping', 'TypeConfiguration',
    'StepsByID', 'PathsByID', 'ActionsByID', 'PromptsByID', 'SubAgentsByID',
    'TriggersByID', 'FixtureRefsByStepID', 'Notifications', 'RawQuery',
    'ResolvedValue', 'ResolvedValues', 'Rows', 'Parameters',
]);

type TypeStub = Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID'>;

function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',') + '}';
}

function safeReadTypeField(item: TypeStub, field: 'ID' | 'Name' | 'ParentID'): string | null | undefined {
    const ownDesc = Object.getOwnPropertyDescriptor(item, field);
    if (ownDesc && 'value' in ownDesc) return ownDesc.value as string | null | undefined;
    try {
        return item[field];
    } catch {
        return null;
    }
}

/** Resolves the trusted leaf artifact type name from `TypeID` (with cycle detection) or server-loaded `Type`. */
export function ResolveTrustedArtifactLeafName(params: {
    TypeID?: string | null;
    TypeName?: string | null;
    ArtifactTypes?: readonly TypeStub[];
}): { LeafName: string | null; CycleDetected: boolean } {
    const typeId = (params.TypeID ?? '').trim();
    if (typeId) {
        const types = params.ArtifactTypes ?? ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
        const byId = new Map<string, TypeStub>();
        for (const t of types) {
            const idVal = t ? safeReadTypeField(t, 'ID') : null;
            if (idVal) byId.set(NormalizeUUID(idVal), t);
        }
        const direct = byId.get(NormalizeUUID(typeId));
        if (direct) {
            const visited = new Set<string>([NormalizeUUID(safeReadTypeField(direct, 'ID') ?? typeId)]);
            let parentId = safeReadTypeField(direct, 'ParentID');
            let depth = 0;
            while (parentId) {
                if (++depth > MAX_TYPE_CHAIN_DEPTH) return { LeafName: null, CycleDetected: true };
                const normParent = NormalizeUUID(parentId);
                if (visited.has(normParent)) return { LeafName: null, CycleDetected: true };
                visited.add(normParent);
                const parent = byId.get(normParent);
                if (!parent) return { LeafName: null, CycleDetected: true };
                parentId = safeReadTypeField(parent, 'ParentID');
            }
            return { LeafName: safeReadTypeField(direct, 'Name') ?? null, CycleDetected: false };
        }
    }
    const fallbackName = (params.TypeName ?? '').trim();
    return { LeafName: fallbackName || null, CycleDetected: false };
}

/** Returns `'diagram' | 'workflow' | 'other'` strictly from trusted leaf metadata. */
export function ClassifyProtectedArtifactLeaf(params: {
    TypeID?: string | null;
    TypeName?: string | null;
    ArtifactTypes?: readonly TypeStub[];
}): { Kind: 'diagram' | 'workflow' | 'other'; CycleDetected: boolean } {
    const resolved = ResolveTrustedArtifactLeafName(params);
    if (resolved.CycleDetected) return { Kind: 'other', CycleDetected: true };
    const lowered = (resolved.LeafName ?? '').trim().toLowerCase();
    return { Kind: lowered === 'diagram' ? 'diagram' : lowered === 'workflow' ? 'workflow' : 'other', CycleDetected: false };
}

function validateCardReference(card: DiagramCard, path: string): string | null {
    if (card.Kind === 'EntityView') return card.ViewID.trim() && card.EntityName.trim() ? null : `${path}: EntityView card requires ViewID and EntityName.`;
    if (card.Kind === 'Artifact') return card.ArtifactID.trim() ? null : `${path}: Artifact card requires ArtifactID.`;
    if (card.Kind === 'LiveEntityRecord') return card.EntityName.trim() && card.RecordID.trim() ? null : `${path}: LiveEntityRecord card requires EntityName and RecordID.`;
    if (card.Kind === 'SavedQuery') {
        if (!card.QueryID.trim()) return `${path}: SavedQuery card requires QueryID.`;
        for (const [k, v] of Object.entries(card.Parameters ?? {})) {
            if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return `${path}.Parameters.${k}: only scalar literals permitted.`;
        }
        return null;
    }
    return `${path}: unsupported card kind.`;
}

function validateAllCardRefs(doc: DiagramDocument): string | null {
    for (const n of doc.Nodes) if (n.Card) { const err = validateCardReference(n.Card, `Nodes[${n.ID}].Card`); if (err) return err; }
    for (const a of doc.Annotations ?? []) if (a.Card) { const err = validateCardReference(a.Card, `Annotations[${a.ID}].Card`); if (err) return err; }
    return null;
}

function indexByDiagramId<T extends { ID: string }>(items: readonly T[]): DiagramIdMap<T> {
    const map = new DiagramIdMap<T>();
    for (const item of items) map.Set(item.ID, item);
    return map;
}

/** Validates locked layers, nodes, groups, and annotations on direct Diagram version saves (§2.1–2.3, §2.4.1). */
export function ValidateDiagramVersionLocks(
    currentContent: string | null | undefined,
    nextContent: string | null | undefined,
    isOwner: boolean
): DiagramVersionValidationResult {
    if (isOwner || !currentContent?.trim()) return { Valid: true };
    let prevDoc: DiagramDocument;
    try {
        prevDoc = ImportDiagramFromJson(currentContent);
    } catch {
        return { Valid: true };
    }
    const lockedBefore = new DiagramIdSet((prevDoc.Layers ?? []).filter((l) => l.Locked === true).map((l) => l.ID));
    const hasLocks =
        lockedBefore.Size > 0 ||
        prevDoc.Nodes.some((n) => n.Locked === true) ||
        prevDoc.Groups.some((g) => g.Locked === true) ||
        (prevDoc.Annotations ?? []).some((a) => a.Locked === true);
    if (!hasLocks) return { Valid: true };
    if (!nextContent?.trim()) return { Valid: false, Reason: 'Write rejected: cannot clear a diagram containing locked layers or elements.' };

    let nextDoc: DiagramDocument;
    try {
        nextDoc = ImportDiagramFromJson(nextContent);
    } catch (err) {
        return { Valid: false, Reason: err instanceof Error ? err.message : 'Invalid Diagram content.' };
    }
    const nextLayers = indexByDiagramId(nextDoc.Layers ?? []);
    const lockedAfter = new DiagramIdSet((nextDoc.Layers ?? []).filter((l) => l.Locked === true).map((l) => l.ID));

    for (const prevLayer of prevDoc.Layers ?? []) {
        if (!prevLayer.Locked) continue;
        const nextLayer = nextLayers.Get(prevLayer.ID);
        if (!nextLayer) return { Valid: false, Reason: `Write rejected: locked layer '${prevLayer.Name}' (${prevLayer.ID}) cannot be deleted.` };
        if (canonicalJson(prevLayer) !== canonicalJson(nextLayer)) {
            return { Valid: false, Reason: `Write rejected: locked layer '${prevLayer.Name}' (${prevLayer.ID}) cannot be modified or unlocked.` };
        }
    }

    const checkItems = <T extends { ID: string; LayerID?: string; Locked?: boolean }>(
        label: string,
        prevList: readonly T[],
        nextList: readonly T[]
    ): DiagramVersionValidationResult => {
        const prevById = indexByDiagramId(prevList);
        const nextById = indexByDiagramId(nextList);
        for (const prev of prevList) {
            const next = nextById.Get(prev.ID);
            if (prev.Locked === true || lockedBefore.Has(prev.LayerID)) {
                if (!next) return { Valid: false, Reason: `Write rejected: locked ${label} '${prev.ID}' cannot be deleted.` };
                if (canonicalJson(prev) !== canonicalJson(next)) return { Valid: false, Reason: `Write rejected: locked ${label} '${prev.ID}' cannot be modified.` };
            } else if (next && (lockedBefore.Has(next.LayerID) || lockedAfter.Has(next.LayerID)) && canonicalJson(prev) !== canonicalJson(next)) {
                return { Valid: false, Reason: `Write rejected: cannot move ${label} '${prev.ID}' into locked layer '${next.LayerID}'.` };
            }
        }
        for (const next of nextList) {
            if (!prevById.Has(next.ID) && (lockedBefore.Has(next.LayerID) || lockedAfter.Has(next.LayerID))) {
                return { Valid: false, Reason: `Write rejected: cannot add ${label} '${next.ID}' to locked layer '${next.LayerID}'.` };
            }
        }
        return { Valid: true };
    };

    for (const check of [
        checkItems('node', prevDoc.Nodes, nextDoc.Nodes),
        checkItems('edge', prevDoc.Edges, nextDoc.Edges),
        checkItems('group', prevDoc.Groups, nextDoc.Groups),
        checkItems('annotation', prevDoc.Annotations ?? [], nextDoc.Annotations ?? []),
    ]) {
        if (!check.Valid) return check;
    }
    return { Valid: true };
}

/** Validates a direct save of a native Diagram `MJ: Artifact Versions` record (§2.1–2.3). */
export function ValidateDirectDiagramVersionSave(params: {
    Content: string;
    ContentMode?: string | null;
    PriorContent?: string | null;
    WorkingStateContent?: string | null;
    IsArtifactOwner: boolean;
    SkipLockChecks?: boolean;
}): DiagramVersionValidationResult {
    if (params.ContentMode === 'File') {
        return { Valid: false, Reason: 'Invalid Diagram version: File content mode is not supported for native Diagram artifacts.' };
    }
    const raw = params.Content ?? '';
    if (!raw.trim()) return { Valid: false, Reason: 'Invalid Diagram content: empty payload is not a valid Diagram document.' };
    let parsed: DiagramDocument;
    try {
        parsed = ImportDiagramFromJson(raw);
        const fatal = ValidateDiagramDocument(parsed).find((i) => i.Severity === 'error');
        if (fatal) return { Valid: false, Reason: `Invalid Diagram content (${fatal.Path ?? '$'}): ${fatal.Message}` };
        ExportDiagramToJson(parsed, false);
    } catch (err) {
        return { Valid: false, Reason: `Invalid Diagram content: ${err instanceof Error ? err.message : String(err)}` };
    }
    const cardErr = validateAllCardRefs(parsed);
    if (cardErr) return { Valid: false, Reason: `Invalid Diagram card reference: ${cardErr}` };
    if (!params.SkipLockChecks) {
        const priorLock = ValidateDiagramVersionLocks(params.PriorContent, raw, params.IsArtifactOwner);
        if (!priorLock.Valid) return priorLock;
        if (params.WorkingStateContent && params.WorkingStateContent !== params.PriorContent) {
            const wsLock = ValidateDiagramVersionLocks(params.WorkingStateContent, raw, params.IsArtifactOwner);
            if (!wsLock.Valid) return wsLock;
        }
    }
    return { Valid: true };
}

const isProtectedLeafName = (raw: unknown): 'Diagram' | 'Workflow' | null => {
    if (typeof raw !== 'string') return null;
    const lowered = raw.trim().toLowerCase();
    return lowered === 'diagram' ? 'Diagram' : lowered === 'workflow' ? 'Workflow' : null;
};

function validateOptionalStringFields(fields: Record<string, unknown>, scope: string): string | null {
    for (const [name, value] of Object.entries(fields)) {
        if (value !== undefined && value !== null && typeof value !== 'string') {
            return `Write rejected: ${scope}.${name} must be a string when present.`;
        }
    }
    return null;
}

const looksRawProtected = (parsed: Record<string, unknown>): boolean =>
    'StepsByID' in parsed || 'PathsByID' in parsed || 'PromptText' in parsed || 'TypeConfiguration' in parsed ||
    (Array.isArray(parsed['Nodes']) && Array.isArray(parsed['Edges']) && !('SceneSchema' in parsed));

function scanForbiddenSceneKeys(value: unknown, depth = 0): string | null {
    if (depth > 32 || !value || typeof value !== 'object') return null;
    if (Array.isArray(value)) {
        for (const item of value) { const hit = scanForbiddenSceneKeys(item, depth + 1); if (hit) return hit; }
        return null;
    }
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_FROZEN_SCENE_KEYS.has(k)) return k;
        const hit = scanForbiddenSceneKeys(v, depth + 1);
        if (hit) return hit;
    }
    return null;
}

/** Validates a single frozen Diagram or Workflow scene payload and outer selector bindings (§2.7.2–2.7.3). */
export function ValidateProtectedFrozenSceneSnapshot(params: {
    Snapshot: FrozenBlockSnapshot;
    OuterSpec: { BlockID?: string; Kind?: string; ArtifactID?: string; ArtifactType?: string; VersionID?: string; PageID?: string };
    HostArtifactID?: string | null;
    SigningSecret?: string;
    RequireSignature?: boolean;
}): DiagramVersionValidationResult {
    const { Snapshot: snap, OuterSpec: outer, HostArtifactID: hostId } = params;
    const snapObj = asPlainRecord(snap);
    if (!snapObj) {
        return { Valid: false, Reason: 'Write rejected: FrozenSnapshot must be a valid object.' };
    }
    const outerFieldErr = validateOptionalStringFields(
        {
            ArtifactType: outer.ArtifactType,
            BlockID: outer.BlockID,
            Kind: outer.Kind,
            ArtifactID: outer.ArtifactID,
            VersionID: outer.VersionID,
            PageID: outer.PageID,
        },
        'OuterSpec',
    );
    if (outerFieldErr) return { Valid: false, Reason: outerFieldErr };
    const snapFieldErr = validateOptionalStringFields({ ArtifactTypeSnapshot: snap.ArtifactTypeSnapshot }, 'FrozenSnapshot');
    if (snapFieldErr) return { Valid: false, Reason: snapFieldErr };

    const declaredType = isProtectedLeafName(snap.ArtifactTypeSnapshot);
    const outerType = isProtectedLeafName(outer.ArtifactType);
    let parsedScene: Record<string, unknown> | null = null;
    if (typeof snap.ArtifactContentSnapshot === 'string' && snap.ArtifactContentSnapshot.trim().startsWith('{')) {
        try {
            const c = JSON.parse(snap.ArtifactContentSnapshot) as unknown;
            if (c && typeof c === 'object' && !Array.isArray(c)) parsedScene = c as Record<string, unknown>;
        } catch {
            if (declaredType || outerType) {
                return { Valid: false, Reason: `Invalid frozen ${declaredType ?? outerType} snapshot: ArtifactContentSnapshot is not valid JSON.` };
            }
        }
    }
    const sceneType = parsedScene && typeof parsedScene['SourceType'] === 'string' ? isProtectedLeafName(parsedScene['SourceType']) : null;
    const isRaw = Boolean(parsedScene && looksRawProtected(parsedScene));
    if (!declaredType && !sceneType && !isRaw && !outerType) return { Valid: true };
    if (isRaw || !parsedScene || parsedScene['SceneSchema'] !== 1) {
        return { Valid: false, Reason: 'Write rejected: frozen Diagram/Workflow blocks must contain a projected SceneSchema=1 scene, never raw content.' };
    }
    for (const key of Object.keys(parsedScene)) {
        if (!ALLOWED_FROZEN_SCENE_KEYS.has(key)) return { Valid: false, Reason: `Write rejected: unrecognized field '${key}' in frozen protected scene.` };
    }
    const forbiddenKey = scanForbiddenSceneKeys(parsedScene);
    if (forbiddenKey) return { Valid: false, Reason: `Write rejected: forbidden raw/sensitive key '${forbiddenKey}' inside frozen protected scene.` };
    if (declaredType && sceneType && declaredType !== sceneType) {
        return { Valid: false, Reason: `Write rejected: frozen scene SourceType '${sceneType}' does not match ArtifactTypeSnapshot '${declaredType}'.` };
    }
    if (outerType && declaredType && outerType !== declaredType) {
        return { Valid: false, Reason: `Write rejected: outer ArtifactType '${outerType}' does not match ArtifactTypeSnapshot '${declaredType}'.` };
    }
    if (outerType && sceneType && outerType !== sceneType) {
        return { Valid: false, Reason: `Write rejected: outer ArtifactType '${outerType}' does not match frozen scene SourceType '${sceneType}'.` };
    }
    const effectiveType = declaredType ?? sceneType ?? outerType;
    const sceneArtifactId = typeof parsedScene['SourceArtifactID'] === 'string' ? parsedScene['SourceArtifactID'].trim() : '';
    const sceneVersionId = typeof parsedScene['SourceVersionID'] === 'string' ? parsedScene['SourceVersionID'].trim() : '';
    const scenePageId = typeof parsedScene['PageID'] === 'string' ? parsedScene['PageID'].trim() : '';
    if (!effectiveType || !sceneArtifactId || !sceneVersionId || !scenePageId) {
        return { Valid: false, Reason: 'Write rejected: frozen protected scene requires SourceType, SourceArtifactID, SourceVersionID, and PageID.' };
    }
    if (effectiveType === 'Workflow' && scenePageId !== 'flow') return { Valid: false, Reason: `Write rejected: frozen Workflow scene must use PageID='flow'.` };
    if (outer.ArtifactID && !UUIDsEqual(outer.ArtifactID, sceneArtifactId)) return { Valid: false, Reason: 'Write rejected: outer ArtifactID does not match signed scene SourceArtifactID.' };
    if (outer.VersionID && !UUIDsEqual(outer.VersionID, sceneVersionId)) return { Valid: false, Reason: 'Write rejected: outer VersionID does not match signed scene SourceVersionID.' };
    if (outer.PageID && CanonicalDiagramKey(outer.PageID) !== CanonicalDiagramKey(scenePageId)) return { Valid: false, Reason: 'Write rejected: outer PageID does not match signed scene PageID.' };

    if (Array.isArray(parsedScene['Cards'])) {
        for (const cardEntry of parsedScene['Cards']) {
            if (!cardEntry || typeof cardEntry !== 'object' || (cardEntry as Record<string, unknown>)['Label'] !== FROZEN_CARD_MASK_LABEL) {
                return { Valid: false, Reason: `Write rejected: frozen card masks must use constant label '${FROZEN_CARD_MASK_LABEL}'.` };
            }
        }
    }
    if ((Array.isArray(snap.Columns) && snap.Columns.length > 0) || (Array.isArray(snap.Rows) && snap.Rows.length > 0) || (typeof snap.TotalRowCount === 'number' && snap.TotalRowCount !== 0)) {
        return { Valid: false, Reason: 'Write rejected: frozen Diagram/Workflow snapshots must carry empty Columns/Rows and TotalRowCount=0.' };
    }
    const secret = ResolveFrozenSnapshotSigningSecret(params.SigningSecret);
    if (secret || params.RequireSignature) {
        if (!outer.BlockID) return { Valid: false, Reason: 'Write rejected: frozen protected scene requires BlockID binding.' };
        const expectedBinding: FrozenSnapshotIdentityBinding =
            outer.Kind === 'Artifact'
                ? BuildBlockIdentityBinding({ BlockID: outer.BlockID, Kind: 'Artifact', ArtifactID: outer.ArtifactID ?? sceneArtifactId }, hostId ?? undefined)
                : { ...(hostId ? { ArtifactID: NormalizeUUID(hostId) } : {}), BlockID: outer.BlockID.trim(), Kind: outer.Kind || 'EmbeddedArtifact', SourceTargetID: NormalizeUUID(outer.ArtifactID ?? sceneArtifactId) };
        const sigCheck = ValidateFrozenBlockSnapshot(snap, secret ?? undefined, expectedBinding);
        if (!sigCheck.Valid || !sigCheck.SnapshotVerified) {
            return { Valid: false, Reason: sigCheck.ErrorMessage ?? 'Write rejected: frozen protected scene signature verification failed.' };
        }
    }
    return { Valid: true };
}

interface HostBlockWithSelectors extends DocumentBlockSpec {
    VersionID?: string;
    PageID?: string;
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function readNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function isWhiteboardArtifactItem(raw: Record<string, unknown>): boolean {
    const kind = raw['Kind'] ?? raw['kind'];
    return typeof kind === 'string' && kind.trim().toLowerCase() === 'artifact';
}

function normalizeWhiteboardFrozenSnapshot(raw: unknown): FrozenBlockSnapshot | null {
    const obj = asPlainRecord(raw);
    if (!obj) return null;
    return {
        ...(obj as unknown as FrozenBlockSnapshot),
        Columns: obj['Columns'] === undefined ? [] : (obj['Columns'] as FrozenBlockSnapshot['Columns']),
        Rows: obj['Rows'] === undefined ? [] : (obj['Rows'] as FrozenBlockSnapshot['Rows']),
        TotalRowCount: obj['TotalRowCount'] === undefined ? 0 : (obj['TotalRowCount'] as number),
    };
}

function collectWhiteboardArtifactItems(parsed: Record<string, unknown>): Record<string, unknown>[] {
    const collected: Record<string, unknown>[] = [];
    if (Array.isArray(parsed['pages'])) {
        for (const rawPage of parsed['pages'] as unknown[]) {
            const page = asPlainRecord(rawPage);
            if (!page || !Array.isArray(page['items'])) continue;
            for (const rawItem of page['items'] as unknown[]) {
                const item = asPlainRecord(rawItem);
                if (item && isWhiteboardArtifactItem(item)) collected.push(item);
            }
        }
    }
    if (Array.isArray(parsed['items'])) {
        for (const rawItem of parsed['items'] as unknown[]) {
            const item = asPlainRecord(rawItem);
            if (item && isWhiteboardArtifactItem(item)) collected.push(item);
        }
    }
    return collected;
}

function validateWhiteboardArtifactItemOnSave(
    rawItem: Record<string, unknown>,
    params: { HostArtifactID?: string | null; SigningSecret?: string; RequireSignature?: boolean },
): DiagramVersionValidationResult {
    const blockRef = asPlainRecord(rawItem['BlockRef'] ?? rawItem['blockRef']);
    const itemId = readNonEmptyString(rawItem['ID'] ?? rawItem['id']);
    const blockId = readNonEmptyString(blockRef?.['BlockID'] ?? blockRef?.['blockId']) ?? itemId;
    const itemMode = readNonEmptyString(rawItem['Mode'] ?? rawItem['mode']);
    const refMode = readNonEmptyString(blockRef?.['Mode'] ?? blockRef?.['mode']);
    const itemArtifactId = readNonEmptyString(rawItem['ArtifactID'] ?? rawItem['artifactId']);
    const refArtifactId = readNonEmptyString(blockRef?.['ArtifactID'] ?? blockRef?.['artifactId']);
    const itemArtifactType = readNonEmptyString(rawItem['ArtifactType'] ?? rawItem['artifactType']);
    const refArtifactType = readNonEmptyString(blockRef?.['ArtifactType'] ?? blockRef?.['artifactType']);
    const itemVersionId = readNonEmptyString(rawItem['VersionID'] ?? rawItem['versionId']);
    const refVersionId = readNonEmptyString(blockRef?.['VersionID'] ?? blockRef?.['versionId']);
    const itemPageId = readNonEmptyString(rawItem['PageID'] ?? rawItem['pageId']);
    const refPageId = readNonEmptyString(blockRef?.['PageID'] ?? blockRef?.['pageId']);
    const rawSnap = blockRef?.['FrozenSnapshot'] ?? blockRef?.['frozenSnapshot'] ?? rawItem['FrozenSnapshot'] ?? rawItem['frozenSnapshot'];

    if (itemArtifactId && refArtifactId && !UUIDsEqual(itemArtifactId, refArtifactId)) {
        return { Valid: false, Reason: 'Write rejected: Whiteboard artifact item ArtifactID does not match BlockRef.ArtifactID.' };
    }
    if (itemArtifactType && refArtifactType && itemArtifactType.toLowerCase() !== refArtifactType.toLowerCase()) {
        return { Valid: false, Reason: 'Write rejected: Whiteboard artifact item ArtifactType does not match BlockRef.ArtifactType.' };
    }
    if (itemVersionId && refVersionId && !UUIDsEqual(itemVersionId, refVersionId)) {
        return { Valid: false, Reason: 'Write rejected: Whiteboard artifact item VersionID does not match BlockRef.VersionID.' };
    }
    if (itemPageId && refPageId && CanonicalDiagramKey(itemPageId) !== CanonicalDiagramKey(refPageId)) {
        return { Valid: false, Reason: 'Write rejected: Whiteboard artifact item PageID does not match BlockRef.PageID.' };
    }

    const isFrozen = itemMode === 'Frozen' || refMode === 'Frozen';
    const hasRawSnap = rawSnap !== undefined && rawSnap !== null;
    if (!isFrozen && !hasRawSnap) {
        return { Valid: true };
    }
    if (!hasRawSnap) {
        return { Valid: false, Reason: 'Write rejected: frozen Whiteboard artifact card requires a signed FrozenSnapshot.' };
    }
    const normalizedSnap = normalizeWhiteboardFrozenSnapshot(rawSnap);
    if (!normalizedSnap) {
        return { Valid: false, Reason: 'Write rejected: Whiteboard artifact card FrozenSnapshot must be a valid object.' };
    }
    return ValidateProtectedFrozenSceneSnapshot({
        Snapshot: normalizedSnap,
        OuterSpec: {
            BlockID: blockId,
            Kind: 'Artifact',
            ArtifactID: itemArtifactId ?? refArtifactId,
            ArtifactType: itemArtifactType ?? refArtifactType,
            VersionID: itemVersionId ?? refVersionId,
            PageID: itemPageId ?? refPageId,
        },
        HostArtifactID: params.HostArtifactID ?? null,
        SigningSecret: params.SigningSecret,
        RequireSignature: params.RequireSignature,
    });
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        return asPlainRecord(JSON.parse(trimmed) as unknown);
    } catch {
        // Non-JSON text that merely starts with '{'
        return null;
    }
}

function validateSlidesFrozenScenes(
    parsedObj: Record<string, unknown>,
    checkSpec: (spec: unknown) => DiagramVersionValidationResult,
): DiagramVersionValidationResult {
    if (!Array.isArray(parsedObj['Slides'])) return { Valid: true };
    for (const rawSlide of parsedObj['Slides'] as unknown[]) {
        const slide = asPlainRecord(rawSlide);
        if (!slide || !Array.isArray(slide['Regions'])) continue;
        for (const rawRegion of slide['Regions'] as unknown[]) {
            const region = asPlainRecord(rawRegion);
            if (!region) continue;
            const res = checkSpec(region['BlockSpec']);
            if (!res.Valid) return res;
        }
    }
    return { Valid: true };
}

function validateWorksheetsFrozenScenes(
    parsedObj: Record<string, unknown>,
    params: { HostArtifactID?: string | null; SigningSecret?: string; RequireSignature?: boolean },
): DiagramVersionValidationResult {
    if (!Array.isArray(parsedObj['Worksheets'])) return { Valid: true };
    for (const rawSheet of parsedObj['Worksheets'] as unknown[]) {
        const sheet = asPlainRecord(rawSheet);
        if (!sheet || !Array.isArray(sheet['EmbeddedArtifacts'])) continue;
        for (const rawEmb of sheet['EmbeddedArtifacts'] as unknown[]) {
            const emb = asPlainRecord(rawEmb);
            if (!emb || emb['Mode'] !== 'Frozen' || emb['FrozenSnapshot'] === undefined || emb['FrozenSnapshot'] === null) continue;
            const res = ValidateProtectedFrozenSceneSnapshot({
                Snapshot: emb['FrozenSnapshot'] as FrozenBlockSnapshot,
                OuterSpec: {
                    BlockID: emb['EmbedID'] as string | undefined,
                    Kind: 'EmbeddedArtifact',
                    ArtifactID: emb['ArtifactID'] as string | undefined,
                    ArtifactType: emb['ArtifactType'] as string | undefined,
                    VersionID: emb['VersionID'] as string | undefined,
                    PageID: emb['PageID'] as string | undefined,
                },
                HostArtifactID: params.HostArtifactID ?? null,
                SigningSecret: params.SigningSecret,
                RequireSignature: params.RequireSignature,
            });
            if (!res.Valid) return res;
        }
    }
    return { Valid: true };
}

function validateHostJsonFrozenScenes(
    parsedObj: Record<string, unknown>,
    params: { HostArtifactID?: string | null; SigningSecret?: string; RequireSignature?: boolean },
    checkSpec: (spec: unknown) => DiagramVersionValidationResult,
): DiagramVersionValidationResult {
    const slidesRes = validateSlidesFrozenScenes(parsedObj, checkSpec);
    if (!slidesRes.Valid) return slidesRes;
    const sheetsRes = validateWorksheetsFrozenScenes(parsedObj, params);
    if (!sheetsRes.Valid) return sheetsRes;
    for (const wbArtifactItem of collectWhiteboardArtifactItems(parsedObj)) {
        const res = validateWhiteboardArtifactItemOnSave(wbArtifactItem, params);
        if (!res.Valid) return res;
    }
    return { Valid: true };
}

/** Inspects host Docs, Slides, Sheets, Whiteboards, and `Configuration.liveBlocks` on direct save for invalid frozen protected scenes (§2.7.3). */
export function ValidateSignedFrozenScenesInVersionContent(params: {
    Content?: string | null;
    Configuration?: string | null;
    HostArtifactID?: string | null;
    SigningSecret?: string;
    RequireSignature?: boolean;
}): DiagramVersionValidationResult {
    const content = params.Content ?? '';
    const checkSpec = (rawSpec: unknown): DiagramVersionValidationResult => {
        const spec = asPlainRecord(rawSpec) as Partial<HostBlockWithSelectors> | null;
        if (!spec || spec.Mode !== 'Frozen' || spec.FrozenSnapshot === undefined || spec.FrozenSnapshot === null) {
            return { Valid: true };
        }
        return ValidateProtectedFrozenSceneSnapshot({
            Snapshot: spec.FrozenSnapshot,
            OuterSpec: {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                ArtifactID: spec.ArtifactID,
                ArtifactType: spec.ArtifactType,
                VersionID: spec.VersionID,
                PageID: spec.PageID,
            },
            HostArtifactID: params.HostArtifactID ?? null,
            SigningSecret: params.SigningSecret,
            RequireSignature: params.RequireSignature,
        });
    };

    if (content.includes(':::mj-block')) {
        try {
            for (const seg of ParseDocumentBlocks(content)) {
                if (seg.Type === 'mj-block') {
                    const res = checkSpec(seg.BlockSpec);
                    if (!res.Valid) return res;
                }
            }
        } catch (err) {
            return {
                Valid: false,
                Reason: `Write rejected: unexpected error validating frozen scenes in document blocks (${err instanceof Error ? err.message : String(err)}).`,
            };
        }
    }

    // Keep JSON.parse isolated in tryParseJsonObject so malformed host structures fail closed during validation (M8).
    const parsedContent = tryParseJsonObject(content);
    if (parsedContent) {
        try {
            const hostRes = validateHostJsonFrozenScenes(parsedContent, params, checkSpec);
            if (!hostRes.Valid) return hostRes;
        } catch (err) {
            return {
                Valid: false,
                Reason: `Write rejected: unexpected error validating frozen scenes in host content (${err instanceof Error ? err.message : String(err)}).`,
            };
        }
    }

    const parsedConfig = tryParseJsonObject(params.Configuration ?? '');
    if (parsedConfig) {
        try {
            if (Array.isArray(parsedConfig['liveBlocks'])) {
                for (const rawSpec of parsedConfig['liveBlocks'] as unknown[]) {
                    const res = checkSpec(rawSpec);
                    if (!res.Valid) return res;
                }
            }
        } catch (err) {
            return {
                Valid: false,
                Reason: `Write rejected: unexpected error validating frozen scenes in Configuration.liveBlocks (${err instanceof Error ? err.message : String(err)}).`,
            };
        }
    }
    return { Valid: true };
}
