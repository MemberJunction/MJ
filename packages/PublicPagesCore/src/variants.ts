/**
 * @fileoverview Server-side split-test variant application. The chosen variant is merged into the
 * block tree BEFORE rendering, and the returned spec carries no `VariantOverrides`, so the HTML a
 * visitor receives contains only their own arm (no flash of original content, no leaked arms).
 * @module @memberjunction/public-pages-core
 */
import { BlockRegistry } from './block-registry.js';
import { ClonePageJson, MergePageJsonObjects } from './json.js';
import type { IPageBlock, IPageSpec, PageSpecDiagnostic } from './types.js';

/** Result of {@link ApplyVariantOverrides}. */
export interface AppliedVariantSpec {
    /** Spec with the variant merged in and `VariantOverrides` removed. */
    Spec: IPageSpec;
    /** The variant key that matched an override, or null when the control layout was used. */
    AppliedVariantKey: string | null;
    /** Variant title override, when present. */
    Title: string | null;
    /** Variant meta description override, when present. */
    MetaDescription: string | null;
    /** Diagnostics for callers that apply variants without validating the authored spec first. */
    Diagnostics?: PageSpecDiagnostic[];
}

function cloneBlocks(blocks: IPageBlock[]): IPageBlock[] {
    return blocks.map((block) => {
        const copy: IPageBlock = { ID: block.ID, Type: block.Type, Props: ClonePageJson(block.Props) };
        if (block.Variant !== undefined) copy.Variant = block.Variant;
        if (block.Hidden !== undefined) copy.Hidden = block.Hidden;
        if (block.Children) copy.Children = cloneBlocks(block.Children);
        return copy;
    });
}

function patchBlocks(blocks: IPageBlock[], hidden: Set<string>, props: Record<string, IPageBlock['Props']>,
    registry: BlockRegistry, diagnostics: PageSpecDiagnostic[]): void {
    for (const block of blocks) {
        if (hidden.has(block.ID)) {
            block.Hidden = true;
        }
        const override = Object.hasOwn(props, block.ID) ? props[block.ID] : undefined;
        if (override !== undefined && registry.ResolveType(block.Type) === 'artifact-embed') {
            diagnostics.push({ Severity: 'error', Code: 'ARTIFACT_EMBED_OVERRIDE_FORBIDDEN',
                Path: 'BlockPropOverrides.' + block.ID, Message: 'Replace the entire artifact block.' });
        } else if (override) {
            block.Props = MergePageJsonObjects(block.Props, override);
        }
        if (block.Children) {
            patchBlocks(block.Children, hidden, props, registry, diagnostics);
        }
    }
}

/**
 * Applies `VariantOverrides[variantKey]`: `ReplaceBlocks` (if any) replaces the block tree, then
 * `HiddenBlockIDs` hides blocks, then `BlockPropOverrides` shallow-merge onto block props.
 * Unknown or empty keys return the control layout.
 */
export function ApplyVariantOverrides(spec: IPageSpec, variantKey: string | null | undefined, registry = BlockRegistry.Default): AppliedVariantSpec {
    const override = variantKey && spec.VariantOverrides ? spec.VariantOverrides[variantKey] : undefined;
    const base: IPageSpec = { SchemaVersion: spec.SchemaVersion, Blocks: cloneBlocks(spec.Blocks) };
    if (spec.Layout !== undefined) base.Layout = spec.Layout;
    if (spec.ThemeTokenOverrides) base.ThemeTokenOverrides = { ...spec.ThemeTokenOverrides };
    if (spec.StructuredData) base.StructuredData = spec.StructuredData.map((item) => ClonePageJson(item));
    if (!override || !variantKey) {
        return { Spec: base, AppliedVariantKey: null, Title: null, MetaDescription: null };
    }
    if (Array.isArray(override.ReplaceBlocks) && override.ReplaceBlocks.length > 0) {
        base.Blocks = cloneBlocks(override.ReplaceBlocks);
    }
    const diagnostics: PageSpecDiagnostic[] = [];
    patchBlocks(base.Blocks, new Set(override.HiddenBlockIDs ?? []), override.BlockPropOverrides ?? {}, registry, diagnostics);
    return {
        Spec: base,
        ...(diagnostics.length ? { Diagnostics: diagnostics } : {}),
        AppliedVariantKey: variantKey,
        Title: override.Title ?? null,
        MetaDescription: override.MetaDescription ?? null,
    };
}

/** Every variant key declared on a spec. */
export function ListVariantKeys(spec: IPageSpec): string[] {
    return Object.keys(spec.VariantOverrides ?? {});
}
