/**
 * @fileoverview `ValidatePageSpec` (structural + content-safety diagnostics) and
 * `SanitizePageSpec` (XSS-safe normalized copy) for `PageVersion.SpecJSON`.
 * @module @memberjunction/public-pages-core
 */
import { BlockRegistry, ContainsUnsafeMarkup, SanitizeJsonValue } from './block-registry.js';
import { IsSafeCssValue, IsSafeCssVariableName, SanitizeThemeTokenOverrides } from './css.js';
import { StripHtmlTags } from './escape.js';
import { ClonePageJson, IsPageJsonObject, ParsePageJson } from './json.js';
import type {
    IPageBlock,
    IPageSpec,
    IPageVariantOverride,
    PageJsonObject,
    PageJsonValue,
    PageSpecDiagnostic,
} from './types.js';

/** Newest page-spec schema version this package understands. */
export const CURRENT_PAGE_SPEC_SCHEMA_VERSION = 1; // Bumped only when the block AST shape changes incompatibly
/** Deepest nesting of `Children` allowed. */
export const MAX_BLOCK_NESTING_DEPTH = 8; // ResourceGuard: bounds SSR recursion; real layouts nest 2–3 levels
/** Most blocks (all levels, including variant `ReplaceBlocks`) allowed in one spec. */
export const MAX_BLOCKS_PER_PAGE = 500; // ResourceGuard: bounds SSR work and HTML size per request
/** Most split-test variant overrides per spec. */
export const MAX_VARIANT_OVERRIDES = 26; // ResourceGuard: A–Z arms; far beyond any statistically useful test
/** Most JSON-LD objects per spec. */
export const MAX_STRUCTURED_DATA_ITEMS = 20; // ResourceGuard: bounds inline JSON-LD payload size
/** Longest title or meta description override. */
export const MAX_TITLE_LENGTH = 300; // SEO practice: titles/descriptions beyond this are truncated by every search engine

/** Safe block IDs: a letter, then letters/digits/`_`/`-`, up to 64 chars (used in `id` attributes). */
const BLOCK_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** Safe layout identifiers. */
const LAYOUT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Longest accepted split-test variant key. */
export const MAX_VARIANT_KEY_LENGTH = 64; // Matches the MJ: Split Test Variants.VariantKey column width (NVARCHAR(64))
/** Split-test variant keys: a letter/digit, then letters/digits/`_`/`-`, up to {@link MAX_VARIANT_KEY_LENGTH} chars. */
const VARIANT_KEY_PATTERN = new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]{0,${MAX_VARIANT_KEY_LENGTH - 1}}$`);

/** True when `key` is a syntactically valid split-test variant key that fits the ORM column. */
export function IsValidVariantKey(key: string | null | undefined): key is string {
    return typeof key === 'string' && VARIANT_KEY_PATTERN.test(key);
}
/** Layout templates the core renderer styles explicitly (others render as single-column). */
export const KNOWN_PAGE_LAYOUTS: readonly string[] = ['single-column', 'split-hero', 'microsite-shell', 'landing', 'wide'];

/** Result of {@link ValidatePageSpec}. */
export interface PageSpecValidationResult {
    /** True when there are no `error` diagnostics. */
    Valid: boolean;
    Errors: PageSpecDiagnostic[];
    Warnings: PageSpecDiagnostic[];
    /** Structurally-typed spec when the top-level shape could be read (even with prop errors). */
    Spec: IPageSpec | null;
}

/** Options for validation/sanitization. */
export interface PageSpecOptions {
    /** Registry to resolve block types (default {@link BlockRegistry.Default}). */
    Registry?: BlockRegistry;
}

interface ValidationContext {
    Registry: BlockRegistry;
    Diagnostics: PageSpecDiagnostic[];
    SeenIDs: Set<string>;
    ArtifactBlockKeys: Set<string>;
    BlockCount: number;
}

function addDiagnostic(ctx: ValidationContext, severity: PageSpecDiagnostic['Severity'], code: string, path: string, message: string): void {
    ctx.Diagnostics.push({ Severity: severity, Code: code, Path: path, Message: message });
}

/**
 * Validates a page spec (object or JSON text). Reports structural problems, unknown block types,
 * duplicate/unsafe block IDs, nesting beyond {@link MAX_BLOCK_NESTING_DEPTH}, prop schema
 * violations, executable content (script, event handlers, `javascript:` URLs, `srcdoc`), unsafe
 * theme tokens, and malformed variant overrides or structured data.
 */
export function ValidatePageSpec(input: PageJsonValue | IPageSpec | string | null | undefined, options: PageSpecOptions = {}): PageSpecValidationResult {
    const ctx: ValidationContext = { Registry: options.Registry ?? BlockRegistry.Default, Diagnostics: [], SeenIDs: new Set(), ArtifactBlockKeys: new Set(), BlockCount: 0 };
    const root = readRoot(input, ctx);
    let spec: IPageSpec | null = null;
    if (root) {
        spec = validateRoot(root, ctx);
    }
    const errors = ctx.Diagnostics.filter((d) => d.Severity === 'error');
    return { Valid: errors.length === 0, Errors: errors, Warnings: ctx.Diagnostics.filter((d) => d.Severity === 'warning'), Spec: spec };
}

function readRoot(input: PageJsonValue | IPageSpec | string | null | undefined, ctx: ValidationContext): PageJsonObject | null {
    let value: PageJsonValue | IPageSpec | null | undefined = input;
    if (typeof input === 'string') {
        const parsed = ParsePageJson(input);
        if (!parsed.Ok) {
            addDiagnostic(ctx, 'error', 'SPEC_JSON_INVALID', '$', `SpecJSON is not valid JSON: ${parsed.Error}`);
            return null;
        }
        value = parsed.Value;
    }
    if (!isObjectLike(value)) {
        addDiagnostic(ctx, 'error', 'SPEC_NOT_OBJECT', '$', 'The page spec must be a JSON object.');
        return null;
    }
    return toJsonObject(value);
}

function isObjectLike(value: PageJsonValue | IPageSpec | null | undefined): value is PageJsonObject | IPageSpec {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Round-trips through JSON so typed interfaces become a plain {@link PageJsonObject}. */
function toJsonObject(value: PageJsonObject | IPageSpec): PageJsonObject {
    const parsed = ParsePageJson(JSON.stringify(value));
    return parsed.Ok && IsPageJsonObject(parsed.Value) ? parsed.Value : {};
}

function validateRoot(root: PageJsonObject, ctx: ValidationContext): IPageSpec | null {
    const schemaVersion = root['SchemaVersion'];
    if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
        addDiagnostic(ctx, 'error', 'SCHEMA_VERSION_INVALID', 'SchemaVersion', 'SchemaVersion must be a positive integer.');
    } else if (schemaVersion > CURRENT_PAGE_SPEC_SCHEMA_VERSION) {
        addDiagnostic(ctx, 'warning', 'SCHEMA_VERSION_NEWER', 'SchemaVersion', `SchemaVersion ${schemaVersion} is newer than ${CURRENT_PAGE_SPEC_SCHEMA_VERSION}; unknown fields are ignored.`);
    }
    validateLayout(root['Layout'], ctx);
    const blocksValue = root['Blocks'];
    if (!Array.isArray(blocksValue)) {
        addDiagnostic(ctx, 'error', 'BLOCKS_NOT_ARRAY', 'Blocks', 'Blocks must be an array.');
        return null;
    }
    const blocks = validateBlockList(blocksValue, 'Blocks', 1, ctx, ctx.SeenIDs);
    const spec: IPageSpec = { SchemaVersion: typeof schemaVersion === 'number' ? schemaVersion : CURRENT_PAGE_SPEC_SCHEMA_VERSION, Blocks: blocks };
    if (typeof root['Layout'] === 'string') spec.Layout = root['Layout'];
    const overrides = validateVariantOverrides(root['VariantOverrides'], ctx, blocks);
    if (overrides) spec.VariantOverrides = overrides;
    const tokens = validateThemeTokens(root['ThemeTokenOverrides'], ctx);
    if (tokens) spec.ThemeTokenOverrides = tokens;
    const structured = validateStructuredData(root['StructuredData'], ctx);
    if (structured) spec.StructuredData = structured;
    return spec;
}

function validateLayout(layout: PageJsonValue | undefined, ctx: ValidationContext): void {
    if (layout === undefined || layout === null) {
        return;
    }
    if (typeof layout !== 'string' || !LAYOUT_PATTERN.test(layout) || layout.length > 64) {
        addDiagnostic(ctx, 'error', 'LAYOUT_INVALID', 'Layout', 'Layout must be a short kebab-case identifier.');
    } else if (!KNOWN_PAGE_LAYOUTS.includes(layout)) {
        addDiagnostic(ctx, 'warning', 'LAYOUT_UNKNOWN', 'Layout', `Layout '${layout}' is not a core layout; it renders as single-column.`);
    }
}

function validateBlockList(values: PageJsonValue[], path: string, depth: number, ctx: ValidationContext, seenIDs: Set<string>): IPageBlock[] {
    if (depth > MAX_BLOCK_NESTING_DEPTH) {
        addDiagnostic(ctx, 'error', 'BLOCK_DEPTH_EXCEEDED', path, `Blocks may nest at most ${MAX_BLOCK_NESTING_DEPTH} levels deep.`);
        return [];
    }
    const blocks: IPageBlock[] = [];
    values.forEach((value, index) => {
        const block = validateBlock(value, `${path}[${index}]`, depth, ctx, seenIDs);
        if (block) blocks.push(block);
    });
    return blocks;
}

function validateBlock(value: PageJsonValue, path: string, depth: number, ctx: ValidationContext, seenIDs: Set<string>): IPageBlock | null {
    ctx.BlockCount++;
    if (ctx.BlockCount === MAX_BLOCKS_PER_PAGE + 1) {
        addDiagnostic(ctx, 'error', 'TOO_MANY_BLOCKS', path, `A page may contain at most ${MAX_BLOCKS_PER_PAGE} blocks.`);
    }
    if (!IsPageJsonObject(value)) {
        addDiagnostic(ctx, 'error', 'BLOCK_NOT_OBJECT', path, 'Each block must be an object.');
        return null;
    }
    const id = validateBlockID(value['ID'], path, ctx, seenIDs);
    const type = typeof value['Type'] === 'string' ? value['Type'] : '';
    const props = IsPageJsonObject(value['Props']) ? value['Props'] : {};
    if (value['Props'] !== undefined && !IsPageJsonObject(value['Props'])) {
        addDiagnostic(ctx, 'error', 'PROPS_NOT_OBJECT', `${path}.Props`, 'Props must be an object.');
    }
    const definition = ctx.Registry.Get(type);
    if (!definition) {
        addDiagnostic(ctx, 'error', 'BLOCK_TYPE_UNKNOWN', `${path}.Type`, `Block type '${type}' is not registered.`);
    } else {
        if (definition.Type === 'artifact-embed') {
            const key = id.toLowerCase();
            if (ctx.ArtifactBlockKeys.has(key)) {
                addDiagnostic(ctx, 'error', 'BLOCK_ID_DUPLICATE', `${path}.ID`, 'Artifact block IDs must be unique across all variants.');
            }
            ctx.ArtifactBlockKeys.add(key);
        }
        ctx.Diagnostics.push(...ctx.Registry.ValidateProps(type, props, path));
    }
    const block: IPageBlock = { ID: id, Type: type, Props: props };
    validateBlockExtras(value, block, path, depth, ctx, seenIDs, definition?.AcceptsChildren === true);
    return block;
}

function validateBlockID(value: PageJsonValue | undefined, path: string, ctx: ValidationContext, seenIDs: Set<string>): string {
    if (typeof value !== 'string' || !BLOCK_ID_PATTERN.test(value)) {
        addDiagnostic(ctx, 'error', 'BLOCK_ID_INVALID', `${path}.ID`, 'Block ID must start with a letter and use only letters, digits, _ or - (max 64).');
        return typeof value === 'string' ? value : '';
    }
    if (seenIDs.has(value)) {
        addDiagnostic(ctx, 'error', 'BLOCK_ID_DUPLICATE', `${path}.ID`, `Block ID '${value}' is used more than once.`);
    }
    seenIDs.add(value);
    return value;
}

function validateBlockExtras(
    value: PageJsonObject,
    block: IPageBlock,
    path: string,
    depth: number,
    ctx: ValidationContext,
    seenIDs: Set<string>,
    acceptsChildren: boolean,
): void {
    if (typeof value['Variant'] === 'string') {
        block.Variant = value['Variant'];
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(value['Variant'])) {
            addDiagnostic(ctx, 'warning', 'BLOCK_VARIANT_INVALID', `${path}.Variant`, 'Variant must be a short kebab-case name; it will be ignored.');
        }
    }
    if (typeof value['Hidden'] === 'boolean') {
        block.Hidden = value['Hidden'];
    }
    const children = value['Children'];
    if (children === undefined || children === null) {
        return;
    }
    if (!Array.isArray(children)) {
        addDiagnostic(ctx, 'error', 'CHILDREN_NOT_ARRAY', `${path}.Children`, 'Children must be an array.');
        return;
    }
    if (!acceptsChildren && children.length > 0) {
        addDiagnostic(ctx, 'warning', 'CHILDREN_IGNORED', `${path}.Children`, `Block type '${block.Type}' does not render children.`);
    }
    block.Children = validateBlockList(children, `${path}.Children`, depth + 1, ctx, seenIDs);
}

function collectBlockIndex(blocks: IPageBlock[], out = new Map<string, IPageBlock>()): Map<string, IPageBlock> {
    for (const block of blocks) {
        out.set(block.ID, block);
        if (block.Children) collectBlockIndex(block.Children, out);
    }
    return out;
}

function validateVariantOverrides(value: PageJsonValue | undefined, ctx: ValidationContext, blocks: IPageBlock[]): Record<string, IPageVariantOverride> | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (!IsPageJsonObject(value)) {
        addDiagnostic(ctx, 'error', 'VARIANT_OVERRIDES_INVALID', 'VariantOverrides', 'VariantOverrides must be an object keyed by VariantKey.');
        return null;
    }
    const entries = Object.entries(value);
    if (entries.length > MAX_VARIANT_OVERRIDES) {
        addDiagnostic(ctx, 'error', 'TOO_MANY_VARIANTS', 'VariantOverrides', `At most ${MAX_VARIANT_OVERRIDES} variant overrides are allowed.`);
    }
    const index = collectBlockIndex(blocks);
    const result: Record<string, IPageVariantOverride> = {};
    for (const [key, override] of entries) {
        const path = `VariantOverrides.${key}`;
        if (!VARIANT_KEY_PATTERN.test(key)) {
            addDiagnostic(ctx, 'error', 'VARIANT_KEY_INVALID', path, `Variant keys use letters, digits, _ or - (max ${MAX_VARIANT_KEY_LENGTH}).`);
            continue;
        }
        if (!IsPageJsonObject(override)) {
            addDiagnostic(ctx, 'error', 'VARIANT_OVERRIDE_INVALID', path, 'Each variant override must be an object.');
            continue;
        }
        result[key] = validateVariantOverride(override, path, ctx, index);
    }
    return result;
}

/**
 * Block-ID index a variant's `HiddenBlockIDs` / `BlockPropOverrides` target. `ApplyVariantOverrides`
 * swaps in a non-empty `ReplaceBlocks` tree BEFORE hiding/patching, so the replacement tree (not the
 * control layout) is what those IDs and prop schemas must be checked against. Only blocks whose
 * type resolves count — exactly what {@link SanitizePageSpec} keeps — so a replacement made only of
 * unknown blocks falls back to the control layout here just as it does at render time.
 */
function variantTargetIndex(replaceBlocks: IPageBlock[] | undefined, controlIndex: Map<string, IPageBlock>, registry: BlockRegistry): Map<string, IPageBlock> {
    const effective = knownBlocks(replaceBlocks ?? [], registry);
    return effective.length > 0 ? collectBlockIndex(effective) : controlIndex;
}

/** Blocks (recursively) whose type resolves in `registry`, with the canonical type applied. */
function knownBlocks(blocks: IPageBlock[], registry: BlockRegistry): IPageBlock[] {
    const out: IPageBlock[] = [];
    for (const block of blocks) {
        const type = registry.ResolveType(block?.Type);
        if (!type) continue;
        const known: IPageBlock = { ...block, Type: type };
        if (block.Children) known.Children = knownBlocks(block.Children, registry);
        out.push(known);
    }
    return out;
}

function validateVariantOverride(value: PageJsonObject, path: string, ctx: ValidationContext, controlIndex: Map<string, IPageBlock>): IPageVariantOverride {
    const override: IPageVariantOverride = {};
    const replace = value['ReplaceBlocks'];
    if (Array.isArray(replace)) {
        override.ReplaceBlocks = validateBlockList(replace, `${path}.ReplaceBlocks`, 1, ctx, new Set<string>());
    } else if (replace !== undefined && replace !== null) {
        addDiagnostic(ctx, 'error', 'VARIANT_REPLACE_INVALID', `${path}.ReplaceBlocks`, 'ReplaceBlocks must be an array of blocks.');
    }
    const index = variantTargetIndex(override.ReplaceBlocks, controlIndex, ctx.Registry);
    const layoutName = index === controlIndex ? 'control layout' : 'ReplaceBlocks layout';
    for (const field of ['Title', 'MetaDescription'] as const) {
        const text = value[field];
        if (text === undefined || text === null) continue;
        if (typeof text !== 'string' || text.length > MAX_TITLE_LENGTH || ContainsUnsafeMarkup(text)) {
            addDiagnostic(ctx, 'error', 'VARIANT_TEXT_INVALID', `${path}.${field}`, `${field} must be safe text of at most ${MAX_TITLE_LENGTH} characters.`);
        } else {
            override[field] = text;
        }
    }
    const hidden = value['HiddenBlockIDs'];
    if (Array.isArray(hidden)) {
        override.HiddenBlockIDs = hidden.filter((id): id is string => typeof id === 'string');
        for (const id of override.HiddenBlockIDs.filter((h) => !index.has(h))) {
            addDiagnostic(ctx, 'warning', 'VARIANT_BLOCK_UNKNOWN', `${path}.HiddenBlockIDs`, `Block '${id}' does not exist on the ${layoutName}.`);
        }
    } else if (hidden !== undefined && hidden !== null) {
        addDiagnostic(ctx, 'error', 'VARIANT_HIDDEN_INVALID', `${path}.HiddenBlockIDs`, 'HiddenBlockIDs must be an array of block IDs.');
    }
    validatePropOverrides(value['BlockPropOverrides'], `${path}.BlockPropOverrides`, ctx, index, override, layoutName);
    return override;
}

function validatePropOverrides(
    value: PageJsonValue | undefined,
    path: string,
    ctx: ValidationContext,
    index: Map<string, IPageBlock>,
    override: IPageVariantOverride,
    layoutName: string,
): void {
    if (value === undefined || value === null) {
        return;
    }
    if (!IsPageJsonObject(value)) {
        addDiagnostic(ctx, 'error', 'VARIANT_PROPS_INVALID', path, 'BlockPropOverrides must map block IDs to prop objects.');
        return;
    }
    override.BlockPropOverrides = {};
    for (const [blockID, props] of Object.entries(value)) {
        const block = index.get(blockID);
        if (ctx.Registry.ResolveType(block?.Type) === 'artifact-embed' || ctx.ArtifactBlockKeys.has(blockID.toLowerCase())) {
            addDiagnostic(ctx, 'error', 'ARTIFACT_EMBED_OVERRIDE_FORBIDDEN', `${path}.${blockID}`,
                'Artifact embeds require complete ReplaceBlocks entries.');
            continue;
        }
        if (!IsPageJsonObject(props)) {
            addDiagnostic(ctx, 'error', 'VARIANT_PROPS_INVALID', `${path}.${blockID}`, 'Prop overrides must be an object.');
            continue;
        }
        if (!block) {
            addDiagnostic(ctx, 'warning', 'VARIANT_BLOCK_UNKNOWN', `${path}.${blockID}`, `Block '${blockID}' does not exist on the ${layoutName}.`);
        } else if (ctx.Registry.Has(block.Type)) {
            ctx.Diagnostics.push(...ctx.Registry.ValidateProps(block.Type, props, `${path}.${blockID}`, true).map((d) => ({ ...d, Path: d.Path.replace('.Props', '') })));
        }
        override.BlockPropOverrides[blockID] = props;
    }
}

function validateThemeTokens(value: PageJsonValue | undefined, ctx: ValidationContext): Record<string, string> | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (!IsPageJsonObject(value)) {
        addDiagnostic(ctx, 'error', 'THEME_TOKENS_INVALID', 'ThemeTokenOverrides', 'ThemeTokenOverrides must map --mj-* names to CSS values.');
        return null;
    }
    const tokens: Record<string, string> = {};
    for (const [name, tokenValue] of Object.entries(value)) {
        const path = `ThemeTokenOverrides.${name}`;
        if (!IsSafeCssVariableName(name)) {
            addDiagnostic(ctx, 'error', 'THEME_TOKEN_NAME_INVALID', path, `'${name}' is not an allowed --mj-* custom property name.`);
        } else if (typeof tokenValue !== 'string' || !IsSafeCssValue(tokenValue)) {
            addDiagnostic(ctx, 'error', 'THEME_TOKEN_VALUE_UNSAFE', path, 'Value contains characters or functions that are not allowed in a theme token.');
        } else {
            tokens[name] = tokenValue;
        }
    }
    return tokens;
}

function validateStructuredData(value: PageJsonValue | undefined, ctx: ValidationContext): PageJsonObject[] | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (!Array.isArray(value)) {
        addDiagnostic(ctx, 'error', 'STRUCTURED_DATA_INVALID', 'StructuredData', 'StructuredData must be an array of JSON-LD objects.');
        return null;
    }
    if (value.length > MAX_STRUCTURED_DATA_ITEMS) {
        addDiagnostic(ctx, 'error', 'STRUCTURED_DATA_TOO_LARGE', 'StructuredData', `At most ${MAX_STRUCTURED_DATA_ITEMS} JSON-LD objects are allowed.`);
    }
    const items: PageJsonObject[] = [];
    value.forEach((item, index) => {
        if (!IsPageJsonObject(item)) {
            addDiagnostic(ctx, 'error', 'STRUCTURED_DATA_ITEM_INVALID', `StructuredData[${index}]`, 'Each JSON-LD entry must be an object.');
        } else {
            if (!('@type' in item)) {
                addDiagnostic(ctx, 'warning', 'STRUCTURED_DATA_NO_TYPE', `StructuredData[${index}]`, 'JSON-LD entry has no @type.');
            }
            items.push(item);
        }
    });
    return items;
}

/**
 * Returns an XSS-safe copy of a spec: unknown block types and invalid IDs dropped, duplicate IDs
 * dropped, nesting clamped, every prop sanitized through its block schema (rich text through the
 * allowlist HTML sanitizer, URLs through the safe-URL policy), unsafe theme tokens removed,
 * variant overrides sanitized the same way, and JSON-LD strings stripped of markup.
 */
export function SanitizePageSpec(spec: IPageSpec, options: PageSpecOptions = {}): IPageSpec {
    const registry = options.Registry ?? BlockRegistry.Default;
    const seen = new Set<string>();
    const artifacts = new Map<string, IPageBlock>();
    const blocks = sanitizeBlocks(spec?.Blocks ?? [], registry, 1, seen, artifacts);
    const clean: IPageSpec = { SchemaVersion: Number.isInteger(spec?.SchemaVersion) && spec.SchemaVersion > 0 ? spec.SchemaVersion : CURRENT_PAGE_SPEC_SCHEMA_VERSION, Blocks: blocks };
    if (typeof spec?.Layout === 'string' && LAYOUT_PATTERN.test(spec.Layout) && spec.Layout.length <= 64) {
        clean.Layout = spec.Layout;
    }
    const tokens = SanitizeThemeTokenOverrides(spec?.ThemeTokenOverrides).Tokens;
    if (Object.keys(tokens).length > 0) {
        clean.ThemeTokenOverrides = tokens;
    }
    const structured = (spec?.StructuredData ?? []).filter((item) => IsPageJsonObject(item)).slice(0, MAX_STRUCTURED_DATA_ITEMS);
    if (structured.length > 0) {
        clean.StructuredData = structured.map((item) => SanitizeJsonValue(ClonePageJson(item))).filter(IsPageJsonObject);
    }
    const overrides = sanitizeVariantOverrides(spec?.VariantOverrides, registry, collectBlockIndex(blocks), artifacts);
    if (overrides) {
        clean.VariantOverrides = overrides;
    }
    return clean;
}

function sanitizeBlocks(blocks: IPageBlock[], registry: BlockRegistry, depth: number, seen: Set<string>,
    artifacts: Map<string, IPageBlock>): IPageBlock[] {
    if (depth > MAX_BLOCK_NESTING_DEPTH || !Array.isArray(blocks)) {
        return [];
    }
    const out: IPageBlock[] = [];
    for (const block of blocks) {
        const type = registry.ResolveType(block?.Type);
        if (!type || typeof block.ID !== 'string' || !BLOCK_ID_PATTERN.test(block.ID)) continue;
        // A model selected by occurrence ID must never be shared across variants, even on direct SSR.
        const key = block.ID.toLowerCase();
        const duplicate = type === 'artifact-embed' ? artifacts.get(key) : undefined;
        if (duplicate) duplicate.Props = {};
        if (seen.has(block.ID) || seen.size >= MAX_BLOCKS_PER_PAGE) continue;
        seen.add(block.ID);
        const clean: IPageBlock = { ID: block.ID, Type: type, Props: registry.SanitizeProps(type, IsPageJsonObject(block.Props) ? block.Props : {}) };
        if (duplicate) clean.Props = {};
        else if (type === 'artifact-embed') artifacts.set(key, clean);
        if (typeof block.Variant === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(block.Variant)) clean.Variant = block.Variant;
        if (block.Hidden === true) clean.Hidden = true;
        if (Array.isArray(block.Children) && block.Children.length > 0) {
            clean.Children = sanitizeBlocks(block.Children, registry, depth + 1, seen, artifacts);
        }
        out.push(clean);
    }
    return out;
}

function sanitizeVariantOverrides(
    overrides: Record<string, IPageVariantOverride> | undefined,
    registry: BlockRegistry,
    index: Map<string, IPageBlock>,
    artifacts: Map<string, IPageBlock>,
): Record<string, IPageVariantOverride> | null {
    if (!overrides || typeof overrides !== 'object') {
        return null;
    }
    const result: Record<string, IPageVariantOverride> = {};
    for (const [key, override] of Object.entries(overrides).slice(0, MAX_VARIANT_OVERRIDES)) {
        if (!VARIANT_KEY_PATTERN.test(key) || !override || typeof override !== 'object') {
            continue;
        }
        result[key] = sanitizeVariantOverride(override, registry, index, artifacts);
    }
    return Object.keys(result).length > 0 ? result : null;
}

function sanitizeVariantOverride(override: IPageVariantOverride, registry: BlockRegistry, controlIndex: Map<string, IPageBlock>,
    artifacts: Map<string, IPageBlock>): IPageVariantOverride {
    const clean: IPageVariantOverride = {};
    if (Array.isArray(override.ReplaceBlocks)) {
        clean.ReplaceBlocks = sanitizeBlocks(override.ReplaceBlocks, registry, 1, new Set<string>(), artifacts);
    }
    const index = variantTargetIndex(clean.ReplaceBlocks, controlIndex, registry);
    for (const field of ['Title', 'MetaDescription'] as const) {
        const text = override[field];
        if (typeof text === 'string' && !ContainsUnsafeMarkup(text)) {
            clean[field] = StripHtmlTags(text).slice(0, MAX_TITLE_LENGTH);
        }
    }
    if (Array.isArray(override.HiddenBlockIDs)) {
        clean.HiddenBlockIDs = override.HiddenBlockIDs.filter((id) => typeof id === 'string' && BLOCK_ID_PATTERN.test(id));
    }
    if (override.BlockPropOverrides && typeof override.BlockPropOverrides === 'object') {
        clean.BlockPropOverrides = {};
        for (const [blockID, props] of Object.entries(override.BlockPropOverrides)) {
            const block = index.get(blockID);
            if (block && registry.ResolveType(block.Type) !== 'artifact-embed' && IsPageJsonObject(props)) {
                clean.BlockPropOverrides[blockID] = registry.SanitizeProps(block.Type, props);
            }
        }
    }
    return clean;
}

/** Parses, validates, and sanitizes SpecJSON text in one call. */
export function ParseAndSanitizePageSpec(specJson: string, options: PageSpecOptions = {}): { Validation: PageSpecValidationResult; Spec: IPageSpec | null } {
    const validation = ValidatePageSpec(specJson, options);
    return { Validation: validation, Spec: validation.Spec ? SanitizePageSpec(validation.Spec, options) : null };
}
