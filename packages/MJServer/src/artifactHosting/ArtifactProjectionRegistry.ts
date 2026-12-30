import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BuildBlockIdentityBinding, DocumentLiveBlockEngine, SlideDeckEngine, ValidateFrozenBlockSnapshot,
    type ApprovedArtifactVersion, type ApprovedSnapshotSource, type DocumentBlockSpec, type MJArtifactEntity, type MJArtifactVersionEntity
} from '@memberjunction/core-entities';
import type { WorkbookSpec } from '@memberjunction/artifacts-core';
import { EscapeSQLString, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { ArtifactDocumentSection, ArtifactRenderModel, ArtifactSlideRenderSpec, ArtifactTableRenderSpec } from '@memberjunction/public-pages-core';
import { BuildWhiteboardExportSvg, WhiteboardState } from '@memberjunction/whiteboard-core';
import { SnapshotDigest, type AssetBinding } from './ArtifactSnapshotSigner.js';
import { SnapshotDenial } from './SnapshotDenial.js';
import { AuthorizeArtifacts } from './SnapshotPublisherResolver.js';
import { ProjectSource, PublicScalar } from './SourceProjection.js';
import { RequirePublishedMedia } from './PublishedMedia.js';
import type { PageEmbed } from './PageEmbeds.js';

// Public embeds allow three nested levels to bound dependency traversal and authorization work.
export const MAX_PUBLIC_EMBED_DEPTH = 3;

export function CheckEmbedDepth(depth: number): void {
    if (depth > MAX_PUBLIC_EMBED_DEPTH) throw new Error('Nested artifact depth exceeded.');
}

export function IsolatedSvg(content: string): string {
    if (!/^\s*<svg[\s>]/i.test(content) || !/<\/svg>\s*$/i.test(content) ||
        /<!|<\?|<(?:[\w-]+:)?(?:script|foreignObject|iframe|object|embed|a|image|style|animate\w*|set)\b|\son\w+\s*=|(?:href|src)\s*=|url\s*\(\s*[^#]|javascript:|@import/i.test(content)) {
        throw new Error('A static SVG export is required.');
    }
    PublicScalar(content);
    return content;
}

/** Export only the active page. Keep the same static-image gate for JSON boards and legacy SVGs. */
function whiteboardSvg(content: string): string {
    if (!content.trimStart().startsWith('{')) return IsolatedSvg(content);
    const svg = BuildWhiteboardExportSvg(WhiteboardState.FromJSON(content));
    // The exporter emits a fixed XML declaration. IsolatedSvg accepts a bare SVG root only.
    return IsolatedSvg(svg.replace(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/, ''));
}

function sheetTables(content: string): ArtifactTableRenderSpec[] {
    const workbook: WorkbookSpec = JSON.parse(content);
    if (!workbook.Worksheets?.length) throw new Error('Invalid sheet.');
    return workbook.Worksheets.map(sheet => {
        if (sheet.LiveTables?.length || sheet.EmbeddedArtifacts?.length ||
            Object.values(sheet.Cells).some(cell => /\bMJ\./i.test(cell.Formula ?? ''))) throw new Error('Only static cells can be released.');
        const columns = sheet.Columns.filter(column => !column.Hidden);
        PublicScalar(sheet.Name);
        for (const column of columns) PublicScalar(column.Header);
        return { Caption: sheet.Name, Headers: columns.map(column => column.Header || column.Letter),
            Rows: sheet.Rows.filter(row => !row.Hidden).map(row => columns.map(column => {
                const cell = sheet.Cells[column.Letter + row.Index];
                return PublicScalar(cell?.Formula ? cell.ComputedValue : cell?.RawValue);
            })) };
    });
}

export async function LoadPinnedArtifact(provider: IMetadataProvider, user: UserInfo, id: string, versionID: string) {
    if (!IsValidUUID(id) || !IsValidUUID(versionID)) throw new Error('A pinned artifact version is required.');
    const [arts, versions] = await RunView.FromMetadataProvider(provider).RunViews<MJArtifactEntity | MJArtifactVersionEntity>([
        { EntityName: 'MJ: Artifacts', ExtraFilter: "ID='" + EscapeSQLString(id) + "'", BypassCache: true, ResultType: 'simple',
            Fields: ['ID', 'Name', 'Type', 'TypeID', 'EnvironmentID'] },
        { EntityName: 'MJ: Artifact Versions', ExtraFilter: "ID='" + EscapeSQLString(versionID) + "' AND ArtifactID='" + EscapeSQLString(id) + "'",
            BypassCache: true, ResultType: 'simple', Fields: ['ID', 'ArtifactID', 'VersionNumber', 'Content', 'Configuration', 'ContentHash',
                'ContentMode', 'FileID', 'MimeType', 'ContentSizeBytes'] }
    ], user);
    const artifact = arts.Results?.[0] as MJArtifactEntity;
    const version = versions.Results?.[0] as MJArtifactVersionEntity;
    if (!arts.Success || !versions.Success) throw new Error('Artifact lookup failed.');
    if (!UUIDsEqual(artifact?.ID, id) || !UUIDsEqual(version?.ID, versionID) ||
        !UUIDsEqual(version?.ArtifactID, id)) throw new SnapshotDenial('Artifact binding is unavailable.');
    return { Artifact: artifact, Version: version };
}

function requireFrozenBlock(spec: DocumentBlockSpec, hostID: string): void {
    const verified = ValidateFrozenBlockSnapshot(spec.FrozenSnapshot, process.env.MJ_FROZEN_BLOCK_HMAC_SECRET, BuildBlockIdentityBinding(spec, hostID));
    if (spec.Mode !== 'Frozen' || !verified.Valid || !verified.SnapshotVerified) throw new SnapshotDenial('Unverified frozen block.');
}

/** One instance per projection. Mutable traversal state cannot cross visitors, users or captures. */
export class ArtifactProjectionRegistry {
    private readonly path = new UUIDSet();
    private readonly versions: ApprovedArtifactVersion[] = [];
    private readonly sources: ApprovedSnapshotSource[] = [];
    private readonly media: AssetBinding[] = [];
    private readonly svgAssets: Record<string, string> = Object.create(null);

    constructor(private readonly provider: IMetadataProvider, private readonly user: UserInfo,
        private readonly versionID: string, private readonly embed: PageEmbed, private readonly execute: boolean,
        private readonly expectedVersions?: readonly ApprovedArtifactVersion[]) {}

    public async Project() {
        const props = this.embed.Props;
        const model = await this.visit(props.ArtifactID, props.VersionID, props.RenditionID, 0, '');
        const [artifact, ...nested] = this.versions;
        return { Artifact: artifact, NestedArtifacts: nested, Sources: this.sources, Media: this.media,
            SvgAssets: this.svgAssets, Model: model, SourceFingerprint: SnapshotDigest(this.sources),
            PolicyDigest: SnapshotDigest([this.versions, this.media, props.ApprovedColumns]) };
    }

    private async visit(id: string, versionID: string, rendition: string | undefined, depth: number, path: string,
        nested?: { Spec: DocumentBlockSpec; HostID: string }): Promise<ArtifactRenderModel> {
        CheckEmbedDepth(depth);
        if (this.path.Has(id)) throw new Error('Cyclic artifact dependency.');
        this.path.Add(id);
        const audience = this.embed.Props.Audience;
        await AuthorizeArtifacts(this.provider, [id], this.user, audience !== 'Authenticated');
        const { Artifact: art, Version: version } = await LoadPinnedArtifact(this.provider, this.user, id, versionID);
        const content = version.Content ?? '';
        // Only authoritative File versions take the published-media path in content(). A block cannot
        // opt out of text verification by declaring a media type or supplying its own file metadata.
        if (nested && version.ContentMode !== 'File') {
            requireFrozenBlock(nested.Spec, nested.HostID);
            if (nested.Spec.FrozenSnapshot?.ArtifactContentSnapshot !== content) {
                throw new SnapshotDenial('Frozen content does not match the pinned version.');
            }
        }
        const approved: ApprovedArtifactVersion = { ArtifactID: id, ArtifactVersionID: versionID, VersionNumber: version.VersionNumber,
            ContentHash: version.ContentHash ?? null, ContentDigest: SnapshotDigest([content, version.Configuration, art.TypeID, art.Type, art.Name,
                version.ContentMode, version.FileID, version.MimeType]), RenditionID: rendition, FileID: version.FileID ?? undefined };
        // A changed pin is a definitive mismatch even if the replacement content can no longer be parsed.
        const expected = this.expectedVersions?.[this.versions.length];
        if (this.expectedVersions && (!expected || expected.ContentDigest !== approved.ContentDigest ||
            expected.ContentHash !== approved.ContentHash || expected.VersionNumber !== approved.VersionNumber ||
            !UUIDsEqual(expected.ArtifactID, id) || !UUIDsEqual(expected.ArtifactVersionID, versionID))) {
            throw new SnapshotDenial('Approved artifact version changed.');
        }
        this.versions.push(approved);
        const common = { Verified: true, VersionNumber: version.VersionNumber, BlockDigest: this.embed.BlockDigest };
        if (audience === 'Authenticated') return { ...common, Audience: 'Authenticated' };
        const body = await this.content(art, version, approved, depth, path);
        this.path.Delete(id);
        PublicScalar(art.Name);
        return { ...common, ...body, Audience: audience, Title: art.Name, SnapshotPolicy: this.embed.Props.SnapshotPolicy };
    }

    private async content(art: MJArtifactEntity, version: MJArtifactVersionEntity, approved: ApprovedArtifactVersion, depth: number, path: string) {
        const occurrence = depth ? 'asset-' + this.versions.length : 'root';
        // Core validates logical media paths. The edge rebases the resulting src attributes for MJAPI_BASE_PATH.
        const url = '/pages/_media/' + this.versionID + '/' + this.embed.BlockID;
        const src = url + (depth ? '?asset=' + occurrence : '');
        if (version.ContentMode === 'File') {
            const binding = await RequirePublishedMedia(this.provider, this.user, version, art.Type, occurrence, approved.RenditionID);
            approved.RenditionID = binding.RenditionID;
            this.media.push(binding);
            return { Kind: binding.Kind, Media: { Kind: binding.Kind, Url: src, ContentType: binding.ContentType } };
        }
        if (approved.RenditionID || version.ContentMode !== 'Text') throw new Error('Unsupported artifact storage.');
        const content = version.Content ?? '';
        switch (art.Type) {
            case 'Document': case 'Markdown': case 'Markdown Document':
                return { Kind: 'Document' as const, Sections: await this.markdown(content, art.ID, depth, path) };
            case 'Sheet': case 'Excel Spreadsheet': case 'Spreadsheet':
                return { Kind: 'Sheet' as const, Tables: sheetTables(content) };
            case 'Slides': case 'Presentation':
                return { Kind: 'Slides' as const, Slides: await this.slides(content, art.ID, depth, path) };
            case 'Diagram': case 'SVG': case 'Whiteboard':
                this.svgAssets[occurrence] = art.Type === 'Whiteboard' ? whiteboardSvg(content) : IsolatedSvg(content);
                return { Kind: art.Type === 'Whiteboard' ? 'Whiteboard' as const : 'Diagram' as const,
                    Media: { Kind: 'Image' as const, Url: src, ContentType: 'image/svg+xml' } };
            default: throw new Error('Unsupported public artifact type.');
        }
    }

    private async markdown(content: string, id: string, depth: number, path: string): Promise<ArtifactDocumentSection[]> {
        const result: ArtifactDocumentSection[] = [];
        for (const segment of DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(content)) {
            if (segment.Type === 'markdown') {
                PublicScalar(segment.RawText);
                result.push({ Kind: 'Markdown', Markdown: segment.RawText });
            } else if (segment.Type === 'mj-block' && segment.BlockSpec) {
                result.push(...await this.block(segment.BlockSpec, id, depth, path));
            } else throw new Error('Malformed embedded data.');
        }
        return result;
    }

    private async slides(content: string, id: string, depth: number, path: string): Promise<ArtifactSlideRenderSpec[]> {
        const slides: ArtifactSlideRenderSpec[] = [];
        for (const slide of SlideDeckEngine.Instance.ParseDeckSpec(content).Slides) {
            if (slide.Hidden) continue;
            PublicScalar(slide.Title);
            const items: ArtifactDocumentSection[] = [];
            for (const region of slide.Regions) {
                const prefix = path + slide.SlideID + '/' + region.RegionID + '/';
                if (region.Kind === 'mj-block' && region.BlockSpec) items.push(...await this.block(region.BlockSpec, id, depth, prefix));
                else if (region.MarkdownContent) items.push(...await this.markdown(region.MarkdownContent, id, depth, prefix));
                else if (region.BigNumberValue) {
                    PublicScalar(region.BigNumberValue);
                    items.push({ Kind: 'Markdown', Markdown: region.BigNumberValue });
                }
                else throw new Error('Unsupported slide region.');
            }
            const height = 100 / Math.max(1, items.length);
            slides.push({ Title: slide.Title, Items: items.map((item, i) => ({ ...item, X: 0, Y: i * height, Width: 100, Height: height })) });
        }
        return slides;
    }

    private async block(spec: DocumentBlockSpec, hostID: string, depth: number, prefix: string): Promise<ArtifactDocumentSection[]> {
        if (!['EntityView', 'SavedQuery', 'Artifact'].includes(spec.Kind) || !['Live', 'Frozen'].includes(spec.Mode)) throw new Error('Unsupported public block.');
        const path = prefix + spec.BlockID;
        if (spec.Kind === 'Artifact') {
            if (!spec.ArtifactID || !spec.VersionID || !IsValidUUID(spec.ArtifactID) || !IsValidUUID(spec.VersionID)) {
                throw new SnapshotDenial('Nested artifact must be pinned.');
            }
            const nested = await this.visit(spec.ArtifactID, spec.VersionID, spec.RenditionID, depth + 1, path + '/', { Spec: spec, HostID: hostID });
            if (nested.Audience === 'Authenticated') throw new Error('Ineligible nested artifact.');
            if (nested.Kind === 'Document') return [...nested.Sections];
            if (nested.Kind === 'Sheet') return nested.Tables.map(Table => ({ Kind: 'Table', Table }));
            if (nested.Kind === 'Slides') return nested.Slides.flatMap(slide => slide.Items);
            return [{ Kind: 'Media', Media: { ...nested.Media, Playback: spec.MediaPlayback ? { ...spec.MediaPlayback } : undefined } }];
        }
        if (spec.Mode === 'Frozen') requireFrozenBlock(spec, hostID);
        const columns = this.embed.Props.ApprovedColumns;
        const requested = columns && Object.hasOwn(columns, path) ? columns[path] : [];
        const { Source, Table } = await ProjectSource(this.provider, this.user, spec, path, requested, this.execute,
            this.embed.Props.SnapshotPolicy?.Mode === 'Scheduled');
        this.sources.push(Source);
        return [{ Kind: 'Table', Table }];
    }
}
