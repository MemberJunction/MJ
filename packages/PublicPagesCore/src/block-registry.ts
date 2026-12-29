/**
 * @fileoverview Extensible block registry: block definitions with typed prop schemas, canonical
 * names plus aliases, plugin registration for Open Apps, per-block prop validation and
 * sanitization, and deterministic SSR rendering.
 * @module @memberjunction/public-pages-core
 */
import { SanitizeArtifactEmbedProps, ValidateArtifactEmbedProps, type ArtifactRenderModel } from './artifact-policy.js';
import type { RenderedArtifact } from './artifact-renderer.js';
import { EscapeAttribute, EscapeHtml, SanitizeUrl, StripHtmlTags } from './escape.js';
import { GetDefaultBlockRegistry } from './core-blocks.js';
import { SanitizeRichTextHtml } from './html-sanitizer.js';
import { ClonePageJson, IsForbiddenJsonKey, IsPageJsonObject } from './json.js';
import type { IPageBlock, PageJsonObject, PageJsonValue, PageSpecDiagnostic } from './types.js';

/** Kinds of prop values a block schema can declare. */
export type BlockPropKind =
    | 'string'
    | 'text'
    | 'html'
    | 'url'
    | 'image-url'
    | 'number'
    | 'boolean'
    | 'enum'
    | 'string-list'
    | 'object-list'
    | 'json';

/** Schema for one block prop. */
export interface BlockPropSchema {
    Kind: BlockPropKind;
    /** Editor label. */
    Label?: string;
    Description?: string;
    Required?: boolean;
    /** Max characters for string/text/html/url kinds (defaults to {@link DEFAULT_PROP_MAX_LENGTH}). */
    MaxLength?: number;
    /** Allowed values for `enum`. */
    EnumValues?: readonly string[];
    /** Inclusive bounds for `number`. */
    Min?: number;
    Max?: number;
    /** Item schema for `object-list`. */
    Items?: Readonly<Record<string, BlockPropSchema>>;
    /** Max items for list kinds (defaults to {@link DEFAULT_PROP_MAX_ITEMS}). */
    MaxItems?: number;
    /** Value inserted by editors for a new block. */
    Default?: PageJsonValue;
}

/** Lazy web-component island categories. */
export type IslandKind = 'form' | 'checkout' | 'widget' | 'custom';

/** Editor/palette grouping for a block. */
export type BlockCategory = 'layout' | 'content' | 'conversion' | 'embed' | 'navigation';

/** Context handed to {@link IBlockDefinition.Render}. Props are already sanitized. */
export interface BlockRenderContext {
    ArtifactModels?: Readonly<Record<string, ArtifactRenderModel>>;
    ExplorerBaseUrl?: string | null;
    /** Reports only content actually rendered, to scope the document CSP. */
    ReportArtifact?(artifact: RenderedArtifact): void;
    Block: IPageBlock;
    Props: PageJsonObject;
    /** Renders this block's visible children (already sanitized) in order. */
    RenderChildren(): string;
    /** Origins (`https://host`) allowed to serve island modules. */
    AllowedIslandOrigins: readonly string[];
    /** Builds island markup through the shared, attribute-safe helper. */
    RenderIsland(input: IslandMarkupInput): string;
}

/** One block type. */
export interface IBlockDefinition {
    /** Canonical kebab-case type name (for example `hero`). */
    Type: string;
    DisplayName: string;
    Description?: string;
    Category: BlockCategory;
    /** Optional CSS icon class shown in the editor palette (for example `fa-solid fa-calendar`). */
    Icon?: string;
    /** Alternate names resolved to this type (for example `HeroBanner`). */
    Aliases?: readonly string[];
    Props: Readonly<Record<string, BlockPropSchema>>;
    /** Whether nested `Children` are rendered. */
    AcceptsChildren?: boolean;
    /** Set when the block hydrates as a lazy island. */
    Island?: IslandKind;
    /** When true, existing blocks still validate/render, but editors omit the block from the "Add a block" palette. */
    Deprecated?: boolean;
    /** Produces SSR HTML. Must escape everything it interpolates (use the helpers in this package). */
    Render(context: BlockRenderContext): string;
}

/** A bundle of blocks contributed by an Open App or plugin. */
export interface IBlockPlugin {
    /** Plugin name used in diagnostics. */
    Name: string;
    Blocks: readonly IBlockDefinition[];
    /** Extra alias → canonical-type mappings (may target core blocks). */
    Aliases?: Readonly<Record<string, string>>;
}

/** Options for {@link BlockRegistry.Register}. */
export interface RegisterBlockOptions {
    /**
     * Allow this registration to replace an existing definition with the same canonical type AND to
     * re-point any type/alias name that already resolves to a different block. Default false → throws.
     */
    AllowOverride?: boolean;
    /** @deprecated Use {@link RegisterBlockOptions.AllowOverride}; treated identically. */
    Override?: boolean;
}

function allowsOverride(options: RegisterBlockOptions): boolean {
    return options.AllowOverride === true || options.Override === true;
}

/** Input to the shared island markup helper. */
export interface IslandMarkupInput {
    Kind: IslandKind;
    BlockID: string;
    /** Module URL that defines the island's custom element (dropped unless its origin is allowed). */
    Src?: string | null;
    /** Custom element tag rendered inside the island (validated `x-y` form). */
    Component?: string | null;
    /** Public endpoint key, form ID, checkout ID, or widget key passed to the island. */
    ResourceKey?: string | null;
    /**
     * Endpoint a natively hydrated form POSTs its JSON submission to (`data-island-action`). Kept
     * only when it is a safe same-origin path or an allowed island origin (matching CSP `connect-src`).
     */
    ActionUrl?: string | null;
    /** Plain text a hydrated custom island shows inside its slot until/unless the element upgrades. */
    SlotText?: string | null;
    /** Non-secret JSON config serialized into `data-island-config`. */
    Config?: PageJsonObject | null;
    /** When true, `Config` was already sanitized against its typed {@link BlockPropSchema} (preserves safe HTML props). */
    ConfigAlreadySanitized?: boolean;
    /** Optional canonical external widget code stamped as `data-island-widget-code`. */
    WidgetCode?: string | null;
    /** Optional default conversion beacon event type stamped as `data-island-conversion-event`. */
    ConversionEventType?: string | null;
    /** Accessible SSR fallback content (already-escaped HTML). */
    FallbackHtml: string;
}

/** Default max length of a text prop. */
export const DEFAULT_PROP_MAX_LENGTH = 2000; // ResourceGuard: generous single-field copy limit that blocks payload stuffing
/** Default max length of an `html` prop. */
export const DEFAULT_HTML_PROP_MAX_LENGTH = 100_000; // ResourceGuard: ~100KB of rich text per block keeps SSR output bounded
/** Default max items for list props. */
export const DEFAULT_PROP_MAX_ITEMS = 50; // ResourceGuard: bounds list props (FAQ items, stats, links) per block
/** Longest accepted block type or alias name. */
export const MAX_BLOCK_TYPE_LENGTH = 64; // ResourceGuard: type names are short identifiers

const BLOCK_TYPE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const CUSTOM_ELEMENT_PATTERN = /^[a-z][a-z0-9]*-[a-z0-9-]*$/;
const ISLAND_RESOURCE_KEY_PATTERN = /^[A-Za-z0-9_\-:.]{1,128}$/;
const ISLAND_CONVERSION_EVENT_PATTERN = /^[A-Za-z0-9 _-]{1,50}$/;

const VALID_BLOCK_PROP_KIND_SET = new Set<string>([
    'string', 'text', 'html', 'url', 'image-url', 'number', 'boolean', 'enum', 'string-list', 'object-list', 'json',
]);
const VALID_BLOCK_CATEGORY_SET = new Set<string>(['layout', 'content', 'conversion', 'embed', 'navigation']);
const VALID_ISLAND_KIND_SET = new Set<string>(['form', 'checkout', 'widget', 'custom']);

/** True when `value` is a valid kebab-case block type identifier within the length bound. */
export function IsValidBlockType(value: string | null | undefined): value is string {
    return typeof value === 'string' && value.length <= MAX_BLOCK_TYPE_LENGTH && BLOCK_TYPE_PATTERN.test(value);
}

/** True when `value` is one of the declared {@link BlockPropKind} values. */
export function IsValidBlockPropKind(value: string | null | undefined): value is BlockPropKind {
    return typeof value === 'string' && VALID_BLOCK_PROP_KIND_SET.has(value);
}

/** True when `value` is one of the declared {@link BlockCategory} values. */
export function IsValidBlockCategory(value: string | null | undefined): value is BlockCategory {
    return typeof value === 'string' && VALID_BLOCK_CATEGORY_SET.has(value);
}

/** True when `value` is one of the declared {@link IslandKind} values. */
export function IsValidIslandKind(value: string | null | undefined): value is IslandKind {
    return typeof value === 'string' && VALID_ISLAND_KIND_SET.has(value);
}
/** Longest custom-island fallback/slot text carried into island markup. */
export const MAX_ISLAND_SLOT_TEXT_LENGTH = 300; // Matches the custom-island FallbackText prop limit

/** Patterns that flag executable content inside any string prop during validation. */
const UNSAFE_CONTENT_PATTERNS: readonly RegExp[] = [
    /<\s*script/i,
    /<\s*iframe/i,
    /<\s*object/i,
    /<\s*embed/i,
    /\bsrcdoc\s*=/i,
    /\bon[a-z]+\s*=/i,
    /javascript\s*:/i,
    /vbscript\s*:/i,
    /data\s*:\s*text\/html/i,
    /expression\s*\(/i,
];

/** True when a string contains a script/event-handler/executable-URL vector. */
export function ContainsUnsafeMarkup(value: string): boolean {
    return UNSAFE_CONTENT_PATTERNS.some((pattern) => pattern.test(value));
}

/** Normalizes a block type or alias for lookup (`HeroBanner` → `herobanner`, `form_embed` → `formembed`). */
function aliasKey(name: string): string {
    return name.trim().toLowerCase().replace(/[\s_-]/g, '');
}

/** Extensible registry of page block definitions. */
export class BlockRegistry {
    /**
     * Process-wide default registry pre-loaded with the 13 core blocks. Open Apps register plugins
     * here so SSR and the editor both see them. Equivalent to {@link GetDefaultBlockRegistry}.
     */
    public static get Default(): BlockRegistry {
        return GetDefaultBlockRegistry();
    }

    private readonly definitions = new Map<string, IBlockDefinition>();
    private readonly aliases = new Map<string, string>();

    /**
     * Registers a block; aliases are registered too. Validates the whole registration before mutating
     * anything, and throws (unless `{ AllowOverride: true }`) when the canonical type is already
     * registered, or when the normalized type or any normalized alias already resolves to a
     * DIFFERENT block (for example registering `form` while `Form` aliases `form-embed`).
     */
    public Register(definition: IBlockDefinition, options: RegisterBlockOptions = {}): this {
        const type = definition?.Type ?? '';
        if (!BLOCK_TYPE_PATTERN.test(type) || type.length > MAX_BLOCK_TYPE_LENGTH) {
            throw new Error(`Block type '${type}' must be kebab-case (for example 'pricing-table').`);
        }
        const override = allowsOverride(options);
        if (this.definitions.has(type) && !override) {
            throw new Error(`Block type '${type}' is already registered. Pass { AllowOverride: true } to replace it.`);
        }
        const aliasKeys = (definition.Aliases ?? []).map((alias) => this.validAliasKey(alias));
        (definition.Aliases ?? []).forEach((alias) => this.assertNotCanonicalOfAnother(alias, type));
        if (!override) {
            this.assertNoCollision(type, type, 'type');
            (definition.Aliases ?? []).forEach((alias) => this.assertNoCollision(alias, type, 'alias'));
        }
        this.definitions.set(type, definition);
        this.aliases.set(aliasKey(type), type);
        for (const key of aliasKeys) {
            this.aliases.set(key, type);
        }
        return this;
    }

    /**
     * Maps an alternate name to a registered canonical type. Throws when the normalized name already
     * resolves to a different block, unless `{ AllowOverride: true }`.
     */
    public RegisterAlias(alias: string, canonicalType: string, options: RegisterBlockOptions = {}): this {
        if (!this.definitions.has(canonicalType)) {
            throw new Error(`Cannot alias '${alias}' to unknown block type '${canonicalType}'.`);
        }
        const key = this.validAliasKey(alias);
        this.assertNotCanonicalOfAnother(alias, canonicalType);
        if (!allowsOverride(options)) {
            this.assertNoCollision(alias, canonicalType, 'alias');
        }
        this.aliases.set(key, canonicalType);
        return this;
    }

    private validAliasKey(alias: string): string {
        const key = typeof alias === 'string' ? aliasKey(alias) : '';
        if (key.length === 0 || key.length > MAX_BLOCK_TYPE_LENGTH) {
            throw new Error(`Block alias '${alias}' is not a valid name.`);
        }
        return key;
    }

    /**
     * An alias may never shadow another block's canonical type name (even with `AllowOverride`),
     * otherwise `Get('<that type>')` would stop resolving to its own definition.
     */
    private assertNotCanonicalOfAnother(alias: string, canonicalType: string): void {
        const existing = this.aliases.get(aliasKey(alias));
        if (existing !== undefined && existing !== canonicalType && aliasKey(existing) === aliasKey(alias)) {
            throw new Error(`Block alias '${alias}' for '${canonicalType}' would shadow the canonical block type '${existing}'.`);
        }
    }

    /** Throws when `name` (normalized) already resolves to a block other than `canonicalType`. */
    private assertNoCollision(name: string, canonicalType: string, role: 'type' | 'alias'): void {
        const existing = this.aliases.get(aliasKey(name));
        if (existing !== undefined && existing !== canonicalType) {
            throw new Error(
                `Block ${role} '${name}' for '${canonicalType}' collides with existing block '${existing}' (names are compared case- and separator-insensitively). Pass { AllowOverride: true } to re-point it.`,
            );
        }
    }

    /** Registers every block and alias of a plugin. */
    public RegisterPlugin(plugin: IBlockPlugin, options: RegisterBlockOptions = {}): this {
        for (const definition of plugin.Blocks) {
            this.Register(definition, options);
        }
        for (const [alias, target] of Object.entries(plugin.Aliases ?? {})) {
            this.RegisterAlias(alias, target, options);
        }
        return this;
    }

    /** Canonical type for a type name or alias, or null. */
    public ResolveType(typeOrAlias: string | null | undefined): string | null {
        if (typeof typeOrAlias !== 'string') {
            return null;
        }
        return this.aliases.get(aliasKey(typeOrAlias)) ?? null;
    }

    /** Definition for a type name or alias, or null. */
    public Get(typeOrAlias: string | null | undefined): IBlockDefinition | null {
        const type = this.ResolveType(typeOrAlias);
        return type ? this.definitions.get(type) ?? null : null;
    }

    /** True when the type name or alias resolves. */
    public Has(typeOrAlias: string | null | undefined): boolean {
        return this.ResolveType(typeOrAlias) !== null;
    }

    /** Every registered definition in registration order. */
    public List(): IBlockDefinition[] {
        return Array.from(this.definitions.values());
    }

    /** Every canonical type in registration order. */
    public get Types(): string[] {
        return Array.from(this.definitions.keys());
    }

    /** A new registry holding the same definitions and aliases (plugins can extend it safely). */
    public Clone(): BlockRegistry {
        const copy = new BlockRegistry();
        for (const [type, definition] of this.definitions) {
            copy.definitions.set(type, definition);
        }
        for (const [alias, type] of this.aliases) {
            copy.aliases.set(alias, type);
        }
        return copy;
    }

    /** Default props for a new block of this type (from each prop's `Default`). */
    public CreateDefaultProps(typeOrAlias: string): PageJsonObject {
        const definition = this.Get(typeOrAlias);
        const props: PageJsonObject = {};
        for (const [name, schema] of Object.entries(definition?.Props ?? {})) {
            if (schema.Default !== undefined) {
                props[name] = ClonePageJson(schema.Default);
            }
        }
        return props;
    }

    /** Validates a block's props against its schema; returns diagnostics rooted at `path`. */
    public ValidateProps(typeOrAlias: string, props: PageJsonObject, path: string, partial = false): PageSpecDiagnostic[] {
        const definition = this.Get(typeOrAlias);
        if (!definition) {
            return [{ Severity: 'error', Code: 'BLOCK_TYPE_UNKNOWN', Path: path, Message: `Block type '${typeOrAlias}' is not registered.` }];
        }
        const results = validatePropsAgainstSchema(definition.Props, props, `${path}.Props`, partial);
        if (definition.Type === 'artifact-embed') {
            if (partial) results.push({ Severity: 'error', Code: 'ARTIFACT_EMBED_OVERRIDE_FORBIDDEN', Path: path, Message: 'Replace the entire artifact block.' });
            else results.push(...ValidateArtifactEmbedProps(props, `${path}.Props`));
        }
        return results;
    }

    /** Returns sanitized props: unknown props dropped, every value coerced/cleaned per its schema. */
    public SanitizeProps(typeOrAlias: string, props: PageJsonObject): PageJsonObject {
        const definition = this.Get(typeOrAlias);
        if (definition?.Type === 'artifact-embed') return SanitizeArtifactEmbedProps(props) ?? {};
        return definition ? sanitizePropsAgainstSchema(definition.Props, props) : {};
    }
}

/** Validates a prop bag against a schema map (shared by blocks and object-list items). */
function validatePropsAgainstSchema(
    schemas: Readonly<Record<string, BlockPropSchema>>,
    props: PageJsonObject,
    path: string,
    partial: boolean,
): PageSpecDiagnostic[] {
    const diagnostics: PageSpecDiagnostic[] = [];
    for (const [name, schema] of Object.entries(schemas)) {
        const value = props[name];
        if (value === undefined || value === null || value === '') {
            if (schema.Required && !partial) {
                diagnostics.push({ Severity: 'error', Code: 'PROP_REQUIRED', Path: `${path}.${name}`, Message: `Prop '${name}' is required.` });
            }
            continue;
        }
        diagnostics.push(...validatePropValue(schema, value, `${path}.${name}`));
    }
    for (const name of Object.keys(props)) {
        if (!(name in schemas)) {
            const severity = IsForbiddenJsonKey(name) || /^on/i.test(name) ? 'error' : 'warning';
            diagnostics.push({ Severity: severity, Code: 'PROP_UNKNOWN', Path: `${path}.${name}`, Message: `Prop '${name}' is not declared by the block schema and will be dropped.` });
        }
    }
    return diagnostics;
}

function validatePropValue(schema: BlockPropSchema, value: PageJsonValue, path: string): PageSpecDiagnostic[] {
    const error = (code: string, message: string): PageSpecDiagnostic[] => [{ Severity: 'error', Code: code, Path: path, Message: message }];
    switch (schema.Kind) {
        case 'string':
        case 'text':
        case 'html':
            return validateTextValue(schema, value, path);
        case 'url':
        case 'image-url':
            if (typeof value !== 'string') return error('PROP_TYPE', 'Expected a URL string.');
            return SanitizeUrl(value, { AllowDataImages: schema.Kind === 'image-url' }) === null
                ? error('UNSAFE_URL', `URL '${value.slice(0, 80)}' is not allowed (only https, http, relative, #, mailto and tel).`)
                : [];
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value)) return error('PROP_TYPE', 'Expected a finite number.');
            if ((schema.Min !== undefined && value < schema.Min) || (schema.Max !== undefined && value > schema.Max)) {
                return error('PROP_RANGE', `Value must be between ${schema.Min ?? '-∞'} and ${schema.Max ?? '∞'}.`);
            }
            return [];
        case 'boolean':
            return typeof value === 'boolean' ? [] : error('PROP_TYPE', 'Expected true or false.');
        case 'enum':
            return typeof value === 'string' && (schema.EnumValues ?? []).includes(value)
                ? []
                : error('PROP_ENUM', `Expected one of: ${(schema.EnumValues ?? []).join(', ')}.`);
        case 'string-list':
            return validateListValue(schema, value, path, (item, itemPath) => validateTextValue({ Kind: 'string' }, item, itemPath));
        case 'object-list':
            return validateListValue(schema, value, path, (item, itemPath) =>
                IsPageJsonObject(item)
                    ? validatePropsAgainstSchema(schema.Items ?? {}, item, itemPath, false)
                    : [{ Severity: 'error', Code: 'PROP_TYPE', Path: itemPath, Message: 'Expected an object.' }],
            );
        case 'json':
            return validateJsonValue(value, path);
        default:
            return [];
    }
}

function validateTextValue(schema: BlockPropSchema, value: PageJsonValue, path: string): PageSpecDiagnostic[] {
    if (typeof value !== 'string') {
        return [{ Severity: 'error', Code: 'PROP_TYPE', Path: path, Message: 'Expected a string.' }];
    }
    const max = schema.MaxLength ?? (schema.Kind === 'html' ? DEFAULT_HTML_PROP_MAX_LENGTH : DEFAULT_PROP_MAX_LENGTH);
    const diagnostics: PageSpecDiagnostic[] = [];
    if (value.length > max) {
        diagnostics.push({ Severity: 'error', Code: 'PROP_TOO_LONG', Path: path, Message: `Value exceeds ${max} characters.` });
    }
    if (ContainsUnsafeMarkup(value)) {
        diagnostics.push({ Severity: 'error', Code: 'UNSAFE_CONTENT', Path: path, Message: 'Value contains script, event-handler, or executable-URL content.' });
    }
    return diagnostics;
}

function validateListValue(
    schema: BlockPropSchema,
    value: PageJsonValue,
    path: string,
    validateItem: (item: PageJsonValue, itemPath: string) => PageSpecDiagnostic[],
): PageSpecDiagnostic[] {
    if (!Array.isArray(value)) {
        return [{ Severity: 'error', Code: 'PROP_TYPE', Path: path, Message: 'Expected an array.' }];
    }
    const max = schema.MaxItems ?? DEFAULT_PROP_MAX_ITEMS;
    const diagnostics: PageSpecDiagnostic[] = value.length > max
        ? [{ Severity: 'error', Code: 'PROP_TOO_MANY_ITEMS', Path: path, Message: `At most ${max} items are allowed.` }]
        : [];
    value.forEach((item, index) => diagnostics.push(...validateItem(item, `${path}[${index}]`)));
    return diagnostics;
}

function validateJsonValue(value: PageJsonValue, path: string): PageSpecDiagnostic[] {
    if (typeof value === 'string') {
        return ContainsUnsafeMarkup(value)
            ? [{ Severity: 'error', Code: 'UNSAFE_CONTENT', Path: path, Message: 'Value contains script, event-handler, or executable-URL content.' }]
            : [];
    }
    if (Array.isArray(value)) {
        return value.flatMap((item, index) => validateJsonValue(item, `${path}[${index}]`));
    }
    if (IsPageJsonObject(value)) {
        return Object.entries(value).flatMap(([key, item]) =>
            IsForbiddenJsonKey(key)
                ? [{ Severity: 'error' as const, Code: 'PROP_UNKNOWN', Path: `${path}.${key}`, Message: `Key '${key}' is not allowed.` }]
                : validateJsonValue(item, `${path}.${key}`),
        );
    }
    return [];
}

/** Sanitizes a prop bag against a schema map (unknown props dropped). */
function sanitizePropsAgainstSchema(schemas: Readonly<Record<string, BlockPropSchema>>, props: PageJsonObject): PageJsonObject {
    const clean: PageJsonObject = {};
    for (const [name, schema] of Object.entries(schemas)) {
        const value = props[name];
        if (value === undefined || value === null) {
            continue;
        }
        const sanitized = SanitizePropValue(schema, value);
        if (sanitized !== undefined) {
            clean[name] = sanitized;
        }
    }
    return clean;
}

/** Sanitizes one prop value according to its declared {@link BlockPropSchema}. */
export function SanitizePropValue(schema: BlockPropSchema, value: PageJsonValue): PageJsonValue | undefined {
    switch (schema.Kind) {
        case 'string':
        case 'text':
            return typeof value === 'string' ? sanitizePlainText(value, schema.MaxLength ?? DEFAULT_PROP_MAX_LENGTH) : undefined;
        case 'html':
            return typeof value === 'string' ? SanitizeRichTextHtml(value.slice(0, schema.MaxLength ?? DEFAULT_HTML_PROP_MAX_LENGTH)) : undefined;
        case 'url':
        case 'image-url':
            return typeof value === 'string' ? SanitizeUrl(value, { AllowDataImages: schema.Kind === 'image-url' }) ?? undefined : undefined;
        case 'number':
            return typeof value === 'number' && Number.isFinite(value) ? clampNumber(value, schema) : undefined;
        case 'boolean':
            return typeof value === 'boolean' ? value : undefined;
        case 'enum':
            return typeof value === 'string' && (schema.EnumValues ?? []).includes(value) ? value : undefined;
        case 'string-list':
            return Array.isArray(value)
                ? value.slice(0, schema.MaxItems ?? DEFAULT_PROP_MAX_ITEMS).filter((v): v is string => typeof v === 'string').map((v) => sanitizePlainText(v, DEFAULT_PROP_MAX_LENGTH))
                : undefined;
        case 'object-list':
            return Array.isArray(value)
                ? value.slice(0, schema.MaxItems ?? DEFAULT_PROP_MAX_ITEMS).filter(IsPageJsonObject).map((item) => sanitizePropsAgainstSchema(schema.Items ?? {}, item))
                : undefined;
        case 'json':
            return SanitizeJsonValue(value);
        default:
            return undefined;
    }
}

function clampNumber(value: number, schema: BlockPropSchema): number {
    const min = schema.Min ?? Number.NEGATIVE_INFINITY;
    const max = schema.Max ?? Number.POSITIVE_INFINITY;
    return Math.min(Math.max(value, min), max);
}

/** Strips markup and control characters from plain text and clamps its length. */
function sanitizePlainText(value: string, maxLength: number): string {
    return StripHtmlTags(value)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .replace(/(?:javascript|vbscript)\s*:/gi, '')
        .slice(0, maxLength);
}

/** Recursively sanitizes free-form JSON (strings stripped of markup, unsafe keys dropped). */
export function SanitizeJsonValue(value: PageJsonValue): PageJsonValue {
    if (typeof value === 'string') {
        return sanitizePlainText(value, DEFAULT_PROP_MAX_LENGTH);
    }
    if (Array.isArray(value)) {
        return value.map((item) => SanitizeJsonValue(item));
    }
    if (IsPageJsonObject(value)) {
        const out: PageJsonObject = {};
        for (const [key, item] of Object.entries(value)) {
            if (!IsForbiddenJsonKey(key) && !/^on/i.test(key)) {
                out[key] = SanitizeJsonValue(item);
            }
        }
        return out;
    }
    return value;
}

/** True when an absolute island module URL's origin is in the allowlist (relative URLs are same-origin). */
export function IsIslandSourceAllowed(src: string, allowedOrigins: readonly string[]): boolean {
    if (src.startsWith('/') && !src.startsWith('//')) {
        return true;
    }
    try {
        const origin = new URL(src).origin;
        return allowedOrigins.some((allowed) => allowed === origin);
    } catch {
        return false;
    }
}

/** Builds `<mj-page-island>` markup with attribute-safe values and an SSR fallback. */
export function RenderIslandMarkup(input: IslandMarkupInput, allowedOrigins: readonly string[]): string {
    const attrs: string[] = [
        `data-island-kind="${EscapeAttribute(input.Kind)}"`,
        'data-island-lazy="intersection"',
        'data-island-state="pending"',
        `data-island-id="${EscapeAttribute(input.BlockID)}"`,
        `data-island-block-id="${EscapeAttribute(input.BlockID)}"`,
    ];
    const src = input.Src ? SanitizeUrl(input.Src, { AllowContactSchemes: false }) : null;
    if (src && IsIslandSourceAllowed(src, allowedOrigins)) {
        attrs.push(`data-island-src="${EscapeAttribute(src)}"`);
    }
    if (input.Component && CUSTOM_ELEMENT_PATTERN.test(input.Component)) {
        attrs.push(`data-island-component="${EscapeAttribute(input.Component)}"`);
    }
    if (input.ResourceKey && ISLAND_RESOURCE_KEY_PATTERN.test(input.ResourceKey)) {
        attrs.push(`data-island-key="${EscapeAttribute(input.ResourceKey)}"`);
    }
    const action = input.ActionUrl ? SanitizeUrl(input.ActionUrl, { AllowContactSchemes: false }) : null;
    if (action && !action.startsWith('#') && IsIslandSourceAllowed(action, allowedOrigins)) {
        attrs.push(`data-island-action="${EscapeAttribute(action)}"`);
    }
    const slotText = input.SlotText?.trim();
    if (slotText) {
        attrs.push(`data-island-slot-text="${EscapeAttribute(slotText.slice(0, MAX_ISLAND_SLOT_TEXT_LENGTH))}"`);
    }
    if (input.WidgetCode && IsValidBlockType(input.WidgetCode)) {
        attrs.push(`data-island-widget-code="${EscapeAttribute(input.WidgetCode)}"`);
    }
    const convEvent = input.ConversionEventType?.trim();
    if (convEvent && ISLAND_CONVERSION_EVENT_PATTERN.test(convEvent)) {
        attrs.push(`data-island-conversion-event="${EscapeAttribute(convEvent)}"`);
    }
    if (input.Config && Object.keys(input.Config).length > 0) {
        const serializedConfig = input.ConfigAlreadySanitized ? input.Config : SanitizeJsonValue(input.Config);
        attrs.push(`data-island-config="${EscapeAttribute(JSON.stringify(serializedConfig))}"`);
    }
    return `<mj-page-island ${attrs.join(' ')}><div class="mjp-island-fallback">${input.FallbackHtml}</div></mj-page-island>`;
}

/** Re-exported escaping helper for block authors (same as {@link EscapeHtml}). */
export const EscapeBlockText = EscapeHtml;
