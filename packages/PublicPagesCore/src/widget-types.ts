/**
 * @fileoverview Declarative external widget type registration for MJ Pages.
 *
 * Bridges `MJ: Page Widget Types` database rows (or plain JSON definitions from Open Apps) into
 * first-class {@link IBlockDefinition} entries in a {@link BlockRegistry}. Every widget gets
 * schema-validated prop sanitization, accessible SSR `<mj-page-island>` rendering, and allowlisted
 * island script / custom-element attributes without mutating {@link BlockRegistry.Default}.
 *
 * @module @memberjunction/public-pages-core
 */
import {
    BlockRegistry,
    IsValidBlockCategory,
    IsValidBlockPropKind,
    IsValidBlockType,
    IsValidIslandKind,
    MAX_BLOCK_TYPE_LENGTH,
    SanitizePropValue,
    type BlockCategory,
    type BlockPropKind,
    type BlockPropSchema,
    type BlockRenderContext,
    type IBlockDefinition,
    type IslandKind,
    type RegisterBlockOptions,
} from './block-registry.js';
import { EscapeAttribute, EscapeHtml } from './escape.js';
import { IsForbiddenJsonKey, IsPageJsonObject, ParsePageJson, ReadJsonString } from './json.js';
import type { PageJsonObject, PageJsonValue } from './types.js';

/** Maximum recursive nesting depth when parsing `object-list` item schemas from `PropsSchemaJSON`. */
const MAX_WIDGET_PROP_SCHEMA_DEPTH = 4; // ResourceGuard: bounds recursive PropsSchemaJSON parsing against malicious nesting
/** Maximum number of prop definitions parsed from a single widget `PropsSchemaJSON`. */
const MAX_WIDGET_PROPS = 64; // ResourceGuard: bounds editor form and validation work for one external widget
/** Maximum length of an icon class string stored on a widget definition. */
const MAX_WIDGET_ICON_LENGTH = 100; // Matches PageWidgetType.Icon column width (NVARCHAR(100))
/** Safe prop identifier pattern (letters, digits, underscore; cannot start with a digit). */
const PROP_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Safe Font Awesome / CSS class list pattern for widget icons. */
const WIDGET_ICON_PATTERN = /^[A-Za-z0-9 _-]{1,100}$/;

/** Lifecycle status of a `PageWidgetTypeDefinition` (matches `MJ: Page Widget Types.Status`). */
export type PageWidgetTypeStatus = 'Active' | 'Deprecated';

/**
 * Structural contract for an external widget type registered in `MJ: Page Widget Types`
 * (or supplied directly by an Open App / host). Compatible with `MJPageWidgetTypeEntity`
 * without requiring a runtime dependency on `@memberjunction/core-entities`.
 */
export interface PageWidgetTypeDefinition {
    /** Optional database primary key (`MJ: Page Widget Types.ID`). */
    ID?: string | null;
    /** Canonical kebab-case block type code (for example `event-registration`). */
    Code: string;
    /** Human-readable label shown in the editor palette and inspector. */
    DisplayName: string;
    /** Optional description of the widget for authors and AI agents. */
    Description?: string | null;
    /** Palette category grouping. */
    Category: BlockCategory;
    /** Optional CSS icon class (for example `fa-solid fa-calendar-check`). */
    Icon?: string | null;
    /** Island hydration category emitted on `<mj-page-island>`. */
    IslandKind: IslandKind;
    /** Optional ES module path or allowlisted origin URL for hydrating the island. */
    IslandScriptPath?: string | null;
    /** Optional custom element tag name (for example `mj-event-registration`). */
    CustomElementTag?: string | null;
    /** Optional JSON string mapping prop names to {@link BlockPropSchema} entries. */
    PropsSchemaJSON?: string | null;
    /** Optional JSON string of default prop values applied to new widget blocks. */
    DefaultPropsJSON?: string | null;
    /** Optional MJ ClassFactory registration key for a custom inspector component. */
    ConfigDriverClass?: string | null;
    /** Optional default conversion engagement event type emitted by the widget. */
    ConversionEventType?: string | null;
    /** Optional comma-separated alternate block type names resolved to `Code`. */
    Aliases?: string | null;
    /** Optional npm package or Open App identifier that owns this widget type. */
    PackageName?: string | null;
    /** Lifecycle status (`Active` or `Deprecated`). */
    Status?: PageWidgetTypeStatus | null;
}

/** Options controlling external widget registration behavior. */
export interface RegisterWidgetTypesOptions extends RegisterBlockOptions {
    /**
     * When true, `Deprecated` widget types are also registered (marked `Deprecated: true`) so
     * existing published pages keep rendering and validating while editors hide them from the
     * new-block palette. Default false.
     */
    IncludeDeprecated?: boolean;
}

/** Result of parsing `PropsSchemaJSON` (distinguishes absent schema from malformed JSON). */
interface ParsedPropsSchemaResult {
    Valid: boolean;
    Schemas: Record<string, BlockPropSchema>;
}

/**
 * Parses `PropsSchemaJSON` (and optional `DefaultPropsJSON`) into a validated map of
 * {@link BlockPropSchema} entries. Invalid entries, forbidden keys, and unknown prop kinds are
 * ignored defensively; valid default values are sanitized using their declared prop schema
 * (preserving safe HTML formatting on `html` props).
 */
export function ParseWidgetPropsSchema(
    propsSchemaJson: string | null | undefined,
    defaultPropsJson?: string | null,
): Record<string, BlockPropSchema> {
    const parsed = parseSchemaObjectTextStrict(propsSchemaJson, 0);
    if (!parsed.Valid) {
        return {};
    }
    return applyDefaultProps(parsed.Schemas, defaultPropsJson);
}

/** Parses a comma-separated `Aliases` string into clean, unique, length-valid alias tokens. */
export function ParseWidgetAliases(aliases: string | null | undefined): string[] {
    if (typeof aliases !== 'string' || aliases.trim().length === 0) {
        return [];
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of aliases.split(',')) {
        const trimmed = part.trim();
        if (trimmed.length === 0) {
            continue;
        }
        const normalized = normalizeBlockName(trimmed);
        if (normalized.length > 0 && normalized.length <= MAX_BLOCK_TYPE_LENGTH && !seen.has(normalized)) {
            seen.add(normalized);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Converts one {@link PageWidgetTypeDefinition} into a first-class {@link IBlockDefinition},
 * or returns `null` when the widget is inactive (unless `IncludeDeprecated: true`), malformed,
 * or has unparseable `PropsSchemaJSON` (rejecting malformed schemas prevents silent prop loss).
 */
export function CreateBlockDefinitionFromWidgetType(
    widget: PageWidgetTypeDefinition,
    options: { IncludeDeprecated?: boolean } = {},
): IBlockDefinition | null {
    if (!isEligibleWidgetStatus(widget, options.IncludeDeprecated === true)) {
        return null;
    }
    const code = typeof widget.Code === 'string' ? widget.Code.trim() : '';
    const displayName = typeof widget.DisplayName === 'string' ? widget.DisplayName.trim() : '';
    if (!IsValidBlockType(code) || displayName.length === 0) {
        return null;
    }
    if (!IsValidBlockCategory(widget.Category) || !IsValidIslandKind(widget.IslandKind)) {
        return null;
    }

    const parsedSchema = parseSchemaObjectTextStrict(widget.PropsSchemaJSON, 0);
    if (!parsedSchema.Valid) {
        return null;
    }
    const props = applyDefaultProps(parsedSchema.Schemas, widget.DefaultPropsJSON);
    const aliases = ParseWidgetAliases(widget.Aliases);
    const icon = sanitizeWidgetIcon(widget.Icon);
    const description = typeof widget.Description === 'string' && widget.Description.trim().length > 0
        ? widget.Description.trim()
        : undefined;

    return {
        Type: code,
        DisplayName: displayName,
        Description: description,
        Category: widget.Category,
        Icon: icon,
        Aliases: aliases.length > 0 ? aliases : undefined,
        Props: props,
        Island: widget.IslandKind,
        Deprecated: widget.Status === 'Deprecated' ? true : undefined,
        Render: (ctx: BlockRenderContext) => renderExternalWidget(ctx, widget, code, displayName),
    };
}

/**
 * Registers external {@link PageWidgetTypeDefinition} items onto `registry` as first-class block
 * definitions. Canonical codes take priority over aliases regardless of input ordering: all valid
 * canonical definitions are registered first, then non-colliding aliases are attached.
 */
export function RegisterExternalWidgetTypes(
    registry: BlockRegistry,
    widgets: readonly PageWidgetTypeDefinition[],
    options: RegisterWidgetTypesOptions = {},
): BlockRegistry {
    const allowOverride = options.AllowOverride === true || options.Override === true;
    const includeDeprecated = options.IncludeDeprecated === true;
    const candidates: Array<{ Definition: IBlockDefinition; Aliases: readonly string[] }> = [];
    const reservedCanonicalKeys = new Set<string>();

    for (const widget of widgets) {
        const definition = CreateBlockDefinitionFromWidgetType(widget, { IncludeDeprecated: includeDeprecated });
        if (!definition) {
            continue;
        }
        const canonicalKey = normalizeBlockName(definition.Type);
        if (!allowOverride && (registry.Has(definition.Type) || reservedCanonicalKeys.has(canonicalKey))) {
            continue;
        }
        reservedCanonicalKeys.add(canonicalKey);
        candidates.push({ Definition: { ...definition, Aliases: undefined }, Aliases: definition.Aliases ?? [] });
    }

    // Pass 1: register every canonical widget type before any aliases so no alias can hijack a canonical code.
    const registeredTypes = new Set<string>();
    for (const candidate of candidates) {
        try {
            registry.Register(candidate.Definition, options);
            registeredTypes.add(candidate.Definition.Type);
        } catch {
            // Defensively skip unexpected collisions so healthy widgets still load.
        }
    }

    // Pass 2: attach safe, non-colliding aliases for each registered widget.
    for (const candidate of candidates) {
        if (!registeredTypes.has(candidate.Definition.Type)) {
            continue;
        }
        for (const alias of candidate.Aliases) {
            if (!canAttachAlias(registry, alias, candidate.Definition.Type, reservedCanonicalKeys, allowOverride)) {
                continue;
            }
            try {
                registry.RegisterAlias(alias, candidate.Definition.Type, options);
            } catch {
                // Skip invalid or colliding alias without affecting the registered block.
            }
        }
    }

    return registry;
}

/**
 * Returns a fresh {@link BlockRegistry} cloned from `baseRegistry` (defaults to
 * {@link BlockRegistry.Default}) and hydrated with `widgets`. Never mutates the base registry.
 */
export function BuildBlockRegistryWithWidgets(
    widgets: readonly PageWidgetTypeDefinition[],
    baseRegistry: BlockRegistry = BlockRegistry.Default,
    options: RegisterWidgetTypesOptions = {},
): BlockRegistry {
    const hydrated = baseRegistry.Clone();
    return RegisterExternalWidgetTypes(hydrated, widgets, options);
}

// ── Internal helpers ──────────────────────────────────────────────────────────────────────────

function normalizeBlockName(name: string): string {
    return name.trim().toLowerCase().replace(/[\s_-]/g, '');
}

function isEligibleWidgetStatus(widget: PageWidgetTypeDefinition | null | undefined, includeDeprecated: boolean): boolean {
    if (!widget) {
        return false;
    }
    if (widget.Status === undefined || widget.Status === null || widget.Status === 'Active') {
        return true;
    }
    return includeDeprecated && widget.Status === 'Deprecated';
}

function sanitizeWidgetIcon(icon: string | null | undefined): string | undefined {
    if (typeof icon !== 'string') {
        return undefined;
    }
    const trimmed = icon.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_WIDGET_ICON_LENGTH || !WIDGET_ICON_PATTERN.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}

function parseSchemaObjectTextStrict(raw: string | null | undefined, depth: number): ParsedPropsSchemaResult {
    if (raw === undefined || raw === null || raw.trim().length === 0) {
        return { Valid: true, Schemas: {} };
    }
    if (typeof raw !== 'string') {
        return { Valid: false, Schemas: {} };
    }
    const parsed = ParsePageJson(raw);
    if (!parsed.Ok || !IsPageJsonObject(parsed.Value)) {
        return { Valid: false, Schemas: {} };
    }
    return { Valid: true, Schemas: parseSchemaMap(parsed.Value, depth) };
}

function applyDefaultProps(
    schemas: Record<string, BlockPropSchema>,
    defaultPropsJson: string | null | undefined,
): Record<string, BlockPropSchema> {
    const defaults = parseDefaultPropsObject(defaultPropsJson);
    if (!defaults) {
        return schemas;
    }
    for (const [key, defaultValue] of Object.entries(defaults)) {
        if (!Object.prototype.hasOwnProperty.call(schemas, key)) {
            continue;
        }
        const sanitized = SanitizePropValue(schemas[key], defaultValue);
        if (sanitized !== undefined) {
            schemas[key] = { ...schemas[key], Default: sanitized };
        }
    }
    return schemas;
}

function parseSchemaMap(source: PageJsonObject, depth: number): Record<string, BlockPropSchema> {
    if (depth > MAX_WIDGET_PROP_SCHEMA_DEPTH) {
        return {};
    }
    const result: Record<string, BlockPropSchema> = {};
    let count = 0;
    for (const [name, rawEntry] of Object.entries(source)) {
        if (count >= MAX_WIDGET_PROPS) {
            break;
        }
        if (!isSafePropName(name) || !IsPageJsonObject(rawEntry)) {
            continue;
        }
        const schema = parseSinglePropSchema(rawEntry, depth);
        if (schema) {
            result[name] = schema;
            count += 1;
        }
    }
    return result;
}

function isSafePropName(name: string): boolean {
    return PROP_NAME_PATTERN.test(name) && !IsForbiddenJsonKey(name) && !/^on/i.test(name);
}

function parseSinglePropSchema(entry: PageJsonObject, depth: number): BlockPropSchema | null {
    const rawKind = entry['Kind'];
    if (typeof rawKind !== 'string' || !IsValidBlockPropKind(rawKind)) {
        return null;
    }
    const kind: BlockPropKind = rawKind;
    const schema: BlockPropSchema = { Kind: kind };
    applyTextAndBoundsFields(schema, entry);

    if (kind === 'enum') {
        const values = parseEnumValues(entry['EnumValues']);
        if (values.length === 0) {
            return null;
        }
        schema.EnumValues = values;
    }
    if (kind === 'object-list' && IsPageJsonObject(entry['Items'])) {
        schema.Items = parseSchemaMap(entry['Items'], depth + 1);
    }
    if (entry['Default'] !== undefined) {
        const sanitizedDefault = SanitizePropValue(schema, entry['Default']);
        if (sanitizedDefault !== undefined) {
            schema.Default = sanitizedDefault;
        }
    }
    return schema;
}

function applyTextAndBoundsFields(schema: BlockPropSchema, entry: PageJsonObject): void {
    if (typeof entry['Label'] === 'string' && entry['Label'].trim().length > 0) {
        schema.Label = entry['Label'].trim();
    }
    if (typeof entry['Description'] === 'string' && entry['Description'].trim().length > 0) {
        schema.Description = entry['Description'].trim();
    }
    if (typeof entry['Required'] === 'boolean') {
        schema.Required = entry['Required'];
    }
    if (typeof entry['MaxLength'] === 'number' && Number.isFinite(entry['MaxLength']) && entry['MaxLength'] > 0) {
        schema.MaxLength = Math.floor(entry['MaxLength']);
    }
    if (typeof entry['Min'] === 'number' && Number.isFinite(entry['Min'])) {
        schema.Min = entry['Min'];
    }
    if (typeof entry['Max'] === 'number' && Number.isFinite(entry['Max'])) {
        schema.Max = entry['Max'];
    }
    if (typeof entry['MaxItems'] === 'number' && Number.isFinite(entry['MaxItems']) && entry['MaxItems'] > 0) {
        schema.MaxItems = Math.floor(entry['MaxItems']);
    }
}

function parseEnumValues(value: PageJsonValue | undefined): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const out: string[] = [];
    for (const item of value) {
        if (typeof item === 'string' && item.trim().length > 0 && !out.includes(item)) {
            out.push(item);
        }
    }
    return out;
}

function parseDefaultPropsObject(raw: string | null | undefined): PageJsonObject | null {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }
    const parsed = ParsePageJson(raw);
    return parsed.Ok && IsPageJsonObject(parsed.Value) ? parsed.Value : null;
}

function canAttachAlias(
    registry: BlockRegistry,
    alias: string,
    canonicalType: string,
    reservedCanonicalKeys: ReadonlySet<string>,
    allowOverride: boolean,
): boolean {
    const aliasNorm = normalizeBlockName(alias);
    const canonicalNorm = normalizeBlockName(canonicalType);
    if (aliasNorm.length === 0 || aliasNorm.length > MAX_BLOCK_TYPE_LENGTH) {
        return false;
    }
    // Never allow an alias to shadow another widget's canonical code.
    if (aliasNorm !== canonicalNorm && reservedCanonicalKeys.has(aliasNorm)) {
        return false;
    }
    const existing = registry.ResolveType(alias);
    if (existing === null || existing === canonicalType) {
        return true;
    }
    if (!allowOverride) {
        return false;
    }
    return normalizeBlockName(existing) !== aliasNorm;
}

function renderExternalWidget(
    ctx: BlockRenderContext,
    widget: PageWidgetTypeDefinition,
    code: string,
    displayName: string,
): string {
    const headline = ReadJsonString(ctx.Props, 'Headline');
    const subheadline = ReadJsonString(ctx.Props, 'Subheadline');
    const hasExternalScript = typeof widget.IslandScriptPath === 'string' && widget.IslandScriptPath.trim().length > 0;
    const fallbackText = ReadJsonString(ctx.Props, 'FallbackText') ?? `Loading ${displayName}…`;

    // External island scripts (e.g. /forms/page-island.js, /checkout/page-island.js) render
    // Config.Headline / Config.Subheadline themselves on hydration. Keep them inside the island's
    // fallback HTML so pre-hydration shows the heading once and hydration replaces it without
    // leaving a duplicate outer <h2> above the hydrated island.
    const outerHeadlineHtml = !hasExternalScript && headline ? `<h2>${EscapeHtml(headline)}</h2>` : '';
    const fallbackParts: string[] = [];
    if (hasExternalScript && headline) {
        fallbackParts.push(`<h2>${EscapeHtml(headline)}</h2>`);
    }
    if (hasExternalScript && subheadline) {
        fallbackParts.push(`<p>${EscapeHtml(subheadline)}</p>`);
    }
    fallbackParts.push(`<p>${EscapeHtml(fallbackText)}</p>`);

    const island = ctx.RenderIsland({
        Kind: widget.IslandKind,
        BlockID: ctx.Block.ID,
        Src: widget.IslandScriptPath ?? null,
        Component: widget.CustomElementTag ?? null,
        WidgetCode: code,
        ConversionEventType: widget.ConversionEventType ?? null,
        SlotText: fallbackText,
        Config: ctx.Props,
        ConfigAlreadySanitized: true,
        FallbackHtml: fallbackParts.join(''),
    });
    return `<section class="mjp-block mjp-widget mjp-widget-${EscapeAttribute(code)}" id="mjp-block-${EscapeAttribute(ctx.Block.ID)}" data-block-type="${EscapeAttribute(code)}"><div class="mjp-container">${outerHeadlineHtml}${island}</div></section>`;
}
