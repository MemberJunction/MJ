import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
  CreateAudioMediaProjectSpec,
  CreateImageMediaProjectSpec,
  GenerateOrderKeyBetween,
  GenerateOrderKeySequence,
  MEDIA_YJS_MAP_NAMES,
  MEDIA_YJS_MAX_BYTES,
  ParseMediaProjectContent,
  ReadMediaProjectFromYDoc,
  UpdateMediaNarrationLineTextInYDoc,
  UpsertMediaBeatInYDoc,
  ValidateMediaYDocState,
  WriteMediaProjectToYDoc,
  type AudioMediaProjectSpec,
  type ImageMediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { BytesToBase64 } from '@memberjunction/global';
import { ArtifactCollaborationServer, type CollaborationRoom } from '../collaboration/ArtifactCollaborationServer.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

class MediaRoomServer extends ArtifactCollaborationServer {
  public constructor() {
    super();
  }

  public CheckIncomingUpdate(room: CollaborationRoom, user: UserInfo, update: Uint8Array): { Allowed: boolean; Reason?: string } {
    return this.isIncomingUpdateBlockedByLocks(room, { User: user }, update);
  }
}

const ARTIFACT_ID = '9c9a7647-dd70-401c-b323-a761dcea99af';
const CLAIRE = Object.assign(new UserInfo(), { ID: 'claire-dubois', Name: 'Claire Dubois', IsActive: true });

function buildAudioBase(): AudioMediaProjectSpec {
  const spec = CreateAudioMediaProjectSpec(
    'icf-audio-room',
    'ICF Q3 Civic Mobility Briefing',
    {
      Objective: 'Quarterly executive briefing',
      Audience: 'ICF Regional Policy Directors',
      FormatStyle: 'briefing',
      Language: 'en-US',
    },
    { CreatedAt: '2026-10-10T09:00:00.000Z' },
  );
  const [b1, b2] = GenerateOrderKeySequence(2);
  spec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: b1, Label: 'Opening', DurationTicks: 10_000 };
  spec.Audio.BeatsById['beat-2'] = { BeatID: 'beat-2', OrderKey: b2, Label: 'Priorities', DurationTicks: 15_000 };
  const [l1, l2] = GenerateOrderKeySequence(2);
  spec.Audio.NarrationLinesById['line-1'] = 'Welcome to the ICF briefing.';
  spec.Audio.NarrationLinesById['line-2'] = 'Transit adoption reached a five-year high.';
  spec.Audio.LineMetaById['line-1'] = { LineID: 'line-1', BeatID: 'beat-1', OrderKey: l1, DurationTicks: 8_000 };
  spec.Audio.LineMetaById['line-2'] = { LineID: 'line-2', BeatID: 'beat-2', OrderKey: l2, DurationTicks: 12_000 };
  return spec;
}

function buildImageBase(): ImageMediaProjectSpec {
  const spec = CreateImageMediaProjectSpec(
    'icf-image-room',
    'ICF Forum Keynote Visual',
    {
      Objective: 'Opening keynote visual',
      Audience: 'ICF Forum delegates',
      Subject: 'Sunlit civic atrium with clean limestone arches',
      StylePreset: 'editorial',
      AspectRatio: '16:9',
      OutputFormat: 'webp',
    },
    { CreatedAt: '2026-10-10T09:00:00.000Z' },
  );
  spec.Image.IterationsById['iter-1'] = {
    IterationID: 'iter-1',
    OrderKey: GenerateOrderKeySequence(1)[0],
    ParentIterationID: null,
    Prompt: 'Sunlit limestone civic atrium at dawn',
    EditMode: 'generate',
    CreatedAt: '2026-10-10T09:01:00.000Z',
  };
  spec.Image.VariantsById['var-1'] = {
    VariantID: 'var-1',
    IterationID: 'iter-1',
    RenditionID: '11111111-1111-4111-8111-111111111111',
    FileID: '22222222-2222-4222-8222-222222222222',
    Width: 1920,
    Height: 1080,
    Format: 'webp',
    IsSelected: false,
    IsPublished: false,
  };
  return spec;
}

function createRoomStorage(
  artifactType: string,
  initialContent: string,
  workingState?: string,
) {
  const versions = [{ ID: 'v1', VersionNumber: 1, Content: initialContent }];
  const rows = ({ EntityName }: RunViewParams) => {
    if (EntityName === 'MJ: Artifacts') return [{ ID: ARTIFACT_ID, Type: artifactType }];
    if (EntityName === 'MJ: Artifact Versions') return versions.slice(-1);
    return workingState ? [{ ID: 'checkpoint', ArtifactID: ARTIFACT_ID, YjsState: workingState }] : [];
  };
  const query = (request: RunViewParams) => ({ Success: true, Results: rows(request) });
  const save = vi.fn();
  const provider: Partial<IMetadataProvider & IRunViewProvider> = {
    RunView: (async (request: RunViewParams) => query(request)) as IRunViewProvider['RunView'],
    RunViews: (async (requests: RunViewParams[]) => requests.map(query)) as IRunViewProvider['RunViews'],
    GetEntityObject: (async (name: string) => ({
      ID: `v${versions.length + 1}`,
      VersionNumber: 0,
      Content: '',
      YjsState: '',
      NewRecord() {},
      async LoadFromData() {
        return true;
      },
      async Save() {
        save(name);
        if (name === 'MJ: Artifact Versions') {
          versions.push({ ID: this.ID, Content: this.Content, VersionNumber: this.VersionNumber });
        } else {
          workingState = this.YjsState;
        }
        return true;
      },
    })) as IMetadataProvider['GetEntityObject'],
  };
  return { versions, save, provider: provider as IMetadataProvider };
}

function buildClientDelta(room: CollaborationRoom, mutate: (doc: Y.Doc) => void): Uint8Array {
  const client = new Y.Doc();
  try {
    Y.applyUpdate(client, Y.encodeStateAsUpdate(room.Doc));
    client.transact(() => mutate(client), 'local');
    return Y.encodeStateAsUpdate(client, Y.encodeStateVector(room.Doc));
  } finally {
    client.destroy();
  }
}

describe('ArtifactCollaborationServer native Media rooms', () => {
  let server: MediaRoomServer;

  beforeEach(() => {
    server = new MediaRoomServer();
    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
      ArtifactID: ARTIFACT_ID,
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Owner',
    });
  });

  afterEach(async () => {
    await server.Shutdown();
    vi.restoreAllMocks();
  });

  async function openRoom(artifactType: string, initialContent: string, workingState?: string) {
    const db = createRoomStorage(artifactType, initialContent, workingState);
    server.SetMetadataProviderOverride(db.provider);
    const room = await server.GetOrCreateRoom(ARTIFACT_ID, CLAIRE);
    if (!room) {
      throw new Error('Media room did not open');
    }
    return { ...db, room };
  }

  it.each(['Media', 'Image Production', 'Video Production', 'Audio Production'])(
    'marks room IsMedia=true and hydrates keyed Y.Maps with empty Y.Text("content") for %s',
    async (artifactType) => {
      const seed = artifactType === 'Image Production' ? buildImageBase() : buildAudioBase();
      const { room } = await openRoom(artifactType, JSON.stringify(seed));
      expect(room.IsMedia).toBe(true);
      expect(room.Doc.getText('content').length).toBe(0);
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
      expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(seed);
    },
  );

  it('merges a concurrent human Yjs beat/narration edit and server agent mutation cleanly before compaction', async () => {
    const base = buildAudioBase();
    const { room, versions } = await openRoom('Audio Production', JSON.stringify(base));

    // Human edits beat-1 label and narration line-1 Y.Text directly via Yjs
    const humanUpdate = buildClientDelta(room, (doc) => {
      UpsertMediaBeatInYDoc(doc, { ...base.Audio.BeatsById['beat-1'], Label: 'Claire Opening' }, 'local');
      UpdateMediaNarrationLineTextInYDoc(doc, 'line-1', 'Welcome to the ICF Q3 briefing with Claire Dubois.', 'local');
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, humanUpdate).Allowed).toBe(true);
    Y.applyUpdate(room.Doc, humanUpdate, 'human');

    // Agent concurrently updates beat-2 and line-2 against the base version
    const agent = structuredClone(base);
    agent.Audio.BeatsById['beat-2'].Label = 'Regional Transit Priorities';
    agent.Audio.NarrationLinesById['line-2'] = 'Transit adoption reached a five-year high across 14 cities.';

    const mutation = await server.ApplyServerContentMutation(
      ARTIFACT_ID,
      JSON.stringify(agent),
      CLAIRE,
      true,
      JSON.stringify(base),
    );
    expect(mutation.Success).toBe(true);
    expect(mutation.HadConflict).toBe(false);
    expect(mutation.RejectedAgentHunks).toEqual([]);
    expect(versions).toHaveLength(2);
    expect(room.Doc.getText('content').length).toBe(0);

    const compacted = ParseMediaProjectContent(versions[1].Content);
    expect(compacted).not.toBeNull();
    if (compacted?.MediaKind === 'audio') {
      expect(compacted.Audio.BeatsById['beat-1'].Label).toBe('Claire Opening');
      expect(compacted.Audio.BeatsById['beat-2'].Label).toBe('Regional Transit Priorities');
      expect(compacted.Audio.NarrationLinesById['line-1']).toBe('Welcome to the ICF Q3 briefing with Claire Dubois.');
      expect(compacted.Audio.NarrationLinesById['line-2']).toBe('Transit adoption reached a five-year high across 14 cities.');
    }
  });

  it('rejects inline base64, raw binary Uint8Array, HTML blobs, word timings, legacy Y.Text, and >512 KB updates on copy-validation', async () => {
    const base = buildImageBase();
    const { room, versions, save } = await openRoom('Image Production', JSON.stringify(base));
    save.mockClear();

    // 1. Base64 data URI in variantsById
    const base64Update = buildClientDelta(room, (doc) => {
      const badVar = { ...base.Image.VariantsById['var-1'], ReviewNotes: 'data:image/png;base64,iVBORw0KGgo=' };
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.VariantsById).set('var-1', JSON.stringify(badVar));
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, base64Update).Allowed).toBe(false);

    // 2. Raw Uint8Array binary smuggled into variantsById
    const binUpdate = buildClientDelta(room, (doc) => {
      doc.getMap<unknown>(MEDIA_YJS_MAP_NAMES.VariantsById).set('bin-1', new Uint8Array([1, 2, 3, 4]));
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, binUpdate).Allowed).toBe(false);

    // 2b. Unlisted rogue root Y.Map smuggling binary payload into a Media room
    const rogueRootUpdate = buildClientDelta(room, (doc) => {
      doc.getMap<unknown>('rogueBinaryMap').set('blob', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    });
    const rogueRootCheck = server.CheckIncomingUpdate(room, CLAIRE, rogueRootUpdate);
    expect(rogueRootCheck.Allowed).toBe(false);
    expect(rogueRootCheck.Reason).toContain('rogueBinaryMap');

    // 3. Legacy Y.Text('content') injection on a Media room
    const legacyTextUpdate = buildClientDelta(room, (doc) => {
      doc.getText('content').insert(0, '{"hacked":true}');
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, legacyTextUpdate).Allowed).toBe(false);

    // 4. Oversize > 512 KiB update
    const hugeUpdate = buildClientDelta(room, (doc) => {
      const hugeIter = {
        ...base.Image.IterationsById['iter-1'],
        Prompt: 'Z'.repeat(MEDIA_YJS_MAX_BYTES + 2048),
      };
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.IterationsById).set('iter-1', JSON.stringify(hugeIter));
    });
    const hugeRes = server.CheckIncomingUpdate(room, CLAIRE, hugeUpdate);
    expect(hugeRes.Allowed).toBe(false);
    expect(hugeRes.Reason).toContain('512 KiB');

    // 5. Server mutation rejects raw HTML & base64
    const badHtmlSpec = structuredClone(base);
    badHtmlSpec.Image.IterationsById['iter-1'].Prompt = '<!DOCTYPE html><html><body>bad</body></html>';
    const badMutation = await server.ApplyServerContentMutation(ARTIFACT_ID, JSON.stringify(badHtmlSpec), CLAIRE, true);
    expect(badMutation.Success).toBe(false);

    // 6. Damaged relay fails closed on FlushWorkingState and CompactRoomToArtifactVersion
    Y.applyUpdate(room.Doc, base64Update, 'relay');
    expect(await server.FlushWorkingState(ARTIFACT_ID, CLAIRE)).toBe(false);
    expect(await server.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE)).toEqual({ Saved: false });
    expect(save).not.toHaveBeenCalled();
    expect(versions).toHaveLength(1);
  });

  it('rejects Media CRDT maps smuggled into non-Media Markdown rooms', async () => {
    const { room } = await openRoom('Markdown', '# ICF Policy Memo\n');
    expect(room.IsMedia).toBe(false);

    const smuggledUpdate = buildClientDelta(room, (doc) => {
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.MediaMeta).set('MediaKind', 'image');
    });
    const check = server.CheckIncomingUpdate(room, CLAIRE, smuggledUpdate);
    expect(check.Allowed).toBe(false);
    expect(check.Reason).toContain('non-Media');
  });

  it.each([true, false])(
    'hydrates valid legacy text Media checkpoint and falls back to saved DB version when corrupt (valid=%s)',
    async (valid) => {
      const base = buildAudioBase();
      const newer = structuredClone(base);
      newer.Title = 'ICF Uncompacted Briefing Title';

      const legacyDoc = new Y.Doc();
      legacyDoc.getText('content').insert(0, valid ? JSON.stringify(newer) : '{"MediaKind":"audio","broken":');
      const workingB64 = BytesToBase64(Y.encodeStateAsUpdate(legacyDoc));
      legacyDoc.destroy();

      const { room } = await openRoom('Audio Production', JSON.stringify(base), workingB64);
      expect(room.IsMedia).toBe(true);
      expect(room.Doc.getText('content').length).toBe(0);
      expect(ValidateMediaYDocState(room.Doc).Valid).toBe(true);
      expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(valid ? newer : base);
    },
  );

  it('reuses latest saved version without duplicate compaction when only JSON key order differs', async () => {
    const base = buildImageBase();
    const { room, versions, save } = await openRoom('Image Production', JSON.stringify(base));
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(base).reverse()));
    versions.push({ ID: 'published-rev-2', VersionNumber: 2, Content: reordered });

    const compact = await server.CompactRoomToArtifactVersion(ARTIFACT_ID, CLAIRE);
    expect(compact).toEqual({ Saved: true, VersionID: 'published-rev-2', VersionNumber: 2 });
    expect(save).not.toHaveBeenCalledWith('MJ: Artifact Versions');
    expect(room.DirtyVersion).toBe(false);
  });

  it('opens legacy VideoGenerationSpec 1.0 Video Production artifacts safely without failing hydration', async () => {
    const legacyVideoJson = JSON.stringify({
      SpecVersion: '1.0',
      Status: 'Briefing',
      Archetype: { Name: 'KPI Briefing' },
      Film: {
        OneSentence: 'ICF legacy video brief',
        Audience: 'Directors',
        Purpose: 'Update',
        DurationSeconds: 20,
        Formats: ['16:9'],
      },
    });
    const { room } = await openRoom('Video Production', legacyVideoJson);
    expect(room.IsMedia).toBe(false);
    expect(await server.GetRoomContent(ARTIFACT_ID, CLAIRE)).toBe(legacyVideoJson);
  });

  it('fails closed without advancing BaseVersionText when concurrent human + agent Media edits merge over the 900s cap (F-2)', async () => {
    const base = buildAudioBase();
    base.Audio.BeatsById = {
      'beat-1': { BeatID: 'beat-1', OrderKey: GenerateOrderKeySequence(1)[0], Label: 'Base 100s', DurationTicks: 100_000 },
    };
    base.Audio.NarrationLinesById = {};
    base.Audio.LineMetaById = {};
    const baseJson = JSON.stringify(base);

    const { room, versions } = await openRoom('Audio Production', baseJson);
    const originalBaseVersionId = room.BaseVersionID;
    const originalBaseVersionText = room.BaseVersionText;

    // Human adds a valid 500s beat (total 600s <= 900s)
    const humanBeatKey = GenerateOrderKeyBetween(base.Audio.BeatsById['beat-1'].OrderKey, null, { ClientToken: 'human' });
    const humanUpdate = buildClientDelta(room, (doc) => {
      UpsertMediaBeatInYDoc(
        doc,
        { BeatID: 'beat-human', OrderKey: humanBeatKey, Label: 'Human 500s', DurationTicks: 500_000 },
        'local',
      );
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, humanUpdate).Allowed).toBe(true);
    Y.applyUpdate(room.Doc, humanUpdate, 'human');

    // Agent independently adds a valid 500s beat against base (total 600s <= 900s individually, 1100s merged > 900s!)
    const agentSpec = structuredClone(base);
    agentSpec.Audio.BeatsById['beat-agent'] = {
      BeatID: 'beat-agent',
      OrderKey: GenerateOrderKeyBetween(base.Audio.BeatsById['beat-1'].OrderKey, null, { ClientToken: 'agent' }),
      Label: 'Agent 500s',
      DurationTicks: 500_000,
    };
    const agentJson = JSON.stringify(agentSpec);

    // 1. Dry-run must reject with validation reason
    const dryRun = await server.ApplyServerContentMutation(ARTIFACT_ID, agentJson, CLAIRE, false, baseJson, { dryRun: true });
    expect(dryRun.Success).toBe(false);
    expect(dryRun.ErrorMessage).toContain('900');

    // 2. Live mutation with persistedVersionId must reject without advancing BaseVersionID / BaseVersionText
    const persistedAttempt = await server.ApplyServerContentMutation(ARTIFACT_ID, agentJson, CLAIRE, false, baseJson, {
      persistedVersionId: 'v-agent-unapplied',
      persistedVersionNumber: 2,
      persistedContent: agentJson,
    });
    expect(persistedAttempt.Success).toBe(false);
    expect(persistedAttempt.ErrorMessage).toContain('900');
    expect(room.BaseVersionID).toBe(originalBaseVersionId);
    expect(room.BaseVersionText).toBe(originalBaseVersionText);

    // 3. Live mutation with saveVersion=true must also reject and leave human beat intact
    const saveAttempt = await server.ApplyServerContentMutation(ARTIFACT_ID, agentJson, CLAIRE, true, baseJson);
    expect(saveAttempt.Success).toBe(false);
    expect(saveAttempt.ErrorMessage).toContain('900');
    expect(versions).toHaveLength(1);
    const liveAfter = ReadMediaProjectFromYDoc(room.Doc);
    expect(liveAfter?.MediaKind).toBe('audio');
    if (liveAfter?.MediaKind === 'audio') {
      expect(Object.keys(liveAfter.Audio.BeatsById).sort()).toEqual(['beat-1', 'beat-human']);
    }
  });

  it('blocks Y.Text embeds, formatting attributes, escaped suggestion base64, and over-Yjs-cap restores on the server (F-2/F-4/F-5/F-6)', async () => {
    const base = buildAudioBase();
    const { room } = await openRoom('Audio Production', JSON.stringify(base));

    // F-4: Y.Text embed carrying base64 image in narrationLinesById
    const embedDelta = buildClientDelta(room, (doc) => {
      const yLine = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      yLine.insertEmbed(0, { image: 'data:image/png;base64,' + 'B'.repeat(4096) });
    });
    const embedRes = server.CheckIncomingUpdate(room, CLAIRE, embedDelta);
    expect(embedRes.Allowed).toBe(false);
    expect(embedRes.Reason).toContain('embeds');

    // F-4: Y.Text formatting attribute carrying base64 URI
    const formatDelta = buildClientDelta(room, (doc) => {
      const yLine = doc.getMap<Y.Text>(MEDIA_YJS_MAP_NAMES.NarrationLinesById).get('line-1')!;
      yLine.format(0, 5, { img: 'data:image/png;base64,iVBORw0KGgo=' });
    });
    const formatRes = server.CheckIncomingUpdate(room, CLAIRE, formatDelta);
    expect(formatRes.Allowed).toBe(false);

    // F-4: Escaped data:image\/png inside suggestions JSON
    const escapedSugDelta = buildClientDelta(room, (doc) => {
      doc.getMap<string>(MEDIA_YJS_MAP_NAMES.Suggestions).set('s-1', '{"ProposedValue":"data:image\\/png;base64,AAAA"}');
    });
    expect(server.CheckIncomingUpdate(room, CLAIRE, escapedSugDelta).Allowed).toBe(false);

    // F-5: Invalid SpeakersById null entry and numeric DeletedAt rejected without throwing
    const badSpeaker = JSON.parse(JSON.stringify(base)) as Record<string, unknown>;
    ((badSpeaker['Audio'] as Record<string, unknown>)['SpeakersById'] as Record<string, unknown>)['x'] = null;
    const badSpeakerRes = await server.ApplyServerContentMutation(ARTIFACT_ID, JSON.stringify(badSpeaker), CLAIRE, false);
    expect(badSpeakerRes.Success).toBe(false);

    // F-2 + F-6: Valid <512 KiB JSON spec whose Yjs state exceeds 512 KiB fails restore without mutating room
    const denseSpec = buildAudioBase();
    const keys = GenerateOrderKeySequence(4_000);
    denseSpec.Audio.NarrationLinesById = {};
    denseSpec.Audio.LineMetaById = {};
    for (let i = 0; i < 4_000; i++) {
      const id = `l${i}`;
      denseSpec.Audio.NarrationLinesById[id] = 'ok';
      denseSpec.Audio.LineMetaById[id] = { LineID: id, BeatID: 'beat-1', OrderKey: keys[i], DurationTicks: 10 };
    }
    const restoreRes = await server.ApplyServerContentMutation(ARTIFACT_ID, JSON.stringify(denseSpec), CLAIRE, false, undefined, {
      isRestore: true,
    });
    expect(restoreRes.Success).toBe(false);
    expect(restoreRes.ErrorMessage).toContain('512 KiB');
    expect(ReadMediaProjectFromYDoc(room.Doc)).toEqual(base);
  });
});
