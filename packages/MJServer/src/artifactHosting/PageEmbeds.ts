import { BuildArtifactEmbedBlockDigest, SanitizeArtifactEmbedProps, type ArtifactEmbedProps, type IPageBlock, type IPageSpec } from '@memberjunction/public-pages-core';
import { BuildPageEmbedRecipeKey } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { SnapshotDigest, type SnapshotPayload } from './ArtifactSnapshotSigner.js';

export interface PageEmbed {
    BlockID: string;
    VariantKey: string | null;
    Props: ArtifactEmbedProps;
    BlockDigest: string;
}

export function PageEmbeds(spec: IPageSpec): PageEmbed[] {
    const result: PageEmbed[] = [];
    const seen = new Set<string>();
    function visit(blocks: IPageBlock[], variant: string | null): void {
        for (const block of blocks) {
            if (block.Type === 'artifact-embed') {
                const props = SanitizeArtifactEmbedProps(block.Props);
                const key = block.ID.toLowerCase();
                if (!props || seen.has(key)) throw new Error('Invalid or ambiguous artifact occurrence.');
                seen.add(key);
                result.push({ BlockID: block.ID, VariantKey: variant, Props: props, BlockDigest: BuildArtifactEmbedBlockDigest(props) });
            }
            if (block.Children) visit(block.Children, variant);
        }
    }
    visit(spec.Blocks, null);
    for (const [variant, override] of Object.entries(spec.VariantOverrides ?? {})) visit(override.ReplaceBlocks ?? [], variant);
    return result;
}

export function MatchesPageEmbed(payload: SnapshotPayload, embed: PageEmbed, pageID: string, versionID: string, spec: IPageSpec): boolean {
    const approval = payload.Approval;
    return UUIDsEqual(approval.PageID, pageID) && UUIDsEqual(approval.PageVersionID, versionID) &&
        approval.BlockID === embed.BlockID && approval.VariantKey === embed.VariantKey &&
        approval.BlockDigest === embed.BlockDigest && approval.SpecDigest === SnapshotDigest(spec) &&
        approval.Audience === embed.Props.Audience && UUIDsEqual(approval.Artifact.ArtifactID, embed.Props.ArtifactID) &&
        UUIDsEqual(approval.Artifact.ArtifactVersionID, embed.Props.VersionID) &&
        (!embed.Props.RenditionID || UUIDsEqual(approval.Artifact.RenditionID, embed.Props.RenditionID));
}

export function EmbedRecipe(versionID: string, embed: PageEmbed): string {
    return BuildPageEmbedRecipeKey(versionID, embed.BlockID);
}
