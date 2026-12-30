/**
 * Pure L0 v2 schema validation, legacy v1->v2 upgrade, strict live-binding policy
 * checks, ERD Mermaid (`erDiagram`), and Draw.io (`mxfile`) detached export helpers.
 */
import { CanonicalDiagramKey, CloneDiagramValue, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { DeriveErdCardinality, ResolveVisibleErdFields } from './erd-layout.js';
import { ParseBindingKey } from './live-reconciliation.js';
import { BuildDiagramScene, RESTRICTED_CARD_PLACEHOLDER_LABEL } from './scene.js';
import { ResolveDiagramExportTheme } from './theme.js';
import type {
    BindingFilterClause,
    BindingFilterOperator,
    BindingOrderClause,
    CardTemplateSpec,
    DynamicDataGroupBinding,
    ErdEntityBinding,
    ErdForeignKey,
    InitialViewport,
    LayoutMode,
    LiveEntityRecordBinding,
    RefreshMode,
} from './erd-live-types.js';
import {
    DIAGRAM_SCHEMA_VERSION,
    type DiagramAnnotation,
    type DiagramCard,
    type DiagramDocument,
    type DiagramDocumentPreset,
    type DiagramValidationIssue,
} from './types.js';

/** Minimum allowed interval refresh period in seconds to prevent runaway polling. */
export const MIN_LIVE_REFRESH_INTERVAL_SECONDS = 15; // prevents client/server polling storms
/** Maximum allowed interval refresh period in seconds (24 hours). */
export const MAX_LIVE_REFRESH_INTERVAL_SECONDS = 86_400; // upper bound for active live session refresh
/** Maximum allowed filter clauses in a single RunView dynamic binding. */
export const MAX_BINDING_FILTER_CLAUSES = 16; // bounds filter complexity and SQL compilation work
/** Maximum allowed query parameters in a single Query dynamic binding. */
export const MAX_BINDING_QUERY_PARAMETERS = 32; // bounds query parameter payload size
/** Maximum allowed KPI slots rendered on one live entity card. */
export const MAX_CARD_KPI_FIELDS = 6; // keeps fixed card slot layout deterministic and legible

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_FILTER_OPERATORS: ReadonlySet<string> = new Set<BindingFilterOperator>(['eq', 'ne', 'lt', 'gt']);
const VALID_LAYOUT_MODES: ReadonlySet<string> = new Set<LayoutMode>(['org-tree', 'account-map', 'deal-tree', 'radial', 'grid']);
const VALID_PRESETS: ReadonlySet<string> = new Set<DiagramDocumentPreset>(['workflow', 'lifecycle', 'sequence', 'dataflow', 'erd']);
const SAFE_FIELD_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_ ]{0,127}$/;
const UNSAFE_EXPRESSION_RE = /(?:;|--|\/\*|\*\/|\b(?:select|insert|update|delete|drop|exec|execute|union|xp_)\b|<script|javascript:)/i;

/**
 * Upgrades a legacy v1 (or unversioned) `DiagramDocument` to canonical v2 on a private
 * clone, synthesizing collision-free default Page and Layer entries without mutating input.
 * Throws immediately if `SchemaVersion > DIAGRAM_SCHEMA_VERSION`.
 */
export function UpgradeLegacyDiagramDocument(doc: DiagramDocument): DiagramDocument {
    if (doc.SchemaVersion !== undefined) {
        if (!Number.isInteger(doc.SchemaVersion) || doc.SchemaVersion < 1) {
            throw new Error(`Invalid diagram SchemaVersion "${String(doc.SchemaVersion)}".`);
        }
        if (doc.SchemaVersion > DIAGRAM_SCHEMA_VERSION) {
            throw new Error(
                `Unsupported future diagram SchemaVersion ${doc.SchemaVersion}; this client supports up to v${DIAGRAM_SCHEMA_VERSION}.`,
            );
        }
    }

    const upgraded = CloneDiagramValue(doc);
    upgraded.SchemaVersion = DIAGRAM_SCHEMA_VERSION;

    const existingPageIds = new DiagramIdSet((upgraded.Pages ?? []).map((p) => p.ID));
    const existingLayerIds = new DiagramIdSet((upgraded.Layers ?? []).map((l) => l.ID));
    if (!upgraded.Pages || upgraded.Pages.length === 0) {
        const defaultPageId = allocateCollisionFreeId('page_default', existingPageIds);
        upgraded.Pages = [{ ID: defaultPageId, Name: 'Page 1', Order: 0 }];
    }
    const primaryPageId = upgraded.Pages[0]!.ID;
    if (!upgraded.Layers || upgraded.Layers.length === 0) {
        const defaultLayerId = allocateCollisionFreeId('layer_default', existingLayerIds);
        upgraded.Layers = [{ ID: defaultLayerId, PageID: primaryPageId, Name: 'Default', Order: 0, Visible: true, Locked: false }];
    }
    return upgraded;
}

/**
 * Validates v2 extensions on a `DiagramDocument`: Pages, Layers, Placements,
 * InitialViewport, Annotations/Anchors, ErdBindings, LiveEntityRecord/DynamicDataGroup
 * bindings, and forbidden prototype keys.
 */
export function ValidateDiagramV2Extensions(doc: DiagramDocument): DiagramValidationIssue[] {
    const issues: DiagramValidationIssue[] = [];

    if (doc.SchemaVersion !== undefined) {
        if (!Number.isInteger(doc.SchemaVersion) || doc.SchemaVersion < 1) {
            issues.push({
                Code: 'invalid-schema-version',
                Severity: 'error',
                Message: `Invalid diagram schema version "${String(doc.SchemaVersion)}".`,
            });
        } else if (doc.SchemaVersion > DIAGRAM_SCHEMA_VERSION) {
            issues.push({
                Code: 'future-schema-version',
                Severity: 'error',
                Message: `Future diagram schema version ${doc.SchemaVersion} is unsupported (max v${DIAGRAM_SCHEMA_VERSION}).`,
            });
        }
    }

    if (doc.Preset !== undefined && !VALID_PRESETS.has(doc.Preset)) {
        issues.push({
            Code: 'invalid-binding',
            Severity: 'error',
            Message: `Unsupported diagram Preset "${String(doc.Preset)}".`,
        });
    }

    const pageIds = validatePagesAndLayers(doc, issues);
    validateInitialViewport(doc.InitialViewport, pageIds, issues);
    validateNodeExtensions(doc, pageIds, issues);
    validateEdgeExtensions(doc, pageIds, issues);
    validateGroupExtensions(doc, pageIds, issues);
    validateAnnotations(doc, pageIds, issues);
    checkForbiddenKeys(doc, issues);
    return issues;
}

/**
 * Validates a `LiveEntityRecordBinding` or `DynamicDataGroupBinding` strictly,
 * rejecting raw SQL, unsafe identifiers, invalid UUIDs, out-of-range refresh intervals,
 * and disallowed parameter values.
 */
export function ValidateLiveDiagramBinding(
    binding: LiveEntityRecordBinding | DynamicDataGroupBinding,
    elementId: string,
): DiagramValidationIssue[] {
    const issues: DiagramValidationIssue[] = [];
    validateRefreshMode(binding.RefreshMode, elementId, issues);
    validateCardTemplateSpec(binding.TemplateSpec, elementId, issues);

    if (binding.Kind === 'LiveEntityRecord') {
        if (!isSafeEntityName(binding.EntityName)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid EntityName "${binding.EntityName}".` });
        }
        try {
            const parsed = ParseBindingKey(`${binding.EntityName}::${binding.RecordID}`);
            if (!parsed) {
                issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid RecordID "${binding.RecordID}".` });
            }
        } catch {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid RecordID "${binding.RecordID}".` });
        }
        return issues;
    }

    if (!VALID_LAYOUT_MODES.has(binding.LayoutMode)) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid LayoutMode "${String(binding.LayoutMode)}".` });
    }
    validateBindingSource(binding.Source, elementId, issues);
    validateRelationRule(binding.RelationRule, elementId, issues);
    return issues;
}

/**
 * Exports an ERD preset `DiagramDocument` to valid Mermaid `erDiagram` syntax with
 * authorized PK/FK attributes and endpoint cardinalities (never emitting denied columns
 * or live record values).
 */
export function ExportErdDiagramToMermaid(doc: DiagramDocument): string {
    const lines: string[] = ['erDiagram'];
    const entityNameByNodeId = new DiagramIdMap<string>();
    const usedIds = new Set<string>();

    for (const node of doc.Nodes) {
        if (!node.ErdBinding || node.BoundRecordHandle) continue;
        const cleanId = allocateMermaidEntityId(node.ErdBinding.EntityName, usedIds);
        entityNameByNodeId.Set(node.ID, cleanId);
        const visibleFields = ResolveVisibleErdFields(node.ErdBinding);
        const fkFieldIds = collectChildFkFieldIds(doc, node.ErdBinding.EntityID);

        lines.push(`    ${cleanId} {`);
        for (const field of visibleFields) {
            const sanitizedType = sanitizeMermaidFieldType(field.Type);
            const sanitizedName = field.Name.replace(/[^A-Za-z0-9_]/g, '_');
            const tags: string[] = [];
            if (field.PrimaryKey) tags.push('PK');
            if (fkFieldIds.Has(field.FieldID)) tags.push('FK');
            const tagSuffix = tags.length > 0 ? ` ${tags.join(',')}` : '';
            lines.push(`        ${sanitizedType} ${sanitizedName}${tagSuffix}`);
        }
        lines.push('    }');
    }

    for (const edge of doc.Edges) {
        if (edge.Hidden) continue;
        const src = entityNameByNodeId.Get(edge.SourceNodeID);
        const tgt = entityNameByNodeId.Get(edge.TargetNodeID);
        if (!src || !tgt) continue;
        const connector = edge.ForeignKey ? formatMermaidErConnector(edge.ForeignKey) : '||--o{';
        const label = (edge.Label ?? edge.ForeignKey?.Name ?? 'relates_to').replace(/"/g, "'");
        lines.push(`    ${src} ${connector} ${tgt} : "${label}"`);
    }

    return lines.join('\n');
}

/**
 * Exports a `DiagramDocument` page to clean Draw.io `mxfile` XML using `BuildDiagramScene`
 * so live data cards are masked to `"Restricted card"` and literal colors are resolved.
 */
export function ExportDiagramToDrawio(
    doc: DiagramDocument,
    options?: { PageID?: string; Appearance?: 'light' | 'dark'; MaskLiveCards?: boolean },
): string {
    const pageId = options?.PageID ?? doc.Pages?.[0]?.ID ?? 'page_default';
    const theme = ResolveDiagramExportTheme(options?.Appearance ?? 'light', doc.Theme?.Tokens);
    const scene = BuildDiagramScene(doc, pageId, theme, {
        MaskLiveCards: options?.MaskLiveCards ?? true,
        AnonymizeIds: true,
    });
    const pageName = escapeXmlAttr(doc.Pages?.find((p) => DiagramIdsEqual(p.ID, pageId))?.Name ?? doc.Title ?? 'Diagram');
    const cells: string[] = [
        '<mxCell id="0"/>',
        '<mxCell id="1" parent="0"/>',
    ];

    for (const grp of scene.Groups) {
        cells.push(
            `<mxCell id="${grp.LocalID}" value="${escapeXmlAttr(grp.Label)}" style="rounded=1;dashed=1;fillColor=${grp.AccentColor}18;strokeColor=${grp.AccentColor};verticalAlign=top;" vertex="1" parent="1"><mxGeometry x="${grp.Position.X}" y="${grp.Position.Y}" width="${grp.Size.Width}" height="${grp.Size.Height}" as="geometry"/></mxCell>`,
        );
    }

    for (const node of scene.Nodes) {
        const lines = [node.Label];
        if (node.ErdFields && node.ErdFields.length > 0) {
            for (const f of node.ErdFields) {
                lines.push(`${f.PrimaryKey ? 'PK ' : ''}${f.Name} : ${f.Type}`);
            }
        }
        const value = escapeXmlAttr(lines.join('\n'));
        cells.push(
            `<mxCell id="${node.LocalID}" value="${value}" style="rounded=1;fillColor=${theme.Surface};strokeColor=${node.AccentColor};fontColor=${theme.TextPrimary};" vertex="1" parent="1"><mxGeometry x="${node.Position.X}" y="${node.Position.Y}" width="${node.Size.Width}" height="${node.Size.Height}" as="geometry"/></mxCell>`,
        );
    }

    for (const edge of scene.Edges) {
        const dashed = edge.LineStyle === 'dashed' || edge.LineStyle === 'dotted' ? 1 : 0;
        cells.push(
            `<mxCell id="${edge.LocalID}" value="${escapeXmlAttr(edge.Label ?? '')}" style="edgeStyle=orthogonalEdgeStyle;rounded=1;dashed=${dashed};strokeColor=${edge.Color};" edge="1" parent="1" source="${edge.SourceLocalID}" target="${edge.TargetLocalID}"><mxGeometry relative="1" as="geometry"/></mxCell>`,
        );
    }

    for (const ann of scene.Annotations) {
        cells.push(
            `<mxCell id="${ann.LocalID}" value="${escapeXmlAttr(ann.Text)}" style="shape=note;fillColor=${theme.NoteFill};strokeColor=${theme.NoteBorder};fontColor=${theme.NoteText};" vertex="1" parent="1"><mxGeometry x="${ann.Position.X}" y="${ann.Position.Y}" width="${ann.Size.Width}" height="${ann.Size.Height}" as="geometry"/></mxCell>`,
        );
    }

    return [
        '<mxfile host="MemberJunction">',
        `  <diagram id="${escapeXmlAttr(pageId)}" name="${pageName}">`,
        '    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1">',
        '      <root>',
        ...cells.map((c) => `        ${c}`),
        '      </root>',
        '    </mxGraphModel>',
        '  </diagram>',
        '</mxfile>',
    ].join('\n');
}

// ---------------------------------------------------------------------------
// Internal validators
// ---------------------------------------------------------------------------

function validatePagesAndLayers(doc: DiagramDocument, issues: DiagramValidationIssue[]): DiagramIdSet {
    const pageIds = new DiagramIdSet();
    for (const page of doc.Pages ?? []) {
        if (!page.ID.trim()) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', Message: 'Page must have a non-empty ID.' });
            continue;
        }
        if (pageIds.Has(page.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: page.ID, Message: `Duplicate page ID "${page.ID}".` });
        }
        pageIds.Add(page.ID);
        if (page.Size && (!isPositiveFinite(page.Size.Width) || !isPositiveFinite(page.Size.Height))) {
            issues.push({ Code: 'invalid-geometry', Severity: 'error', ElementID: page.ID, Message: `Page "${page.ID}" has invalid Size.` });
        }
    }

    const layerIds = new DiagramIdSet();
    for (const layer of doc.Layers ?? []) {
        if (!layer.ID.trim()) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', Message: 'Layer must have a non-empty ID.' });
            continue;
        }
        if (layerIds.Has(layer.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: layer.ID, Message: `Duplicate layer ID "${layer.ID}".` });
        }
        layerIds.Add(layer.ID);
        if (pageIds.Size > 0 && !pageIds.Has(layer.PageID)) {
            issues.push({
                Code: 'invalid-placement',
                Severity: 'error',
                ElementID: layer.ID,
                Message: `Layer "${layer.ID}" references missing PageID "${layer.PageID}".`,
            });
        }
    }
    return pageIds;
}

function validateInitialViewport(
    viewport: InitialViewport | undefined,
    pageIds: DiagramIdSet,
    issues: DiagramValidationIssue[],
): void {
    if (!viewport) return;
    if (
        !Number.isFinite(viewport.Center.X) ||
        !Number.isFinite(viewport.Center.Y) ||
        !isPositiveFinite(viewport.Zoom)
    ) {
        issues.push({ Code: 'invalid-viewport', Severity: 'error', Message: 'InitialViewport must have finite Center and positive Zoom.' });
    }
    if (pageIds.Size > 0 && !pageIds.Has(viewport.PageID)) {
        issues.push({
            Code: 'invalid-viewport',
            Severity: 'error',
            Message: `InitialViewport references missing PageID "${viewport.PageID}".`,
        });
    }
}

function validateNodeExtensions(doc: DiagramDocument, pageIds: DiagramIdSet, issues: DiagramValidationIssue[]): void {
    const seenErdEntitiesPerPage = new Set<string>();
    for (const node of doc.Nodes) {
        if (node.PageID && pageIds.Size > 0 && !pageIds.Has(node.PageID)) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', ElementID: node.ID, Message: `Node "${node.ID}" references missing PageID "${node.PageID}".` });
        }
        if (node.ErdBinding) {
            validateErdBinding(node.ErdBinding, node.ID, issues);
            const pageKey = `${CanonicalDiagramKey(node.PageID ?? 'page_default')}::${CanonicalDiagramKey(node.ErdBinding.EntityID)}`;
            if (seenErdEntitiesPerPage.has(pageKey)) {
                issues.push({
                    Code: 'duplicate-id',
                    Severity: 'error',
                    ElementID: node.ID,
                    Message: `Duplicate ERD EntityID "${node.ErdBinding.EntityID}" on page "${node.PageID ?? 'page_default'}".`,
                });
            }
            seenErdEntitiesPerPage.add(pageKey);
        }
        if (node.Card) {
            validateDiagramCard(node.Card, node.ID, issues);
        }
        if (node.BoundRecordHandle) {
            const parsed = ParseBindingKey(node.BoundRecordHandle.BindingKey);
            if (!parsed) {
                issues.push({
                    Code: 'invalid-binding',
                    Severity: 'error',
                    ElementID: node.ID,
                    Message: `BoundRecordHandle on node "${node.ID}" has invalid BindingKey "${node.BoundRecordHandle.BindingKey}".`,
                });
            }
        }
    }
}

function validateEdgeExtensions(doc: DiagramDocument, pageIds: DiagramIdSet, issues: DiagramValidationIssue[]): void {
    for (const edge of doc.Edges) {
        if (edge.PageID && pageIds.Size > 0 && !pageIds.Has(edge.PageID)) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', ElementID: edge.ID, Message: `Edge "${edge.ID}" references missing PageID "${edge.PageID}".` });
        }
        if (edge.Origin === 'schema' && (!edge.ForeignKey || edge.ForeignKey.Pairs.length === 0)) {
            issues.push({
                Code: 'invalid-binding',
                Severity: 'error',
                ElementID: edge.ID,
                Message: `Schema-origin edge "${edge.ID}" must include a valid ForeignKey descriptor with at least one field pair.`,
            });
        }
    }
}

function validateGroupExtensions(doc: DiagramDocument, pageIds: DiagramIdSet, issues: DiagramValidationIssue[]): void {
    for (const group of doc.Groups) {
        if (group.PageID && pageIds.Size > 0 && !pageIds.Has(group.PageID)) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', ElementID: group.ID, Message: `Group "${group.ID}" references missing PageID "${group.PageID}".` });
        }
        if (group.Binding) {
            issues.push(...ValidateLiveDiagramBinding(group.Binding, group.ID));
        }
    }
}

function validateAnnotations(doc: DiagramDocument, pageIds: DiagramIdSet, issues: DiagramValidationIssue[]): void {
    const annIds = new DiagramIdSet();
    for (const ann of doc.Annotations ?? []) {
        if (annIds.Has(ann.ID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: ann.ID, Message: `Duplicate annotation ID "${ann.ID}".` });
        }
        annIds.Add(ann.ID);
        if (pageIds.Size > 0 && !pageIds.Has(ann.PageID)) {
            issues.push({ Code: 'invalid-placement', Severity: 'error', ElementID: ann.ID, Message: `Annotation "${ann.ID}" references missing PageID "${ann.PageID}".` });
        }
        if (!Number.isFinite(ann.Position.X) || !Number.isFinite(ann.Position.Y) || !isPositiveFinite(ann.Size.Width) || !isPositiveFinite(ann.Size.Height)) {
            issues.push({ Code: 'invalid-geometry', Severity: 'error', ElementID: ann.ID, Message: `Annotation "${ann.ID}" has invalid geometry.` });
        }
        if (ann.Anchor?.Kind === 'bound-record' && !ParseBindingKey(ann.Anchor.BindingKey)) {
            issues.push({ Code: 'dangling-anchor', Severity: 'error', ElementID: ann.ID, Message: `Annotation "${ann.ID}" has invalid BoundRecordAnchor key.` });
        }
        if (ann.Card) {
            validateDiagramCard(ann.Card, ann.ID, issues);
        }
    }
}

function validateErdBinding(binding: ErdEntityBinding, nodeId: string, issues: DiagramValidationIssue[]): void {
    if (!binding.EntityID.trim() || !binding.EntityName.trim() || !binding.SchemaName.trim()) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: nodeId, Message: `ErdBinding on "${nodeId}" requires EntityID, EntityName, and SchemaName.` });
    }
    const fieldNames = new Set(binding.Fields.map((f) => f.Name.trim().toLowerCase()));
    const fieldIds = new DiagramIdSet();
    for (const f of binding.Fields) {
        if (!f.FieldID.trim() || !f.Name.trim()) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: nodeId, Message: `ErdBinding on "${nodeId}" contains an invalid field descriptor.` });
        }
        if (fieldIds.Has(f.FieldID)) {
            issues.push({ Code: 'duplicate-id', Severity: 'error', ElementID: nodeId, Message: `Duplicate FieldID "${f.FieldID}" in ErdBinding on "${nodeId}".` });
        }
        fieldIds.Add(f.FieldID);
    }
    for (const visibleName of binding.VisibleFieldNames) {
        if (!fieldNames.has(visibleName.trim().toLowerCase())) {
            issues.push({
                Code: 'invalid-binding',
                Severity: 'error',
                ElementID: nodeId,
                Message: `VisibleFieldNames entry "${visibleName}" on "${nodeId}" does not match any authorized field in Fields.`,
            });
        }
    }
}

function validateDiagramCard(card: DiagramCard, elementId: string, issues: DiagramValidationIssue[]): void {
    if (card.Kind === 'LiveEntityRecord') {
        issues.push(...ValidateLiveDiagramBinding(card, elementId));
        return;
    }
    if (card.Kind === 'EntityView' && (!card.ViewID.trim() || !isSafeEntityName(card.EntityName))) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid EntityView card on "${elementId}".` });
    }
    if (card.Kind === 'SavedQuery' && !card.QueryID.trim()) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid SavedQuery card on "${elementId}".` });
    }
    if (card.Kind === 'Artifact' && !card.ArtifactID.trim()) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid Artifact card on "${elementId}".` });
    }
}

function validateBindingSource(source: DynamicDataGroupBinding['Source'], elementId: string, issues: DiagramValidationIssue[]): void {
    if (source.Kind === 'RunView') {
        if (!isSafeEntityName(source.EntityName)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid RunView EntityName "${source.EntityName}".` });
        }
        if (source.ExtraFilter && source.ExtraFilter.length > MAX_BINDING_FILTER_CLAUSES) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `RunView ExtraFilter exceeds max ${MAX_BINDING_FILTER_CLAUSES} clauses.` });
        }
        for (const clause of source.ExtraFilter ?? []) {
            validateFilterClause(clause, elementId, issues);
        }
        for (const order of source.OrderBy ?? []) {
            validateOrderClause(order, elementId, issues);
        }
        return;
    }

    if (!source || source.Kind !== 'Query') {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: 'Unsupported binding Source.Kind.' });
        return;
    }
    if (typeof source.QueryID !== 'string' || !source.QueryID.trim()) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: 'Query binding requires a non-empty QueryID.' });
    }
    const entries = Object.entries(source.Parameters ?? {});
    if (entries.length > MAX_BINDING_QUERY_PARAMETERS) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Query Parameters exceed max ${MAX_BINDING_QUERY_PARAMETERS} entries.` });
    }
    for (const [k, v] of entries) {
        if (!SAFE_FIELD_IDENTIFIER_RE.test(k) || !isSafeParameterValue(v)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Unsafe query parameter "${k}".` });
        }
    }
}

function validateRelationRule(rule: DynamicDataGroupBinding['RelationRule'], elementId: string, issues: DiagramValidationIssue[]): void {
    if (!SAFE_FIELD_IDENTIFIER_RE.test(rule.Field)) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid relation Field "${rule.Field}".` });
    }
    if (rule.Kind === 'CrossEntityForeignKey') {
        if (!isSafeEntityName(rule.ParentEntityName)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid ParentEntityName "${rule.ParentEntityName}".` });
        }
        validateCardTemplateSpec(rule.ParentTemplate, elementId, issues);
    }
}

function validateRefreshMode(mode: RefreshMode, elementId: string, issues: DiagramValidationIssue[]): void {
    if (mode.Kind === 'manual' || mode.Kind === 'on-open') return;
    if (
        mode.Kind === 'interval' &&
        Number.isFinite(mode.Seconds) &&
        mode.Seconds >= MIN_LIVE_REFRESH_INTERVAL_SECONDS &&
        mode.Seconds <= MAX_LIVE_REFRESH_INTERVAL_SECONDS
    ) {
        return;
    }
    issues.push({
        Code: 'invalid-binding',
        Severity: 'error',
        ElementID: elementId,
        Message: `RefreshMode interval must be between ${MIN_LIVE_REFRESH_INTERVAL_SECONDS}s and ${MAX_LIVE_REFRESH_INTERVAL_SECONDS}s.`,
    });
}

function validateCardTemplateSpec(spec: CardTemplateSpec, elementId: string, issues: DiagramValidationIssue[]): void {
    const requiredSlots = [spec.TitleField, spec.SubtitleField, spec.AvatarField, spec.StatusField];
    if (!SAFE_FIELD_IDENTIFIER_RE.test(spec.TitleField)) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid TemplateSpec.TitleField "${spec.TitleField}".` });
    }
    for (const slot of requiredSlots.slice(1)) {
        if (slot !== undefined && !SAFE_FIELD_IDENTIFIER_RE.test(slot)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid TemplateSpec field "${slot}".` });
        }
    }
    if (spec.KpiFields && spec.KpiFields.length > MAX_CARD_KPI_FIELDS) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `TemplateSpec.KpiFields exceeds max ${MAX_CARD_KPI_FIELDS}.` });
    }
    for (const kpi of spec.KpiFields ?? []) {
        if (!SAFE_FIELD_IDENTIFIER_RE.test(kpi)) {
            issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid KPI field "${kpi}".` });
        }
    }
}

function validateFilterClause(clause: BindingFilterClause, elementId: string, issues: DiagramValidationIssue[]): void {
    if (!SAFE_FIELD_IDENTIFIER_RE.test(clause.Field) || !VALID_FILTER_OPERATORS.has(clause.Operator) || !isSafeParameterValue(clause.Value)) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid RunView filter clause on field "${clause.Field}".` });
    }
}

function validateOrderClause(clause: BindingOrderClause, elementId: string, issues: DiagramValidationIssue[]): void {
    if (!SAFE_FIELD_IDENTIFIER_RE.test(clause.Field) || (clause.Direction !== 'ASC' && clause.Direction !== 'DESC')) {
        issues.push({ Code: 'invalid-binding', Severity: 'error', ElementID: elementId, Message: `Invalid OrderBy clause on field "${clause.Field}".` });
    }
}

function isSafeEntityName(name: string): boolean {
    const trimmed = name.trim();
    return trimmed.length > 0 && trimmed.length <= 160 && !UNSAFE_EXPRESSION_RE.test(trimmed);
}

function isSafeParameterValue(value: unknown): boolean {
    if (typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') {
        return value.length <= 512 && !UNSAFE_EXPRESSION_RE.test(value);
    }
    return false;
}

function checkForbiddenKeys(root: unknown, issues: DiagramValidationIssue[]): void {
    const stack: unknown[] = [root];
    const seen = new Set<unknown>();
    while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
        seen.add(cur);
        if (Array.isArray(cur)) {
            for (const item of cur) stack.push(item);
            continue;
        }
        for (const key of Object.keys(cur as Record<string, unknown>)) {
            if (FORBIDDEN_OBJECT_KEYS.has(key)) {
                issues.push({ Code: 'unsafe-property', Severity: 'error', Message: `Forbidden object property key "${key}".` });
            } else {
                stack.push((cur as Record<string, unknown>)[key]);
            }
        }
    }
}

function allocateCollisionFreeId(base: string, existing: DiagramIdSet): string {
    if (!existing.Has(base)) return base;
    let i = 2;
    while (existing.Has(`${base}_${i}`)) i += 1;
    return `${base}_${i}`;
}

function allocateMermaidEntityId(entityName: string, used: Set<string>): string {
    const base = entityName.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Entity';
    const candidate = /^[0-9]/.test(base) ? `E_${base}` : base;
    if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
    }
    let idx = 2;
    while (used.has(`${candidate}_${idx}`)) idx += 1;
    const unique = `${candidate}_${idx}`;
    used.add(unique);
    return unique;
}

function collectChildFkFieldIds(doc: DiagramDocument, entityId: string): DiagramIdSet {
    const ids = new DiagramIdSet();
    for (const edge of doc.Edges) {
        if (edge.ForeignKey && DiagramIdsEqual(edge.ForeignKey.ChildEntityID, entityId)) {
            for (const p of edge.ForeignKey.Pairs) ids.Add(p.ChildFieldID);
        }
    }
    return ids;
}

function formatMermaidErConnector(fk: ErdForeignKey): string {
    const card = DeriveErdCardinality(fk);
    const left = card.SourceCardinality === 'zero-or-one' ? '|o' : '||';
    const right = card.TargetCardinality === 'zero-or-one' ? 'o|' : 'o{';
    return `${left}--${right}`;
}

function sanitizeMermaidFieldType(typeName: string): string {
    return typeName.trim().replace(/\([^)]*\)/g, '').replace(/[^A-Za-z0-9_]/g, '_') || 'string';
}

function escapeXmlAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function isPositiveFinite(value: number): boolean {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export { RESTRICTED_CARD_PLACEHOLDER_LABEL };
