import {
  NormalizeMediaPlayback, ResolveAuthorizedMediaKindFromArtifactType,
  type DocumentBlockSpec, type PreparedMediaPlayback,
} from '@memberjunction/artifacts-core';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  ArtifactPermissionEngine, type MJArtifactEntity, type MJArtifactRenditionEntity, type MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, IsValidUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MintMediaAccessUrl } from '@memberjunction/ng-media-player';

type Header = Pick<MJArtifactEntity, 'ID' | 'Type' | 'Name'>;
type Version = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'ContentMode' | 'FileID' | 'MimeType'>;
type Rendition = Pick<MJArtifactRenditionEntity,
  'ID' | 'SourceArtifactVersionID' | 'OutputArtifactVersionID' | 'MediaKind' | 'Status' | 'FileID'>;

export interface SlideMediaCandidate {
  OccurrenceKey: string;
  Block: DocumentBlockSpec;
}

interface Source {
  Header: Header;
  Version: Version;
  Candidate: SlideMediaCandidate;
}

const versionFields: (keyof Version)[] = ['ID', 'ArtifactID', 'ContentMode', 'FileID', 'MimeType'];
const sqlId = (id: string) => "'" + EscapeSQLString(id) + "'";

/** Only return authoritative, currently readable artifact headers. A version row alone cannot grant access. */
async function loadHeaders(provider: IMetadataProvider, user: UserInfo, ids: UUIDSet) {
  const [permissions, result] = await Promise.all([
    ArtifactPermissionEngine.Instance.ResolvePermissionsBatch(provider, [...ids], user),
    RunView.FromMetadataProvider(provider).RunView<Header>({
      EntityName: 'MJ: Artifacts', Fields: ['ID', 'Name', 'Type'], ResultType: 'simple', BypassCache: true,
      ExtraFilter: 'ID IN (' + [...ids].map(sqlId).join(',') + ')',
    }, user),
  ]);
  return IndexByUUID(result.Success ? result.Results.filter(row => permissions.get(NormalizeUUID(row.ID))?.CanRead) : []);
}

/** Pin a "latest" reference once for this presentation. Never fetch artifact content or production JSON. */
async function resolveSources(provider: IMetadataProvider, user: UserInfo, candidates: SlideMediaCandidate[]): Promise<Source[]> {
  const ids = new UUIDSet(candidates.map(item => item.Block.ArtifactID));
  const [headers, versions] = await Promise.all([
    loadHeaders(provider, user, ids),
    RunView.FromMetadataProvider(provider).RunViews<Version>(candidates.map(({ Block: block }) => ({
      EntityName: 'MJ: Artifact Versions', Fields: versionFields, ResultType: 'simple', BypassCache: true,
      ExtraFilter: 'ArtifactID=' + sqlId(block.ArtifactID!) + (block.VersionID ? ' AND ID=' + sqlId(block.VersionID) : ''),
      OrderBy: 'VersionNumber DESC', MaxRows: 1, // One exact version per embed.
    })), user),
  ]);
  return candidates.flatMap((candidate, index) => {
    const { ArtifactID, VersionID } = candidate.Block;
    const header = headers.Get(ArtifactID);
    const result = versions[index];
    const version = result?.Success && result.Results[0];
    if (!header || !version || !IsValidUUID(version.ID) || !UUIDsEqual(version.ArtifactID, header.ID) ||
        (VersionID && !UUIDsEqual(VersionID, version.ID))) return [];
    return [{ Header: header, Version: version, Candidate: candidate }];
  });
}

/** Production projects can only play a Published child with a matching output artifact, file and kind. */
async function resolveRenditions(provider: IMetadataProvider, user: UserInfo, sources: Source[]) {
  if (!sources.length) return [];
  const rv = RunView.FromMetadataProvider(provider);
  const results = await rv.RunViews<Rendition>(sources.map(source => {
    const rendition = source.Candidate.Block.RenditionID;
    const field = source.Header.Type?.endsWith(' Production') ? 'SourceArtifactVersionID' : 'OutputArtifactVersionID';
    return {
      EntityName: 'MJ: Artifact Renditions', ResultType: 'simple', BypassCache: true,
      Fields: ['ID', 'SourceArtifactVersionID', 'OutputArtifactVersionID', 'MediaKind', 'Status', 'FileID'],
      ExtraFilter: "Status='Published' AND " + field + '=' + sqlId(source.Version.ID) + (rendition ? ' AND ID=' + sqlId(rendition) : ''),
      OrderBy: 'CompletedAt DESC, ID DESC', MaxRows: 1, // Most recent published cut when no rendition was selected.
    };
  }), user);
  const matches = sources.flatMap((source, index) => {
    const result = results[index];
    const row = result?.Success && result.Results[0];
    const production = source.Header.Type?.endsWith(' Production');
    const renditionID = source.Candidate.Block.RenditionID;
    if (!row || row.Status !== 'Published' || !IsValidUUID(row.ID) || !row.OutputArtifactVersionID ||
        !IsValidUUID(row.OutputArtifactVersionID) || !row.FileID || !IsValidUUID(row.FileID) ||
        (renditionID && !UUIDsEqual(row.ID, renditionID)) ||
        !UUIDsEqual(source.Version.ID, production ? row.SourceArtifactVersionID : row.OutputArtifactVersionID) ||
        source.Header.Type !== row.MediaKind + (production ? ' Production' : '')) return [];
    return [{ source, row }];
  });
  if (!matches.length) return [];
  const outputIDs = new UUIDSet(matches.map(item => item.row.OutputArtifactVersionID));
  const outputs = await rv.RunView<Version>({
    EntityName: 'MJ: Artifact Versions', Fields: versionFields, ResultType: 'simple', BypassCache: true,
    ExtraFilter: 'ID IN (' + [...outputIDs].map(sqlId).join(',') + ')',
  }, user);
  if (!outputs.Success || !outputs.Results.length) return [];
  const versions = IndexByUUID(outputs.Results);
  const headers = await loadHeaders(provider, user, new UUIDSet(outputs.Results.map(item => item.ArtifactID)));
  return matches.flatMap(({ source, row }) => {
    const version = versions.Get(row.OutputArtifactVersionID);
    if (!version || !UUIDsEqual(version.FileID, row.FileID) || headers.Get(version.ArtifactID)?.Type !== row.MediaKind) return [];
    return [{ source, output: version, renditionID: row.ID, type: row.MediaKind }];
  });
}

/** Build private, session-only player state. An unavailable source leaves the normal restricted fallback in place. */
export async function PrepareSlideMedia(
  provider: IMetadataProvider, user: UserInfo, occurrences: SlideMediaCandidate[], isCurrent: () => boolean,
): Promise<Map<string, PreparedMediaPlayback>> {
  const media = new Map<string, PreparedMediaPlayback>();
  const candidates = occurrences.filter(({ Block: block }) =>
    block.Kind === 'Artifact' && !block.SheetChartID && !block.SheetRange && !!block.ArtifactID &&
    IsValidUUID(block.ArtifactID) && (!block.VersionID || IsValidUUID(block.VersionID)) &&
    (!block.RenditionID || IsValidUUID(block.RenditionID)));
  if (!candidates.length || user.IsMagicLinkAnonymous || user.MagicLinkScope || !isCurrent()) return media;
  try {
    const sources = await resolveSources(provider, user, candidates);
    if (!isCurrent()) return media;
    const direct = sources.filter(s => ResolveAuthorizedMediaKindFromArtifactType(s.Header.Type) && !s.Candidate.Block.RenditionID)
      .map(source => ({ source, output: source.Version, type: source.Header.Type, renditionID: undefined }));
    const projects = sources.filter(s => s.Header.Type === 'Video Production' || s.Header.Type === 'Audio Production' ||
      (s.Candidate.Block.RenditionID && ResolveAuthorizedMediaKindFromArtifactType(s.Header.Type)));
    const cuts = await resolveRenditions(provider, user, projects).catch(() => []);
    if (!isCurrent()) return media;
    await Promise.allSettled([...direct, ...cuts].map(async ({ source, output, type, renditionID }) => {
      const kind = ResolveAuthorizedMediaKindFromArtifactType(type);
      const fileID = output.FileID;
      if (!kind || output.ContentMode !== 'File' || !fileID || !IsValidUUID(fileID)) return;
      const token = await MintMediaAccessUrl(provider, fileID);
      const mime = (token?.MimeType || output.MimeType)?.split(';')[0].trim().toLowerCase();
      if (!isCurrent() || !token?.Success || !token.Url || !mime?.startsWith(kind.toLowerCase() + '/') || mime === 'image/svg+xml') return;
      const { OccurrenceKey, Block } = source.Candidate;
      media.set(OccurrenceKey, {
        Kind: kind, OccurrenceKey, ArtifactID: source.Header.ID, ArtifactVersionID: source.Version.ID,
        RenditionID: renditionID, FileID: fileID, StreamUrl: token.Url, ContentType: mime,
        Playback: NormalizeMediaPlayback(Block.MediaPlayback), Title: Block.Title || source.Header.Name,
      });
    }));
  } catch {
    // Never expose transport details (including signed URLs) via a slide or a log.
  }
  return media;
}
