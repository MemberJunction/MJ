/**
 * @fileoverview Pure, unit-testable agent context for the Web Studio "Brand Kits" surface.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * The Brand Kits surface exposes ONLY read-only / navigational tools to the agent: refresh, select a
 * kit, and open/close the Versions and Export-tokens dialogs. DELIBERATELY NOT exposed — these stay
 * human-driven in the UI: publishing a Brand Kit version (it changes what every pinned page renders),
 * editing palette / typography / NeverInvent / GenerationPolicy, uploading or deleting assets. The
 * context carries only names, counts, version labels and the WCAG verdict — never asset URLs or file
 * IDs.
 */
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import { AddBoundedNames } from './web-studio-agent-helpers';

/** Snapshot of the Brand Kits surface state. */
export interface WebStudioBrandKitsAgentState {
    Kits: ReadonlyArray<Pick<MJBrandKitEntity, 'ID' | 'Name' | 'Status'>>;
    SelectedKitID: string | null;
    SelectedKitName: string | null;
    BrandName: string | null;
    VersionLabel: string;
    PinnedPageCount: number;
    SplitTestCount: number;
    PaletteColorCount: number;
    PassesAA: boolean;
    FailingPairCount: number;
    AssetCount: number;
    NeverInventRuleCount: number;
    AllowGeneratedImages: boolean;
    AllowGeneratedVideo: boolean;
    AllowSyntheticPeople: boolean;
    VersionsDialogOpen: boolean;
    ExportTokensDialogOpen: boolean;
    IsLoading: boolean;
}

/** Bounded, secret-free context passed to `SetAgentContext`. */
export function BuildWebStudioBrandKitsAgentContext(state: WebStudioBrandKitsAgentState): Record<string, unknown> {
    const context: Record<string, unknown> = {
        Surface: 'Brand Kits',
        App: 'Web Studio',
        IsLoading: state.IsLoading,
        TotalKitCount: state.Kits.length,
        SelectedKitID: state.SelectedKitID,
        SelectedKitName: state.SelectedKitName,
        BrandName: state.BrandName,
        PublishedVersion: state.VersionLabel,
        PinnedPageCount: state.PinnedPageCount,
        SplitTestCount: state.SplitTestCount,
        PaletteColorCount: state.PaletteColorCount,
        WCAGPassesAA: state.PassesAA,
        WCAGFailingPairCount: state.FailingPairCount,
        AssetCount: state.AssetCount,
        NeverInventRuleCount: state.NeverInventRuleCount,
        AllowGeneratedImages: state.AllowGeneratedImages,
        AllowGeneratedVideo: state.AllowGeneratedVideo,
        AllowSyntheticPeople: state.AllowSyntheticPeople,
        VersionsDialogOpen: state.VersionsDialogOpen,
        ExportTokensDialogOpen: state.ExportTokensDialogOpen,
    };
    AddBoundedNames(context, 'AvailableKitNames', state.Kits.map((k) => k.Name));
    return context;
}
