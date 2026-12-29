import type { BlockRenderContext, IBlockDefinition } from './block-registry.js';
import { BuildArtifactEmbedBlockDigest, SanitizeArtifactEmbedProps, type ArtifactRenderModel } from './artifact-policy.js';
import { RenderArtifactModel } from './artifact-renderer.js';

/** Only configured host data can supply an Explorer link or a resolved version number. */
function explorerUrl(base: string | null | undefined, artifactId: string, model: ArtifactRenderModel): string | undefined {
    if (!base) return model.ExplorerArtifactUrl;
    if (!Number.isSafeInteger(model.VersionNumber) || !model.VersionNumber || model.VersionNumber < 1) return undefined;
    let end = base.length;
    while (end > 0 && base.charCodeAt(end - 1) === 47) end--;
    return base.slice(0, end) + '/resource/artifact/' + artifactId + '?version=' + model.VersionNumber;
}

function renderEmbed(ctx: BlockRenderContext): string {
    const props = SanitizeArtifactEmbedProps(ctx.Props);
    const models = ctx.ArtifactModels;
    const model = models && Object.hasOwn(models, ctx.Block.ID) ? models[ctx.Block.ID] : undefined;
    const bound = props && model && (model.BlockDigest === undefined || model.BlockDigest === BuildArtifactEmbedBlockDigest(props));
    const result = bound ? RenderArtifactModel({
        ...model, ExplorerArtifactUrl: explorerUrl(ctx.ExplorerBaseUrl, props.ArtifactID, model)
    }, props) : RenderArtifactModel(null);
    ctx.ReportArtifact?.(result);
    return '<section class="mjp-block mjp-artifact-embed" data-block-type="artifact-embed"><div class="mjp-container">' + result.Html + '</div></section>';
}

/** Static core block. Neither model contents nor Explorer URLs are authored props. */
export const ARTIFACT_EMBED_BLOCK: IBlockDefinition = {
    Type: 'artifact-embed', DisplayName: 'Artifact', Category: 'embed', AcceptsChildren: false,
    Aliases: ['ArtifactEmbed', 'Artifact', 'LibraryArtifact'],
    Props: {
        ArtifactID: { Kind: 'string', Label: 'Artifact ID', Required: true },
        VersionID: { Kind: 'string', Label: 'Version ID', Required: true },
        RenditionID: { Kind: 'string', Label: 'Rendition ID' },
        Audience: { Kind: 'enum', Label: 'Audience', EnumValues: ['Public', 'Authenticated', 'Both'], Required: true },
        EmbedChrome: { Kind: 'enum', Label: 'Frame', EnumValues: ['content-only', 'minimal', 'full'], Default: 'content-only' },
        MediaPlayback: { Kind: 'json', Label: 'Playback' },
        SnapshotPolicy: { Kind: 'json', Label: 'Snapshot policy' },
        ApprovedColumns: { Kind: 'json', Label: 'Approved columns' },
        HeightPx: { Kind: 'number', Label: 'Height (px)', Min: 1 },
        Title: { Kind: 'text', Label: 'Title' },
        AltText: { Kind: 'text', Label: 'Alternative text' }
    },
    Render: renderEmbed
};
