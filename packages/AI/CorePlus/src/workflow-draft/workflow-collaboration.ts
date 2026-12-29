import {
    CanonicalWorkflowJSON,
    HasWorkflowDraftSchema,
    ReconcileLegacyWorkflowGeometry,
    WithNormalizedWorkflowVisualRoots,
    WORKFLOW_VISUAL_ROOT_KEYS,
    type WorkflowDraftDocument,
    type WorkflowObject,
    type WorkflowValue,
} from '@memberjunction/workflow-studio-core';

/** Shared storage boundary for direct version saves, Yjs checkpoints, and incoming updates. */
export function ParseWorkflowDraftContent(content: string): (WorkflowDraftDocument & WorkflowObject) | null {
    if (!content?.trimStart().startsWith('{')) return null;
    try {
        const draft: WorkflowDraftDocument & WorkflowObject = JSON.parse(content);
        return HasWorkflowDraftSchema(draft) ? draft : null;
    } catch {
        return null;
    }
}

/**
 * Serializes a Workflow draft for modern collaboration writers (`SetContent`,
 * `AdoptOutOfBandCommittedContent`, and undo/redo checkpoints) with all five lifted
 * visual roots explicitly materialized so undoing or deleting the first visual edit
 * clears entries in the Yjs room while legacy partial writes omitting roots still
 * preserve existing visuals (§2.4.3).
 */
export function SerializeWorkflowDraftForCollaboration(draft: WorkflowDraftDocument): string {
    return JSON.stringify(WithNormalizedWorkflowVisualRoots(draft));
}

/** Y.Map and an imported publication receipt can enumerate the same draft fields in different orders. */
export function AreWorkflowDraftContentsEqual(left: string, right: string): boolean {
    const first = ParseWorkflowDraftContent(left);
    const second = ParseWorkflowDraftContent(right);
    return (
        first !== null &&
        second !== null &&
        CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(first)) ===
            CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(second))
    );
}

/** Minimal Y.Map surface. Both hosts supply their own Yjs constructor to preserve type identity. */
interface SharedMap {
    readonly size: number;
    keys(): IterableIterator<string>;
    get(key: string): WorkflowMapValue | undefined;
    set(key: string, value: WorkflowMapValue): void;
    delete(key: string): void;
    toJSON(): WorkflowObject;
}
export type WorkflowMapValue = WorkflowValue | SharedMap;

function isSharedMap(value: WorkflowMapValue | undefined): value is SharedMap {
    return !!value && typeof value === 'object' && 'toJSON' in value && typeof value.toJSON === 'function';
}

/** Root Y.Map with nested maps per collection and per editable step/path/visual row. Always serialize from the maps. */
export const WORKFLOW_DRAFT_MAP = 'workflowDraft';

const VISUAL_ROOT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ROOT_KEYS);

const DEPTH_TWO_COLLECTIONS: ReadonlySet<string> = new Set([
    'StepsByID',
    'PathsByID',
    'VisualNodesByID',
    'VisualEdgesByID',
    'VisualGroupsByID',
    'VisualAnnotationsByID',
]);

/** Concurrent authors keep independent revision candidates. The next writer retires all observed candidates. */
export function ReadWorkflowDraftMap(root: SharedMap): string | null {
    if (!root.size) return null;
    const draft = root.toJSON();
    const candidates = draft.Revision;
    if (candidates && typeof candidates === 'object' && !Array.isArray(candidates)) {
        const revisions = Object.values(candidates);
        if (revisions.length && revisions.every((value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) {
            draft.Revision = revisions.reduce<number>((highest, value) => Math.max(highest, Number(value)), 0);
        }
    }
    return JSON.stringify(draft);
}

function updateMap(
    map: SharedMap,
    fields: WorkflowObject,
    createMap: () => SharedMap,
    depth?: number,
    isRoot: boolean = false,
): void {
    for (const key of map.keys()) {
        if (!Object.hasOwn(fields, key)) {
            // Preserve existing lifted visual roots when a legacy client sends a partial write omitting them (§2.4.3).
            // Modern clients explicitly pass `{}` or issue remove operations to delete entries inside a visual root.
            if (isRoot && VISUAL_ROOT_SET.has(key)) continue;
            map.delete(key);
        }
    }
    for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        const previous = map.get(key);
        const levels = depth ?? collectionDepth(key);
        if (levels > 0 && value && typeof value === 'object' && !Array.isArray(value)) {
            const child = isSharedMap(previous) ? previous : createMap();
            if (previous !== child) map.set(key, child);
            updateMap(child, value, createMap, levels - 1, false);
        } else if (previous === undefined || isSharedMap(previous) || CanonicalWorkflowJSON(previous) !== CanonicalWorkflowJSON(value)) {
            map.set(key, value);
        }
    }
}

/**
 * Split step, path, and the four visual collection rows at depth 2; VisualSettings at depth 1.
 * Nested geometry objects (Position, Size, Waypoints, Anchor, Theme) and label strings remain atomic (§2.4.3).
 */
function collectionDepth(key: string): number {
    if (DEPTH_TWO_COLLECTIONS.has(key)) return 2;
    if (key === 'Agent' || key === 'Revision' || key === 'VisualSettings' || key.endsWith('ByID') || key === 'FixtureRefsByStepID') return 1;
    return 0;
}

/**
 * Seed the five stable optional visual root containers once at authoritative initialization
 * before sync so simultaneous first visual edits never replace sibling maps (§2.4.3).
 */
export function SeedWorkflowVisualRoots(root: SharedMap, createMap: () => SharedMap): void {
    for (const key of WORKFLOW_VISUAL_ROOT_KEYS) {
        if (!isSharedMap(root.get(key))) {
            const container = createMap();
            if (key === 'VisualSettings') {
                container.set('SchemaVersion', 1);
            }
            root.set(key, container);
        }
    }
}

/** Apply only changed fields, inside the host's existing Yjs transaction. Never fall back to text for an established workflow. */
export function WriteWorkflowDraftMap(root: SharedMap, content: string, createMap: () => SharedMap): boolean {
    const parsed = ParseWorkflowDraftContent(content);
    if (!parsed) {
        if (root.size) throw new Error('Invalid Workflow draft content.');
        return false;
    }
    const isInitialSeed = root.size === 0;
    let effectiveDraft: WorkflowDraftDocument = parsed;
    if (!isInitialSeed) {
        const existingContent = ReadWorkflowDraftMap(root);
        const existingBaseline = existingContent ? ParseWorkflowDraftContent(existingContent) : null;
        if (existingBaseline) {
            effectiveDraft = ReconcileLegacyWorkflowGeometry(existingBaseline, parsed);
        }
    }
    const fields: WorkflowObject = effectiveDraft as WorkflowDraftDocument & WorkflowObject;
    fields.Revision = { [effectiveDraft.Revision]: effectiveDraft.Revision };
    updateMap(root, fields, createMap, undefined, true);
    if (isInitialSeed) {
        SeedWorkflowVisualRoots(root, createMap);
    }
    return true;
}
