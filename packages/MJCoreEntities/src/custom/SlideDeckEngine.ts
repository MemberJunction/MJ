/**
 * Thin `@memberjunction/core-entities` facade & singleton subclass delegating all
 * Slide Deck engine logic (16 layouts, 8 theme presets, Brand Kit derivation, Markdown
 * parser, PPTX round-trip, and offline HTML export) to `@memberjunction/artifacts-core` (L0),
 * injecting the default MemberJunction `DocumentLiveBlockEngine` host adapter.
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    HasPngSignature as CoreHasPngSignature,
    HasStructuredSlideDeck,
    InitializeSlideDeckMetadata,
    ReconstructSlideDeckJsonFromCrdt,
    HasValidPngDataUri as CoreHasValidPngDataUri,
    MAX_STANDALONE_HTML_DATA_URI_CHARS as CORE_MAX_STANDALONE_HTML_DATA_URI_CHARS,
    PrepareSlideDeckForExport,
    RegisterDefaultSlideDeckHostAdapter,
    SLIDE_DECK_THEME_PRESETS as CORE_SLIDE_DECK_THEME_PRESETS,
    SLIDE_LAYOUT_CATALOG as CORE_SLIDE_LAYOUT_CATALOG,
    SlideDeckEngine as CoreSlideDeckEngine,
    SlideIdentityErrors,
    VerifyAndProjectFrozenBlockForExport as CoreVerifyAndProjectFrozenBlockForExport,
    type DocumentBlockExecutionResult,
    type DocumentBlockSpec,
    type FrozenBlockExportVerificationOptions as CoreFrozenBlockExportVerificationOptions,
    type FrozenBlockExportVerificationResult as CoreFrozenBlockExportVerificationResult,
    type OrganizationBrandThemeSeeds as CoreOrganizationBrandThemeSeeds,
    type SlideBackgroundStyle as CoreSlideBackgroundStyle,
    type SlideCardElevation as CoreSlideCardElevation,
    type SlideDeckBrandEditorialGuidance as CoreSlideDeckBrandEditorialGuidance,
    type SlideDeckBrandKitBindingOptions as CoreSlideDeckBrandKitBindingOptions,
    type SlideDeckHostAdapter,
    type SlideDeckOutlineSummary as CoreSlideDeckOutlineSummary,
    type SlideDeckPptxExportOptions as CoreSlideDeckPptxExportOptions,
    type SlideDeckSpec as CoreSlideDeckSpec,
    type SlideDeckThemeSpec as CoreSlideDeckThemeSpec,
    type SlideLayoutKind as CoreSlideLayoutKind,
    type SlideLayoutMetadata as CoreSlideLayoutMetadata,
    type SlideMasterSpec as CoreSlideMasterSpec,
    type SlideRegionKind as CoreSlideRegionKind,
    type SlideRegionSpec as CoreSlideRegionSpec,
    type SlideSpec as CoreSlideSpec,
    type SlideTransitionKind as CoreSlideTransitionKind,
    type StandaloneHtmlDeckOptions as CoreStandaloneHtmlDeckOptions,
    type StandaloneHtmlDeckResult as CoreStandaloneHtmlDeckResult,
} from '@memberjunction/artifacts-core';
import { DocumentLiveBlockEngine } from './DocumentLiveBlockEngine.js';

type CollaborationDoc = Parameters<typeof HasStructuredSlideDeck>[0];

export type SlideLayoutKind = CoreSlideLayoutKind;
export type SlideTransitionKind = CoreSlideTransitionKind;
export type SlideBackgroundStyle = CoreSlideBackgroundStyle;
export type SlideCardElevation = CoreSlideCardElevation;
export type SlideRegionKind = CoreSlideRegionKind;
export type SlideDeckThemeSpec = CoreSlideDeckThemeSpec;
export type OrganizationBrandThemeSeeds = CoreOrganizationBrandThemeSeeds;
export type SlideMasterSpec = CoreSlideMasterSpec;
export type SlideDeckBrandKitBindingOptions = CoreSlideDeckBrandKitBindingOptions;
export type SlideDeckBrandEditorialGuidance = CoreSlideDeckBrandEditorialGuidance;
export type StandaloneHtmlDeckOptions = Omit<
    CoreStandaloneHtmlDeckOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};
export type StandaloneHtmlDeckResult = CoreStandaloneHtmlDeckResult;
export type SlideRegionSpec = CoreSlideRegionSpec;
export type SlideSpec = CoreSlideSpec;
export type SlideDeckSpec = CoreSlideDeckSpec;
export type SlideDeckOutlineSummary = CoreSlideDeckOutlineSummary;
export type SlideLayoutMetadata = CoreSlideLayoutMetadata;
export type FrozenBlockExportVerificationResult = CoreFrozenBlockExportVerificationResult;
export type FrozenBlockExportVerificationOptions = Omit<
    CoreFrozenBlockExportVerificationOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};
export type SlideDeckPptxExportOptions = Omit<
    CoreSlideDeckPptxExportOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};

export const SLIDE_LAYOUT_CATALOG = CORE_SLIDE_LAYOUT_CATALOG;
export const SLIDE_DECK_THEME_PRESETS = CORE_SLIDE_DECK_THEME_PRESETS;
export const MAX_STANDALONE_HTML_DATA_URI_CHARS = CORE_MAX_STANDALONE_HTML_DATA_URI_CHARS;
export const HasPngSignature = CoreHasPngSignature;
export const HasValidPngDataUri = CoreHasValidPngDataUri;

/**
 * Verifies a block's `FrozenSnapshot` authenticity/host binding and projects it through
 * viewer-scoped FLS fail-closed using MemberJunction's `UserInfo` and `IMetadataProvider` types.
 */
export function VerifyAndProjectFrozenBlockForExport(
    slide: SlideSpec,
    region: SlideRegionSpec,
    block: DocumentBlockSpec,
    options: FrozenBlockExportVerificationOptions | undefined,
): FrozenBlockExportVerificationResult {
    return CoreVerifyAndProjectFrozenBlockForExport(slide, region, block, options);
}

function createDefaultMJSlideDeckHostAdapter(): SlideDeckHostAdapter {
    return {
        ExecuteDocumentBlock: (spec, user, provider) =>
            DocumentLiveBlockEngine.Instance.ExecuteBlock(
                spec,
                user as UserInfo,
                provider as IMetadataProvider,
            ),
        ProjectFrozenSnapshotForViewer: (spec, viewerUser, provider, hostArtifactId) =>
            DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
                spec,
                viewerUser as UserInfo | null | undefined,
                provider as IMetadataProvider | null | undefined,
                hostArtifactId,
            ),
    };
}

// Register default MJ host adapter so standalone helpers (`VerifyAndProjectFrozenBlockForExport`,
// `ExportDeckToPptxBytesInternal`) enforce viewer-scoped FLS automatically inside MJ runtimes.
RegisterDefaultSlideDeckHostAdapter(createDefaultMJSlideDeckHostAdapter());

/**
 * MemberJunction singleton wrapper over the pure L0 {@link CoreSlideDeckEngine},
 * pre-wired with the default `DocumentLiveBlockEngine` host adapter.
 */
export class SlideDeckEngine extends CoreSlideDeckEngine {
    private static readonly _globalStoreKey = '___SINGLETON__SlideDeckEngine';

    public constructor(hostAdapter?: SlideDeckHostAdapter | null) {
        super(hostAdapter ?? createDefaultMJSlideDeckHostAdapter());
    }

    /** Returns the process-wide singleton instance of {@link SlideDeckEngine}. */
    public static get Instance(): SlideDeckEngine {
        const store = GetGlobalObjectStore();
        if (store) {
            let instance = store[SlideDeckEngine._globalStoreKey] as SlideDeckEngine | undefined;
            if (!instance) {
                instance = new SlideDeckEngine();
                store[SlideDeckEngine._globalStoreKey] = instance;
            }
            return instance;
        }
        return new SlideDeckEngine();
    }

    /** Includes initialized rooms where concurrent edits removed every slide. */
    public HasStructuredDeck(doc: CollaborationDoc): boolean {
        return HasStructuredSlideDeck(doc);
    }

    /** Returns whether the seed or legacy room needed a metadata update. */
    public InitializeCollaborativeDeck(doc: CollaborationDoc, source?: Partial<SlideDeckSpec>): boolean {
        return InitializeSlideDeckMetadata(doc, source);
    }

    /** Canonical checkpoint using the same slide ordering and empty-room policy as the client. */
    public SerializeCollaborativeDeck(doc: CollaborationDoc): string | null {
        const json = ReconstructSlideDeckJsonFromCrdt(doc);
        return json ? this.SerializeDeckSpec(this.ParseDeckSpec(json)) : null;
    }

    /** Guard both hydration and serialization of identity-keyed collaboration maps. */
    public AssertUniqueSlideIdentities(slides: readonly SlideSpec[]): void {
        const errors = SlideIdentityErrors(slides);
        if (errors.length) throw new Error(errors.join('. '));
    }

    public override RenderPrintHtml(
        deck: SlideDeckSpec,
        options?: {
            ContextUser?: UserInfo | null;
            Provider?: IMetadataProvider | null;
        },
    ): string {
        return super.RenderPrintHtml(deck, options);
    }

    public override BuildStandaloneHtmlDeck(
        deck: SlideDeckSpec,
        options?: StandaloneHtmlDeckOptions,
    ): StandaloneHtmlDeckResult {
        return super.BuildStandaloneHtmlDeck(deck, options);
    }

    public override FreezeDeckLiveBlocksForPresentation(
        deck: SlideDeckSpec,
        blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
        user?: Pick<UserInfo, 'ID' | 'Name'> | null,
        options?: {
            SigningSecret?: string;
            RequireSignature?: boolean;
            ForceRefreshFrozen?: boolean;
            ArtifactID?: string;
            ViewerUser?: UserInfo | null;
            Provider?: IMetadataProvider | null;
            ProjectExistingFrozenForViewer?: boolean;
            VerifiedOriginalSnapshotKeys?: ReadonlySet<string>;
            OutVerifiedProjectedKeys?: Set<string>;
        },
    ): SlideDeckSpec {
        return super.FreezeDeckLiveBlocksForPresentation(deck, blockResultsByBlockId, user, options);
    }

    /** Verify persisted snapshots before selecting a native export or a source archive patch. */
    public PreparePptxExport(deck: SlideDeckSpec, contextUser: UserInfo, provider: IMetadataProvider, hostArtifactId: string) {
        const viewer = { ContextUser: contextUser, Provider: provider, HostArtifactID: hostArtifactId };
        const prepared = PrepareSlideDeckForExport(deck, new Map<string, DocumentBlockExecutionResult>(), {
            ...viewer, HostAdapter: this.GetHostAdapter()
        });
        return {
            FrozenDeck: prepared.FrozenDeck,
            Verification: { ...prepared.Verification, ContextUser: contextUser, Provider: provider }
        };
    }

    public override ExportDeckToPptxBytes(
        deck: SlideDeckSpec,
        options?: SlideDeckPptxExportOptions,
    ): Uint8Array {
        return super.ExportDeckToPptxBytes(deck, options);
    }

    public override ExecuteDeckLiveBlocks(
        deck: SlideDeckSpec,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<Record<string, DocumentBlockExecutionResult>> {
        return super.ExecuteDeckLiveBlocks(deck, provider, user);
    }
}
