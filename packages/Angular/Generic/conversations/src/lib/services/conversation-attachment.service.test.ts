import { describe, expect, it } from 'vitest';
import type { RunViewParams } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { ConversationAttachmentService } from './conversation-attachment.service';

const links = 'MJ: Conversation Detail Artifacts';
const versions = 'MJ: Artifact Versions';
const parents = 'MJ: Artifacts';

function fixture(tables: Record<string, Record<string, string | null>[]>) {
  const calls: RunViewParams[] = [];
  const provider = CreateFakeProvider({
    runViewResults: params => {
      calls.push(params);
      return (tables[params.EntityName ?? ''] ?? []).map(row =>
        Object.fromEntries((params.Fields ?? []).map(field => [field, row[field]])));
    }
  });
  const service = new ConversationAttachmentService();
  service.Provider = provider;
  return { service, provider, calls };
}

describe('conversation input attachment tiles', () => {
  it('projects only tile fields, keeps link order and returns the identifiers needed by the viewer', async () => {
    const { service, provider, calls } = fixture({
      [links]: [
        { ID: 'one', ConversationDetailID: 'FIRST', ArtifactVersionID: 'A' },
        { ID: 'two', ConversationDetailID: 'first', ArtifactVersionID: 'b' },
        { ID: 'three', ConversationDetailID: 'second', ArtifactVersionID: 'a' },
        { ID: 'missing', ConversationDetailID: 'second', ArtifactVersionID: 'gone' }
      ],
      [versions]: [
        { ID: 'B', ArtifactID: 'orphan', ContentMode: 'Text', Name: 'Notes', Content: 'never transferred' },
        { ID: 'a', ArtifactID: 'P', ContentMode: 'File', FileName: 'plot.png', MimeType: 'image/png', ContentSizeBytes: '42' }
      ],
      [parents]: [{ ID: 'p', Type: 'Photo' }]
    });
    const map = await service.LoadAttachmentsForMessages(['first', 'second'], provider.CurrentUser);
    expect(calls.map(c => [c.EntityName, c.ResultType, c.Fields])).toEqual([
      [links, 'simple', ['ID', 'ConversationDetailID', 'ArtifactVersionID']],
      [versions, 'simple', ['ID', 'ArtifactID', 'ContentMode', 'MimeType', 'FileName', 'Name', 'ContentSizeBytes']],
      [parents, 'simple', ['ID', 'Type']]
    ]);
    expect(calls[0].ExtraFilter).toBe("ConversationDetailID IN ('first','second') AND Direction = 'Input'");
    expect(calls[1].ExtraFilter).toBe("ID IN ('a','b','gone')");
    expect(map.get('first')).toEqual([
      { id: 'one', type: 'Image', fileName: 'plot.png', mimeType: 'image/png', sizeBytes: 42,
        artifactId: 'P', artifactTypeName: 'Photo', artifactVersionId: 'a', source: 'artifact' },
      { id: 'two', type: 'Document', fileName: 'Notes', mimeType: 'text/plain', sizeBytes: 0,
        artifactId: 'orphan', artifactVersionId: 'B', source: 'artifact' }
    ]);
    expect(map.get('second')?.map(tile => tile.id)).toEqual(['three']);
  });

  it('avoids extra requests for an empty window or one with no input links', async () => {
    const { service, calls } = fixture({});
    expect((await service.LoadAttachmentsForMessages([])).size).toBe(0);
    expect(calls).toHaveLength(0);
    expect(await service.LoadAttachmentsForMessage('empty')).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
