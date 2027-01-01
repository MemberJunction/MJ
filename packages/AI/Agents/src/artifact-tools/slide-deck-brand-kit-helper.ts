/**
 * @fileoverview Theme, design-preset, and `MJ: Brand Kits` tool definitions and execution
 * helpers for `SlideDeckToolLibrary`.
 */
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ArtifactToolArgs,
    ArtifactToolDefinition,
    ArtifactToolExecutionContext,
    ArtifactToolResult,
} from '@memberjunction/ai-core-plus';
import {
    BrandKitEngine,
    MJBrandKitEntity,
    SlideBackgroundStyle,
    SlideCardElevation,
    SlideDeckBrandKitBindingOptions,
    SlideDeckEngine,
    SlideDeckSpec,
} from '@memberjunction/core-entities';

/**
 * Returns the theme, design-preset, and `MJ: Brand Kits` tool definitions exposed by
 * `SlideDeckToolLibrary`.
 */
export function GetSlideDeckThemeAndBrandKitToolDefinitions(
    validThemePresetIds: string[]
): ArtifactToolDefinition[] {
    return [
        {
            name: 'apply_theme',
            description:
                'Applies a preset theme (mj-default, executive-slate, emerald-growth, crimson-bold, cobalt-editorial, ivory-luxury, carbon-mono, nordic-mint) or derives a new theme from organization brand color seeds (Accept #4).',
            inputSchema: {
                type: 'object',
                properties: {
                    themeId: {
                        type: 'string',
                        enum: validThemePresetIds,
                        description:
                            'Preset ThemeID (mj-default, executive-slate, emerald-growth, crimson-bold, cobalt-editorial, ivory-luxury, carbon-mono, nordic-mint).',
                    },
                    organizationName: { type: 'string', description: 'Optional organization name for brand seeds.' },
                    primaryColor: { type: 'string', description: 'Organization brand primary hex color.' },
                    accentColor: { type: 'string', description: 'Organization brand accent hex color.' },
                    backgroundColor: { type: 'string', description: 'Slide stage background hex color.' },
                    surfaceColor: { type: 'string', description: 'Card/region surface hex color.' },
                    textColor: { type: 'string', description: 'Primary text hex color.' },
                    expectedRevisionHash: {
                        type: 'string',
                        description: 'Optional SHA-256 revision hash for optimistic concurrency protection.',
                    },
                },
            }, Mutates: true, Permission: 'edit',
        },
        {
            name: 'list_brand_kits',
            description:
                'Lists available MJ: Brand Kits (IDs, names, parent brands, default flags, and published version IDs) so the presentation can be styled with an approved organization Brand Kit via apply_brand_kit.',
            inputSchema: {
                type: 'object',
                properties: {
                    brandId: {
                        type: 'string',
                        description: 'Optional MJ: Brands UUID to filter Brand Kits belonging to a specific brand.',
                    },
                    companyId: {
                        type: 'string',
                        description: 'Optional Company UUID to scope Brand Kits to a specific company.',
                    },
                    includeInactive: {
                        type: 'boolean',
                        description: 'When true, includes inactive Brand Kits in addition to active ones.',
                    },
                },
            }, Mutates: false, Permission: 'read',
        },
        {
            name: 'apply_brand_kit',
            description:
                'Resolves an MJ: Brand Kit (by brandKitId, brandKitName, brandId, or default kit) and applies its palette, typography, logo, and legal footer to the presentation, returning the Brand Kit editorial guidance (tone traits, banned phrases, preferred terms, never-invent rules, and Canon concept refs) for copy drafting.',
            inputSchema: {
                type: 'object',
                properties: {
                    brandKitId: {
                        type: 'string',
                        description: 'Specific MJ: Brand Kits UUID to apply.',
                    },
                    brandKitName: {
                        type: 'string',
                        description: 'Case-insensitive Brand Kit name to look up when brandKitId is not supplied.',
                    },
                    brandId: {
                        type: 'string',
                        description: 'Optional MJ: Brands UUID to resolve that brand’s default Brand Kit.',
                    },
                    brandKitVersionId: {
                        type: 'string',
                        description:
                            'Optional immutable MJ: Brand Kit Versions UUID to pin the deck to a published version.',
                    },
                    companyId: {
                        type: 'string',
                        description: 'Optional Company UUID fallback when resolving the default kit.',
                    },
                    colorMode: {
                        type: 'string',
                        enum: ['light', 'dark', 'auto'],
                        description: 'Optional stage color mode override (light, dark, or auto).',
                    },
                    logoAssetId: {
                        type: 'string',
                        description: 'Optional MJ: Brand Kit Assets UUID to select a specific logo variant.',
                    },
                    includeLegalFooter: {
                        type: 'boolean',
                        description: 'When false, omits brand legal/compliance footer binding (defaults to true).',
                    },
                    cardElevation: {
                        type: 'string',
                        enum: ['flat', 'soft', 'glass'],
                        description: 'Optional card surface elevation override.',
                    },
                    backgroundStyle: {
                        type: 'string',
                        enum: ['solid', 'gradient', 'mesh', 'accent-strip'],
                        description: 'Optional slide backdrop style override.',
                    },
                    expectedRevisionHash: {
                        type: 'string',
                        description: 'Optional SHA-256 revision hash for optimistic concurrency protection.',
                    },
                },
            }, Mutates: true, Permission: 'edit',
        },
        {
            name: 'apply_design_preset',
            description:
                'Applies a designer visual preset (themeId + optional cardElevation, backgroundStyle, and deck-wide transition across unlocked slides) in one atomic step.',
            inputSchema: {
                type: 'object',
                properties: {
                    themeId: {
                        type: 'string',
                        enum: validThemePresetIds,
                        description:
                            'Preset ThemeID (mj-default, executive-slate, emerald-growth, crimson-bold, cobalt-editorial, ivory-luxury, carbon-mono, nordic-mint).',
                    },
                    transition: {
                        type: 'string',
                        enum: ['none', 'fade', 'slide', 'zoom'],
                        description: 'Optional transition applied across unlocked slides.',
                    },
                    cardElevation: {
                        type: 'string',
                        enum: ['flat', 'soft', 'glass'],
                        description: 'Optional card surface elevation.',
                    },
                    backgroundStyle: {
                        type: 'string',
                        enum: ['solid', 'gradient', 'mesh', 'accent-strip'],
                        description: 'Optional slide backdrop style.',
                    },
                    expectedRevisionHash: {
                        type: 'string',
                        description: 'Optional SHA-256 revision hash for optimistic concurrency protection.',
                    },
                },
                required: ['themeId'],
            }, Mutates: true, Permission: 'edit',
        },
    ];
}

/**
 * Executes the read-only `list_brand_kits` presentation tool via `BrandKitEngine`.
 */
export async function ExecuteListBrandKitsTool(
    input: ArtifactToolArgs,
    context?: ArtifactToolExecutionContext
): Promise<ArtifactToolResult> {
    try {
        await BrandKitEngine.Instance.Config(false, context?.contextUser, context?.provider);
        const brandId = typeof input.brandId === 'string' ? input.brandId.trim() : '';
        const companyId = typeof input.companyId === 'string' ? input.companyId.trim() : '';
        const includeInactive = input.includeInactive === true;

        const kits = selectMatchingBrandKits(brandId, companyId, includeInactive);
        const brandKits = kits.map((kit) => {
            const brand = kit.BrandID ? BrandKitEngine.Instance.GetBrand(kit.BrandID) : null;
            return {
                brandKitId: kit.ID,
                name: kit.Name,
                description: kit.Description ?? null,
                brandId: kit.BrandID ?? null,
                brandName: brand?.Name ?? null,
                companyId: kit.CompanyID ?? null,
                isDefault: Boolean(kit.IsDefault),
                status: kit.Status ?? 'Active',
                currentPublishedVersionId: kit.CurrentPublishedVersionID ?? null,
            };
        });

        return {
            success: true,
            data: {
                count: brandKits.length,
                brandKits,
            },
        };
    } catch (err) {
        return {
            success: false,
            data: null,
            errorMessage: err instanceof Error ? err.message : String(err),
        };
    }
}

/**
 * Parameters for {@link ExecuteApplyBrandKitTool}.
 */
export interface ApplyBrandKitToolParams {
    Deck: SlideDeckSpec;
    Input: ArtifactToolArgs;
    Context?: ArtifactToolExecutionContext;
    ComputeRevisionHash: (content: string) => string;
}

/**
 * Resolves an `MJ: Brand Kit` via `BrandKitEngine`, binds it onto `params.Deck`,
 * and returns the updated serialized deck alongside editorial copy guidance.
 */
export async function ExecuteApplyBrandKitTool(
    params: ApplyBrandKitToolParams
): Promise<ArtifactToolResult> {
    const { Deck: deck, Input: input, Context: context, ComputeRevisionHash: computeRevisionHash } = params;
    try {
        await BrandKitEngine.Instance.Config(false, context?.contextUser, context?.provider);
        const brandId = typeof input.brandId === 'string' && input.brandId.trim() ? input.brandId.trim() : undefined;
        const brandKitVersionId =
            typeof input.brandKitVersionId === 'string' && input.brandKitVersionId.trim()
                ? input.brandKitVersionId.trim()
                : undefined;
        const companyId =
            typeof input.companyId === 'string' && input.companyId.trim() ? input.companyId.trim() : undefined;

        const brandKitLookup = resolveRequestedBrandKitId(input, brandId, companyId);
        if (brandKitLookup.errorMessage) {
            return {
                success: false,
                data: null,
                errorMessage: brandKitLookup.errorMessage,
            };
        }

        const resolved = await BrandKitEngine.Instance.ResolveBrandKit({
            brandKitId: brandKitLookup.brandKitId,
            brandId,
            brandKitVersionId,
            companyId,
        });
        if (!resolved) {
            return {
                success: false,
                data: null,
                errorMessage:
                    'Unable to resolve the requested MJ: Brand Kit. Call list_brand_kits to inspect available kits.',
            };
        }
        if (
            brandId &&
            brandKitLookup.brandKitId &&
            (!resolved.BrandKit.BrandID || !UUIDsEqual(resolved.BrandKit.BrandID, brandId))
        ) {
            return {
                success: false,
                data: null,
                errorMessage: `Resolved Brand Kit "${resolved.BrandKit.Name}" does not belong to brandId "${brandId}".`,
            };
        }

        const bindingOptions = buildBindingOptionsFromToolInput(input);
        const updatedDeck = SlideDeckEngine.Instance.ApplyBrandKitToDeck(deck, resolved, bindingOptions);
        const editorialGuidance = SlideDeckEngine.Instance.ExtractBrandKitEditorialGuidance(resolved);
        const updatedContent = SlideDeckEngine.Instance.SerializeDeckSpec(updatedDeck);

        return {
            success: true,
            data: {
                brandKitId: resolved.BrandKit.ID,
                brandKitName: resolved.BrandKit.Name,
                brandName: resolved.Brand?.Name ?? null,
                brandKitVersionId: resolved.BrandKitVersion?.ID ?? null,
                isPinnedVersion: resolved.IsPinnedVersion,
                theme: updatedDeck.Theme,
                master: updatedDeck.Master,
                editorialGuidance,
                revisionHash: computeRevisionHash(updatedContent),
                updatedContent,
            },
        };
    } catch (err) {
        return {
            success: false,
            data: null,
            errorMessage: err instanceof Error ? err.message : String(err),
        };
    }
}

function selectMatchingBrandKits(
    brandId: string,
    companyId: string,
    includeInactive: boolean
): MJBrandKitEntity[] {
    let kits: MJBrandKitEntity[];
    if (brandId) {
        kits = includeInactive
            ? BrandKitEngine.Instance.BrandKits.filter((k) => k.BrandID != null && UUIDsEqual(k.BrandID, brandId))
            : BrandKitEngine.Instance.GetKitsForBrand(brandId);
        if (companyId) {
            kits = kits.filter((k) => k.CompanyID != null && UUIDsEqual(k.CompanyID, companyId));
        }
    } else if (companyId) {
        kits = includeInactive
            ? BrandKitEngine.Instance.BrandKits.filter(
                  (k) => k.CompanyID != null && UUIDsEqual(k.CompanyID, companyId)
              )
            : BrandKitEngine.Instance.GetKitsForCompany(companyId);
    } else {
        kits = [...BrandKitEngine.Instance.BrandKits];
    }
    return includeInactive ? kits : kits.filter((k) => k.Status === 'Active');
}

function resolveRequestedBrandKitId(
    input: ArtifactToolArgs,
    brandId?: string,
    companyId?: string
): { brandKitId?: string; errorMessage?: string } {
    if (typeof input.brandKitId === 'string' && input.brandKitId.trim()) {
        return { brandKitId: input.brandKitId.trim() };
    }
    const brandKitName = typeof input.brandKitName === 'string' ? input.brandKitName.trim() : '';
    if (!brandKitName) {
        return {};
    }
    const lowerName = brandKitName.toLowerCase();
    const scopedKits = selectMatchingBrandKits(brandId ?? '', companyId ?? '', true);
    const activeMatches = scopedKits.filter(
        (k) => k.Status === 'Active' && (k.Name ?? '').trim().toLowerCase() === lowerName
    );
    if (activeMatches.length === 1) {
        return { brandKitId: activeMatches[0].ID };
    }
    if (activeMatches.length > 1) {
        return {
            errorMessage: `Multiple active Brand Kits match "${brandKitName}". Pass brandKitId (or narrow with brandId/companyId) after calling list_brand_kits.`,
        };
    }
    const inactiveMatch = scopedKits.find(
        (k) => (k.Name ?? '').trim().toLowerCase() === lowerName
    );
    if (inactiveMatch) {
        return {
            errorMessage: `Brand Kit "${brandKitName}" is inactive (${inactiveMatch.Status}). Call list_brand_kits to select an active kit or pass brandKitId explicitly.`,
        };
    }
    return {
        errorMessage: `Brand Kit "${brandKitName}" was not found. Call list_brand_kits to inspect available kits.`,
    };
}

function buildBindingOptionsFromToolInput(input: ArtifactToolArgs): SlideDeckBrandKitBindingOptions {
    const colorMode =
        typeof input.colorMode === 'string' && ['light', 'dark', 'auto'].includes(input.colorMode)
            ? (input.colorMode as 'light' | 'dark' | 'auto')
            : undefined;
    const cardElevation =
        typeof input.cardElevation === 'string' && ['flat', 'soft', 'glass'].includes(input.cardElevation)
            ? (input.cardElevation as SlideCardElevation)
            : undefined;
    const backgroundStyle =
        typeof input.backgroundStyle === 'string' &&
        ['solid', 'gradient', 'mesh', 'accent-strip'].includes(input.backgroundStyle)
            ? (input.backgroundStyle as SlideBackgroundStyle)
            : undefined;

    return {
        ColorMode: colorMode,
        LogoAssetID:
            typeof input.logoAssetId === 'string' && input.logoAssetId.trim()
                ? input.logoAssetId.trim()
                : undefined,
        IncludeLegalFooter: typeof input.includeLegalFooter === 'boolean' ? input.includeLegalFooter : undefined,
        CardElevation: cardElevation,
        BackgroundStyle: backgroundStyle,
    };
}
