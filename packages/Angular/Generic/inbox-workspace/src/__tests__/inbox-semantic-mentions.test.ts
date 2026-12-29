import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { MAX_INLINE_PREVIEW_BYTES, type InboxEntityLinkModel } from '@memberjunction/inbox-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InboxRemoteDataAdapter } from '../lib/inbox-remote-adapter';
import { LoadInboxDocumentPreview } from '../lib/inbox-document-preview';

const link: InboxEntityLinkModel = {
  ID: 'link', ThreadID: 'thread', MessageID: 'message', DisplayName: 'Manual',
  EntityID: 'concepts', EntityName: 'MJ: Graph Concepts', RecordID: 'pointer',
  MatchedText: 'the manual', State: 'Active',
};
const mention = {
  LinkID: link.ID, SourceOrigin: 'SemanticSpan', VisualCategory: 'DocumentOrPolicy',
  TargetKind: 'ExternalStorageFile', RelationType: 'ReferencedDocument', Rationale: 'Names this manual.',
  IsConfirmed: false, IsAIMatched: true, TargetTypeLabel: 'Dropbox File', TargetIcon: 'fa-brands fa-dropbox',
  StorageAccountID: 'account', StorageObjectID: 'object', StoragePath: '/manual.pdf',
} as const;

function adapterFor(matched: boolean, allowed = true) {
  const provider = CreateFakeProvider({ entities: [{ ID: link.EntityID, Name: link.EntityName }] });
  const projection = {
    ...mention, MessageID: link.MessageID, TargetEntityID: link.EntityID, TargetRecordID: link.RecordID,
    MatchedText: link.MatchedText, State: link.State, Confidence: 0.94,
    Anchor: { Matched: matched, StartOffset: 5, EndOffset: 15 },
  };
  const route = vi.fn(async (name: string) => {
    if (name === 'Inbox.GetThread') return {
      Success: true,
      Output: {
        Found: true, ThreadJSON: JSON.stringify({ ID: link.ThreadID, AccountID: 'account', Status: 'Active' }),
        MessagesJSON: '[]', ReanchoredLinksJSON: JSON.stringify([projection]),
        LinksJSON: JSON.stringify([{
          ID: link.ID, ThreadID: link.ThreadID, MessageID: link.MessageID, State: link.State,
          TargetEntityID: link.EntityID, TargetEntity: link.EntityName, TargetRecordID: link.RecordID,
          TextQuoteAnchorJSON: JSON.stringify({ Exact: link.MatchedText, StartOffset: 1, EndOffset: 11, SemanticSpan: {} }),
        }]),
      },
    };
    if (name === 'Inbox.ResolveEntityHovercard') return {
      Success: true, Output: {
        Allowed: allowed, RecordID: link.RecordID, EntityName: link.EntityName, DisplayName: link.DisplayName,
        FieldsJSON: JSON.stringify({ Mention: { ...mention, Allowed: false }, Title: 'Manual' }),
      },
    };
    return { Success: true, Output: {} };
  });
  return new InboxRemoteDataAdapter(Object.assign(provider, { RouteOperation: route }));
}

describe('Inbox semantic mention transport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([true, false])('maps the authorized presentation and uses only matched offsets (Matched=%s)', async matched => {
    const thread = await adapterFor(matched).FetchThreadByID(link.ThreadID, [], []);
    const { LinkID, ...presentation } = mention;
    expect(thread?.EntityLinks[0]).toMatchObject({
      ...presentation, ID: LinkID, MatchedText: link.MatchedText, Confidence: 0.94,
      StartOffset: matched ? 5 : null, EndOffset: matched ? 15 : null,
    });
  });

  it('extracts Mention without turning it into a raw record field or overriding authorization', async () => {
    const card = await adapterFor(true).ResolveHovercard(link);
    expect(card).toMatchObject({ ...mention, Allowed: true, Preview: null });
    expect(card.Fields).toEqual({ Title: 'Manual' });
  });

  it('rechecks access and never signs a stale storage path after revocation', async () => {
    const urls = { Artifact: vi.fn(), Storage: vi.fn() };
    const result = await adapterFor(true, false).ResolveSemanticDocument({ ...link, ...mention }, urls);
    expect(result).toEqual({ Allowed: false, Item: null });
    expect(urls.Storage).not.toHaveBeenCalled();
  });

  it('streams authorized storage bytes using fresh coordinates without exposing a signed URL to the pane', async () => {
    const urls = { Artifact: vi.fn(), Storage: vi.fn(async () => 'https://example.org/signed') };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('pdf', { headers: { 'content-type': 'application/pdf' } })));
    const result = await adapterFor(true).ResolveSemanticDocument({ ...link, StoragePath: '/stale' }, urls);
    expect(urls.Storage).toHaveBeenCalledWith('account', '/manual.pdf');
    expect(result.Item).toMatchObject({ FileName: 'manual.pdf', ContentType: 'application/pdf', ContentBase64: 'cGRm' });
    expect(result.Item?.ExternalUrl).toBeUndefined();
  });

  it.each(['deck.pptx', 'letter.docx', 'budget.xlsx', 'vector.svg', 'large.pdf'])('rejects %s before signing or fetching', async name => {
    const urls = { Artifact: vi.fn(), Storage: vi.fn() };
    vi.stubGlobal('fetch', vi.fn());
    const item = await LoadInboxDocumentPreview(CreateFakeProvider(), {
      ...link, ...mention, StoragePath: '/' + name, Allowed: true,
      Fields: name === 'large.pdf' ? { Size: String(MAX_INLINE_PREVIEW_BYTES + 1) } : {},
    }, urls);
    expect(item).toBeNull();
    expect(urls.Storage).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['deck.pptx', 1024], ['large.pdf', MAX_INLINE_PREVIEW_BYTES + 1]] as const)(
    'declines artifact %s before requesting a signed URL', async (FileName, ContentSizeBytes) => {
      const provider = CreateFakeProvider({ runViewResults: [{ ID: 'version', ContentMode: 'File', FileName, ContentSizeBytes }] });
      const urls = { Artifact: vi.fn(), Storage: vi.fn() };
      expect(await LoadInboxDocumentPreview(provider, {
        ...link, EntityName: 'MJ: Artifacts', TargetKind: 'Artifact', Allowed: true, Fields: {},
      }, urls)).toBeNull();
      expect(urls.Artifact).not.toHaveBeenCalled();
    },
  );

  it('bounds the body even without a content length', async () => {
    const urls = { Artifact: vi.fn(), Storage: vi.fn(async () => 'https://example.org/signed') };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(MAX_INLINE_PREVIEW_BYTES + 1))));
    expect(await adapterFor(true).ResolveSemanticDocument(link, urls)).toEqual({ Allowed: true, Item: null });
  });

  it('loads latest artifact text through the current provider', async () => {
    const provider = CreateFakeProvider({ runViewResults: [{ ID: 'version', ContentMode: 'Text', Content: 'résumé' }] });
    const item = await LoadInboxDocumentPreview(provider, {
      ...link, EntityName: 'MJ: Artifacts', TargetKind: 'Artifact', Allowed: true, Fields: {},
    });
    expect(item).toMatchObject({ ContentType: 'text/plain', SizeBytes: 8, ContentBase64: 'csOpc3Vtw6k=' });
  });
});
