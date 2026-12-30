import { CheckDiagramColor } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument, WorkflowValidationIssue } from '../types.js';
import { IsValidWorkflowSlug, NormalizeWorkflowVisualKey, ResolveWorkflowVisualKey } from './visual-identity.js';
import {
    MIN_WORKFLOW_ELEMENT_SIZE_PX,
    WORKFLOW_VISUAL_ANNOTATION_KINDS,
    WORKFLOW_VISUAL_ANNOTATION_TONES,
    WORKFLOW_VISUAL_APPEARANCES,
    WORKFLOW_VISUAL_DIRECTIONS,
    WORKFLOW_VISUAL_EDGE_ROUTINGS,
    WORKFLOW_VISUAL_GROUP_KINDS,
    WORKFLOW_VISUAL_GROUP_ORIENTATIONS,
    WORKFLOW_VISUAL_LABEL_PLACEMENTS,
    WORKFLOW_VISUAL_NODE_SHAPES,
    WORKFLOW_VISUAL_SCHEMA_VERSION,
    type WorkflowDiagramOverlay,
    type WorkflowVisualAnnotationAnchor,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualEdgeRow,
    type WorkflowVisualGroupRow,
    type WorkflowVisualNodeRow,
    type WorkflowVisualSettings,
} from './visual-types.js';

const NODE_ALLOWED_KEYS = new Set(['Position', 'Size', 'GroupID', 'Shape', 'Collapsed', 'AccentToken']);
const EDGE_ALLOWED_KEYS = new Set(['Routing', 'Waypoints', 'LabelPlacement', 'Label']);
const GROUP_ALLOWED_KEYS = new Set([
    'ID',
    'Kind',
    'Label',
    'Position',
    'Size',
    'ParentGroupID',
    'Orientation',
    'AccentToken',
    'Collapsed',
]);
const ANNOTATION_ALLOWED_KEYS = new Set(['ID', 'Kind', 'Text', 'Position', 'Size', 'Anchor', 'Tone', 'AccentToken']);
const SETTINGS_ALLOWED_KEYS = new Set(['SchemaVersion', 'Direction', 'Theme']);
const OVERLAY_ALLOWED_KEYS = new Set([
    'SchemaVersion',
    'Direction',
    'Theme',
    'NodesByStepID',
    'EdgesByPathID',
    'GroupsByID',
    'AnnotationsByID',
]);
const THEME_ALLOWED_KEYS = new Set(['BrandKitID', 'BrandKitVersionID', 'PresetID', 'Appearance', 'Tokens']);
const THEME_TOKEN_KEYS = new Set([
    'Background',
    'Surface',
    'SurfaceCard',
    'Border',
    'BorderStrong',
    'TextPrimary',
    'TextSecondary',
    'Accent',
    'EdgeStroke',
]);

const SHAPE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_NODE_SHAPES);
const ROUTING_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_EDGE_ROUTINGS);
const LABEL_PLACEMENT_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_LABEL_PLACEMENTS);
const GROUP_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_KINDS);
const GROUP_ORIENTATION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_GROUP_ORIENTATIONS);
const ANNOTATION_KIND_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_KINDS);
const ANNOTATION_TONE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_ANNOTATION_TONES);
const DIRECTION_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_DIRECTIONS);
const APPEARANCE_SET: ReadonlySet<string> = new Set(WORKFLOW_VISUAL_APPEARANCES);

/** Validation options for `ValidateWorkflowVisualRoots`. */
export interface ValidateWorkflowVisualOptions {
    /**
     * When true (new local edits / seed checks), unmatched step/path visual keys are fatal `'error'`.
     * When false (legacy import / concurrent rebase), unmatched keys emit `'warning'` (§2.5.3).
     */
    StrictReferences?: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkAllowedKeys(
    obj: Record<string, unknown>,
    allowed: ReadonlySet<string>,
    label: string,
    key: string | undefined,
    issues: WorkflowValidationIssue[],
): void {
    for (const k of Object.keys(obj)) {
        if (Object.hasOwn(Object.prototype, k) || !allowed.has(k)) {
            issues.push({
                Code: 'VisualSchema',
                Severity: 'error',
                Key: key,
                Message: `Unsupported ${label} property "${k}".`,
            });
        }
    }
}

function isValidPoint(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    const keys = Object.keys(value);
    if (keys.length !== 2 || !Object.hasOwn(value, 'X') || !Object.hasOwn(value, 'Y')) return false;
    return typeof value.X === 'number' && Number.isFinite(value.X) && typeof value.Y === 'number' && Number.isFinite(value.Y);
}

function isValidSize(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    const keys = Object.keys(value);
    if (keys.length !== 2 || !Object.hasOwn(value, 'Width') || !Object.hasOwn(value, 'Height')) return false;
    return (
        typeof value.Width === 'number' &&
        Number.isFinite(value.Width) &&
        value.Width >= MIN_WORKFLOW_ELEMENT_SIZE_PX &&
        typeof value.Height === 'number' &&
        Number.isFinite(value.Height) &&
        value.Height >= MIN_WORKFLOW_ELEMENT_SIZE_PX
    );
}

function validateAccentToken(
    value: unknown,
    label: string,
    key: string,
    issues: WorkflowValidationIssue[],
): void {
    if (typeof value !== 'string' || !value.trim()) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `${label} must be a non-empty color or design token.` });
        return;
    }
    try {
        CheckDiagramColor(value.trim(), label);
    } catch (error) {
        issues.push({
            Code: 'VisualSchema',
            Severity: 'error',
            Key: key,
            Message: error instanceof Error ? error.message : `Invalid ${label}.`,
        });
    }
}

function validateThemeBinding(theme: unknown, issues: WorkflowValidationIssue[]): void {
    if (theme === null || theme === undefined) return;
    if (!isPlainRecord(theme)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Key: 'VisualSettings.Theme', Message: 'VisualSettings.Theme must be an object.' });
        return;
    }
    checkAllowedKeys(theme, THEME_ALLOWED_KEYS, 'Theme', 'VisualSettings.Theme', issues);
    if (typeof theme.Appearance !== 'string' || !APPEARANCE_SET.has(theme.Appearance)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Key: 'VisualSettings.Theme', Message: 'Theme.Appearance must be system, light, or dark.' });
    }
    for (const field of ['BrandKitID', 'BrandKitVersionID', 'PresetID'] as const) {
        const val = theme[field];
        if (val !== undefined && (typeof val !== 'string' || !val.trim())) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: 'VisualSettings.Theme', Message: `Theme.${field} must be a non-empty string.` });
        }
    }
    if (theme.Tokens !== undefined) {
        if (!isPlainRecord(theme.Tokens)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: 'VisualSettings.Theme', Message: 'Theme.Tokens must be an object.' });
        } else {
            checkAllowedKeys(theme.Tokens, THEME_TOKEN_KEYS, 'Theme.Tokens', 'VisualSettings.Theme', issues);
            for (const [tokenKey, tokenVal] of Object.entries(theme.Tokens)) {
                if (tokenVal !== undefined) {
                    validateAccentToken(tokenVal, `Theme.Tokens.${tokenKey}`, 'VisualSettings.Theme', issues);
                }
            }
        }
    }
}

function checkUniqueCanonicalKeys(
    map: Record<string, unknown>,
    section: string,
    requireSlug: boolean,
    issues: WorkflowValidationIssue[],
): Set<string> {
    const seen = new Set<string>();
    for (const rawKey of Object.keys(map)) {
        if (requireSlug) {
            if (!IsValidWorkflowSlug(rawKey)) {
                issues.push({
                    Code: 'InvalidKey',
                    Severity: 'error',
                    Key: rawKey,
                    Message: `${section} key "${rawKey}" must be a non-reserved lowercase slug.`,
                });
                continue;
            }
            seen.add(rawKey);
            continue;
        }
        let canonical: string;
        try {
            canonical = NormalizeWorkflowVisualKey(rawKey);
        } catch {
            issues.push({ Code: 'InvalidKey', Severity: 'error', Key: rawKey, Message: `Invalid ${section} key "${rawKey}".` });
            continue;
        }
        if (seen.has(canonical)) {
            issues.push({
                Code: 'InvalidKey',
                Severity: 'error',
                Key: rawKey,
                Message: `Duplicate case-colliding key "${rawKey}" in ${section}.`,
            });
            continue;
        }
        seen.add(canonical);
    }
    return seen;
}

function matchesCanonicalSlug(value: unknown, expectedKey: string): boolean {
    return typeof value === 'string' && value === expectedKey;
}

function validateGroups(
    groupsRaw: unknown,
    issues: WorkflowValidationIssue[],
): ReadonlySet<string> {
    if (groupsRaw === undefined) return new Set<string>();
    if (!isPlainRecord(groupsRaw)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: 'VisualGroupsByID must be an object.' });
        return new Set<string>();
    }
    checkUniqueCanonicalKeys(groupsRaw, 'VisualGroupsByID', true, issues);
    const validGroupKeys = new Set<string>();
    const parentByKey = new Map<string, string>();

    for (const [key, raw] of Object.entries(groupsRaw)) {
        if (!isPlainRecord(raw)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual group entry must be an object.' });
            continue;
        }
        checkAllowedKeys(raw, GROUP_ALLOWED_KEYS, 'visual group', key, issues);
        if (!matchesCanonicalSlug(raw.ID, key)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Group ID "${String(raw.ID)}" must match key "${key}".` });
        }
        if (typeof raw.Kind !== 'string' || !GROUP_KIND_SET.has(raw.Kind)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Kind must be group or swimlane.' });
        }
        if (typeof raw.Label !== 'string' || !raw.Label.trim()) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Label must be a non-empty string.' });
        }
        if (!isValidPoint(raw.Position)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Position must have finite X and Y.' });
        }
        if (!isValidSize(raw.Size)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Size must have finite positive Width and Height.' });
        }
        if (raw.Orientation !== undefined && (typeof raw.Orientation !== 'string' || !GROUP_ORIENTATION_SET.has(raw.Orientation))) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Orientation must be horizontal or vertical.' });
        }
        if (raw.Collapsed !== undefined && typeof raw.Collapsed !== 'boolean') {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group Collapsed must be a boolean.' });
        }
        if (raw.AccentToken !== undefined) {
            validateAccentToken(raw.AccentToken, 'Group.AccentToken', key, issues);
        }
        if (raw.ParentGroupID !== undefined && raw.ParentGroupID !== null && typeof raw.ParentGroupID !== 'string') {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Group ParentGroupID must be a string or null.' });
        } else if (typeof raw.ParentGroupID === 'string' && raw.ParentGroupID.length > 0) {
            parentByKey.set(key, raw.ParentGroupID);
        }
        validGroupKeys.add(key);
    }

    // Check dangling ParentGroupID and parent cycles.
    for (const [key, parentId] of parentByKey.entries()) {
        if (!validGroupKeys.has(parentId)) {
            issues.push({
                Code: 'VisualSchema',
                Severity: 'error',
                Key: key,
                Message: `Group "${key}" references missing parent group "${parentId}".`,
            });
            continue;
        }
        const visited = new Set<string>([key]);
        let cursor: string | undefined = parentId;
        while (cursor) {
            if (visited.has(cursor)) {
                issues.push({
                    Code: 'VisualSchema',
                    Severity: 'error',
                    Key: key,
                    Message: `Cyclic group hierarchy detected at "${key}".`,
                });
                break;
            }
            visited.add(cursor);
            cursor = parentByKey.get(cursor);
        }
    }
    return validGroupKeys;
}

function validateVisualNodes(
    nodesRaw: unknown,
    stepsById: Readonly<Record<string, unknown>>,
    groups: ReadonlySet<string>,
    strictReferences: boolean,
    issues: WorkflowValidationIssue[],
): void {
    if (nodesRaw === undefined) return;
    if (!isPlainRecord(nodesRaw)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: 'VisualNodesByID must be an object.' });
        return;
    }
    checkUniqueCanonicalKeys(nodesRaw, 'VisualNodesByID', false, issues);

    for (const [key, raw] of Object.entries(nodesRaw)) {
        if (!isPlainRecord(raw)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual node row must be an object.' });
            continue;
        }
        checkAllowedKeys(raw, NODE_ALLOWED_KEYS, 'visual node', key, issues);
        if (raw.Position !== undefined && !isValidPoint(raw.Position)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual node Position requires finite X and Y.' });
        }
        if (raw.Size !== undefined && !isValidSize(raw.Size)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual node Size requires finite positive Width and Height.' });
        }
        if (raw.Shape !== undefined && (typeof raw.Shape !== 'string' || !SHAPE_SET.has(raw.Shape))) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Unsupported visual node shape "${String(raw.Shape)}".` });
        }
        if (raw.Collapsed !== undefined && typeof raw.Collapsed !== 'boolean') {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual node Collapsed must be a boolean.' });
        }
        if (raw.AccentToken !== undefined) {
            validateAccentToken(raw.AccentToken, 'VisualNode.AccentToken', key, issues);
        }
        if (raw.GroupID !== undefined && raw.GroupID !== null) {
            if (typeof raw.GroupID !== 'string' || !groups.has(raw.GroupID)) {
                issues.push({
                    Code: 'VisualSchema',
                    Severity: 'error',
                    Key: key,
                    Message: `Visual node "${key}" references missing group "${String(raw.GroupID)}".`,
                });
            }
        }
        let stepExists = false;
        try {
            stepExists = ResolveWorkflowVisualKey(stepsById, key) !== undefined;
        } catch {
            stepExists = false;
        }
        if (!stepExists) {
            issues.push({
                Code: 'OrphanVisualNode',
                Severity: strictReferences ? 'error' : 'warning',
                Key: key,
                Message: `Visual node overlay "${key}" does not match an existing workflow step.`,
            });
        }
    }
}

function validateVisualEdges(
    edgesRaw: unknown,
    pathsById: Readonly<Record<string, unknown>>,
    strictReferences: boolean,
    issues: WorkflowValidationIssue[],
): void {
    if (edgesRaw === undefined) return;
    if (!isPlainRecord(edgesRaw)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: 'VisualEdgesByID must be an object.' });
        return;
    }
    checkUniqueCanonicalKeys(edgesRaw, 'VisualEdgesByID', false, issues);

    for (const [key, raw] of Object.entries(edgesRaw)) {
        if (!isPlainRecord(raw)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual edge row must be an object.' });
            continue;
        }
        checkAllowedKeys(raw, EDGE_ALLOWED_KEYS, 'visual edge', key, issues);
        if (raw.Routing !== undefined && (typeof raw.Routing !== 'string' || !ROUTING_SET.has(raw.Routing))) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Unsupported edge routing "${String(raw.Routing)}".` });
        }
        if (raw.LabelPlacement !== undefined && (typeof raw.LabelPlacement !== 'string' || !LABEL_PLACEMENT_SET.has(raw.LabelPlacement))) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Unsupported label placement "${String(raw.LabelPlacement)}".` });
        }
        if (raw.Label !== undefined && (typeof raw.Label !== 'string' || !raw.Label.trim())) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual edge Label must be a non-empty string.' });
        }
        if (raw.Waypoints !== undefined) {
            if (!Array.isArray(raw.Waypoints) || !raw.Waypoints.every(isValidPoint)) {
                issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual edge Waypoints must be an array of finite points.' });
            }
        }
        let pathExists = false;
        try {
            pathExists = ResolveWorkflowVisualKey(pathsById, key) !== undefined;
        } catch {
            pathExists = false;
        }
        if (!pathExists) {
            issues.push({
                Code: 'OrphanVisualEdge',
                Severity: strictReferences ? 'error' : 'warning',
                Key: key,
                Message: `Visual edge overlay "${key}" does not match an existing workflow path.`,
            });
        }
    }
}

function validateAnnotationAnchor(
    anchor: unknown,
    key: string,
    stepsById: Readonly<Record<string, unknown>>,
    pathsById: Readonly<Record<string, unknown>>,
    groups: ReadonlySet<string>,
    annotationsRaw: Record<string, unknown>,
    strictReferences: boolean,
    issues: WorkflowValidationIssue[],
): void {
    if (anchor === undefined) return;
    if (!isPlainRecord(anchor)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Annotation Anchor must be an object.' });
        return;
    }
    const kind = anchor.Kind;
    if (kind === 'canvas') {
        checkAllowedKeys(anchor, new Set(['Kind', 'Point']), 'canvas anchor', key, issues);
        if (!isValidPoint(anchor.Point)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Canvas anchor requires a finite Point.' });
        }
        return;
    }
    if (kind === 'step' || kind === 'path' || kind === 'group' || kind === 'annotation') {
        checkAllowedKeys(anchor, new Set(['Kind', 'ElementID']), 'element anchor', key, issues);
        if (typeof anchor.ElementID !== 'string' || !anchor.ElementID.trim()) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Element anchor requires a non-empty ElementID.' });
            return;
        }
        let exists = false;
        try {
            if (kind === 'step') exists = ResolveWorkflowVisualKey(stepsById, anchor.ElementID) !== undefined;
            else if (kind === 'path') exists = ResolveWorkflowVisualKey(pathsById, anchor.ElementID) !== undefined;
            else if (kind === 'group') exists = groups.has(anchor.ElementID);
            else if (kind === 'annotation') exists = Object.hasOwn(annotationsRaw, anchor.ElementID) && anchor.ElementID !== key;
        } catch {
            exists = false;
        }
        if (!exists) {
            issues.push({
                Code: 'OrphanVisualAnchor',
                Severity: strictReferences ? 'error' : 'warning',
                Key: key,
                Message: `Annotation "${key}" anchor references missing ${kind} "${anchor.ElementID}".`,
            });
        }
        return;
    }
    issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Unsupported annotation anchor kind "${String(kind)}".` });
}

function validateVisualAnnotations(
    annotationsRaw: unknown,
    stepsById: Readonly<Record<string, unknown>>,
    pathsById: Readonly<Record<string, unknown>>,
    groups: ReadonlySet<string>,
    strictReferences: boolean,
    issues: WorkflowValidationIssue[],
): void {
    if (annotationsRaw === undefined) return;
    if (!isPlainRecord(annotationsRaw)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: 'VisualAnnotationsByID must be an object.' });
        return;
    }
    checkUniqueCanonicalKeys(annotationsRaw, 'VisualAnnotationsByID', true, issues);

    for (const [key, raw] of Object.entries(annotationsRaw)) {
        if (!isPlainRecord(raw)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Visual annotation entry must be an object.' });
            continue;
        }
        checkAllowedKeys(raw, ANNOTATION_ALLOWED_KEYS, 'visual annotation', key, issues);
        if (!matchesCanonicalSlug(raw.ID, key)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Annotation ID "${String(raw.ID)}" must match key "${key}".` });
        }
        if (typeof raw.Kind !== 'string' || !ANNOTATION_KIND_SET.has(raw.Kind)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Annotation Kind must be sticky, callout, or label.' });
        }
        if (typeof raw.Text !== 'string') {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Annotation Text must be a string.' });
        }
        if (!isValidPoint(raw.Position)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Annotation Position requires finite X and Y.' });
        }
        if (!isValidSize(raw.Size)) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: 'Annotation Size requires finite positive Width and Height.' });
        }
        if (raw.Tone !== undefined && (typeof raw.Tone !== 'string' || !ANNOTATION_TONE_SET.has(raw.Tone))) {
            issues.push({ Code: 'VisualSchema', Severity: 'error', Key: key, Message: `Unsupported annotation Tone "${String(raw.Tone)}".` });
        }
        if (raw.AccentToken !== undefined) {
            validateAccentToken(raw.AccentToken, 'Annotation.AccentToken', key, issues);
        }
        validateAnnotationAnchor(raw.Anchor, key, stepsById, pathsById, groups, annotationsRaw, strictReferences, issues);
    }
}

function validateVisualSettings(settingsRaw: unknown, issues: WorkflowValidationIssue[]): void {
    if (settingsRaw === undefined) return;
    if (!isPlainRecord(settingsRaw)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Key: 'VisualSettings', Message: 'VisualSettings must be an object.' });
        return;
    }
    checkAllowedKeys(settingsRaw, SETTINGS_ALLOWED_KEYS, 'VisualSettings', 'VisualSettings', issues);
    if (settingsRaw.SchemaVersion !== undefined && settingsRaw.SchemaVersion !== WORKFLOW_VISUAL_SCHEMA_VERSION) {
        issues.push({
            Code: 'VisualSchema',
            Severity: 'error',
            Key: 'VisualSettings',
            Message: `Unsupported VisualSettings.SchemaVersion ${String(settingsRaw.SchemaVersion)}; expected ${WORKFLOW_VISUAL_SCHEMA_VERSION}.`,
        });
    }
    if (settingsRaw.Direction !== undefined && (typeof settingsRaw.Direction !== 'string' || !DIRECTION_SET.has(settingsRaw.Direction))) {
        issues.push({
            Code: 'VisualSchema',
            Severity: 'error',
            Key: 'VisualSettings',
            Message: `Unsupported VisualSettings.Direction "${String(settingsRaw.Direction)}"; expected TB or LR.`,
        });
    }
    validateThemeBinding(settingsRaw.Theme, issues);
}

/**
 * Validates all five optional visual roots on a `WorkflowDraftDocument` (§2.5.1, §2.5.3).
 * Corrupt shapes produce `'error'`; unmatched step/path overlays produce `'warning'` unless `StrictReferences` is true.
 */
export function ValidateWorkflowVisualRoots(
    draft: WorkflowDraftDocument,
    options?: ValidateWorkflowVisualOptions,
): WorkflowValidationIssue[] {
    const issues: WorkflowValidationIssue[] = [];
    const strict = options?.StrictReferences === true;
    const groups = validateGroups(draft.VisualGroupsByID, issues);
    validateVisualNodes(draft.VisualNodesByID, draft.StepsByID ?? {}, groups, strict, issues);
    validateVisualEdges(draft.VisualEdgesByID, draft.PathsByID ?? {}, strict, issues);
    validateVisualAnnotations(draft.VisualAnnotationsByID, draft.StepsByID ?? {}, draft.PathsByID ?? {}, groups, strict, issues);
    validateVisualSettings(draft.VisualSettings, issues);
    return issues;
}

/** Returns true when optional visual roots are absent or conform to the strict Workflow visual wire schema (§2.5.3). */
export function HasWorkflowVisualSchema(draft: WorkflowDraftDocument): boolean {
    const issues = ValidateWorkflowVisualRoots(draft, { StrictReferences: false });
    return !issues.some((issue) => issue.Severity === 'error');
}

/**
 * Validates a persisted `AIAgent.TypeConfiguration.diagram` overlay object (§2.5.1, §2.5.4).
 * Rejects unsupported `SchemaVersion`, unknown properties, malformed rows, and cyclic groups.
 */
export function ValidateWorkflowDiagramOverlay(
    overlay: unknown,
    stepsById?: Readonly<Record<string, unknown>>,
    pathsById?: Readonly<Record<string, unknown>>,
    options?: ValidateWorkflowVisualOptions,
): WorkflowValidationIssue[] {
    const issues: WorkflowValidationIssue[] = [];
    if (!isPlainRecord(overlay)) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: 'Workflow diagram overlay must be a JSON object.' });
        return issues;
    }
    checkAllowedKeys(overlay, OVERLAY_ALLOWED_KEYS, 'diagram overlay', undefined, issues);
    if (overlay.SchemaVersion !== WORKFLOW_VISUAL_SCHEMA_VERSION) {
        issues.push({
            Code: 'VisualSchema',
            Severity: 'error',
            Message: `Unsupported diagram overlay SchemaVersion ${String(overlay.SchemaVersion)}; expected ${WORKFLOW_VISUAL_SCHEMA_VERSION}.`,
        });
    }
    if (overlay.Direction !== undefined && (typeof overlay.Direction !== 'string' || !DIRECTION_SET.has(overlay.Direction))) {
        issues.push({ Code: 'VisualSchema', Severity: 'error', Message: `Unsupported diagram overlay Direction "${String(overlay.Direction)}".` });
    }
    validateThemeBinding(overlay.Theme, issues);

    const groups = validateGroups(overlay.GroupsByID, issues);
    const strict = options?.StrictReferences === true;
    const stepMap = stepsById ?? (isPlainRecord(overlay.NodesByStepID) ? overlay.NodesByStepID : {});
    const pathMap = pathsById ?? (isPlainRecord(overlay.EdgesByPathID) ? overlay.EdgesByPathID : {});

    validateVisualNodes(overlay.NodesByStepID, stepMap, groups, strict, issues);
    validateVisualEdges(overlay.EdgesByPathID, pathMap, strict, issues);
    validateVisualAnnotations(overlay.AnnotationsByID, stepMap, pathMap, groups, strict, issues);
    return issues;
}

/**
 * Returns true iff the draft contains at least one authored visual node, edge, group,
 * annotation, or non-default visual setting (empty containers do not count as authored changes, §2.4.3, §2.5.4).
 */
export function HasAuthoredWorkflowVisuals(draft: WorkflowDraftDocument): boolean {
    if (draft.VisualNodesByID && Object.keys(draft.VisualNodesByID).length > 0) return true;
    if (draft.VisualEdgesByID && Object.keys(draft.VisualEdgesByID).length > 0) return true;
    if (draft.VisualGroupsByID && Object.keys(draft.VisualGroupsByID).length > 0) return true;
    if (draft.VisualAnnotationsByID && Object.keys(draft.VisualAnnotationsByID).length > 0) return true;
    if (draft.VisualSettings?.Direction !== undefined) return true;
    if (draft.VisualSettings?.Theme != null) return true;
    return false;
}

/**
 * Normalizes a Workflow draft's five visual containers so absent and empty containers compare
 * identically during diff, merge, and equality checks (§2.4.3, §2.5.3).
 */
export function NormalizeWorkflowVisualContainers(draft: WorkflowDraftDocument): {
    VisualNodesByID: Record<string, WorkflowVisualNodeRow>;
    VisualEdgesByID: Record<string, WorkflowVisualEdgeRow>;
    VisualGroupsByID: Record<string, WorkflowVisualGroupRow>;
    VisualAnnotationsByID: Record<string, WorkflowVisualAnnotationRow>;
    VisualSettings: WorkflowVisualSettings;
} {
    const normalizeKeys = <T>(source: Readonly<Record<string, T>> | undefined): Record<string, T> => {
        const out: Record<string, T> = {};
        if (!source) return out;
        for (const [k, v] of Object.entries(source)) {
            out[NormalizeWorkflowVisualKey(k)] = v;
        }
        return out;
    };
    const settings: WorkflowVisualSettings = { SchemaVersion: 1 };
    if (draft.VisualSettings?.Direction !== undefined) settings.Direction = draft.VisualSettings.Direction;
    if (draft.VisualSettings?.Theme != null) settings.Theme = draft.VisualSettings.Theme;
    return {
        VisualNodesByID: normalizeKeys(draft.VisualNodesByID),
        VisualEdgesByID: normalizeKeys(draft.VisualEdgesByID),
        VisualGroupsByID: draft.VisualGroupsByID ? { ...draft.VisualGroupsByID } : {},
        VisualAnnotationsByID: draft.VisualAnnotationsByID ? { ...draft.VisualAnnotationsByID } : {},
        VisualSettings: settings,
    };
}

/**
 * Returns a cloned `WorkflowDraftDocument` with all five optional lifted visual roots
 * explicitly materialized (`VisualNodesByID`, `VisualEdgesByID`, `VisualGroupsByID`,
 * `VisualAnnotationsByID`, `VisualSettings`) so modern collaboration writers never
 * trip the legacy preserve-on-absence rule when undoing or deleting the first visual edit (§2.4.3).
 */
export function WithNormalizedWorkflowVisualRoots(draft: WorkflowDraftDocument): WorkflowDraftDocument {
    const visuals = NormalizeWorkflowVisualContainers(draft);
    return {
        ...draft,
        VisualNodesByID: visuals.VisualNodesByID,
        VisualEdgesByID: visuals.VisualEdgesByID,
        VisualGroupsByID: visuals.VisualGroupsByID,
        VisualAnnotationsByID: visuals.VisualAnnotationsByID,
        VisualSettings: visuals.VisualSettings,
    };
}

/** Type guard confirming a value is a structurally valid `WorkflowDiagramOverlay`. */
export function IsWorkflowDiagramOverlay(value: unknown): value is WorkflowDiagramOverlay {
    return !ValidateWorkflowDiagramOverlay(value).some((issue) => issue.Severity === 'error');
}
