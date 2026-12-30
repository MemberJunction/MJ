/**
 * @fileoverview Pure, Angular-free editing helpers for `IPageSpec` documents.
 *
 * Every mutating helper returns a NEW spec (the input is never modified), so the editor widgets can
 * hold the spec as immutable state and emit a fresh object on every change. All validation and
 * sanitization stays in `@memberjunction/public-pages-core`; these helpers only shape edits.
 *
 * @module @memberjunction/ng-pages
 */
import type { MJPageVersionEntity } from '@memberjunction/core-entities';
import {
    BlockCategory,
    BlockPropKind,
    BlockPropSchema,
    BlockRegistry,
    ClonePageJson,
    CURRENT_PAGE_SPEC_SCHEMA_VERSION,
    IBlockDefinition,
    IPageBlock,
    IPageSpec,
    IPageVariantOverride,
    IsPageJsonArray,
    IsPageJsonObject,
    IsValidVariantKey as IsCoreValidVariantKey,
    PageJsonObject,
    PageJsonValue,
    ParsePageJson,
    ValidatePageSpec,
} from '@memberjunction/public-pages-core';

/** Layout template every new page starts with (the core renderer styles it explicitly). */
export const DEFAULT_PAGE_LAYOUT = 'single-column';

/** Block IDs follow the same rule `ValidatePageSpec` enforces (letter first, then `[A-Za-z0-9_-]`). */
const BLOCK_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** Palette heading per block category. Exhaustive over the core `BlockCategory` union. */
export const BLOCK_CATEGORY_LABELS: Readonly<Record<BlockCategory, string>> = {
    layout: 'Layout',
    content: 'Content',
    conversion: 'Conversion',
    embed: 'Embeds',
    navigation: 'Navigation',
};

/** One block type offered in the editor palette. */
export interface PaletteBlockOption {
    Type: string;
    DisplayName: string;
    Description: string;
    Icon?: string;
}

/** A palette group (one per block category that has at least one registered block). */
export interface PaletteGroup {
    Category: BlockCategory;
    Label: string;
    Blocks: PaletteBlockOption[];
}

/** Editor descriptor for one sub-field of an `object-list` item. */
export interface BlockPropItemField {
    Key: string;
    Label: string;
    Kind: BlockPropKind;
    EnumValues: string[];
}

/** Editor descriptor for one block prop, derived from the block's registered schema. */
export interface BlockPropField {
    Key: string;
    Label: string;
    Kind: BlockPropKind;
    Description: string;
    Required: boolean;
    EnumValues: string[];
    Items: BlockPropItemField[];
    Value: PageJsonValue | undefined;
}

/** Outcome of parsing user-entered JSON. */
export type JsonInputResult = { Ok: true; Value: PageJsonValue } | { Ok: false; Error: string };

/** A blank spec at the current schema version. */
export function CreateEmptyPageSpec(): IPageSpec {
    return { SchemaVersion: CURRENT_PAGE_SPEC_SCHEMA_VERSION, Layout: DEFAULT_PAGE_LAYOUT, Blocks: [] };
}

/** Deep copy of a spec. Specs are pure JSON, so a JSON round trip is exact. */
export function ClonePageSpec(spec: IPageSpec): IPageSpec {
    return JSON.parse(JSON.stringify(spec)) as IPageSpec;
}

/**
 * Reads `PageVersion.SpecJSON` text into a spec. Falls back to an empty spec when the text is
 * missing or so malformed that its top-level shape cannot be read.
 */
export function ParsePageSpecText(text: string | null | undefined, registry: BlockRegistry = BlockRegistry.Default): IPageSpec {
    if (!text || !text.trim()) {
        return CreateEmptyPageSpec();
    }
    const result = ValidatePageSpec(text, { Registry: registry });
    return result.Spec ? ClonePageSpec(result.Spec) : CreateEmptyPageSpec();
}

/** Palette groups in category order, each holding the registry's blocks for that category. */
export function BuildBlockPalette(registry: BlockRegistry): PaletteGroup[] {
    const categories = Object.keys(BLOCK_CATEGORY_LABELS) as BlockCategory[];
    const definitions = registry.List();
    return categories
        .map((category) => ({
            Category: category,
            Label: BLOCK_CATEGORY_LABELS[category],
            Blocks: definitions
                .filter((d) => d.Category === category && d.Deprecated !== true)
                .map((d) => ({ Type: d.Type, DisplayName: d.DisplayName, Description: d.Description ?? '', Icon: d.Icon })),
        }))
        .filter((group) => group.Blocks.length > 0);
}

/**
 * Block-ID equality. Block IDs are case-sensitive spec identifiers chosen by the author
 * (`hero-1`), NOT database UUIDs, so an exact string comparison is correct here — `UUIDsEqual`
 * would wrongly treat `Hero-1` and `hero-1` as the same block.
 */
export function IsSameBlockID(a: string | null | undefined, b: string | null | undefined): boolean {
    return typeof a === 'string' && typeof b === 'string' && a === b;
}

/** Every block ID in a block tree (children included). */
export function CollectBlockIDs(blocks: IPageBlock[], into: Set<string> = new Set<string>()): Set<string> {
    for (const block of blocks) {
        into.add(block.ID);
        if (block.Children?.length) {
            CollectBlockIDs(block.Children, into);
        }
    }
    return into;
}

/** A unique, validator-compliant block ID derived from the block type (`hero-1`, `hero-2`, …). */
export function GenerateBlockID(type: string, spec: IPageSpec): string {
    return allocateBlockID(type, reservedBlockIDs(spec));
}

function reservedBlockIDs(spec: IPageSpec): Set<string> {
    const ids = CollectBlockIDs(spec.Blocks);
    for (const variant of Object.values(spec.VariantOverrides ?? {})) {
        CollectBlockIDs(variant.ReplaceBlocks ?? [], ids);
    }
    // Signed artifact recipe keys are case insensitive across the complete authored spec.
    return new Set([...ids].map(id => id.toLowerCase()));
}

function allocateBlockID(type: string, used: Set<string>): string {
    const slug = type.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z]+/, '').slice(0, 48) || 'block';
    let counter = 1;
    while (used.has(`${slug.toLowerCase()}-${counter}`)) {
        counter++;
    }
    const candidate = `${slug}-${counter}`;
    const id = BLOCK_ID_PATTERN.test(candidate) ? candidate : `block-${counter}`;
    used.add(id.toLowerCase());
    return id;
}

/** Finds a block (at any depth) by ID. */
export function FindBlock(blocks: IPageBlock[], blockID: string | null | undefined): IPageBlock | null {
    if (!blockID) {
        return null;
    }
    for (const block of blocks) {
        if (IsSameBlockID(block.ID, blockID)) {
            return block;
        }
        const child = block.Children?.length ? FindBlock(block.Children, blockID) : null;
        if (child) {
            return child;
        }
    }
    return null;
}

/** Appends a new block of `type` (with its schema defaults) and returns the new spec + block ID. */
export function AddBlockToSpec(spec: IPageSpec, registry: BlockRegistry, type: string): { Spec: IPageSpec; BlockID: string } | null {
    const canonical = registry.ResolveType(type);
    if (!canonical) {
        return null;
    }
    const next = ClonePageSpec(spec);
    const id = GenerateBlockID(canonical, next);
    // A newly selected artifact stays private until the author explicitly opts into public disclosure.
    const props = canonical === 'artifact-embed'
        ? { ArtifactID: '', VersionID: '', Audience: 'Authenticated', EmbedChrome: 'content-only' }
        : registry.CreateDefaultProps(canonical);
    next.Blocks.push({ ID: id, Type: canonical, Props: props });
    return { Spec: next, BlockID: id };
}

/** Duplicate a top-level block and assign each nested occurrence its own new ID. */
export function DuplicateBlockInSpec(spec: IPageSpec, blockID: string): { Spec: IPageSpec; BlockID: string } | null {
    const index = spec.Blocks.findIndex(block => IsSameBlockID(block.ID, blockID));
    if (index < 0) return null;
    const next = ClonePageSpec(spec);
    const used = reservedBlockIDs(spec);
    const copy = JSON.parse(JSON.stringify(spec.Blocks[index])) as IPageBlock;
    next.Blocks.splice(index + 1, 0, copy);
    function renew(block: IPageBlock): void {
        block.ID = allocateBlockID(block.Type, used);
        block.Children?.forEach(renew);
    }
    renew(copy);
    return { Spec: next, BlockID: copy.ID };
}

/** Moves a top-level block up (`delta < 0`) or down (`delta > 0`). Out-of-range moves are no-ops. */
export function MoveBlockInSpec(spec: IPageSpec, blockID: string, delta: number): IPageSpec {
    const next = ClonePageSpec(spec);
    const from = next.Blocks.findIndex((b) => IsSameBlockID(b.ID, blockID));
    const to = from + delta;
    if (from < 0 || to < 0 || to >= next.Blocks.length) {
        return next;
    }
    const [moved] = next.Blocks.splice(from, 1);
    next.Blocks.splice(to, 0, moved);
    return next;
}

/** Removes a block (at any depth) plus every variant override that referenced it. */
export function RemoveBlockFromSpec(spec: IPageSpec, blockID: string): IPageSpec {
    const next = ClonePageSpec(spec);
    next.Blocks = removeBlockRecursive(next.Blocks, blockID);
    for (const override of Object.values(next.VariantOverrides ?? {})) {
        if (override.HiddenBlockIDs) {
            override.HiddenBlockIDs = override.HiddenBlockIDs.filter((id) => !IsSameBlockID(id, blockID));
        }
        if (override.BlockPropOverrides && isSafePropertyKey(blockID) && Object.prototype.hasOwnProperty.call(override.BlockPropOverrides, blockID)) {
            delete override.BlockPropOverrides[blockID];
        }
    }
    return next;
}

/** Rejects prototype-polluting keys before bracket indexing or deletion. */
function isSafePropertyKey(key: string | null | undefined): key is string {
    return typeof key === 'string' && key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function removeBlockRecursive(blocks: IPageBlock[], blockID: string): IPageBlock[] {
    return blocks
        .filter((b) => !IsSameBlockID(b.ID, blockID))
        .map((b) => (b.Children?.length ? { ...b, Children: removeBlockRecursive(b.Children, blockID) } : b));
}

/** Sets one prop on a block; `undefined` removes the prop. */
/** Replaces the full `Props` object of the block matching `blockID`, returning a fresh spec copy. */
export function ReplaceBlockProps(spec: IPageSpec, blockID: string, props: PageJsonObject): IPageSpec {
    const next = ClonePageSpec(spec);
    const block = FindBlock(next.Blocks, blockID);
    if (block) {
        block.Props = ClonePageJson(props);
    }
    return next;
}

export function SetBlockProp(spec: IPageSpec, blockID: string, key: string, value: PageJsonValue | undefined): IPageSpec {
    const next = ClonePageSpec(spec);
    if (!isSafePropertyKey(key)) {
        return next;
    }
    const block = FindBlock(next.Blocks, blockID);
    if (!block) {
        return next;
    }
    if (value === undefined) {
        if (Object.prototype.hasOwnProperty.call(block.Props, key)) {
            delete block.Props[key];
        }
    } else {
        Object.defineProperty(block.Props, key, {
            value,
            writable: true,
            enumerable: true,
            configurable: true,
        });
    }
    return next;
}

/** Editor descriptors for every prop in a block's schema, paired with the block's current values. */
export function BuildPropFields(definition: IBlockDefinition, props: PageJsonObject): BlockPropField[] {
    return Object.entries(definition.Props).map(([key, schema]) => ({
        Key: key,
        Label: schema.Label ?? key,
        Kind: schema.Kind,
        Description: schema.Description ?? '',
        Required: schema.Required === true,
        EnumValues: [...(schema.EnumValues ?? [])],
        Items: buildItemFields(schema),
        Value: props[key],
    }));
}

function buildItemFields(schema: BlockPropSchema): BlockPropItemField[] {
    if (schema.Kind !== 'object-list' || !schema.Items) {
        return [];
    }
    return Object.entries(schema.Items).map(([key, item]) => ({
        Key: key,
        Label: item.Label ?? key,
        Kind: item.Kind,
        EnumValues: [...(item.EnumValues ?? [])],
    }));
}

/** A fresh `object-list` item built from the item schema defaults. */
export function CreateObjectListItem(definition: IBlockDefinition, propKey: string): PageJsonObject {
    const items = definition.Props[propKey]?.Items ?? {};
    const item: PageJsonObject = {};
    for (const [key, schema] of Object.entries(items)) {
        if (schema.Default !== undefined) {
            item[key] = schema.Default;
        } else if (schema.Kind === 'boolean') {
            item[key] = false;
        } else if (schema.Kind !== 'number' && schema.Kind !== 'json' && schema.Kind !== 'object-list' && schema.Kind !== 'string-list') {
            item[key] = '';
        }
    }
    return item;
}

/** Text shown in a text/number input for a prop value. */
export function PropValueAsText(value: PageJsonValue | undefined): string {
    if (typeof value === 'string') {
        return value;
    }
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

/** Checkbox state for a prop value. */
export function PropValueAsBoolean(value: PageJsonValue | undefined): boolean {
    return value === true;
}

/** The string items of a `string-list` prop value. */
export function PropValueAsStringList(value: PageJsonValue | undefined): string[] {
    return IsPageJsonArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The object items of an `object-list` prop value. */
export function PropValueAsObjectList(value: PageJsonValue | undefined): PageJsonObject[] {
    return IsPageJsonArray(value) ? value.filter((v): v is PageJsonObject => IsPageJsonObject(v)) : [];
}

/** Pretty JSON for a JSON textarea (empty string for an absent value). */
export function FormatJsonValue(value: PageJsonValue | undefined): string {
    return value === undefined ? '' : JSON.stringify(value, null, 2);
}

/** Parses user-entered JSON without ever throwing. */
export function ParseJsonInput(text: string): JsonInputResult {
    const parsed = ParsePageJson(text);
    return parsed.Ok ? { Ok: true, Value: parsed.Value } : { Ok: false, Error: parsed.Error };
}

/** Parses a number input; `undefined` for blank, `null` for something that is not a finite number. */
export function ParseNumberInput(text: string): number | undefined | null {
    const trimmed = text.trim();
    if (!trimmed) {
        return undefined;
    }
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : null;
}

/**
 * True when a variant key satisfies the validator's key rule (delegates to
 * `@memberjunction/public-pages-core`, so keys stay within `MJ: Split Test Variants.VariantKey`).
 */
export function IsValidVariantKey(key: string | null | undefined): key is string {
    return IsCoreValidVariantKey(key);
}

/** Adds an empty override for `key` (no-op if it exists or the key is invalid). */
export function AddVariantOverride(spec: IPageSpec, key: string): IPageSpec {
    const next = ClonePageSpec(spec);
    if (!isSafePropertyKey(key) || !IsValidVariantKey(key)) {
        return next;
    }
    next.VariantOverrides = next.VariantOverrides ?? {};
    if (!Object.prototype.hasOwnProperty.call(next.VariantOverrides, key)) {
        next.VariantOverrides[key] = {};
    }
    return next;
}

/** Removes the override for `key`; drops `VariantOverrides` entirely when it becomes empty. */
export function RemoveVariantOverride(spec: IPageSpec, key: string): IPageSpec {
    const next = ClonePageSpec(spec);
    if (next.VariantOverrides && isSafePropertyKey(key) && Object.prototype.hasOwnProperty.call(next.VariantOverrides, key)) {
        delete next.VariantOverrides[key];
        if (Object.keys(next.VariantOverrides).length === 0) {
            delete next.VariantOverrides;
        }
    }
    return next;
}

/** Applies a patch function to a fresh copy of one variant override (created on demand). */
function patchVariant(spec: IPageSpec, key: string, patch: (override: IPageVariantOverride) => void): IPageSpec {
    if (!isSafePropertyKey(key) || !IsValidVariantKey(key)) {
        return ClonePageSpec(spec);
    }
    const next = AddVariantOverride(spec, key);
    const overrides = next.VariantOverrides;
    const existing = overrides && Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : undefined;
    const updated: IPageVariantOverride = existing ? { ...existing } : {};
    patch(updated);
    if (overrides) {
        overrides[key] = updated;
    }
    return next;
}

/** Sets (or clears, for blank text) a variant's Title or MetaDescription override. */
export function SetVariantText(spec: IPageSpec, key: string, field: 'Title' | 'MetaDescription', text: string): IPageSpec {
    return patchVariant(spec, key, (override) => {
        if (text.trim()) {
            override[field] = text;
        } else {
            delete override[field];
        }
    });
}

/** Hides or shows a block in one variant. */
export function SetVariantBlockHidden(spec: IPageSpec, key: string, blockID: string, hidden: boolean): IPageSpec {
    return patchVariant(spec, key, (override) => {
        const ids = (override.HiddenBlockIDs ?? []).filter((id) => !IsSameBlockID(id, blockID));
        if (hidden) {
            ids.push(blockID);
        }
        if (ids.length) {
            override.HiddenBlockIDs = ids;
        } else {
            delete override.HiddenBlockIDs;
        }
    });
}

/** Sets (or clears, for `null`/empty) a block's prop overrides in one variant. */
export function SetVariantBlockPropOverrides(spec: IPageSpec, key: string, blockID: string, overrides: PageJsonObject | null): IPageSpec {
    if (!isSafePropertyKey(blockID)) {
        return ClonePageSpec(spec);
    }
    return patchVariant(spec, key, (override) => {
        const map: Record<string, PageJsonObject> = { ...(override.BlockPropOverrides ?? {}) };
        if (overrides && Object.keys(overrides).length > 0) {
            Object.defineProperty(map, blockID, {
                value: overrides,
                writable: true,
                enumerable: true,
                configurable: true,
            });
        } else if (Object.prototype.hasOwnProperty.call(map, blockID)) {
            delete map[blockID];
        }
        if (Object.keys(map).length) {
            override.BlockPropOverrides = map;
        } else {
            delete override.BlockPropOverrides;
        }
    });
}

/** The `MJ: Page Versions` fields a new draft inherits from the version it was created from. */
export type PageVersionDraftFields = Pick<
    MJPageVersionEntity,
    'Title' | 'MetaDescription' | 'OGImageFileID' | 'PinnedBrandKitVersionID' | 'SpecJSON' | 'Configuration'
>;

/** Every field {@link CopyVersionDraftFields} copies, in a stable order. */
export const PAGE_VERSION_DRAFT_FIELDS: readonly (keyof PageVersionDraftFields)[] = [
    'Title',
    'MetaDescription',
    'OGImageFileID',
    'PinnedBrandKitVersionID',
    'SpecJSON',
    'Configuration',
];

/**
 * Copies the content fields of `source` onto a new draft `target` (title, SEO text, OG image,
 * BrandKit pin, spec, and version configuration), so a draft cloned from a published version
 * loses nothing. Identity/lifecycle fields (`ID`, `PageID`, `VersionNumber`, `Status`,
 * `PublishedAt`, `PublishedByUserID`) are never copied.
 */
export function CopyVersionDraftFields(source: PageVersionDraftFields | null | undefined, target: PageVersionDraftFields): void {
    if (!source) {
        return;
    }
    target.Title = source.Title;
    target.MetaDescription = source.MetaDescription;
    target.OGImageFileID = source.OGImageFileID;
    target.PinnedBrandKitVersionID = source.PinnedBrandKitVersionID;
    target.SpecJSON = source.SpecJSON;
    target.Configuration = source.Configuration;
}
