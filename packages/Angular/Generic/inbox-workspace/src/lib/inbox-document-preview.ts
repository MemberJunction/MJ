import { RunView, type IMetadataProvider } from '@memberjunction/core';
import type { MJArtifactVersionEntity, MJGraphConceptEntity } from '@memberjunction/core-entities';
import { BytesToBase64, EscapeSQLString } from '@memberjunction/global';
import { CanPreviewInboxDocument, MAX_INLINE_PREVIEW_BYTES, InferAttachmentMimeType, ValidateSafeHttpsUrl, type InboxHovercardModel } from '@memberjunction/inbox-core';
import type { InboxAttachmentPreviewItem } from '@memberjunction/inbox-core/dom';

/** Host provides transport-specific operations bound to this workspace's provider. */
export interface InboxDocumentUrlProvider {
  Storage: (accountID: string, objectPath: string) => Promise<string>;
  Artifact: (versionID: string) => Promise<string>;
}

function previewItem(
  card: InboxHovercardModel, bytes: Uint8Array, fileName: string, contentType: string,
): InboxAttachmentPreviewItem {
  return {
    FileName: fileName, ContentType: contentType, SizeBytes: bytes.byteLength,
    ContentBase64: BytesToBase64(bytes), SourceLabel: card.TargetTypeLabel ?? card.EntityName,
  };
}

/** Only fetch the host's fresh, authorized URL. Do not persist signed URLs or pass them to the pane. */
async function download(
  card: InboxHovercardModel, url: string, fileName: string, mimeType?: string | null,
): Promise<InboxAttachmentPreviewItem | null> {
  const safeUrl = ValidateSafeHttpsUrl(url);
  if (!safeUrl) return null;
  const response = await fetch(safeUrl, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  if (!response.ok) return null;
  const contentType = InferAttachmentMimeType(fileName, response.headers.get('content-type') || mimeType);
  const length = response.headers.get('content-length');
  if (!response.body || !CanPreviewInboxDocument(fileName, contentType, length == null ? null : Number(length))) {
    await response.body?.cancel();
    return null;
  }
  // Content-Length can be missing, stale or reflect compressed bytes. Bound the actual stream too.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > MAX_INLINE_PREVIEW_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return previewItem(card, bytes, fileName, contentType);
}

/** The latest version's FLS-visible text or a version-specific signed URL. Never fall back to arbitrary FileID reads. */
async function artifactPreview(
  provider: IMetadataProvider, card: InboxHovercardModel, urls?: InboxDocumentUrlProvider,
): Promise<InboxAttachmentPreviewItem | null> {
  const result = await RunView.FromMetadataProvider(provider).RunView<
    Pick<MJArtifactVersionEntity, 'ID' | 'ContentMode' | 'ContentSizeBytes' | 'FileName' | 'MimeType'>
  >({
    EntityName: 'MJ: Artifact Versions', ResultType: 'simple', BypassCache: true,
    ExtraFilter: `ArtifactID = '${EscapeSQLString(card.RecordID)}'`,
    Fields: ['ID', 'ContentMode', 'ContentSizeBytes', 'FileName', 'MimeType'],
    OrderBy: 'VersionNumber DESC', MaxRows: 1,
  });
  const version = result.Success && result.Results[0];
  if (!version || !version.ID || (version.ContentSizeBytes ?? 0) > MAX_INLINE_PREVIEW_BYTES) return null;
  if (version.ContentMode === 'File' && version.ID && urls) {
    const name = version.FileName || card.DisplayName;
    if (!CanPreviewInboxDocument(name, version.MimeType, version.ContentSizeBytes)) return null;
    return download(card, await urls.Artifact(version.ID), name, version.MimeType);
  }
  if (version.ContentMode !== 'Text') return null;
  const content = await RunView.FromMetadataProvider(provider).RunView<Pick<MJArtifactVersionEntity, 'Content'>>({
    EntityName: 'MJ: Artifact Versions', ResultType: 'simple', BypassCache: true, Fields: ['Content'],
    ExtraFilter: `ID = '${EscapeSQLString(version.ID)}' AND ArtifactID = '${EscapeSQLString(card.RecordID)}' AND ContentMode = 'Text'`,
    MaxRows: 1,
  });
  const textName = version.FileName || card.DisplayName;
  const textMime = version.MimeType ? InferAttachmentMimeType(textName, version.MimeType) : InferAttachmentMimeType(textName, 'text/plain');
  return textPreview(card, content.Success && content.Results[0]?.Content, textName, textMime);
}

function textPreview(
  card: InboxHovercardModel,
  text: string | null | false | undefined,
  fileName: string = card.DisplayName,
  contentType: string = 'text/plain',
): InboxAttachmentPreviewItem | null {
  if (!text || text.length > MAX_INLINE_PREVIEW_BYTES) return null;
  const bytes = new TextEncoder().encode(text);
  return bytes.byteLength <= MAX_INLINE_PREVIEW_BYTES ? previewItem(card, bytes, fileName, contentType) : null;
}

/** Called only with the live Open-time hovercard. A storage pointer must never be displayed as a graph policy. */
export async function LoadInboxDocumentPreview(
  provider: IMetadataProvider, card: InboxHovercardModel, urls?: InboxDocumentUrlProvider,
): Promise<InboxAttachmentPreviewItem | null> {
  if (!card.Allowed) return null;
  if (card.EntityName === 'MJ: Artifacts') return artifactPreview(provider, card, urls);
  if (card.TargetKind === 'ExternalStorageFile' || card.TargetKind === 'TrackedFile') {
    if (!urls || !card.StorageAccountID || !card.StoragePath) return null;
    const name = card.StoragePath.split('/').pop() || card.DisplayName;
    const size = card.Fields.Size;
    if (!CanPreviewInboxDocument(name, card.Fields.ContentType, size == null ? null : Number(size))) return null;
    const url = await urls.Storage(card.StorageAccountID, card.StoragePath);
    return download(card, url, name, card.Fields.ContentType);
  }
  if (card.EntityName !== 'MJ: Graph Concepts' || card.TargetKind !== 'CanonConcept') return null;
  const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphConceptEntity, 'Description'>>({
    EntityName: 'MJ: Graph Concepts', ResultType: 'simple', BypassCache: true, Fields: ['Description'],
    ExtraFilter: `ID = '${EscapeSQLString(card.RecordID)}' AND Status = 'Approved'`,
  });
  const text = result.Success && result.Results[0]?.Description;
  return textPreview(card, text);
}
