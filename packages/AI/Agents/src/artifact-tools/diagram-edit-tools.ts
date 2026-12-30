/**
 * @fileoverview Native CRUD, layout, card, and Brand Kit mutators for `DiagramToolLibrary` (§4.2, PR1-S31).
 *
 * Translates closed JSON tool schemas into `@memberjunction/diagram-core` `DiagramOperation`
 * records, enforcing required `expectedRevisionHash`, lock/immutability rules, and §2.7 card
 * access validation before committing atomically.
 */
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ArtifactJsonValue,
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import { BrandKitEngine } from '@memberjunction/core-entities';
import { DeriveThemeFromBrandKit } from '@memberjunction/artifacts-core';
import {
    ApplyDiagramOperations,
    ComputeDiagramRevision,
    SerializeDiagramJson,
    type DiagramAlignment,
    type DiagramCard,
    type DiagramDistributionAxis,
    type DiagramDocument,
    type DiagramNewAnnotation,
    type DiagramNewEdge,
    type DiagramNewGroup,
    type DiagramNewLayer,
    type DiagramNewNode,
    type DiagramNewPage,
    type DiagramOperation,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';
import { ValidateEmbeddedArtifactAccess } from './artifact-comment-suggestion-helper';

/** All single-operation native Diagram mutator names (§4.2). */
export const DIAGRAM_EDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
    'add_node', 'update_node', 'delete_node', 'add_edge', 'update_edge', 'delete_edge',
    'add_group', 'update_group', 'delete_group', 'add_annotation', 'update_annotation', 'delete_annotation',
    'upsert_card', 'remove_card', 'add_page', 'update_page', 'delete_page', 'upsert_layer', 'delete_layer',
    'auto_layout', 'align_nodes', 'distribute_nodes', 'apply_brand_kit',
]);

const EXPECTED_REV_PROP: ArtifactToolArgs = {
    type: 'string',
    minLength: 1,
    description: 'Required revisionHash from the latest read or mutation for optimistic concurrency.',
};

function editTool(
    name: string,
    description: string,
    properties: ArtifactToolArgs,
    requiredExtra: string[] = [],
): ArtifactToolDefinition {
    return {
        name,
        description,
        inputSchema: {
            type: 'object',
            properties: { expectedRevisionHash: EXPECTED_REV_PROP, ...properties },
            required: ['expectedRevisionHash', ...requiredExtra],
            additionalProperties: false,
        },
        Mutates: true,
        Permission: 'edit',
    };
}

const STR_PROP: ArtifactToolArgs = { type: 'string' };
const OBJ_PROP: ArtifactToolArgs = { type: 'object' };
const STR_ARR_PROP: ArtifactToolArgs = { type: 'array', items: STR_PROP };
const UPDATE_PROPS: ArtifactToolArgs = { id: STR_PROP, changes: OBJ_PROP, clear: STR_ARR_PROP };

/** Returns closed JSON schema definitions for all single-operation Diagram mutators (§4.2). */
export function GetDiagramEditToolDefinitions(): ArtifactToolDefinition[] {
    return [
        editTool('add_node', 'Adds a node to the diagram. Supports optional tempId for referencing inside a batch.', { tempId: STR_PROP, node: { type: 'object', description: 'DiagramNode fields (Label, Position, Size, Kind, etc.).' } }, ['node']),
        editTool('update_node', 'Updates mutable fields on an existing unlocked node.', UPDATE_PROPS, ['id']),
        editTool('delete_node', 'Deletes a node (optionally cascading incident edges when cascadeEdges=true).', { id: STR_PROP, cascadeEdges: { type: 'boolean' } }, ['id']),
        editTool('add_edge', 'Adds a connector edge between two nodes on the same page.', { tempId: STR_PROP, edge: OBJ_PROP }, ['edge']),
        editTool('update_edge', 'Updates mutable fields on an existing edge.', UPDATE_PROPS, ['id']),
        editTool('delete_edge', 'Deletes an edge by id.', { id: STR_PROP }, ['id']),
        editTool('add_group', 'Adds a group or swimlane and optionally assigns initial memberIds.', { tempId: STR_PROP, group: OBJ_PROP, memberIds: STR_ARR_PROP }, ['group']),
        editTool('update_group', 'Updates mutable fields on an existing group or swimlane.', UPDATE_PROPS, ['id']),
        editTool('delete_group', 'Deletes a group, either ungrouping its members (default) or deleting members.', { id: STR_PROP, mode: { type: 'string', enum: ['ungroup', 'delete-members'] } }, ['id']),
        editTool('add_annotation', 'Adds a sticky note, callout, or label annotation.', { tempId: STR_PROP, annotation: OBJ_PROP }, ['annotation']),
        editTool('update_annotation', 'Updates mutable fields on an existing annotation.', UPDATE_PROPS, ['id']),
        editTool('delete_annotation', 'Deletes an annotation by id.', { id: STR_PROP }, ['id']),
        editTool('upsert_card', 'Attaches or replaces a validated reference-only live data card (EntityView, SavedQuery, or Artifact) on a node or annotation.', { nodeId: STR_PROP, annotationId: STR_PROP, card: OBJ_PROP }, ['card']),
        editTool('remove_card', 'Removes an attached data card from a node or annotation.', { nodeId: STR_PROP, annotationId: STR_PROP }),
        editTool('add_page', 'Adds a new diagram page (with a default layer).', { tempId: STR_PROP, page: OBJ_PROP, defaultLayerTempId: STR_PROP }, ['page']),
        editTool('update_page', 'Updates a diagram page name, order, size, or background token.', UPDATE_PROPS, ['id']),
        editTool('delete_page', 'Deletes a diagram page, relocating elements to moveToPageId/moveToLayerId when nonempty.', { id: STR_PROP, moveToPageId: STR_PROP, moveToLayerId: STR_PROP }, ['id']),
        editTool('upsert_layer', 'Creates or updates a layer on a diagram page.', { tempId: STR_PROP, layer: OBJ_PROP }, ['layer']),
        editTool('delete_layer', 'Deletes a layer, relocating elements to moveToLayerId when nonempty.', { id: STR_PROP, moveToLayerId: STR_PROP }, ['id']),
        editTool('auto_layout', 'Computes deterministic TB or LR layout across unlocked nodes on a page/layer.', { pageId: STR_PROP, layerId: STR_PROP, direction: { type: 'string', enum: ['TB', 'LR'] } }),
        editTool('align_nodes', 'Aligns unlocked nodes along left, center-x, right, top, center-y, or bottom.', { nodeIds: { type: 'array', items: STR_PROP, minItems: 2 }, alignment: { type: 'string', enum: ['left', 'center-x', 'right', 'top', 'center-y', 'bottom'] } }, ['nodeIds', 'alignment']),
        editTool('distribute_nodes', 'Evenly distributes unlocked nodes horizontally or vertically.', { nodeIds: { type: 'array', items: STR_PROP, minItems: 3 }, axis: { type: 'string', enum: ['horizontal', 'vertical'] } }, ['nodeIds', 'axis']),
        editTool('apply_brand_kit', 'Binds a published MJ: Brand Kit and appearance to the diagram theme.', { brandKitId: STR_PROP, brandKitVersionId: STR_PROP, presetId: STR_PROP, appearance: { type: 'string', enum: ['system', 'light', 'dark'] } }),
    ];
}

function isObjectRecord(val: ArtifactJsonValue | undefined): val is ArtifactToolArgs {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function reqStr(val: ArtifactJsonValue | undefined, label: string): string {
    if (typeof val !== 'string' || !val.trim()) {
        throw new Error(`${label} must be a non-empty string.`);
    }
    return val.trim();
}

function optStr(val: ArtifactJsonValue | undefined): string | undefined {
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function strArray(val: ArtifactJsonValue | undefined): string[] | undefined {
    if (!Array.isArray(val)) return undefined;
    return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

const SAFE_CARD_KEYS: Record<DiagramCard['Kind'], ReadonlySet<string>> = {
    EntityView: new Set(['Kind', 'ViewID', 'EntityName', 'ValueField', 'Display']),
    SavedQuery: new Set(['Kind', 'QueryID', 'Parameters', 'ValueField', 'Display']),
    Artifact: new Set(['Kind', 'ArtifactID', 'VersionID', 'Display']),
    LiveEntityRecord: new Set(['Kind', 'EntityName', 'RecordID', 'TemplateSpec', 'RefreshMode']),
};

function toCardRecord(val: ArtifactJsonValue | DiagramCard | undefined): Record<string, ArtifactJsonValue | undefined> | null {
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
        return null;
    }
    const out: Record<string, ArtifactJsonValue | undefined> = {};
    for (const [k, v] of Object.entries(val)) {
        out[k] = v as ArtifactJsonValue | undefined;
    }
    return out;
}

/** Validates a reference-only `DiagramCard` payload and enforces §2.7 embedded access checks. */
export async function ValidateDiagramCardInput(
    rawCard: ArtifactJsonValue | DiagramCard | undefined,
    context?: ArtifactToolExecutionContext
): Promise<DiagramCard> {
    const cardRecord = toCardRecord(rawCard);
    if (!cardRecord) {
        throw new Error('card must be a valid DiagramCard object.');
    }
    const kind = typeof cardRecord.Kind === 'string' ? cardRecord.Kind : '';
    if (kind !== 'EntityView' && kind !== 'SavedQuery' && kind !== 'Artifact') {
        throw new Error(`Unsupported card Kind "${kind}". Expected EntityView, SavedQuery, or Artifact.`);
    }
    const allowed = SAFE_CARD_KEYS[kind];
    for (const key of Object.keys(cardRecord)) {
        if (!allowed.has(key)) {
            throw new Error(`Card property "${key}" is not allowed on ${kind} cards (reference-only policy).`);
        }
    }

    if (kind === 'EntityView') {
        const viewId = reqStr(cardRecord.ViewID, 'card.ViewID');
        const entityName = reqStr(cardRecord.EntityName, 'card.EntityName');
        const display = cardRecord.Display === 'kpi' || cardRecord.Display === 'summary' || cardRecord.Display === 'table' ? cardRecord.Display : null;
        if (!display) throw new Error('EntityView card.Display must be kpi, summary, or table.');
        const valueField = optStr(cardRecord.ValueField);
        return { Kind: 'EntityView', ViewID: viewId, EntityName: entityName, Display: display, ...(valueField ? { ValueField: valueField } : {}) };
    }

    if (kind === 'SavedQuery') {
        const queryId = reqStr(cardRecord.QueryID, 'card.QueryID');
        const display = cardRecord.Display === 'kpi' || cardRecord.Display === 'summary' || cardRecord.Display === 'table' ? cardRecord.Display : null;
        if (!display) throw new Error('SavedQuery card.Display must be kpi, summary, or table.');
        let params: Record<string, string | number | boolean> | undefined;
        if (cardRecord.Parameters !== undefined) {
            if (!isObjectRecord(cardRecord.Parameters)) throw new Error('SavedQuery card.Parameters must be a flat literal record.');
            params = {};
            for (const [k, v] of Object.entries(cardRecord.Parameters)) {
                if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
                    throw new Error(`SavedQuery card.Parameters.${k} must be a string, number, or boolean literal.`);
                }
                params[k] = v;
            }
        }
        const valueField = optStr(cardRecord.ValueField);
        return {
            Kind: 'SavedQuery',
            QueryID: queryId,
            Display: display,
            ...(params ? { Parameters: params } : {}),
            ...(valueField ? { ValueField: valueField } : {}),
        };
    }

    const artifactId = reqStr(cardRecord.ArtifactID, 'card.ArtifactID');
    const display = cardRecord.Display === 'link' || cardRecord.Display === 'preview' ? cardRecord.Display : null;
    if (!display) throw new Error('Artifact card.Display must be link or preview.');
    if (context?.artifactId && UUIDsEqual(artifactId, context.artifactId)) {
        throw new Error(`Cannot embed artifact '${artifactId}' inside itself.`);
    }
    const versionId = optStr(cardRecord.VersionID);
    if (context?.provider && context?.contextUser) {
        const access = await ValidateEmbeddedArtifactAccess({
            targetArtifactId: artifactId,
            targetVersionId: versionId,
            context,
        });
        if (!access.Ok) {
            throw new Error(access.ErrorMessage ?? `Embedded artifact "${artifactId}" is not accessible.`);
        }
    }
    return { Kind: 'Artifact', ArtifactID: artifactId, Display: display, ...(versionId ? { VersionID: versionId } : {}) };
}

/**
 * Shared card-validation choke point for any incoming `DiagramOperation` list (node/annotation
 * CRUD, atomic batches, and accepted review suggestions) (§2.7, §4.2).
 */
export async function ValidateDiagramOperationCards(
    operations: readonly DiagramOperation[],
    context?: ArtifactToolExecutionContext,
): Promise<DiagramOperation[]> {
    const validated: DiagramOperation[] = [];
    for (const op of operations) {
        switch (op.Type) {
            case 'add_node': {
                if (op.Node.Card !== undefined) {
                    const card = await ValidateDiagramCardInput(op.Node.Card, context);
                    validated.push({ ...op, Node: { ...op.Node, Card: card } });
                } else {
                    validated.push(op);
                }
                break;
            }
            case 'update_node': {
                if (op.Changes?.Card !== undefined) {
                    const card = await ValidateDiagramCardInput(op.Changes.Card, context);
                    validated.push({ ...op, Changes: { ...op.Changes, Card: card } });
                } else {
                    validated.push(op);
                }
                break;
            }
            case 'add_annotation': {
                if (op.Annotation.Card !== undefined) {
                    const card = await ValidateDiagramCardInput(op.Annotation.Card, context);
                    validated.push({ ...op, Annotation: { ...op.Annotation, Card: card } });
                } else {
                    validated.push(op);
                }
                break;
            }
            case 'update_annotation': {
                if (op.Changes?.Card !== undefined) {
                    const card = await ValidateDiagramCardInput(op.Changes.Card, context);
                    validated.push({ ...op, Changes: { ...op.Changes, Card: card } });
                } else {
                    validated.push(op);
                }
                break;
            }
            case 'upsert_card': {
                const card = await ValidateDiagramCardInput(op.Card, context);
                validated.push({ ...op, Card: card });
                break;
            }
            default:
                validated.push(op);
                break;
        }
    }
    return validated;
}

/**
 * Shared card-validation choke point for imported `DiagramDocument` payloads (§2.7, §4.2).
 */
export async function ValidateDiagramDocumentCards(
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext,
): Promise<DiagramDocument> {
    const validatedNodes = await Promise.all(
        doc.Nodes.map(async (node) =>
            node.Card !== undefined
                ? { ...node, Card: await ValidateDiagramCardInput(node.Card, context) }
                : node,
        ),
    );
    const validatedAnnotations = doc.Annotations
        ? await Promise.all(
              doc.Annotations.map(async (ann) =>
                  ann.Card !== undefined
                      ? { ...ann, Card: await ValidateDiagramCardInput(ann.Card, context) }
                      : ann,
              ),
          )
        : undefined;
    return {
        ...doc,
        Nodes: validatedNodes,
        ...(validatedAnnotations ? { Annotations: validatedAnnotations } : {}),
    };
}

/**
 * Resolves a governed `DiagramThemeBinding` from appearance, preset, and optional
 * `MJ: Brand Kit` / `MJ: Brand Kit Version` identifiers (§4.2, §4.3, §5.1).
 * Refuses when a `BrandKitID` or `BrandKitVersionID` is supplied without an authenticated
 * provider/user context or when the kit/version cannot be resolved for the context user.
 */
export async function ResolveGovernedBrandKitTheme(params: {
    Appearance: 'system' | 'light' | 'dark';
    BrandKitID?: string;
    BrandKitVersionID?: string;
    PresetID?: string;
    Context?: ArtifactToolExecutionContext;
}): Promise<DiagramThemeBinding> {
    const {
        Appearance: appearance,
        BrandKitID: brandKitId,
        BrandKitVersionID: brandKitVersionId,
        PresetID: presetId,
        Context: context,
    } = params;

    const binding: DiagramThemeBinding = {
        Appearance: appearance,
        ...(brandKitId ? { BrandKitID: brandKitId } : {}),
        ...(brandKitVersionId ? { BrandKitVersionID: brandKitVersionId } : {}),
        ...(presetId ? { PresetID: presetId } : {}),
    };

    if (brandKitId || brandKitVersionId) {
        if (!context?.provider || !context?.contextUser) {
            throw new Error('An authenticated session and metadata provider are required to resolve a Brand Kit.');
        }
        await BrandKitEngine.Instance.Config(false, context.contextUser, context.provider);
        const resolved = await BrandKitEngine.Instance.ResolveBrandKit({
            brandKitId,
            brandKitVersionId,
        });
        if (!resolved) {
            throw new Error(
                `Brand Kit "${brandKitId ?? brandKitVersionId}" was not found, is unpublished, or is not accessible.`,
            );
        }
        if (resolved.BrandKit.Status && resolved.BrandKit.Status !== 'Active') {
            throw new Error(
                `Brand Kit "${resolved.BrandKit.Name || resolved.BrandKit.ID}" is not active (status: ${resolved.BrandKit.Status}).`,
            );
        }
        const derived = DeriveThemeFromBrandKit(resolved, {
            ColorMode: appearance === 'dark' ? 'dark' : appearance === 'light' ? 'light' : 'auto',
        });
        binding.BrandKitID = resolved.BrandKit.ID;
        const resolvedVersionId = resolved.BrandKitVersion?.ID ?? brandKitVersionId;
        if (resolvedVersionId) {
            binding.BrandKitVersionID = resolvedVersionId;
        }
        binding.Tokens = {
            Background: derived.BackgroundColor,
            Surface: derived.SurfaceColor,
            SurfaceCard: derived.SurfaceColor,
            TextPrimary: derived.TextColor,
            TextSecondary: derived.MutedTextColor,
            Accent: derived.PrimaryColor,
            EdgeStroke: derived.AccentColor,
        };
    }

    return binding;
}

async function resolveBrandKitTheme(
    input: ArtifactToolArgs,
    context?: ArtifactToolExecutionContext
): Promise<DiagramThemeBinding> {
    const appearance =
        input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'system'
            ? input.appearance
            : 'system';
    return ResolveGovernedBrandKitTheme({
        Appearance: appearance,
        BrandKitID: optStr(input.brandKitId),
        BrandKitVersionID: optStr(input.brandKitVersionId),
        PresetID: optStr(input.presetId),
        Context: context,
    });
}

function parseJsonObject<T>(val: ArtifactToolArgs): T {
    return JSON.parse(JSON.stringify(val)) as T;
}

/** Converts a single native Diagram tool call into a typed L0 `DiagramOperation`. */
export async function BuildDiagramOperationFromToolInput(
    toolName: string,
    input: ArtifactToolArgs,
    context?: ArtifactToolExecutionContext
): Promise<DiagramOperation> {
    switch (toolName) {
        case 'add_node': {
            if (!isObjectRecord(input.node)) throw new Error('add_node requires a node object.');
            const tempId = optStr(input.tempId);
            const rawNode = parseJsonObject<DiagramNewNode>(input.node);
            if (input.node.Card !== undefined) {
                rawNode.Card = await ValidateDiagramCardInput(input.node.Card, context);
            }
            return { Type: 'add_node', ...(tempId ? { TempID: tempId } : {}), Node: rawNode };
        }
        case 'update_node': {
            const id = reqStr(input.id, 'id');
            const changes = isObjectRecord(input.changes) ? parseJsonObject<Partial<Omit<DiagramNewNode, 'ID'>>>(input.changes) : undefined;
            if (isObjectRecord(input.changes) && input.changes.Card !== undefined && changes) {
                changes.Card = await ValidateDiagramCardInput(input.changes.Card, context);
            }
            const clear = strArray(input.clear) as Array<keyof Omit<DiagramNewNode, 'ID'>> | undefined;
            return { Type: 'update_node', NodeID: id, ...(changes ? { Changes: changes } : {}), ...(clear ? { Clear: clear } : {}) };
        }
        case 'delete_node':
            return { Type: 'delete_node', NodeID: reqStr(input.id, 'id'), CascadeEdges: input.cascadeEdges === true };
        case 'add_edge': {
            if (!isObjectRecord(input.edge)) throw new Error('add_edge requires an edge object.');
            const tempId = optStr(input.tempId);
            return { Type: 'add_edge', ...(tempId ? { TempID: tempId } : {}), Edge: parseJsonObject<DiagramNewEdge>(input.edge) };
        }
        case 'update_edge': {
            const id = reqStr(input.id, 'id');
            const changes = isObjectRecord(input.changes) ? parseJsonObject<Partial<Omit<DiagramNewEdge, 'ID'>>>(input.changes) : undefined;
            const clear = strArray(input.clear) as Array<keyof Omit<DiagramNewEdge, 'ID'>> | undefined;
            return { Type: 'update_edge', EdgeID: id, ...(changes ? { Changes: changes } : {}), ...(clear ? { Clear: clear } : {}) };
        }
        case 'delete_edge':
            return { Type: 'delete_edge', EdgeID: reqStr(input.id, 'id') };
        case 'add_group': {
            if (!isObjectRecord(input.group)) throw new Error('add_group requires a group object.');
            const tempId = optStr(input.tempId);
            const memberIds = strArray(input.memberIds);
            return {
                Type: 'add_group',
                ...(tempId ? { TempID: tempId } : {}),
                Group: parseJsonObject<DiagramNewGroup>(input.group),
                ...(memberIds ? { MemberIDs: memberIds } : {}),
            };
        }
        case 'update_group': {
            const id = reqStr(input.id, 'id');
            const changes = isObjectRecord(input.changes) ? parseJsonObject<Partial<Omit<DiagramNewGroup, 'ID'>>>(input.changes) : undefined;
            const clear = strArray(input.clear) as Array<keyof Omit<DiagramNewGroup, 'ID'>> | undefined;
            return { Type: 'update_group', GroupID: id, ...(changes ? { Changes: changes } : {}), ...(clear ? { Clear: clear } : {}) };
        }
        case 'delete_group':
            return {
                Type: 'delete_group',
                GroupID: reqStr(input.id, 'id'),
                Mode: input.mode === 'delete-members' ? 'delete-members' : 'ungroup',
            };
        case 'add_annotation': {
            if (!isObjectRecord(input.annotation)) throw new Error('add_annotation requires an annotation object.');
            const tempId = optStr(input.tempId);
            const rawAnnotation = parseJsonObject<DiagramNewAnnotation>(input.annotation);
            if (input.annotation.Card !== undefined) {
                rawAnnotation.Card = await ValidateDiagramCardInput(input.annotation.Card, context);
            }
            return {
                Type: 'add_annotation',
                ...(tempId ? { TempID: tempId } : {}),
                Annotation: rawAnnotation,
            };
        }
        case 'update_annotation': {
            const id = reqStr(input.id, 'id');
            const changes = isObjectRecord(input.changes) ? parseJsonObject<Partial<Omit<DiagramNewAnnotation, 'ID'>>>(input.changes) : undefined;
            if (isObjectRecord(input.changes) && input.changes.Card !== undefined && changes) {
                changes.Card = await ValidateDiagramCardInput(input.changes.Card, context);
            }
            const clear = strArray(input.clear) as Array<keyof Omit<DiagramNewAnnotation, 'ID'>> | undefined;
            return {
                Type: 'update_annotation',
                AnnotationID: id,
                ...(changes ? { Changes: changes } : {}),
                ...(clear ? { Clear: clear } : {}),
            };
        }
        case 'delete_annotation':
            return { Type: 'delete_annotation', AnnotationID: reqStr(input.id, 'id') };
        case 'upsert_card': {
            const nodeId = optStr(input.nodeId);
            const annotationId = optStr(input.annotationId);
            if (!nodeId && !annotationId) throw new Error('upsert_card requires nodeId or annotationId.');
            const card = await ValidateDiagramCardInput(input.card, context);
            return { Type: 'upsert_card', ...(nodeId ? { NodeID: nodeId } : {}), ...(annotationId ? { AnnotationID: annotationId } : {}), Card: card };
        }
        case 'remove_card': {
            const nodeId = optStr(input.nodeId);
            const annotationId = optStr(input.annotationId);
            if (!nodeId && !annotationId) throw new Error('remove_card requires nodeId or annotationId.');
            return { Type: 'remove_card', ...(nodeId ? { NodeID: nodeId } : {}), ...(annotationId ? { AnnotationID: annotationId } : {}) };
        }
        case 'add_page': {
            if (!isObjectRecord(input.page)) throw new Error('add_page requires a page object.');
            const tempId = optStr(input.tempId);
            const defaultLayerTempId = optStr(input.defaultLayerTempId);
            return {
                Type: 'add_page',
                ...(tempId ? { TempID: tempId } : {}),
                Page: parseJsonObject<DiagramNewPage>(input.page),
                ...(defaultLayerTempId ? { DefaultLayerTempID: defaultLayerTempId } : {}),
            };
        }
        case 'update_page': {
            const id = reqStr(input.id, 'id');
            const changes = isObjectRecord(input.changes) ? parseJsonObject<Partial<Omit<DiagramNewPage, 'ID'>>>(input.changes) : undefined;
            const clear = strArray(input.clear) as Array<keyof Omit<DiagramNewPage, 'ID'>> | undefined;
            return { Type: 'update_page', PageID: id, ...(changes ? { Changes: changes } : {}), ...(clear ? { Clear: clear } : {}) };
        }
        case 'delete_page': {
            const moveToPageId = optStr(input.moveToPageId);
            const moveToLayerId = optStr(input.moveToLayerId);
            return {
                Type: 'delete_page',
                PageID: reqStr(input.id, 'id'),
                ...(moveToPageId ? { MoveToPageID: moveToPageId } : {}),
                ...(moveToLayerId ? { MoveToLayerID: moveToLayerId } : {}),
            };
        }
        case 'upsert_layer': {
            if (!isObjectRecord(input.layer)) throw new Error('upsert_layer requires a layer object.');
            const tempId = optStr(input.tempId);
            return {
                Type: 'upsert_layer',
                ...(tempId ? { TempID: tempId } : {}),
                Layer: parseJsonObject<DiagramNewLayer>(input.layer),
            };
        }
        case 'delete_layer': {
            const moveToLayerId = optStr(input.moveToLayerId);
            return {
                Type: 'delete_layer',
                LayerID: reqStr(input.id, 'id'),
                ...(moveToLayerId ? { MoveToLayerID: moveToLayerId } : {}),
            };
        }
        case 'auto_layout': {
            const pageId = optStr(input.pageId);
            const layerId = optStr(input.layerId);
            const dir = input.direction === 'LR' ? 'LR' : input.direction === 'TB' ? 'TB' : undefined;
            return {
                Type: 'auto_layout',
                ...(pageId ? { PageID: pageId } : {}),
                ...(layerId ? { LayerID: layerId } : {}),
                ...(dir ? { Direction: dir } : {}),
            };
        }
        case 'align_nodes': {
            const nodeIds = strArray(input.nodeIds);
            if (!nodeIds || nodeIds.length < 2) throw new Error('align_nodes requires at least 2 nodeIds.');
            const alignment = reqStr(input.alignment, 'alignment') as DiagramAlignment;
            return { Type: 'align_nodes', NodeIDs: nodeIds, Alignment: alignment };
        }
        case 'distribute_nodes': {
            const nodeIds = strArray(input.nodeIds);
            if (!nodeIds || nodeIds.length < 3) throw new Error('distribute_nodes requires at least 3 nodeIds.');
            const axis = reqStr(input.axis, 'axis') as DiagramDistributionAxis;
            return { Type: 'distribute_nodes', NodeIDs: nodeIds, Axis: axis };
        }
        case 'apply_brand_kit': {
            const theme = await resolveBrandKitTheme(input, context);
            return { Type: 'apply_brand_kit', Theme: theme };
        }
        default:
            throw new Error(`Unsupported diagram edit tool "${toolName}".`);
    }
}

/** Executes a single native Diagram mutation tool atomically with revision and lock enforcement. */
export async function ExecuteDiagramEditTool(
    toolName: string,
    input: ArtifactToolArgs,
    doc: DiagramDocument,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    const currentHash = ComputeDiagramRevision(doc);
    const expectedRevisionHash = optStr(input.expectedRevisionHash);
    if (!expectedRevisionHash) {
        return {
            success: false,
            data: { revisionHash: currentHash, code: 'missing-revision' },
            errorMessage: `Tool "${toolName}" requires expectedRevisionHash.`,
        };
    }

    try {
        const op = await BuildDiagramOperationFromToolInput(toolName, input, context);
        const outcome = ApplyDiagramOperations(doc, [op], {
            ExpectedRevision: expectedRevisionHash,
            CanEdit: context?.isEditor ?? true,
        });
        if (outcome.Success === false) {
            return {
                success: false,
                data: {
                    code: outcome.Code,
                    failedIndex: outcome.FailedIndex,
                    revisionHash: outcome.Revision,
                    ...(outcome.ChangedIDs ? { changedIds: outcome.ChangedIDs } : {}),
                },
                errorMessage: outcome.Message,
            };
        }

        return {
            success: true,
            data: {
                updatedContent: SerializeDiagramJson(outcome.Document, false),
                revisionHash: outcome.Revision,
                changedIds: outcome.ChangedIDs,
                removedIds: outcome.RemovedIDs,
                warnings: outcome.Warnings,
                ...(Object.keys(outcome.AllocatedIDs).length > 0 ? { allocatedIds: outcome.AllocatedIDs } : {}),
            },
        };
    } catch (error) {
        return {
            success: false,
            data: { revisionHash: currentHash },
            errorMessage: error instanceof Error ? error.message : `Diagram edit tool "${toolName}" failed.`,
        };
    }
}
